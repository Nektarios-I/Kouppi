import { CreateRoomPayload, JoinRoomPayload, StartRoomPayload } from "@kouppi/protocol";
import {
  RECONNECT_GRACE_MS,
  beginDisconnectGrace,
  beginSpectatorDisconnectGrace,
  buildStatePayload,
  cancelDisconnectGrace,
  createRoomWithCreator,
  findPlayerBySocket,
  generateRoomCode,
  getPlayerJoinSessionToken,
  getRoom,
  isCareerRoom,
  joinRoom,
  leaveRoom,
  removeSpectator,
  resolveRoomIdentifier,
  resolveRoomIdentifierAsync,
  roomsInfoAsync,
  setPlayerReady,
  startGraceTickBroadcast,
  startRoom,
} from "../rooms.js";
import { AUTO_TABLE_DECK_POLICY } from "../config/deckRules.js";
import type { TableConfig } from "@kouppi/game-core";
import { sanitizeDisplayName } from "../security/sanitize.js";
import { logServerEvent } from "../security/log.js";
import { verifyActiveAuthToken } from "../auth/verifyActiveAuth.js";
import { updateAndBroadcastPresence } from "../friends/friendSocketHandlers.js";
import { clearRateLimitsForSocket } from "../security/rateLimit.js";
import { getRoomStore } from "../stores/initRoomStore.js";
import { runSafely } from "../security/socketGuard.js";
import type { Connection } from "./connection.js";
import { identityError, resolveJoinIdentity } from "./identity.js";

const SERVER_ALLOWED_DECK_COUNTS = [1, 3, 5, 7, 9] as const;

export function registerRoomHandlers(connection: Connection): void {
  const {
    io,
    socket,
    defaultConfig,
    checkRateLimit,
    markRateLimit,
    verifyPrivateRoomAccess,
    refusedInCareer,
    emitRoomUpdate,
    emitState,
    replayTableStatus,
    emitSystemMessage,
    buildRoomData,
    buildJoinAck,
    finalizePlayerRemoval,
    startEligibleTurn,
    skipCareerDatabase,
  } = connection;

  // createRoom with creator + config (ack)
  socket.on("createRoom", (payload, cb?: (err: any|null, snapshot?: any, roomData?: any) => void) => {
    try {
      if (!checkRateLimit("createRoom", 8, 2000, cb)) return;
      const data = CreateRoomPayload.parse(payload);
      const publicCode = data.code ? data.code.trim().toUpperCase() : undefined;
      const roomId = data.roomId?.trim() || publicCode || generateRoomCode();
      if (roomId.toLowerCase().startsWith("career-")) throw new Error("Reserved room ID");
      if (resolveRoomIdentifier(roomId) || (publicCode && resolveRoomIdentifier(publicCode))) {
        const err = { code: "room_exists", message: "Room exists" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const requestedConfig = data.config as any;
      const validatedDeckCount = SERVER_ALLOWED_DECK_COUNTS.includes(requestedConfig?.deckCount)
        ? requestedConfig.deckCount
        : AUTO_TABLE_DECK_POLICY.deckCount;
      const validatedShufflePolicy =
        requestedConfig?.shufflePolicy === "RESET_EACH_ROUND" ||
        requestedConfig?.shufflePolicy === "CONTINUOUS_SHOE"
          ? requestedConfig.shufflePolicy
          : AUTO_TABLE_DECK_POLICY.shufflePolicy;
      const cfg: TableConfig = {
        ...defaultConfig,
        ...(requestedConfig || {}),
        deckCount: validatedDeckCount,
        shufflePolicy: validatedShufflePolicy,
        deckPolicy: "single_no_reshuffle_until_empty",
      };
      const creatorName = sanitizeDisplayName(data.creator.name);
      if (!creatorName) {
        const err = { code: "inappropriate_name", message: "That name is not allowed" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const creatorResolved = resolveJoinIdentity(
        { id: data.creator.id, name: creatorName, avatar: data.creator.avatar },
        data.authToken,
        skipCareerDatabase
      );
      if ("error" in creatorResolved) {
        const err = identityError(creatorResolved.error);
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const creator = {
        id: creatorResolved.identity.id,
        name: creatorResolved.identity.name,
        socketId: socket.id,
        avatar: creatorResolved.identity.avatar,
        cosmetics: creatorResolved.identity.cosmetics,
      };
      createRoomWithCreator(
        roomId,
        creator,
        cfg as any,
        undefined,
        data.password,
        publicCode,
        { listedInLobby: data.listedInLobby, presetLabel: data.presetLabel }
      );
      socket.join(roomId);
      const room = getRoom(roomId)!;
      const ackSnap = buildStatePayload(room) ?? null;
      const roomData = buildJoinAck(room, creator.id, "player");
      logServerEvent("room_created", { roomId, code: room.code, socketId: socket.id });
      if (data.authToken) {
        const authPayload = verifyActiveAuthToken(data.authToken);
        if (authPayload) {
          void updateAndBroadcastPresence(io, authPayload.userId, {
            status: "in_room",
            roomCode: room.code,
            roomId: room.id,
          });
        }
      }
      markRateLimit("createRoom");
      cb ? cb(null, ackSnap, roomData) : socket.emit("state", ackSnap);
    } catch (e: any) {
      const err = { code: "bad_request", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // joinRoom with ack
  socket.on("joinRoom", async (payload, cb?: (err: any|null, snapshot?: any, roomData?: any) => void) => {
    try {
      if (!checkRateLimit("joinRoom", 30, 300, cb)) return;
      const data = JoinRoomPayload.parse(payload);
      
      const resolvedId = await resolveRoomIdentifierAsync(data.roomId);
      const existingRoom = resolvedId ? getRoom(resolvedId) : undefined;
      if (!existingRoom) {
        const err = { code: "room_not_found", message: "Room not found" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      // Career seats are assigned when the match starts; see subscribeCareerRoom.
      if (refusedInCareer(existingRoom, cb)) return;
      const returning =
        !!data.joinSessionToken &&
        data.joinSessionToken === getPlayerJoinSessionToken(existingRoom.id, data.player.id);
      if (!returning && !verifyPrivateRoomAccess(existingRoom, data.password, cb)) return;

      const playerName = sanitizeDisplayName(data.player.name);
      if (!playerName) {
        const err = { code: "inappropriate_name", message: "That name is not allowed" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const playerResolved = resolveJoinIdentity(
        { id: data.player.id, name: playerName, avatar: data.player.avatar },
        data.authToken,
        skipCareerDatabase,
        returning ? existingRoom.players.find((p) => p.id === data.player.id) : undefined
      );
      if ("error" in playerResolved) {
        const err = identityError(playerResolved.error);
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const resolvedPlayer = playerResolved.identity;
      
      try {
        joinRoom(
          data.roomId,
          {
            id: resolvedPlayer.id,
            name: resolvedPlayer.name,
            socketId: socket.id,
            avatar: resolvedPlayer.avatar,
            cosmetics: resolvedPlayer.cosmetics,
          },
          { joinSessionToken: data.joinSessionToken }
        );
      } catch (err: any) {
        const msg = err?.message || String(err);
        const code =
          msg === "room_full" ? "room_full"
          : msg === "game_in_progress" ? "game_in_progress"
          : msg === "room_not_found" ? "room_not_found"
          : msg === "slot_taken" ? "slot_taken"
          : msg === "player_banned" ? "player_banned"
          : msg === "invalid_session_token" ? "invalid_session_token"
          : "bad_request";
        const e2 = { code, message: msg };
        cb ? cb(e2) : socket.emit("error", e2);
        return;
      }
      socket.join(resolvedId!);
      const room = getRoom(resolvedId!)!;
      const ackSnap = buildStatePayload(room) ?? null;
      const roomData = buildJoinAck(room, resolvedPlayer.id, "player");
      io.to(resolvedId!).emit("roomUpdate", buildRoomData(room));
      emitState(resolvedId!);
      emitSystemMessage(resolvedId!, `${resolvedPlayer.name} joined the room`);
      if (data.authToken) {
        const authPayload = verifyActiveAuthToken(data.authToken);
        if (authPayload) {
          void updateAndBroadcastPresence(io, authPayload.userId, {
            status: room.started ? "in_game" : "in_room",
            roomCode: room.code,
            roomId: room.id,
          });
        }
      }
      markRateLimit("joinRoom");
      cb ? cb(null, ackSnap, roomData) : socket.emit("state", ackSnap);
      replayTableStatus(resolvedId!);
    } catch (e: any) {
      const err = { code: "bad_request", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  socket.on("setReady", (payload: { roomId: string; ready: boolean }, cb?: (err: any|null, roomData?: any) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(payload.roomId);
      if (!resolvedId) {
        cb?.({ code: "room_not_found", message: "Room not found" });
        return;
      }
      const room = getRoom(resolvedId)!;
      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        cb?.({ code: "not_in_room", message: "Not in room" });
        return;
      }
      setPlayerReady(resolvedId, sessionPlayer.id, !!payload.ready);
      const roomData = buildRoomData(getRoom(resolvedId)!);
      io.to(resolvedId).emit("roomUpdate", roomData);
      cb?.(null, roomData);
    } catch (e: any) {
      const code = e?.message === "game_in_progress" ? "game_in_progress" : "bad_request";
      cb?.({ code, message: e?.message || String(e) });
    }
  });

  // Subscribe to career room - player already added server-side during game start
  socket.on("subscribeCareerRoom", (
    payload: { roomId: string; playerId?: string; authToken: string },
    cb?: (err: any|null, snapshot?: any, roomData?: any) => void
  ) => {
    try {
      const { roomId, authToken } = payload;
      
      // Check if room exists
      const room = getRoom(roomId);
      if (!room) {
        const err = { code: "room_not_found", message: "Room not found" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Verify this is a career game room
      if (!isCareerRoom(room)) {
        const err = { code: "not_career_room", message: "Not a career game room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // The seat belongs to the logged-in account, whatever ID the client sends.
      const auth = skipCareerDatabase ? null : verifyActiveAuthToken(authToken);
      if (!auth) {
        const err = { code: "auth_required", message: "Your login has expired. Please sign in again." };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      if (payload.playerId && payload.playerId !== auth.userId) {
        const err = { code: "seat_mismatch", message: "That seat belongs to another account" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const existingPlayer = room.players.find((p) => p.id === auth.userId);
      if (!existingPlayer) {
        const err = { code: "not_in_room", message: "Player not found in room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Update the player's socket ID (they've reconnected with a new socket)
      cancelDisconnectGrace(existingPlayer);
      existingPlayer.socketId = socket.id;
      
      // Join the socket room
      socket.join(roomId);
      
      // Get game state snapshot
      const snap = buildStatePayload(room);
      const roomData = buildRoomData(room);
      io.to(roomId).emit("roomUpdate", roomData);

      cb ? cb(null, snap, roomData) : socket.emit("state", snap);
      // Career players arrive after the first turnTimer broadcast.
      replayTableStatus(roomId);
    } catch (e: any) {
      const err = { code: "bad_request", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // Start room (host only)
  socket.on("startRoom", (payload, cb?: (err: any|null, snapshot?: any) => void) => {
    try {
      const data = StartRoomPayload.parse(payload);
      const resolvedId = resolveRoomIdentifier(data.roomId);
      if (!resolvedId) {
        const err = { code: "room_not_found", message: "Room not found" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const room = getRoom(resolvedId);
      if (!room) {
        const err = { code: "room_not_found", message: "Room not found" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      if (refusedInCareer(room, cb)) return;
      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        const err = { code: "not_in_room", message: "Not a player in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      if (room.hostId !== sessionPlayer.id) {
        const err = { code: "not_host", message: "not_host" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      startRoom(resolvedId, sessionPlayer.id);
      
      // Start the first turn with eligibility
      startEligibleTurn(resolvedId);
      
      emitSystemMessage(resolvedId, "Game started!");
      
      const updated = getRoom(resolvedId);
      const ackState = updated ? buildStatePayload(updated) : undefined;
      cb ? cb(null, ackState) : (ackState ? socket.emit("state", ackState) : undefined);
    } catch (e: any) {
      const code = e?.message === "not_host" ? "not_host" : e?.message === "not_enough_players" ? "not_enough_players" : e?.message === "not_all_ready" ? "not_all_ready" : e?.message === "game_in_progress" ? "game_in_progress" : "bad_request";
      const err = { code, message: e?.message || String(e) };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // Leave room
  socket.on("leaveRoom", ({ roomId }, cb?: (err: any|null) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(roomId);
      if (!resolvedId) {
        cb ? cb(null) : undefined;
        return;
      }
      const room = getRoom(resolvedId);
      if (!room) {
        cb ? cb(null) : undefined;
        return;
      }
      const leavingPlayer = room.players.find((p: any) => p.socketId === socket.id);
      if (!leavingPlayer) {
        cb ? cb(null) : undefined;
        return;
      }
      // Enforce leave rules: during Round with money in pot, players with bankroll > 0 cannot leave.
      // Players with zero bankroll may leave only if it's NOT their turn.
      const canLeaveNow = (() => {
        const st = room.state;
        if (!st) return true; // lobby or not started
        // If RoundEnd, free to leave
        if (st.phase === "RoundEnd") return true;
        if (st.phase !== "Round") return true;
        const pot = st.round?.pot ?? 0;
        if (pot <= 0) return true;
        // Pot > 0, only allow leave if player's bankroll == 0 and not current turn
        const gsPlayer = st.players.find((p: any) => p.id === leavingPlayer.id);
        const isCurrent = st.players[st.currentIndex]?.id === leavingPlayer.id;
        if ((gsPlayer?.bankroll ?? 0) <= 0 && !isCurrent) return true;
        return false;
      })();
      if (!canLeaveNow) {
        const err = { code: "cannot_leave", message: "You can leave when the pot is empty. Finish this round first." };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      cancelDisconnectGrace(leavingPlayer);
      const leaveName = leavingPlayer.name;
      leaveRoom(resolvedId, leavingPlayer.id);
      socket.leave(resolvedId);
      emitSystemMessage(resolvedId, `${leaveName} left the room`);
      finalizePlayerRemoval(resolvedId, leavingPlayer.id);
      cb ? cb(null) : undefined;
    } catch (e: any) {
      console.error("leaveRoom error", e);
      cb ? cb({ code: "error", message: e.message }) : socket.emit("error", { code: "error", message: e.message });
    }
  });

  // Handle disconnect
  socket.on("disconnect", () => {
    clearRateLimitsForSocket(socket.id);
    // Every room, not only those listed in the lobby: password rooms and Career games are unlisted.
    for (const rid of getRoomStore().keys()) {
      const room = getRoom(rid);
      if (!room) continue;
      
      // Check if this is a spectator disconnecting
      const spectatorIndex = room.spectators?.findIndex((s: any) => s.socketId === socket.id) ?? -1;
      if (spectatorIndex >= 0) {
        const spectator = room.spectators![spectatorIndex];
        const spectatorId = spectator.id;
        beginSpectatorDisconnectGrace(room, spectatorId, RECONNECT_GRACE_MS, () => {
          removeSpectator(room, spectatorId);
          emitRoomUpdate(rid);
        });
        emitRoomUpdate(rid);
        startGraceTickBroadcast(room, () => emitRoomUpdate(rid));
        continue;
      }
      
      const player = room.players.find((p: any) => p.socketId === socket.id);
      if (player) {
        const playerId = player.id;
        beginDisconnectGrace(room, playerId, RECONNECT_GRACE_MS, () => {
          runSafely("disconnect_grace", () => {
            leaveRoom(rid, playerId);
            finalizePlayerRemoval(rid, playerId);
          });
        });
        emitRoomUpdate(rid);
        startGraceTickBroadcast(room, () => emitRoomUpdate(rid));
      }
    }
  });

  // Lobby listing
  socket.on("listRooms", async (_payload: unknown, cb?: (err: any|null, rooms?: any[]) => void) => {
    try {
      const list = await roomsInfoAsync();
      cb ? cb(null, list) : socket.emit("rooms", list);
    } catch (e: any) {
      const err = { code: "bad_request", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });
}
