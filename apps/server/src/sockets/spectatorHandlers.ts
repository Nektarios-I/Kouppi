import { JoinAsSpectatorPayload } from "@kouppi/protocol";
import {
  buildStatePayload,
  bumpRoomRevision,
  getRoom,
  getSpectatorJoinSessionToken,
  isPlayerBanned,
  joinSpectator,
  removeSpectator,
  resolveRoomIdentifier,
  resolveRoomIdentifierAsync,
} from "../rooms.js";
import { sanitizeDisplayName } from "../security/sanitize.js";
import type { Connection } from "./connection.js";
import { identityError, resolveJoinIdentity } from "./identity.js";

export function registerSpectatorHandlers(connection: Connection): void {
  const {
    io,
    socket,
    checkRateLimit,
    markRateLimit,
    verifyPrivateRoomAccess,
    emitRoomUpdate,
    replayTableStatus,
    buildRoomData,
    buildJoinAck,
    skipCareerDatabase,
  } = connection;

  // Spectator: Join as spectator
  socket.on("joinAsSpectator", async (payload, cb?: (err: any|null, snapshot?: any, roomData?: any) => void) => {
    try {
      if (!checkRateLimit("joinAsSpectator", 30, 300, cb)) return;
      const data = JoinAsSpectatorPayload.parse(payload);
      const resolvedId = await resolveRoomIdentifierAsync(data.roomId);
      const room = resolvedId ? getRoom(resolvedId) : undefined;
      const spectator = data.spectator;
      if (!room) {
        const err = { code: "room_not_found", message: "Room not found" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      const returning =
        !!data.joinSessionToken &&
        data.joinSessionToken === getSpectatorJoinSessionToken(room.id, spectator.id);
      if (!returning && !verifyPrivateRoomAccess(room, data.password, cb)) return;

      const spectatorName = sanitizeDisplayName(spectator.name);
      if (!spectatorName) {
        const err = { code: "inappropriate_name", message: "That name is not allowed" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      const spectatorResolved = resolveJoinIdentity(
        { id: spectator.id, name: spectatorName, avatar: spectator.avatar },
        data.authToken,
        skipCareerDatabase,
        returning ? room.spectators?.find((p) => p.id === spectator.id) : undefined
      );
      if ("error" in spectatorResolved) {
        const err = identityError(spectatorResolved.error);
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      const resolvedSpectator = spectatorResolved.identity;

      if (isPlayerBanned(room, spectator.id) || isPlayerBanned(room, resolvedSpectator.id)) {
        const err = { code: "player_banned", message: "You are banned from this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Check if spectators are allowed
      if (!room.config.spectatorsAllowed) {
        const err = { code: "spectators_not_allowed", message: "Spectators are not allowed in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Check if already a player
      if (room.players.some((p: any) => p.id === resolvedSpectator.id)) {
        const err = { code: "already_player", message: "You are already a player in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      try {
        joinSpectator(
          room,
          {
            id: resolvedSpectator.id,
            name: resolvedSpectator.name,
            socketId: socket.id,
            avatar: resolvedSpectator.avatar,
          },
          { joinSessionToken: data.joinSessionToken }
        );
      } catch (err: any) {
        const msg = err?.message || String(err);
        const code = msg === "slot_taken" ? "slot_taken" : msg === "invalid_session_token" ? "invalid_session_token" : "bad_request";
        const e2 = { code, message: msg };
        cb ? cb(e2) : socket.emit("error", e2);
        return;
      }
      bumpRoomRevision(room);
      
      socket.join(resolvedId!);
      const roomData = buildJoinAck(room, resolvedSpectator.id, "spectator");
      
      io.to(resolvedId!).emit("roomUpdate", buildRoomData(room));
      
      const ackState = buildStatePayload(room);
      markRateLimit("joinAsSpectator");
      cb ? cb(null, ackState, roomData) : (ackState ? socket.emit("state", ackState) : undefined);
      replayTableStatus(resolvedId!);
    } catch (e: any) {
      console.error("joinAsSpectator error", e);
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // Spectator: Leave spectator mode
  socket.on("leaveSpectator", ({ roomId }, cb?: (err: any|null) => void) => {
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
      
      const spectatorIndex = room.spectators?.findIndex((s: any) => s.socketId === socket.id) ?? -1;
      if (spectatorIndex >= 0) {
        const spectator = room.spectators![spectatorIndex];
        removeSpectator(room, spectator.id);
        socket.leave(resolvedId);
        emitRoomUpdate(resolvedId);
      }
      
      cb ? cb(null) : undefined;
    } catch (e: any) {
      console.error("leaveSpectator error", e);
      cb ? cb({ code: "error", message: e.message }) : socket.emit("error", { code: "error", message: e.message });
    }
  });
}
