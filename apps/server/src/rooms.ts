import {
  initGame,
  applyAction,
  SHISTRI_DEFAULT_PERCENT,
  SHISTRI_DEFAULT_MIN_CHIP,
  normalizeAnteProgression,
  toPublicState,
} from "@kouppi/game-core";
import type { Action, PublicGameState } from "@kouppi/game-core";
import { secureRandom } from "./security/secureRandom.js";
import type { Room, PlayerSession, SpectatorSession, AvatarConfig } from "./types.js";
import { hashRoomPassword } from "./security/password.js";
import { generateJoinSessionToken, isValidJoinSessionToken } from "./security/joinToken.js";
import { getRoomStore } from "./stores/initRoomStore.js";
import { InMemoryRoomStore } from "./stores/roomStore.js";
import { resolveAvatarId } from "@kouppi/protocol";

function store() {
  return getRoomStore();
}

function normalizeAvatar(avatar: unknown): AvatarConfig | undefined {
  if (!avatar) return undefined;
  return { id: resolveAvatarId(avatar) };
}

const SERVER_ALLOWED_DECK_COUNTS = [1, 3, 5, 7, 9] as const;
const SERVER_DEFAULT_DECK_COUNT = 1;
const SERVER_DEFAULT_SHUFFLE_POLICY = "RESET_EACH_ROUND" as const;

function normalizeDeckConfig(raw: Partial<Room["config"]>): Pick<Room["config"], "deckCount" | "shufflePolicy" | "deckPolicy"> {
  const deckCount = SERVER_ALLOWED_DECK_COUNTS.includes((raw as { deckCount?: number }).deckCount as any)
    ? ((raw as { deckCount: 1 | 3 | 5 | 7 | 9 }).deckCount)
    : SERVER_DEFAULT_DECK_COUNT;
  const shufflePolicy =
    raw.shufflePolicy === "RESET_EACH_ROUND" || raw.shufflePolicy === "CONTINUOUS_SHOE"
      ? raw.shufflePolicy
      : SERVER_DEFAULT_SHUFFLE_POLICY;
  return {
    deckCount,
    shufflePolicy,
    deckPolicy: "single_no_reshuffle_until_empty",
  };
}

/** Generate a unique 6-character room code (no ambiguous 0/O/1/I). */
export function generateRoomCode(): string {
  const s = store();
  if (s instanceof InMemoryRoomStore) {
    return s.generateUniqueCode();
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = "";
    const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    for (let i = 0; i < 6; i++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    if (!s.hasCode(code)) return code;
  }
  throw new Error("code_generation_failed");
}

export function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Resolve a room id or public code to the internal room id. */
export function resolveRoomIdentifier(idOrCode: string): string | undefined {
  const trimmed = idOrCode.trim();
  if (store().has(trimmed)) return trimmed;
  const byCode = store().resolveCode(normalizeRoomCode(trimmed));
  if (byCode && store().has(byCode)) return byCode;
  return undefined;
}

/** Async resolve — hydrates from Redis when code exists on another node. */
export async function resolveRoomIdentifierAsync(idOrCode: string): Promise<string | undefined> {
  const sync = resolveRoomIdentifier(idOrCode);
  if (sync) return sync;

  const s = store();
  if (!s.resolveCodeAsync || !s.hydrateRoom) return undefined;

  const trimmed = idOrCode.trim();
  const byCode = await s.resolveCodeAsync(normalizeRoomCode(trimmed));
  if (byCode) {
    await s.hydrateRoom(byCode);
    if (store().has(byCode)) return byCode;
  }
  if (store().has(trimmed)) return trimmed;
  return undefined;
}

export function registerRoomCode(room: Room): void {
  store().registerCode(room);
}

export function unregisterRoomCode(room: Room): void {
  store().unregisterCode(room);
}

export type RoomPlayerPayload = {
  id: string;
  name: string;
  avatar?: AvatarConfig;
  cosmetics?: import("./types.js").PlayerCosmetics;
  ready: boolean;
  connected: boolean;
  reconnectRemainingSec: number | null;
};

export type RoomSpectatorPayload = {
  id: string;
  name: string;
  avatar?: AvatarConfig;
  connected: boolean;
  reconnectRemainingSec: number | null;
};

export function bumpRoomRevision(room: Room): number {
  room.revision = (room.revision ?? 0) + 1;
  return room.revision;
}

export function bumpStateRevision(room: Room): number {
  room.stateRevision = (room.stateRevision ?? 0) + 1;
  return room.stateRevision;
}

/** Game state for clients. Every emit and acknowledgement must go through this. */
export function buildStatePayload(room: Room): (PublicGameState & {
  version: number;
  revealPending: boolean;
}) | undefined {
  if (!room.state) return undefined;
  return {
    ...toPublicState(room.state),
    version: room.stateRevision ?? 0,
    revealPending: !!room.revealPending,
  };
}

export function buildRoomUpdatePayload(room: Room): {
  roomId: string;
  code: string;
  version: number;
  players: RoomPlayerPayload[];
  spectators: RoomSpectatorPayload[];
  hostId?: string;
  chatMutedAll?: boolean;
  chatMutedPlayerIds?: string[];
  config: {
    ante: number;
    deckCount?: number;
    shufflePolicy?: string;
  };
} {
  const now = Date.now();
  return {
    roomId: room.id,
    code: room.code,
    version: room.revision ?? 0,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      cosmetics: p.cosmetics,
      ready: !!p.ready,
      connected: !!p.socketId && !p.disconnectedAt,
      reconnectRemainingSec: p.disconnectedAt
        ? Math.max(0, Math.ceil((p.disconnectedAt + RECONNECT_GRACE_MS - now) / 1000))
        : null,
    })),
    spectators:
      room.spectators?.map((s) => ({
        id: s.id,
        name: s.name,
        avatar: s.avatar,
        connected: !!s.socketId && !s.disconnectedAt,
        reconnectRemainingSec: s.disconnectedAt
          ? Math.max(0, Math.ceil((s.disconnectedAt + RECONNECT_GRACE_MS - now) / 1000))
          : null,
      })) || [],
    // Career opponents are equals: clients must not show host controls.
    hostId: isCareerRoom(room) ? undefined : room.hostId,
    chatMutedAll: !!room.chatMutedAll,
    chatMutedPlayerIds: room.chatMutedPlayerIds ? [...room.chatMutedPlayerIds] : [],
    config: {
      ante: room.config.ante,
      deckCount: room.config.deckCount,
      shufflePolicy: room.config.shufflePolicy,
    },
  };
}

function hasReconnectGrace(room: Room): boolean {
  return (
    room.players.some((p) => p.disconnectedAt) ||
    !!room.spectators?.some((s) => s.disconnectedAt)
  );
}

export function startGraceTickBroadcast(room: Room, onTick: () => void): void {
  if (room.graceTickInterval) return;
  room.graceTickInterval = setInterval(() => {
    if (!hasReconnectGrace(room)) {
      stopGraceTickBroadcast(room);
      return;
    }
    onTick();
  }, 1000);
}

export function stopGraceTickBroadcast(room: Room): void {
  if (room.graceTickInterval) {
    clearInterval(room.graceTickInterval);
    room.graceTickInterval = undefined;
  }
}

// Default turn timeout in seconds
const DEFAULT_TURN_TIMEOUT = 30;
// Max consecutive AFKs before auto-kick
const MAX_AFK_COUNT = 2;
/** Grace period before removing a disconnected player from a room */
// Long enough to answer a call or unlock a phone.
export const RECONNECT_GRACE_MS = 120_000;

/** The most seats any room may have, whatever a client asks for. */
export const MAX_ROOM_PLAYERS = 8;

/** Intents that clients may send; system flow is server-only */
export const CLIENT_INTENT_TYPES = new Set(["pass", "bet", "kouppi", "shistri"]);

export function createRoom(id: string, config: Room["config"], seed: number | undefined, maxPlayers = MAX_ROOM_PLAYERS, code?: string): Room {
  const roomCode = code ?? (id.length <= 8 ? normalizeRoomCode(id) : generateRoomCode());
  const seats = Math.min(maxPlayers, MAX_ROOM_PLAYERS);
  const room: Room = { 
    id, 
    code: roomCode,
    config: { ...config, maxPlayers: seats },
    seed, 
    maxPlayers: seats,
    players: [], 
    state: undefined, 
    started: false,
    turnTimeout: DEFAULT_TURN_TIMEOUT,
    revision: 0,
    stateRevision: 0,
    listedInLobby: true,
    createdAt: Date.now(),
    sessionStats: { handsPlayed: 0, biggestPot: 0 },
  };
  store().set(id, room);
  registerRoomCode(room);
  return room;
}

export function createRoomWithCreator(
  id: string,
  creator: PlayerSession,
  config: Partial<Room["config"]>,
  /** Reproducible shuffles for tests. Live rooms pass undefined and shuffle securely. */
  seed: number | undefined,
  password?: string,
  code?: string,
  options?: { listedInLobby?: boolean; presetLabel?: string },
  metadata?: import("./types.js").CareerMetadata
): Room {
  const mergedRaw = { ...defaultConfig(), ...(config || {}), ...normalizeDeckConfig(config || {}) };
  const anteProgression = normalizeAnteProgression(
    mergedRaw.anteProgression,
    mergedRaw.ante
  );
  const merged = {
    ...mergedRaw,
    ante: anteProgression.startingAnte,
    anteProgression,
  };
  const publicCode = code ?? (id.length <= 8 && /^[A-Za-z0-9]+$/.test(id) ? normalizeRoomCode(id) : generateRoomCode());
  const base = createRoom(id, merged, seed, (config as any)?.maxPlayers ?? merged.maxPlayers ?? 8, publicCode);
  base.hostId = creator.id;
  const creatorToken = generateJoinSessionToken();
  base.players.push({
    ...creator,
    avatar: normalizeAvatar(creator.avatar),
    afkCount: 0,
    ready: true,
    joinSessionToken: creatorToken,
  });
  base.started = false;
  const hasPassword = !!(password && password.trim().length > 0);
  base.listedInLobby = options?.listedInLobby ?? !hasPassword;
  if (options?.presetLabel) base.presetLabel = options.presetLabel;
  if (metadata) {
    base.metadata = metadata;
    base.career = { stacks: {}, handsWon: {}, settled: false };
  }
  // Hash optional password for private rooms
  if (password && password.trim().length > 0) {
    base.passwordHash = hashRoomPassword(password.trim());
  }
  // Allow custom turn timeout from config
  const { turnTimeout } = (config ?? {}) as { turnTimeout?: number };
  if (turnTimeout) base.turnTimeout = turnTimeout;
  return base;
}

function defaultConfig(): Room["config"] {
  return {
    ante: 10,
    startingBankroll: 100,
    minBetPolicy: { type: "fixed", value: 10 },
    shistri: { enabled: true, percent: SHISTRI_DEFAULT_PERCENT, minChip: SHISTRI_DEFAULT_MIN_CHIP },
    maxPlayers: 8,
    ...normalizeDeckConfig({}),
    allowKouppi: true,
    spectatorsAllowed: true,
    language: "en",
  } as any;
}

export function getRoom(id: string): Room | undefined {
  return store().get(id);
}

/** Clear all rooms and timers — for integration tests only. */
export function resetAllRoomsForTests(): void {
  for (const id of store().keys()) {
    closeRoom(id);
  }
  store().clear();
}

export function joinRoom(
  id: string,
  player: PlayerSession,
  options?: { joinSessionToken?: string }
): Room {
  const roomId = resolveRoomIdentifier(id);
  if (!roomId) throw new Error("room_not_found");
  const room = store().get(roomId)!;
  if (isPlayerBanned(room, player.id)) throw new Error("player_banned");
  const exists = room.players.find(p => p.id === player.id);
  if (room.started && !exists) {
    throw new Error("game_in_progress");
  }
  if (room.players.length >= room.maxPlayers && !exists) throw new Error("room_full");
  if (!exists) {
    const token = generateJoinSessionToken();
    room.players.push({
      ...player,
      avatar: normalizeAvatar(player.avatar),
      afkCount: 0,
      ready: false,
      joinSessionToken: token,
    });
  } else {
    const hasActiveSocket =
      !!exists.socketId && exists.socketId !== player.socketId && !exists.disconnectedAt;

    if (exists.joinSessionToken) {
      const token = options?.joinSessionToken;
      const tokenValid =
        isValidJoinSessionToken(token) && token === exists.joinSessionToken;

      if (tokenValid) {
        // Legitimate reconnect with session token
      } else if (token !== undefined) {
        throw new Error("invalid_session_token");
      } else if (hasActiveSocket) {
        throw new Error("slot_taken");
      } else {
        throw new Error("invalid_session_token");
      }
    } else {
      if (hasActiveSocket) {
        throw new Error("slot_taken");
      }
      exists.joinSessionToken = generateJoinSessionToken();
    }
    cancelDisconnectGrace(exists);
    exists.socketId = player.socketId;
    if (player.name) exists.name = player.name;
    if (player.avatar) exists.avatar = normalizeAvatar(player.avatar);
    if (player.cosmetics) exists.cosmetics = player.cosmetics;
  }
  bumpRoomRevision(room);
  return room;
}

export function getPlayerJoinSessionToken(roomId: string, playerId: string): string | undefined {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) return undefined;
  const room = store().get(resolved);
  return room?.players.find((p) => p.id === playerId)?.joinSessionToken;
}

export function joinSpectator(
  room: Room,
  spectator: SpectatorSession,
  options?: { joinSessionToken?: string }
): void {
  const exists = room.spectators?.find((s) => s.id === spectator.id);
  if (exists) {
    const hasActiveSocket =
      !!exists.socketId && exists.socketId !== spectator.socketId && !exists.disconnectedAt;
    if (hasActiveSocket) throw new Error("slot_taken");
    if (exists.joinSessionToken) {
      if (!isValidJoinSessionToken(options?.joinSessionToken) || options!.joinSessionToken !== exists.joinSessionToken) {
        throw new Error("invalid_session_token");
      }
    } else {
      exists.joinSessionToken = generateJoinSessionToken();
    }
    cancelSpectatorDisconnectGrace(exists);
    exists.socketId = spectator.socketId;
    if (spectator.name) exists.name = spectator.name;
    if (spectator.avatar) exists.avatar = normalizeAvatar(spectator.avatar);
  } else {
    if (!room.spectators) room.spectators = [];
    room.spectators.push({
      ...spectator,
      avatar: normalizeAvatar(spectator.avatar),
      joinSessionToken: generateJoinSessionToken(),
    });
  }
}

export function getSpectatorJoinSessionToken(roomId: string, spectatorId: string): string | undefined {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) return undefined;
  const room = store().get(resolved);
  return room?.spectators?.find((s) => s.id === spectatorId)?.joinSessionToken;
}

export function setPlayerReady(roomId: string, playerId: string, ready: boolean): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.started) throw new Error("game_in_progress");
  const player = room.players.find((p) => p.id === playerId);
  if (!player) throw new Error("not_in_room");
  if (player.disconnectedAt) throw new Error("player_disconnected");
  player.ready = ready;
  bumpRoomRevision(room);
  return room;
}

export function kickPlayer(roomId: string, hostId: string, targetId: string): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== hostId) throw new Error("not_host");
  if (targetId === hostId) throw new Error("cannot_kick_self");
  const target = room.players.find((p) => p.id === targetId);
  if (!target) throw new Error("player_not_found");
  if (room.started && room.state?.phase === "Round") {
    const currentId = room.state.players[room.state.currentIndex]?.id;
    if (currentId === targetId) throw new Error("cannot_kick_current_player");
  }
  cancelDisconnectGrace(target);
  room.players = room.players.filter((p) => p.id !== targetId);
  bumpRoomRevision(room);
  return room;
}

export function transferHost(roomId: string, hostId: string, newHostId: string): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== hostId) throw new Error("not_host");
  if (newHostId === hostId) throw new Error("already_host");
  const target = room.players.find((p) => p.id === newHostId);
  if (!target) throw new Error("player_not_found");
  if (target.disconnectedAt) throw new Error("player_disconnected");
  room.hostId = newHostId;
  bumpRoomRevision(room);
  return room;
}

export function isPlayerBanned(room: Room, playerId: string): boolean {
  return (room.bannedPlayerIds || []).includes(playerId);
}

export function banPlayerFromRoom(roomId: string, hostId: string, targetId: string): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== hostId) throw new Error("not_host");
  if (targetId === hostId) throw new Error("cannot_kick_self");
  const target = room.players.find((p) => p.id === targetId);
  if (!target) throw new Error("player_not_found");
  if (!room.bannedPlayerIds) room.bannedPlayerIds = [];
  if (!room.bannedPlayerIds.includes(targetId)) room.bannedPlayerIds.push(targetId);
  cancelDisconnectGrace(target);
  room.players = room.players.filter((p) => p.id !== targetId);
  bumpRoomRevision(room);
  return room;
}

export function setRoomChatMuted(roomId: string, hostId: string, muted: boolean): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== hostId) throw new Error("not_host");
  room.chatMutedAll = muted;
  bumpRoomRevision(room);
  return room;
}

export function setPlayerChatMuted(roomId: string, hostId: string, targetId: string, muted: boolean): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== hostId) throw new Error("not_host");
  if (!room.players.some((p) => p.id === targetId)) throw new Error("player_not_found");
  if (!room.chatMutedPlayerIds) room.chatMutedPlayerIds = [];
  if (muted) {
    if (!room.chatMutedPlayerIds.includes(targetId)) room.chatMutedPlayerIds.push(targetId);
  } else {
    room.chatMutedPlayerIds = room.chatMutedPlayerIds.filter((id) => id !== targetId);
  }
  bumpRoomRevision(room);
  return room;
}

export function isChatSendBlocked(room: Room, playerId: string): boolean {
  if (room.chatMutedAll && playerId !== room.hostId) return true;
  return (room.chatMutedPlayerIds || []).includes(playerId);
}

export const CHAT_MIN_INTERVAL_MS = 1000;
export const CHAT_MAX_PER_MINUTE = 20;

export function checkChatRateLimit(player: PlayerSession): { allowed: boolean; retryAfterMs?: number } {
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (player.chatSendTimestamps || []).filter((t) => t > windowStart);
  if (timestamps.length >= CHAT_MAX_PER_MINUTE) {
    const retryAfterMs = timestamps[0] + 60_000 - now;
    return { allowed: false, retryAfterMs: Math.max(0, retryAfterMs) };
  }
  const last = timestamps[timestamps.length - 1];
  if (last && now - last < CHAT_MIN_INTERVAL_MS) {
    return { allowed: false, retryAfterMs: CHAT_MIN_INTERVAL_MS - (now - last) };
  }
  return { allowed: true };
}

export function recordChatSend(player: PlayerSession): void {
  const now = Date.now();
  const windowStart = now - 60_000;
  player.chatSendTimestamps = [...(player.chatSendTimestamps || []).filter((t) => t > windowStart), now];
}

export function allPlayersReady(room: Room): boolean {
  if (room.players.length < 2) return false;
  return room.players.every((p) => p.ready && !p.disconnectedAt);
}

export function findPlayerBySocket(room: Room, socketId: string): PlayerSession | undefined {
  return room.players.find((p) => p.socketId === socketId);
}

export function promoteHost(room: Room): string | undefined {
  if (room.players.length === 0) {
    room.hostId = undefined;
    return undefined;
  }
  if (room.hostId && room.players.some((p) => p.id === room.hostId)) {
    return room.hostId;
  }
  room.hostId = room.players[0].id;
  return room.hostId;
}

export function cancelDisconnectGrace(player: PlayerSession | undefined): void {
  if (!player) return;
  player.disconnectedAt = undefined;
  if (player.pendingRemovalTimer) {
    clearTimeout(player.pendingRemovalTimer);
    player.pendingRemovalTimer = undefined;
  }
}

export function cancelSpectatorDisconnectGrace(spectator: SpectatorSession | undefined): void {
  if (!spectator) return;
  spectator.disconnectedAt = undefined;
  if (spectator.pendingRemovalTimer) {
    clearTimeout(spectator.pendingRemovalTimer);
    spectator.pendingRemovalTimer = undefined;
  }
}

export function beginSpectatorDisconnectGrace(
  room: Room,
  spectatorId: string,
  graceMs: number,
  onExpire: () => void
): void {
  const spectator = room.spectators?.find((s) => s.id === spectatorId);
  if (!spectator) return;
  cancelSpectatorDisconnectGrace(spectator);
  spectator.disconnectedAt = Date.now();
  spectator.socketId = "";
  spectator.pendingRemovalTimer = setTimeout(onExpire, graceMs);
}

export function beginDisconnectGrace(
  room: Room,
  playerId: string,
  graceMs: number,
  onExpire: () => void
): void {
  const player = room.players.find((p) => p.id === playerId);
  if (!player) return;
  cancelDisconnectGrace(player);
  player.disconnectedAt = Date.now();
  player.socketId = "";
  player.pendingRemovalTimer = setTimeout(onExpire, graceMs);
}

export function leaveRoom(id: string, playerId: string): Room | undefined {
  const room = store().get(id);
  if (!room) return undefined;
  room.players = room.players.filter(p => p.id !== playerId);
  bumpRoomRevision(room);
  return room;
}

export type BankruptDemotion = {
  id: string;
  name: string;
  socketId: string;
  toSpectator: boolean;
};

/**
 * After pot settlement / RoundEnd: remove zero-bankroll seats.
 * Connected humans become spectators (even if voluntary spectate is disabled).
 * Idempotent for players already absent.
 */
export function demoteBankruptPlayers(roomId: string): BankruptDemotion[] {
  const room = store().get(roomId);
  if (!room?.state) return [];

  const demoted: BankruptDemotion[] = [];
  const bankruptIds = room.state.players
    .filter((p) => (p.bankroll ?? 0) <= 0)
    .map((p) => p.id);

  for (const playerId of bankruptIds) {
    const session = room.players.find((p) => p.id === playerId);
    if (!session) continue;
    if (room.spectators?.some((s) => s.id === playerId)) {
      leaveRoom(roomId, playerId);
      continue;
    }

    const socketId = session.socketId;
    const name = session.name;
    const avatar = session.avatar;
    leaveRoom(roomId, playerId);

    let toSpectator = false;
    if (socketId) {
      try {
        joinSpectator(room, {
          id: playerId,
          name,
          socketId,
          avatar,
        });
        toSpectator = true;
      } catch {
        toSpectator = false;
      }
    }
    demoted.push({ id: playerId, name, socketId, toSpectator });
  }

  if (demoted.length > 0) {
    try {
      syncGamePlayersToRoom(roomId);
    } catch {
      // sync best-effort
    }
    bumpRoomRevision(room);
  }
  return demoted;
}

export function removeSpectator(room: Room, spectatorId: string): void {
  if (!room.spectators) return;
  const spectator = room.spectators.find((s) => s.id === spectatorId);
  cancelSpectatorDisconnectGrace(spectator);
  room.spectators = room.spectators.filter((s) => s.id !== spectatorId);
  bumpRoomRevision(room);
}

/** Sync the game state's players to match the current room players order, preserving bankrolls.
 *  Also clears turn state if the leaving player had an active turn.
 */
export function syncGamePlayersToRoom(id: string): void {
  const room = store().get(id);
  if (!room || !room.state) return;
  
  const allowedIds = new Set(room.players.map(p => p.id));
  
  // Identify players being removed
  const removedPlayers = room.state.players.filter(p => !allowedIds.has(p.id));
  
  // Check if the current turn belongs to a player who is leaving
  const currentPlayer = room.state.players[room.state.currentIndex];
  const currentPlayerLeaving = currentPlayer && !allowedIds.has(currentPlayer.id);
  
  // Check if the active turn belongs to a leaving player
  const turnPlayerLeaving = room.state.turn && !allowedIds.has(room.state.turn.playerId);
  
  // Filter state players to those still in room, preserve order according to room.players
  const byId: Record<string, typeof room.state.players[number]> = {} as any;
  for (const p of room.state.players) byId[p.id] = p;
  const newPlayers = room.players
    .map(s => byId[s.id])
    .filter(Boolean) as typeof room.state.players;

  // If no change, skip
  const same = newPlayers.length === room.state.players.length && newPlayers.every((p, i) => p.id === room.state!.players[i].id);
  if (!same) {
    // Calculate the new currentIndex before removing players
    let newCurrentIndex = 0;
    if (currentPlayer && newPlayers.length > 0) {
      // The current player, or the first remaining player after them in turn order.
      const old = room.state.players;
      let i = room.state.currentIndex;
      while (!allowedIds.has(old[i]!.id)) i = (i + 1) % old.length;
      newCurrentIndex = newPlayers.findIndex((p) => p.id === old[i]!.id);
      // After a finished move the server still advances one seat; step back so nobody is skipped.
      if (currentPlayerLeaving && room.state.awaitNext) {
        newCurrentIndex = (newCurrentIndex - 1 + newPlayers.length) % newPlayers.length;
      }
    }
    
    room.state.players = newPlayers;
    
    // Clear turn if the turn player left
    if (turnPlayerLeaving) {
      const up = room.state.turn?.upcards;
      if (up) room.state.discard.push(up.a, up.b);
      room.state.turn = null;
      room.state.history.push("Turn cleared - player left the game");
    }
    
    // Update indices
    if (room.state.players.length === 0) {
      room.state.currentIndex = 0;
      room.state.round.starterIndex = 0;
    } else {
      room.state.currentIndex = newCurrentIndex;
      room.state.round.starterIndex = Math.min(room.state.round.starterIndex, room.state.players.length - 1);
    }
    
    // Log removed players
    for (const removed of removedPlayers) {
      if (room.career) room.career.stacks[removed.id] = removed.bankroll;
      room.state.history.push(`${removed.name} left the game`);
    }
    room.state.history.push("Players synced to room");
    bumpStateRevision(room);
  }
}

export function closeRoom(id: string): void {
  const room = store().get(id);
  if (!room) return;
  stopGraceTickBroadcast(room);
  if (room.turnTimer) clearTimeout(room.turnTimer);
  if (room.flowTimer) clearTimeout(room.flowTimer);
  if (room.timerIntervalId) clearInterval(room.timerIntervalId);
  if (room.decision?.timer) clearTimeout(room.decision.timer);
  if (room.decision?.interval) clearInterval(room.decision.interval);
  for (const p of room.players) cancelDisconnectGrace(p);
  unregisterRoomCode(room);
  store().delete(id);
}

export function isCareerRoom(room: Room): boolean {
  return room.metadata?.matchType === "career";
}

export function recordCareerHandWon(room: Room, playerId: string): void {
  if (!room.career) return;
  room.career.handsWon[playerId] = (room.career.handsWon[playerId] ?? 0) + 1;
}

/** Apply a client gameplay intent (pass/bet/kouppi/shistri only). */
export function handleClientIntent(id: string, playerId: string, intent: Action): Room {
  if (!CLIENT_INTENT_TYPES.has(intent.type)) {
    throw new Error("forbidden_intent");
  }
  const room = handleIntent(id, playerId, intent);
  // Only a winning move can empty the pot, so whoever ended the round won it.
  if (room.state?.phase === "RoundEnd") recordCareerHandWon(room, playerId);
  return room;
}

/** Apply a system intent (server-only flow control). */
export function applySystemIntent(id: string, intent: Action): Room {
  const room = store().get(id);
  if (!room) throw new Error("room_not_found");
  if (!room.state) throw new Error("room_not_ready");
  room.state = applyAction(room.state, intent);
  bumpStateRevision(room);
  return room;
}

/** Apply a player gameplay intent (current player only). */
export function handleIntent(id: string, playerId: string, intent: Action): Room {
  const room = store().get(id);
  if (!room) throw new Error("room_not_found");
  if (!room.state) throw new Error("room_not_ready");
  const currentPlayer = room.state.players[room.state.currentIndex];
  if (currentPlayer.id !== playerId) {
    throw new Error("not_current_player");
  }
  room.state = applyAction(room.state, intent);
  bumpStateRevision(room);

  // Authoritative in-match reward progress for authenticated players
  try {
    const resolution = room.state.lastResolution;
    // Only in Career: friends choose their own stakes, so bets there prove nothing.
    if (isCareerRoom(room) && resolution && (resolution.kind === "bet" || resolution.kind === "kouppi" || resolution.kind === "shistri")) {
      void import("@kouppi/database").then(({ getUserById, onGameplayRewardEvent }) => {
        const user = getUserById(playerId);
        if (!user) return;
        if (resolution.kind === "shistri") {
          onGameplayRewardEvent({
            userId: playerId,
            shistriDeclared: 1,
            shistriWon: resolution.win ? 1 : 0,
          });
        } else {
          onGameplayRewardEvent({
            userId: playerId,
            betsPlaced: 1,
          });
        }
      }).catch(() => {
        // rewards optional if DB unavailable in tests
      });
    }
  } catch {
    // never block gameplay on reward telemetry
  }

  return room;
}

export function snapshot(id: string): Room["state"] | undefined {
  return store().get(id)?.state;
}

/** Return lobby info for listed public rooms (excludes career games) */
export function roomsInfo(): Array<{
  id: string;
  code: string;
  playerCount: number;
  maxPlayers: number;
  started: boolean;
  hostId?: string;
  hostName?: string;
  spectatorsAllowed?: boolean;
  spectatorCount?: number;
  isPrivate?: boolean;
  listedInLobby?: boolean;
  seatsOpen?: boolean;
  createdAt?: number;
  presetLabel?: string;
  deckCount?: number;
  shufflePolicy?: string;
}> {
  return store().values()
    .filter((r) => r.listedInLobby !== false && r.metadata?.matchType !== "career")
    .map((r) => ({
      id: r.id,
      code: r.code,
      playerCount: r.players.length,
      maxPlayers: r.maxPlayers,
      started: !!r.state && r.started === true,
      hostId: r.hostId,
      hostName: r.players.find((p) => p.id === r.hostId)?.name,
      spectatorsAllowed: r.config.spectatorsAllowed ?? true,
      spectatorCount: r.spectators?.length ?? 0,
      isPrivate: !!r.passwordHash,
      listedInLobby: r.listedInLobby !== false,
      seatsOpen: r.players.length < r.maxPlayers,
      createdAt: r.createdAt,
      presetLabel: r.presetLabel,
      deckCount: r.config.deckCount,
      shufflePolicy: r.config.shufflePolicy,
    }));
}

/** Lobby listing merged with Redis metadata when distributed store is active (excludes career games). */
export async function roomsInfoAsync(): Promise<ReturnType<typeof roomsInfo>> {
  const local = roomsInfo();
  const s = store();
  if (!s.listLobbyFromRedis) return local;

  const remote = await s.listLobbyFromRedis();
  const byId = new Map(local.map((r) => [r.id, r]));
  for (const meta of remote) {
    const id = meta.id as string;
    // Skip career games from Redis as well
    if (!id || byId.has(id) || meta.matchType === "career") continue;
    byId.set(id, {
      id,
      code: meta.code as string,
      playerCount: (meta.playerCount as number) ?? 0,
      maxPlayers: (meta.maxPlayers as number) ?? 8,
      started: !!meta.started,
      hostId: meta.hostId as string | undefined,
      spectatorsAllowed: meta.spectatorsAllowed as boolean | undefined,
      spectatorCount: (meta.spectatorCount as number) ?? 0,
      isPrivate: !!meta.isPrivate,
      listedInLobby: meta.listedInLobby !== false,
      seatsOpen: meta.seatsOpen !== false,
      createdAt: meta.createdAt as number | undefined,
      presetLabel: meta.presetLabel as string | undefined,
    });
  }
  return Array.from(byId.values());
}

export function trackSessionPot(room: Room): void {
  if (!room.state?.round) return;
  const pot = room.state.round.pot ?? 0;
  if (!room.sessionStats) room.sessionStats = { handsPlayed: 0, biggestPot: 0 };
  if (pot > room.sessionStats.biggestPot) room.sessionStats.biggestPot = pot;
}

export function buildSessionSummary(room: Room): {
  handsPlayed: number;
  biggestPot: number;
  mvp: { id: string; name: string; bankroll: number } | null;
} {
  const stats = room.sessionStats ?? { handsPlayed: 0, biggestPot: 0 };
  let mvp: { id: string; name: string; bankroll: number } | null = null;
  if (room.state?.players?.length) {
    const sorted = [...room.state.players].sort((a, b) => (b.bankroll ?? 0) - (a.bankroll ?? 0));
    const top = sorted[0];
    if (top) mvp = { id: top.id, name: top.name, bankroll: top.bankroll ?? 0 };
  }
  return { handsPlayed: stats.handsPlayed, biggestPot: stats.biggestPot, mvp };
}

/** Reset room to waiting lobby for a rematch with the same players */
export function resetRoomForPlayAgain(roomId: string, hostId: string): Room {
  const resolved = resolveRoomIdentifier(roomId);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== hostId) throw new Error("not_host");

  if (room.started) {
    if (!room.state || room.state.phase !== "RoundEnd") throw new Error("game_in_progress");
    if (room.decision?.active) throw new Error("decision_in_progress");
  }

  if (room.turnTimer) clearTimeout(room.turnTimer);
  if (room.flowTimer) clearTimeout(room.flowTimer);
  if (room.timerIntervalId) clearInterval(room.timerIntervalId);
  if (room.decision?.timer) clearTimeout(room.decision.timer);
  if (room.decision?.interval) clearInterval(room.decision.interval);

  room.state = undefined;
  room.started = false;
  room.decision = undefined;
  room.turnStartTime = undefined;
  room.seed = undefined;
  room.sessionStats = { handsPlayed: 0, biggestPot: 0 };

  for (const p of room.players) {
    p.ready = p.id === hostId;
    p.afkCount = 0;
  }

  bumpRoomRevision(room);
  return room;
}

/** Cleanup empty rooms - removes rooms with no players and no spectators */
export function cleanupEmptyRooms(): number {
  const toRemove: string[] = [];
  for (const id of store().keys()) {
    const room = store().get(id);
    if (!room) continue;
    const hasPlayers = room.players.length > 0;
    const hasSpectators = (room.spectators?.length ?? 0) > 0;
    if (!hasPlayers && !hasSpectators) {
      toRemove.push(id);
    }
  }
  for (const id of toRemove) {
    closeRoom(id);
  }
  return toRemove.length;
}

/** Start the turn timer for the current player */
export function startTurnTimer(id: string, onTimeout: () => void): void {
  const room = store().get(id);
  if (!room) return;
  
  // Clear any existing timer
  clearTurnTimer(id);
  
  room.turnStartTime = Date.now();
  const timeout = (room.turnTimeout || DEFAULT_TURN_TIMEOUT) * 1000;
  
  room.turnTimer = setTimeout(() => {
    onTimeout();
  }, timeout);
}

/** Clear the turn timer */
export function clearTurnTimer(id: string): void {
  const room = store().get(id);
  if (!room) return;
  
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
  room.turnStartTime = undefined;
}

/** Get turn timer info */
export function getTurnTimerInfo(id: string): { remaining: number; total: number } | null {
  const room = store().get(id);
  if (!room || !room.turnStartTime) return null;
  
  const total = (room.turnTimeout || DEFAULT_TURN_TIMEOUT) * 1000;
  const elapsed = Date.now() - room.turnStartTime;
  const remaining = Math.max(0, total - elapsed);
  
  return { remaining: Math.ceil(remaining / 1000), total: room.turnTimeout || DEFAULT_TURN_TIMEOUT };
}

/** Reset AFK count for a player (they made a move) */
export function resetAfkCount(id: string, playerId: string): void {
  const room = store().get(id);
  if (!room) return;
  
  const player = room.players.find(p => p.id === playerId);
  if (player) {
    player.afkCount = 0;
  }
}

/** Increment AFK count for a player (they timed out) */
export function incrementAfkCount(id: string, playerId: string): number {
  const room = store().get(id);
  if (!room) return 0;
  
  const player = room.players.find(p => p.id === playerId);
  if (player) {
    // Away players keep their seat until the reconnect time runs out; their turns just pass.
    if (player.disconnectedAt) return player.afkCount || 0;
    player.afkCount = (player.afkCount || 0) + 1;
    return player.afkCount;
  }
  return 0;
}

/** Check if player should be kicked for AFK */
export function shouldKickForAfk(id: string, playerId: string): boolean {
  const room = store().get(id);
  if (!room) return false;
  
  const player = room.players.find(p => p.id === playerId);
  return (player?.afkCount || 0) >= MAX_AFK_COUNT;
}

/** If a room has a state in Lobby and at least 2 players, apply initial actions */
export function startRoom(id: string, by: string): Room {
  const resolved = resolveRoomIdentifier(id);
  if (!resolved) throw new Error("room_not_found");
  const room = store().get(resolved)!;
  if (room.hostId !== by) throw new Error("not_host");
  if (room.started || room.state) throw new Error("game_in_progress");
  if (room.players.length < 2) throw new Error("not_enough_players");
  if (!allPlayersReady(room)) throw new Error("not_all_ready");
  room.state = initGame({
    players: room.players.map((p: PlayerSession) => ({ id: p.id, name: p.name })),
    ...(room.seed === undefined ? { rng: secureRandom } : { seed: room.seed }),
    config: room.config,
  });
  // Transition from Lobby into a playable Round immediately
  room.state = applyAction(room.state, { type: "startRound" });
  room.state = applyAction(room.state, { type: "ante" });
  room.state = applyAction(room.state, { type: "determineStarter" });
  room.started = true;
  // Reset all AFK counts
  room.players.forEach(p => p.afkCount = 0);
  bumpStateRevision(room);
  bumpRoomRevision(room);
  return room;
}

/** Start the first turn of a round */
export function startFirstTurn(id: string): Room {
  const room = store().get(id);
  if (!room || !room.state) throw new Error("room_not_found");
  room.state = applyAction(room.state, { type: "startTurn" });
  bumpStateRevision(room);
  return room;
}

/** Check if the current player is the given player */
export function isCurrentPlayer(id: string, playerId: string): boolean {
  const room = store().get(id);
  if (!room || !room.state) return false;
  return room.state.players[room.state.currentIndex]?.id === playerId;
}

/** Get current player ID */
export function getCurrentPlayerId(id: string): string | null {
  const room = store().get(id);
  if (!room || !room.state) return null;
  return room.state.players[room.state.currentIndex]?.id || null;
}

// Chat functions

import type { ChatMessage } from "./types.js";

const MAX_CHAT_MESSAGES = 100; // Keep last 100 messages per room

/** Add a chat message to the room */
export function addChatMessage(
  roomId: string,
  playerId: string,
  playerName: string,
  message: string,
  isSystem = false
): ChatMessage | null {
  const resolved = resolveRoomIdentifier(roomId) || roomId;
  const room = store().get(resolved);
  if (!room) return null;
  
  if (!room.chatMessages) {
    room.chatMessages = [];
  }
  
  const chatMessage: ChatMessage = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    playerId,
    playerName,
    message: message.trim().slice(0, 500),
    timestamp: Date.now(),
    isSystem,
  };
  
  room.chatMessages.push(chatMessage);
  
  if (room.chatMessages.length > MAX_CHAT_MESSAGES) {
    room.chatMessages = room.chatMessages.slice(-MAX_CHAT_MESSAGES);
  }
  
  return chatMessage;
}

export function addSystemChatMessage(roomId: string, message: string): ChatMessage | null {
  return addChatMessage(roomId, "system", "System", message, true);
}

/** Get all chat messages for a room */
export function getChatMessages(roomId: string): ChatMessage[] {
  const room = store().get(roomId);
  if (!room || !room.chatMessages) return [];
  return room.chatMessages;
}

/** Clear chat messages for a room (called when room is closed) */
export function clearChatMessages(roomId: string): void {
  const room = store().get(roomId);
  if (room) {
    room.chatMessages = [];
  }
}
