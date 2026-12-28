/**
 * Career Room Manager
 *
 * Manages Career Mode rooms with:
 * - Explicit Ready gate: countdown starts only when required players are present and ready
 * - Auto-start: 60-second timer after both Ready
 * - Join lock while countdown/starting
 * - Cleanup: Proper resource release after games end
 * - Naming: Unique room IDs with "career-" prefix to avoid conflicts
 */

import { v4 as uuidv4 } from "uuid";
import { Server, Socket } from "socket.io";
import { getAnteOptionById, CAREER_TIERS, canAffordAnte, type AnteTier, type AnteOption } from "./tiers.js";
import type { MatchFound } from "./queue.js";
import { runSafely } from "../security/socketGuard.js";
import {
  calculateTrophyChange,
  countPairMatches,
  rankedShare,
  calculateNewRating,
  completeMatch,
  createMatch,
  creditBankroll,
  getPublicPlayerCosmetics,
  getRawDb,
  getUserById,
  onCareerMatchFinished,
  recordSeasonResult,
  saveTableMatch,
  tableChanges,
  updateMatchStats,
  updateRatingAndTrophies,
} from "@kouppi/database";
import type { CareerPlayerResult } from "./careerResults.js";
import { 
  createRoomWithCreator, 
  joinRoom, 
  startRoom, 
  startFirstTurn, 
  getRoom,
  closeRoom,
  buildStatePayload,
  setPlayerReady,
  RECONNECT_GRACE_MS,
} from "../rooms.js";
import { runCareerGameKickoff } from "./careerGameKickoff.js";
import type { CareerMetadata } from "../types.js";
import type { TableConfig } from "@kouppi/game-core";
import { SHISTRI_DEFAULT_MIN_CHIP, SHISTRI_DEFAULT_PERCENT, defaultAnteProgression } from "@kouppi/game-core";
import { CAREER_TABLE_DECK_POLICY } from "../config/deckRules.js";
import { isOn } from "../config/features.js";

/** Quick Match is 1v1. A waiting table may be opened for up to 6 (docs/LATER_FEATURES.md). */
const MAX_PLAYERS_PER_ROOM = 2;
/** Tables with more than two seats start with this many, without waiting for empty seats. */
const MIN_AT_BIG_TABLE = 3;
/** 60 seconds after both players are ready; browser tests use a shorter time. */
const DEFAULT_AUTO_START_DELAY_MS = (Number(process.env.CAREER_COUNTDOWN_SECONDS) || 60) * 1000;
let AUTO_START_DELAY_MS = DEFAULT_AUTO_START_DELAY_MS;
const CAREER_ROOM_PREFIX = "career-";

function safePublicCosmetics(userId: string) {
  try {
    return getPublicPlayerCosmetics(userId);
  } catch {
    return undefined;
  }
}

/** Read current auto-start delay (tests / diagnostics). */
export function getAutoStartDelayMs(): number {
  return AUTO_START_DELAY_MS;
}

/** Test-only: override auto-start delay without changing production default callers. */
export function setAutoStartDelayMsForTests(ms: number): void {
  AUTO_START_DELAY_MS = ms;
}

/** Test-only: restore production default delay. */
export function resetAutoStartDelayMsForTests(): void {
  AUTO_START_DELAY_MS = DEFAULT_AUTO_START_DELAY_MS;
}

export interface CareerPlayer {
  odlayerId: string;
  odlayerName: string;
  odlating: number;
  odankroll: number;
  odocketId: string;
  userId: string;
  username: string;
  rating: number;
  bankroll: number;
  socketId: string;
  avatarId: string;
  cosmetics?: import("../types.js").PlayerCosmetics;
  joinedAt: number;
  ready: boolean;
  /** Multiplayer-style reconnect grace (waiting/starting tables). */
  disconnectedAt?: number;
  pendingRemovalTimer?: ReturnType<typeof setTimeout>;
}

export interface CareerRoom {
  id: string;
  anteId: string;
  tierId: string;
  ante: number;
  minBet: number;
  maxBet: number;
  buyIn: number;
  players: CareerPlayer[];
  maxPlayers: number;
  status: "waiting" | "starting" | "in-game" | "finished";
  autoStartTimer: NodeJS.Timeout | null;
  autoStartAt: number | null; // Timestamp when game will start
  createdAt: number;
  startedAt: number | null;
  gameRoomId: string | null; // Link to actual game room once started
}

// In-memory storage for career rooms
const careerRooms = new Map<string, CareerRoom>();
// Map socket IDs to room IDs for quick lookup
const socketToRoom = new Map<string, string>();
// Map user IDs to room IDs (prevent multi-room joins)
const userToRoom = new Map<string, string>();
// Map game room IDs to career room IDs (for tracking game completion)
const careerGameMapping = new Map<string, string>();

/**
 * Test-only: clear all Career waiting/in-game room state and timers.
 * Does not clear the module-level stale-room interval.
 */
export function clearAllCareerRoomsForTests(): void {
  for (const room of careerRooms.values()) {
    if (room.autoStartTimer) {
      clearTimeout(room.autoStartTimer);
      room.autoStartTimer = null;
    }
    for (const player of room.players) {
      cancelCareerDisconnectGrace(player);
    }
  }
  careerRooms.clear();
  socketToRoom.clear();
  userToRoom.clear();
  careerGameMapping.clear();
}

/** Cancel pending reconnect-grace removal for a Career seat. */
export function cancelCareerDisconnectGrace(player: CareerPlayer | undefined): void {
  if (!player) return;
  player.disconnectedAt = undefined;
  if (player.pendingRemovalTimer) {
    clearTimeout(player.pendingRemovalTimer);
    player.pendingRemovalTimer = undefined;
  }
}

/**
 * Generate a unique career room ID
 */
function generateRoomId(): string {
  return `${CAREER_ROOM_PREFIX}${uuidv4().slice(0, 8)}`;
}

/**
 * Find an available room for a specific ante that hasn't started yet
 */
export function findAvailableRoom(anteId: string): CareerRoom | null {
  for (const room of careerRooms.values()) {
    if (
      room.anteId === anteId &&
      room.status === "waiting" &&
      room.players.length < room.maxPlayers
    ) {
      return room;
    }
  }
  return null;
}

/**
 * Create a new career room
 */
export function createCareerRoom(anteId: string, seats = MAX_PLAYERS_PER_ROOM): CareerRoom | null {
  const option = getAnteOptionById(anteId);
  if (!option) return null;

  const room: CareerRoom = {
    id: generateRoomId(),
    anteId,
    tierId: option.tier.id,
    ante: option.ante.ante,
    minBet: option.ante.minBet,
    maxBet: option.ante.maxBet,
    buyIn: option.ante.buyIn,
    players: [],
    maxPlayers: seats,
    status: "waiting",
    autoStartTimer: null,
    autoStartAt: null,
    createdAt: Date.now(),
    startedAt: null,
    gameRoomId: null,
  };

  careerRooms.set(room.id, room);
  console.log(`[Career] Created room ${room.id} for ante ${anteId}`);
  return room;
}

/**
 * Add a player to a career room
 * Returns the room if successful, null if failed
 */
export function joinCareerRoom(
  roomId: string,
  player: CareerPlayer,
  io: Server,
  opts?: { socket?: Socket }
): { success: boolean; room?: CareerRoom; error?: string } {
  const room = careerRooms.get(roomId);
  if (!room) {
    return { success: false, error: "Room not found" };
  }

  if (room.status !== "waiting") {
    return { success: false, error: "Room has already started" };
  }

  if (room.players.length >= room.maxPlayers) {
    return { success: false, error: "Room is full" };
  }

  // Check if user is already in a room
  const existingRoomId = userToRoom.get(player.userId);
  if (existingRoomId && existingRoomId !== roomId) {
    return { success: false, error: "Already in another room" };
  }

  // Check if player has enough bankroll
  if (player.bankroll < room.buyIn) {
    return { success: false, error: "Insufficient bankroll" };
  }

  // Add player (not ready until they explicitly Ready)
  room.players.push({ ...player, ready: player.ready ?? false });
  socketToRoom.set(player.socketId, roomId);
  userToRoom.set(player.userId, roomId);

  console.log(
    `[Career] Player ${player.username} joined room ${roomId} (${room.players.length}/${room.maxPlayers})`
  );

  // Join the Socket.IO room BEFORE broadcasting so the joiner receives career:roomUpdate
  if (opts?.socket) {
    void opts.socket.join(roomId);
  }

  // Broadcast updated room state — countdown starts only after all present players Ready
  broadcastRoomState(room, io);
  maybeStartCountdown(room, io);

  return { success: true, room };
}

/**
 * Find or create a room for a player based on ante selection
 */
export function findOrCreateRoom(
  anteId: string,
  player: CareerPlayer,
  io: Server
): { success: boolean; room?: CareerRoom; error?: string } {
  // Check if user is already in a room
  const existingRoomId = userToRoom.get(player.userId);
  if (existingRoomId) {
    const existingRoom = careerRooms.get(existingRoomId);
    if (existingRoom && existingRoom.status === "waiting") {
      return { success: false, error: "Already in a waiting room", room: existingRoom };
    }
  }

  // Try to find an existing room
  let room = findAvailableRoom(anteId);

  // Create new room if none available
  if (!room) {
    room = createCareerRoom(anteId);
    if (!room) {
      return { success: false, error: "Failed to create room" };
    }
  }

  // Join the room
  return joinCareerRoom(room.id, player, io);
}

/**
 * Remove a player from their career room (explicit leave — immediate, no grace).
 */
export function leaveCareerRoom(
  socketId: string,
  io: Server
): { success: boolean; room?: CareerRoom } {
  const roomId = socketToRoom.get(socketId);
  if (!roomId) {
    return { success: false };
  }

  const room = careerRooms.get(roomId);
  if (!room) {
    socketToRoom.delete(socketId);
    return { success: false };
  }

  // Find and remove player
  const playerIndex = room.players.findIndex((p) => p.socketId === socketId);
  if (playerIndex === -1) {
    socketToRoom.delete(socketId);
    return { success: false };
  }

  const player = room.players[playerIndex];
  cancelCareerDisconnectGrace(player);
  return finalizeCareerPlayerRemoval(room, playerIndex, io);
}

/**
 * Remove a seated Career player by userId (grace expiry / forced removal).
 */
export function removeCareerPlayerByUserId(
  roomId: string,
  userId: string,
  io: Server
): { success: boolean; room?: CareerRoom } {
  const room = careerRooms.get(roomId);
  if (!room) return { success: false };
  const playerIndex = room.players.findIndex((p) => p.userId === userId);
  if (playerIndex === -1) return { success: false };
  const player = room.players[playerIndex];
  cancelCareerDisconnectGrace(player);
  return finalizeCareerPlayerRemoval(room, playerIndex, io);
}

function finalizeCareerPlayerRemoval(
  room: CareerRoom,
  playerIndex: number,
  io: Server
): { success: boolean; room?: CareerRoom } {
  const player = room.players[playerIndex];
  room.players.splice(playerIndex, 1);
  if (player.socketId) {
    socketToRoom.delete(player.socketId);
  }
  userToRoom.delete(player.userId);

  console.log(
    `[Career] Player ${player.username} left room ${room.id} (${room.players.length}/${room.maxPlayers})`
  );

  // Leaving before game start cancels countdown and returns remaining player(s) to waiting
  if (room.status === "starting" || room.autoStartTimer) {
    cancelAutoStartTimer(room, io, "player_left");
  }
  for (const remaining of room.players) {
    remaining.ready = false;
  }
  if (room.status === "starting") {
    room.status = "waiting";
  }

  broadcastRoomState(room, io);

  // Cleanup empty rooms (waiting only — do not wipe in-game).
  // Status "starting" was already normalized to "waiting" above when a player left.
  if (room.players.length === 0 && room.status === "waiting") {
    cleanupRoom(room.id);
  }

  return { success: true, room };
}

/**
 * Multiplayer-aligned reconnect grace: keep the seat briefly on disconnect so
 * Create Waiting Table / Quick Match lobbies survive socket blips and client reconnects.
 */
export function beginCareerDisconnectGrace(
  socketId: string,
  io: Server,
  graceMs: number = RECONNECT_GRACE_MS
): void {
  const roomId = socketToRoom.get(socketId);
  if (!roomId) return;

  const room = careerRooms.get(roomId);
  if (!room) {
    socketToRoom.delete(socketId);
    return;
  }

  const player = room.players.find((p) => p.socketId === socketId);
  if (!player) {
    socketToRoom.delete(socketId);
    return;
  }

  // In-game / finished Career metadata rooms: drop socket mapping only (game room has its own grace)
  if (room.status === "in-game" || room.status === "finished") {
    socketToRoom.delete(socketId);
    player.socketId = "";
    player.odocketId = "";
    return;
  }

  cancelCareerDisconnectGrace(player);
  player.disconnectedAt = Date.now();
  socketToRoom.delete(socketId);
  player.socketId = "";
  player.odocketId = "";

  if (room.status === "starting" || room.autoStartTimer) {
    cancelAutoStartTimer(room, io, "player_disconnected");
    for (const remaining of room.players) {
      remaining.ready = false;
    }
    room.status = "waiting";
  }

  console.log(
    `[Career] Player ${player.username} disconnected from ${room.id} (reconnect grace ${graceMs}ms)`
  );
  broadcastRoomState(room, io);

  const userId = player.userId;
  player.pendingRemovalTimer = setTimeout(() => {
    console.log(`[Career] Reconnect grace expired for ${userId} in ${roomId}`);
    removeCareerPlayerByUserId(roomId, userId, io);
  }, graceMs);
}

/**
 * Set Career waiting-room Ready flag. Countdown starts only when
 * every seated player is ready, and the table is full or, with more than two seats, has three players.
 */
export function setCareerPlayerReady(
  socketId: string,
  ready: boolean,
  io: Server
): { success: boolean; room?: CareerRoom; error?: string } {
  const roomId = socketToRoom.get(socketId);
  if (!roomId) {
    return { success: false, error: "Not in a career room" };
  }
  const room = careerRooms.get(roomId);
  if (!room) {
    return { success: false, error: "Room not found" };
  }
  if (room.status !== "waiting" && room.status !== "starting") {
    return { success: false, error: "Game already in progress" };
  }

  const player = room.players.find((p) => p.socketId === socketId);
  if (!player) {
    return { success: false, error: "Player not in room" };
  }

  player.ready = !!ready;

  // Un-ready during countdown cancels and returns to waiting
  if (!player.ready && (room.status === "starting" || room.autoStartTimer)) {
    cancelAutoStartTimer(room, io, "ready_cleared");
    room.status = "waiting";
  }

  broadcastRoomState(room, io);
  maybeStartCountdown(room, io);
  return { success: true, room };
}

function allSeatedPlayersReady(room: CareerRoom): boolean {
  return (
    room.players.length >= Math.min(room.maxPlayers, MIN_AT_BIG_TABLE) &&
    room.players.every((p) => p.ready && !!p.socketId && !p.disconnectedAt)
  );
}

function maybeStartCountdown(room: CareerRoom, io: Server): void {
  if (room.status !== "waiting") return;
  if (room.autoStartTimer) return;
  if (!allSeatedPlayersReady(room)) return;
  startAutoStartTimer(room, io);
}

/**
 * Start the auto-start countdown (after both Ready).
 */
function startAutoStartTimer(room: CareerRoom, io: Server) {
  if (room.autoStartTimer) {
    clearTimeout(room.autoStartTimer);
  }

  room.autoStartAt = Date.now() + AUTO_START_DELAY_MS;
  room.status = "starting"; // Locks further joins

  console.log(`[Career] Auto-start timer started for room ${room.id} (${AUTO_START_DELAY_MS}ms)`);

  io.to(room.id).emit("career:autoStartTimer", {
    roomId: room.id,
    startsAt: room.autoStartAt,
    secondsRemaining: AUTO_START_DELAY_MS / 1000,
  });

  room.autoStartTimer = setTimeout(() => {
    runSafely("career_start", () => triggerGameStart(room, io));
  }, AUTO_START_DELAY_MS);
}

/**
 * Cancel the auto-start timer
 */
function cancelAutoStartTimer(
  room: CareerRoom,
  io?: Server,
  reason: string = "cancelled"
) {
  if (room.autoStartTimer) {
    clearTimeout(room.autoStartTimer);
    room.autoStartTimer = null;
  }
  room.autoStartAt = null;
  console.log(`[Career] Auto-start timer cancelled for room ${room.id} (${reason})`);
  if (io) {
    io.to(room.id).emit("career:countdownCancelled", {
      roomId: room.id,
      reason,
    });
  }
}

/** Open a Career game table: everyone seated with an equal stake, first turn running. */
export function openCareerGame(
  io: Server,
  gameRoomId: string,
  table: { ante: number; minBet: number; buyIn: number; maxPlayers: number },
  players: Pick<CareerPlayer, "userId" | "username" | "socketId" | "avatarId" | "cosmetics">[],
  metadata: CareerMetadata
) {
  const config: TableConfig = {
    ante: table.ante,
    startingBankroll: table.buyIn, // Equal stakes; the rest of each account stays out of play
    minBetPolicy: { type: "fixed", value: table.minBet },
    maxPlayers: table.maxPlayers,
    shistri: { enabled: true, percent: SHISTRI_DEFAULT_PERCENT, minChip: SHISTRI_DEFAULT_MIN_CHIP },
    deckCount: CAREER_TABLE_DECK_POLICY.deckCount,
    shufflePolicy: CAREER_TABLE_DECK_POLICY.shufflePolicy,
    deckPolicy: "single_no_reshuffle_until_empty",
    allowKouppi: true,
    spectatorsAllowed: true,
    language: "en",
    anteProgression: defaultAnteProgression(table.ante),
  } as TableConfig;

  const seats = players.map((p) => ({
    id: p.userId,
    name: p.username,
    socketId: p.socketId,
    avatar: { id: p.avatarId },
    cosmetics: p.cosmetics ?? safePublicCosmetics(p.userId),
  }));
  createRoomWithCreator(
    gameRoomId,
    seats[0]!,
    config,
    undefined, // seed: live games shuffle securely
    undefined, // password
    undefined, // publicCode
    { listedInLobby: false, presetLabel: `Career - ${table.ante} ante` }, // not in the casual lobby
    metadata
  );
  for (const seat of seats.slice(1)) joinRoom(gameRoomId, seat);
  // Everyone already said Ready before the table was opened.
  for (const seat of seats) setPlayerReady(gameRoomId, seat.id, true);
  startRoom(gameRoomId, seats[0]!.id);

  // Join before the first turn, so that nobody misses its clock.
  for (const seat of seats) io.sockets.sockets.get(seat.socketId)?.join(gameRoomId);
  runCareerGameKickoff(gameRoomId);
  // Unit-test / no-IO fallback: ensure at least one startTurn was applied.
  const started = getRoom(gameRoomId)!;
  if (started.state && !started.state.turn && started.state.phase === "Round") startFirstTurn(gameRoomId);

  const snapshot = buildStatePayload(getRoom(gameRoomId)!);
  io.to(gameRoomId).emit("state", snapshot);
  return { config, snapshot };
}

/**
 * Trigger the game start when timer expires
 */
function triggerGameStart(room: CareerRoom, io: Server) {
  if (room.players.length < 2 || !allSeatedPlayersReady(room)) {
    console.log(`[Career] Cannot start room ${room.id} - not enough ready players`);
    cancelAutoStartTimer(room, io, "not_ready");
    room.status = "waiting";
    for (const p of room.players) p.ready = false;
    broadcastRoomState(room, io);
    return;
  }

  // Phase 3: Identity Verification - verify all player sockets are still authenticated
  for (const player of room.players) {
    const socket = io.sockets.sockets.get(player.socketId);
    if (!socket) {
      console.error(`[Career] Player ${player.username} socket ${player.socketId} not connected`);
      cancelAutoStartTimer(room, io, "player_disconnected");
      room.status = "waiting";
      for (const p of room.players) p.ready = false;
      io.to(room.id).emit("career:error", {
        code: "player_disconnected",
        message: `${player.username} disconnected before game could start`,
      });
      broadcastRoomState(room, io);
      return;
    }
  }

  // Balances may have changed since the players sat down.
  const cannotPay = room.players.filter((p) => {
    const account = getUserById(p.userId);
    return account && account.bankroll < room.buyIn;
  });
  if (cannotPay.length > 0) {
    io.to(room.id).emit("career:error", {
      code: "insufficient_bankroll",
      message: `${cannotPay.map((p) => p.username).join(" and ")} cannot afford the ${room.buyIn} chip buy-in`,
    });
    for (const p of cannotPay) removeCareerPlayerByUserId(room.id, p.userId, io);
    return;
  }

  room.status = "starting";
  room.startedAt = Date.now();
  room.autoStartTimer = null;
  room.autoStartAt = null;

  console.log(`[Career] Starting game in room ${room.id} with ${room.players.length} players`);

  // Generate game room ID (prefixed to avoid conflicts with multiplayer)
  const gameRoomId = `career-game-${uuidv4().slice(0, 8)}`;
  
  try {
    const { config: gameConfig, snapshot: gameSnapshot } = openCareerGame(io, gameRoomId, room, room.players, {
      matchType: "career",
      tierId: room.tierId,
      anteId: room.anteId,
      careerRoomId: room.id,
    });

    // Mark this career room as in-game
    room.status = "in-game";
    room.gameRoomId = gameRoomId;

    // Store career room reference for game end tracking
    careerGameMapping.set(gameRoomId, room.id);

    console.log(`[Career] Game room ${gameRoomId} created and started`);

    // Emit transition event to all players with game state
    io.to(room.id).emit("career:transitionToGame", {
      careerRoomId: room.id,
      gameRoomId,
      config: gameConfig,
      snapshot: gameSnapshot,
    });

  } catch (error) {
    console.error(`[Career] Failed to create game room:`, error);
    room.status = "waiting";
    room.startedAt = null;
    
    io.to(room.id).emit("career:error", {
      code: "game_start_failed",
      message: "Failed to start game. Please try again.",
    });
  }
}

/**
 * Mark a career room as in-game (after game room is created)
 */
export function markRoomInGame(roomId: string, gameRoomId: string): boolean {
  const room = careerRooms.get(roomId);
  if (!room) return false;

  room.status = "in-game";
  room.gameRoomId = gameRoomId;
  careerGameMapping.set(gameRoomId, room.id);
  console.log(`[Career] Room ${roomId} now in-game as ${gameRoomId}`);
  return true;
}

/**
 * Mark a career room as finished and schedule cleanup
 */
export function markRoomFinished(roomId: string, io: Server): boolean {
  const room = careerRooms.get(roomId);
  if (!room) return false;

  room.status = "finished";
  
  // Notify players
  io.to(roomId).emit("career:gameFinished", { roomId });

  // Clear mappings
  for (const player of room.players) {
    socketToRoom.delete(player.socketId);
    userToRoom.delete(player.userId);
  }

  // Schedule cleanup after a brief delay
  setTimeout(() => {
    cleanupRoom(roomId);
  }, 5000);

  console.log(`[Career] Room ${roomId} finished`);
  return true;
}

/**
 * Clean up a room and release all resources
 */
export function cleanupRoom(roomId: string): boolean {
  const room = careerRooms.get(roomId);
  if (!room) return false;

  // Cancel any pending timer
  if (room.autoStartTimer) {
    clearTimeout(room.autoStartTimer);
  }

  // Clear all mappings
  for (const player of room.players) {
    cancelCareerDisconnectGrace(player);
    // The player may already be seated at another table.
    if (socketToRoom.get(player.socketId) === roomId) socketToRoom.delete(player.socketId);
    if (userToRoom.get(player.userId) === roomId) userToRoom.delete(player.userId);
  }

  careerRooms.delete(roomId);
  console.log(`[Career] Cleaned up room ${roomId}`);
  return true;
}

/**
 * Broadcast room state to all players in the room
 */
export function buildCareerRoomUpdatePayload(room: CareerRoom) {
  return {
    roomId: room.id,
    tierId: room.tierId,
    anteId: room.anteId,
    ante: room.ante,
    minBet: room.minBet,
    maxBet: room.maxBet,
    status: room.status,
    players: room.players.map((p) => ({
      odlayerId: p.odlayerId,
      odlayerName: p.odlayerName,
      odlating: p.odlating,
      userId: p.userId,
      username: p.username,
      rating: p.rating,
      avatarId: p.avatarId,
      cosmetics: p.cosmetics,
      ready: !!p.ready,
      connected: !!p.socketId && !p.disconnectedAt,
    })),
    playerCount: room.players.length,
    maxPlayers: room.maxPlayers,
    autoStartAt: room.autoStartAt,
    secondsRemaining: room.autoStartAt
      ? Math.max(0, Math.ceil((room.autoStartAt - Date.now()) / 1000))
      : null,
  };
}

function broadcastRoomState(room: CareerRoom, io: Server) {
  io.to(room.id).emit("career:roomUpdate", buildCareerRoomUpdatePayload(room));
}

/**
 * Get room by ID
 */
export function getCareerRoom(roomId: string): CareerRoom | undefined {
  return careerRooms.get(roomId);
}

/**
 * Get room by socket ID
 */
export function getRoomBySocket(socketId: string): CareerRoom | undefined {
  const roomId = socketToRoom.get(socketId);
  if (!roomId) return undefined;
  return careerRooms.get(roomId);
}

/**
 * Get all active career rooms (for admin/debugging)
 */
export function getAllCareerRooms(): CareerRoom[] {
  return Array.from(careerRooms.values());
}

/**
 * Get rooms by ante ID (for displaying waiting rooms)
 */
export function getRoomsByAnte(anteId: string): CareerRoom[] {
  return Array.from(careerRooms.values()).filter(
    (room) => room.anteId === anteId && room.status === "waiting"
  );
}

/**
 * Handle player disconnect — multiplayer-style grace, not immediate seat removal.
 */
export function handleDisconnect(socketId: string, io: Server) {
  beginCareerDisconnectGrace(socketId, io);
}

/**
 * Get career room ID from game room ID
 */
export function getCareerRoomByGameId(gameRoomId: string): CareerRoom | undefined {
  const careerRoomId = careerGameMapping.get(gameRoomId);
  if (!careerRoomId) return undefined;
  return careerRooms.get(careerRoomId);
}

/**
 * Check if a game room is a career game
 */
export function isCareerGame(gameRoomId: string): boolean {
  return careerGameMapping.has(gameRoomId);
}

/**
 * Settle a finished Career match: move the chips between the two accounts, update
 * rating, trophies and stats, and record the match. All of it is saved together or
 * not at all.
 */
/** End a match without a result, because the server is stopping. Accounts are unchanged. */
export function cancelCareerGame(gameRoomId: string, io: Server): void {
  const careerRoom = getCareerRoomByGameId(gameRoomId);
  careerGameMapping.delete(gameRoomId);
  if (careerRoom) markRoomFinished(careerRoom.id, io);
}

export function handleCareerGameEnd(
  gameRoomId: string,
  playerResults: CareerPlayerResult[],
  io: Server
): void {
  const careerRoom = getCareerRoomByGameId(gameRoomId);
  if (!careerRoom) {
    console.log(`[Career] No career room found for game ${gameRoomId}`);
    return;
  }
  // From here on a second call finds no match to settle.
  careerGameMapping.delete(gameRoomId);

  const placements = [...playerResults]
    .sort((x, y) => y.chipsWon - x.chipsWon)
    .map((p, i, all) => ({ ...p, placement: careerRoom.maxPlayers === 2 ? i + 1 : 1 + all.filter((o) => o.chipsWon > p.chipsWon).length }));
  const firsts = placements.filter((p) => p.placement === 1).length;

  try {
    if (placements.length < 2 || placements.reduce((sum, p) => sum + p.chipsWon, 0) !== 0) {
      throw new Error(`results do not balance: ${JSON.stringify(placements)}`);
    }
    if (placements.length === 2) settleMatch(careerRoom, placements[0]!, placements[1]!);
    else settleTable(careerRoom, placements);
  } catch (error) {
    console.error(`[Career] Match ${gameRoomId} was not settled; accounts are unchanged:`, error);
  }

  const isDraw = placements[0]?.chipsWon === 0;
  for (const result of placements) {
    const won = result.placement === 1 && firsts === 1 && !isDraw;
    // Reward system: first-win, missions, season XP (idempotent per event)
    try {
      onCareerMatchFinished({
        eventId: `${careerRoom.id}:${gameRoomId}:${result.userId}`,
        userId: result.userId,
        mode: "career",
        placement: result.placement,
        chipsWon: Math.max(0, result.chipsWon),
        potWon: Math.max(0, result.chipsWon),
        won,
      });
    } catch (rewardError) {
      console.error(`[Career] Reward hook failed for ${result.userId}:`, rewardError);
    }
  }

  io.to(careerRoom.id).emit("career:gameResults", {
    gameRoomId,
    careerRoomId: careerRoom.id,
    results: placements.map((p) => ({
      userId: p.userId,
      placement: p.placement,
      chipsWon: p.chipsWon,
      finalBankroll: p.finalBankroll,
    })),
  });

  markRoomFinished(careerRoom.id, io);
}

/** `first` won `first.chipsWon` chips from `second`; zero means a draw. */
function settleMatch(careerRoom: CareerRoom, first: CareerPlayerResult, second: CareerPlayerResult): void {
  const seat = (id: string) => {
    const player = careerRoom.players.find((p) => p.userId === id);
    const account = getUserById(id);
    if (!player || !account) throw new Error(`no seat or account for ${id}`);
    return { player, account };
  };

  getRawDb().transaction(() => {
    const winner = seat(first.userId);
    const loser = seat(second.userId);
    const isDraw = first.chipsWon === 0;

    // A balance cannot go below zero, so the winner only gets what the loser really pays.
    const chips = Math.min(first.chipsWon, loser.account.bankroll);
    const winnerBalance = creditBankroll(first.userId, chips);
    const loserBalance = creditBankroll(second.userId, -chips);

    // Reduced or no ranking change for very unequal players and for pairs who keep meeting.
    const share = rankedShare(
      winner.account.rating,
      loser.account.rating,
      countPairMatches(first.userId, second.userId, Date.now() - 24 * 60 * 60 * 1000)
    );

    const applyRating = (
      result: CareerPlayerResult,
      me: ReturnType<typeof seat>,
      opponent: ReturnType<typeof seat>,
      score: number
    ) => {
      const mine = me.account.rating;
      const theirs = opponent.account.rating;
      const trophies = isDraw ? 0 : calculateTrophyChange(mine, theirs, score === 1);
      // updateRatingAndTrophies expects a rating *delta*, not an absolute rating.
      const delta = calculateNewRating(mine, theirs, score, me.account.gamesPlayed) - mine;
      const after = updateRatingAndTrophies(result.userId, Math.round(delta * share), Math.round(trophies * share));
      updateMatchStats(result.userId, score === 1, Math.max(0, result.chipsWon));
      if (isOn("seasons")) recordSeasonResult(result.userId, Math.round(trophies * share), score === 1);
      return {
        rating: after.newRating - mine,
        trophies: after.newTrophies - me.account.trophies,
      };
    };
    const winnerChange = applyRating(first, winner, loser, isDraw ? 0.5 : 1);
    const loserChange = applyRating(second, loser, winner, isDraw ? 0.5 : 0);

    const matchId = createMatch({
      player1Id: first.userId,
      player2Id: second.userId,
      player1RatingBefore: winner.account.rating,
      player2RatingBefore: loser.account.rating,
    });
    completeMatch(matchId, {
      winnerId: isDraw ? null : first.userId,
      player1RatingChange: winnerChange.rating,
      player2RatingChange: loserChange.rating,
      player1TrophyChange: winnerChange.trophies,
      player2TrophyChange: loserChange.trophies,
      roundsPlayed: Math.max(first.handsPlayed, second.handsPlayed),
      durationSeconds: careerRoom.startedAt ? Math.floor((Date.now() - careerRoom.startedAt) / 1000) : 0,
      player1FinalBankroll: winnerBalance,
      player2FinalBankroll: loserBalance,
      player1HandsPlayed: first.handsPlayed,
      player1HandsWon: first.handsWon,
      player2HandsPlayed: second.handsPlayed,
      player2HandsWon: second.handsWon,
    });
  })();
}

/** The same for 3 to 6 players; `results` start with the most chips. */
function settleTable(careerRoom: CareerRoom, all: (CareerPlayerResult & { placement: number })[]): void {
  getRawDb().transaction(() => {
    // Someone may have deleted the account after leaving the table; the others still get their result.
    const results = all.filter((r) => getUserById(r.userId));
    if (results.length < 2) return;
    const accounts = results.map((r) => getUserById(r.userId)!);
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const changes = tableChanges(
      results.map((r, i) => ({ rating: accounts[i]!.rating, gamesPlayed: accounts[i]!.gamesPlayed, chips: r.chipsWon })),
      (i, j) => rankedShare(accounts[i]!.rating, accounts[j]!.rating, countPairMatches(results[i]!.userId, results[j]!.userId, since))
    );

    // A balance cannot go below zero, so the winners share only what the losers really pay.
    const lost = all.reduce((sum, r) => sum + Math.max(0, -r.chipsWon), 0);
    const paid = results.reduce((sum, r, i) => sum + Math.min(Math.max(0, -r.chipsWon), accounts[i]!.bankroll), 0);
    let left = paid;
    const chips = results.map((r, i) => {
      if (r.chipsWon <= 0) return -Math.min(-r.chipsWon, accounts[i]!.bankroll);
      const part = Math.floor((r.chipsWon * paid) / lost);
      left -= part;
      return part;
    });
    if (results[0]!.chipsWon > 0) chips[0] = chips[0]! + left; // what rounding left over

    results.forEach((r, i) => {
      creditBankroll(r.userId, chips[i]!);
      updateRatingAndTrophies(r.userId, changes[i]!.rating, changes[i]!.trophies);
      const won = r.chipsWon > 0 && r.placement === 1 && results[1]!.placement !== 1;
      updateMatchStats(r.userId, won, Math.max(0, r.chipsWon));
      if (isOn("seasons")) recordSeasonResult(r.userId, changes[i]!.trophies, won);
    });
    saveTableMatch({
      anteId: careerRoom.anteId,
      rounds: Math.max(...results.map((r) => r.handsPlayed)),
      seconds: careerRoom.startedAt ? Math.floor((Date.now() - careerRoom.startedAt) / 1000) : 0,
      players: results.map((r, i) => ({ userId: r.userId, placement: r.placement, chips: chips[i]!, ...changes[i]! })),
    });
  })();
}

/**
 * Pick an ante both players can afford. Prefer a shared queue selection, otherwise
 * the lower buy-in option that both bankrolls support.
 */
function resolveMatchAnte(
  anteId1: string,
  anteId2: string,
  user1: { bankroll: number; rating: number },
  user2: { bankroll: number; rating: number }
): ReturnType<typeof getAnteOptionById> {
  if (anteId1 && anteId1 === anteId2) {
    const shared = getAnteOptionById(anteId1);
    if (
      shared &&
      canAffordAnte(user1.bankroll, anteId1) &&
      canAffordAnte(user2.bankroll, anteId1)
    ) {
      return shared;
    }
  }

  const candidates = [anteId1, anteId2]
    .map((id) => getAnteOptionById(id))
    .filter((option): option is NonNullable<typeof option> => !!option)
    .sort((a, b) => a.ante.buyIn - b.ante.buyIn);

  for (const option of candidates) {
    if (
      canAffordAnte(user1.bankroll, option.ante.id) &&
      canAffordAnte(user2.bankroll, option.ante.id)
    ) {
      return option;
    }
  }

  const minBankroll = Math.min(user1.bankroll, user2.bankroll);
  const minRating = Math.min(user1.rating, user2.rating);
  const affordable = CAREER_TIERS.flatMap((tier) =>
    tier.minRating <= minRating ? tier.antes.map((ante) => ({ tier, ante })) : []
  )
    .filter((option) => minBankroll >= option.ante.buyIn)
    .sort((a, b) => b.ante.buyIn - a.ante.buyIn);

  return affordable[0];
}

/**
 * Handle match found from queue - create career room and start game
 * Called by matchmaking loop when compatible players are found
 */
export function handleMatchFound(match: MatchFound, io: Server): void {
  console.log(`[Career] Match found: ${match.player1.playerName} vs ${match.player2.playerName}`);

  const user1 = getUserById(match.player1.playerId);
  const user2 = getUserById(match.player2.playerId);
  if (!user1 || !user2) {
    console.error("[Career] Match failed - user record missing");
    io.to(match.player1.socketId).emit("career:error", {
      code: "match_failed",
      message: "Failed to create match - please try again",
    });
    io.to(match.player2.socketId).emit("career:error", {
      code: "match_failed",
      message: "Failed to create match - please try again",
    });
    return;
  }

  const anteOption = resolveMatchAnte(match.anteId, match.anteId, user1, user2);
  if (!anteOption) {
    console.error("[Career] No valid ante option found for match");
    io.to(match.player1.socketId).emit("career:error", {
      code: "match_failed",
      message: "Failed to create match - please try again",
    });
    io.to(match.player2.socketId).emit("career:error", {
      code: "match_failed",
      message: "Failed to create match - please try again",
    });
    return;
  }

  console.log(
    `[Career] Selected ${anteOption.tier.name} - ${anteOption.ante.label} for match (ratings: ${match.player1.rating}-${match.player2.rating})`
  );
  
  // Create career room
  const room: CareerRoom = {
    id: generateRoomId(),
    anteId: anteOption.ante.id,
    tierId: anteOption.tier.id,
    ante: anteOption.ante.ante,
    minBet: anteOption.ante.minBet,
    maxBet: anteOption.ante.maxBet,
    buyIn: anteOption.ante.buyIn,
    players: [],
    maxPlayers: MAX_PLAYERS_PER_ROOM,
    status: "waiting",
    autoStartTimer: null,
    autoStartAt: null,
    createdAt: Date.now(),
    startedAt: null,
    gameRoomId: null,
  };
  
  // Add both players to room (not Ready — countdown waits for explicit Ready)
  const player1: CareerPlayer = {
    odlayerId: match.player1.playerId,
    odlayerName: match.player1.playerName,
    odlating: match.player1.rating,
    odankroll: user1.bankroll,
    odocketId: match.player1.socketId,
    userId: match.player1.playerId,
    username: match.player1.playerName,
    rating: match.player1.rating,
    bankroll: user1.bankroll,
    socketId: match.player1.socketId,
    avatarId: user1.avatarId,
    cosmetics: safePublicCosmetics(user1.id),
    joinedAt: Date.now(),
    ready: false,
  };
  
  const player2: CareerPlayer = {
    odlayerId: match.player2.playerId,
    odlayerName: match.player2.playerName,
    odlating: match.player2.rating,
    odankroll: user2.bankroll,
    odocketId: match.player2.socketId,
    userId: match.player2.playerId,
    username: match.player2.playerName,
    rating: match.player2.rating,
    bankroll: user2.bankroll,
    socketId: match.player2.socketId,
    avatarId: user2.avatarId,
    cosmetics: safePublicCosmetics(user2.id),
    joinedAt: Date.now(),
    ready: false,
  };
  
  room.players.push(player1, player2);
  
  // Register room mappings
  careerRooms.set(room.id, room);
  socketToRoom.set(player1.socketId, room.id);
  socketToRoom.set(player2.socketId, room.id);
  userToRoom.set(player1.userId, room.id);
  userToRoom.set(player2.userId, room.id);
  
  console.log(`[Career] Created room ${room.id} for match`);
  
  // Have both sockets join the room channel
  io.sockets.sockets.get(player1.socketId)?.join(room.id);
  io.sockets.sockets.get(player2.socketId)?.join(room.id);
  
  // Notify both players of match found
  io.to(player1.socketId).emit("career:matchFound", {
    roomId: room.id,
    opponent: {
      username: player2.username,
      rating: player2.rating,
      avatarId: player2.avatarId,
    },
  });
  
  io.to(player2.socketId).emit("career:matchFound", {
    roomId: room.id,
    opponent: {
      username: player1.username,
      rating: player1.rating,
      avatarId: player1.avatarId,
    },
  });
  
  // Waiting / Ready state — do not start countdown until both Ready
  broadcastRoomState(room, io);
}

/**
 * Periodic cleanup of stale rooms (call this on an interval)
 */
export function cleanupStaleRooms() {
  const now = Date.now();
  const STALE_THRESHOLD = 30 * 60 * 1000; // 30 minutes

  for (const [roomId, room] of careerRooms.entries()) {
    // Clean up rooms that have been waiting too long with no players
    if (
      room.status === "waiting" &&
      room.players.length === 0 &&
      now - room.createdAt > 60000 // 1 minute empty
    ) {
      cleanupRoom(roomId);
      continue;
    }

    // Clean up finished rooms that weren't cleaned properly
    if (room.status === "finished" && now - (room.startedAt || room.createdAt) > STALE_THRESHOLD) {
      cleanupRoom(roomId);
      continue;
    }
  }
}

let staleRoomCleanupInterval: ReturnType<typeof setInterval> | null = null;

/** Start periodic Career room sweep (once per process / server boot). */
export function startCareerStaleRoomCleanup(intervalMs = 60_000): void {
  if (staleRoomCleanupInterval) return;
  staleRoomCleanupInterval = setInterval(cleanupStaleRooms, intervalMs);
}

/** Stop periodic Career room sweep (server shutdown / tests). */
export function stopCareerStaleRoomCleanup(): void {
  if (staleRoomCleanupInterval) {
    clearInterval(staleRoomCleanupInterval);
    staleRoomCleanupInterval = null;
  }
}

export function isCareerStaleRoomCleanupRunning(): boolean {
  return staleRoomCleanupInterval !== null;
}

/** Lookup Career room by authenticated user id. */
export function getCareerRoomByUserId(userId: string): CareerRoom | undefined {
  const roomId = userToRoom.get(userId);
  if (!roomId) return undefined;
  return careerRooms.get(roomId);
}

/**
 * Rebind a player's socket id inside an existing Career waiting/starting room
 * (idempotent create / reconnect within same session).
 */
export function rebindCareerPlayerSocket(
  roomId: string,
  userId: string,
  newSocketId: string,
  io: Server,
  opts?: { socket?: Socket }
): { success: boolean; room?: CareerRoom; error?: string } {
  const room = careerRooms.get(roomId);
  if (!room) return { success: false, error: "Room not found" };
  if (room.status !== "waiting" && room.status !== "starting") {
    return { success: false, error: "Room has already started" };
  }
  const player = room.players.find((p) => p.userId === userId);
  if (!player) return { success: false, error: "Player not in room" };

  cancelCareerDisconnectGrace(player);

  if (player.socketId !== newSocketId) {
    if (player.socketId) {
      socketToRoom.delete(player.socketId);
    }
    player.socketId = newSocketId;
    player.odocketId = newSocketId;
    socketToRoom.set(newSocketId, roomId);
  }
  if (opts?.socket) {
    void opts.socket.join(roomId);
  }
  broadcastRoomState(room, io);
  return { success: true, room };
}