import {
  banPlayerFromRoom,
  findPlayerBySocket,
  getRoom,
  kickPlayer,
  resolveRoomIdentifier,
  setPlayerChatMuted,
  setRoomChatMuted,
  transferHost,
} from "../rooms.js";
import { logServerEvent } from "../security/log.js";
import type { Connection } from "./connection.js";

export function registerHostHandlers(connection: Connection): void {
  const {
    io,
    socket,
    closeRoomWithCareerTracking,
    refusedInCareer,
    emitRoomUpdate,
    emitSystemMessage,
    buildRoomData,
    finalizePlayerRemoval,
  } = connection;

  socket.on("kickPlayer", (payload: { roomId: string; targetId: string }, cb?: (err: any|null) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(payload.roomId);
      if (!resolvedId) {
        cb?.({ code: "room_not_found", message: "Room not found" });
        return;
      }
      const room = getRoom(resolvedId)!;
      if (refusedInCareer(room, cb)) return;
      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        cb?.({ code: "not_in_room", message: "Not in room" });
        return;
      }
      const target = room.players.find((p) => p.id === payload.targetId);
      const targetName = target?.name || "Player";
      const targetSocketId = target?.socketId;
      kickPlayer(resolvedId, sessionPlayer.id, payload.targetId);
      if (targetSocketId) {
        const kickedSocket = io.sockets.sockets.get(targetSocketId);
        kickedSocket?.emit("playerKicked", { playerId: payload.targetId, reason: "kicked_by_host" });
        kickedSocket?.leave(resolvedId);
      }
      emitSystemMessage(resolvedId, `${targetName} was removed by the host`);
      const closed = finalizePlayerRemoval(resolvedId);
      if (!closed) {
        emitRoomUpdate(resolvedId);
      }
      cb?.(null);
    } catch (e: any) {
      const code =
        e?.message === "not_host" ? "not_host"
        : e?.message === "game_in_progress" ? "game_in_progress"
        : e?.message === "cannot_kick_self" ? "cannot_kick_self"
        : e?.message === "cannot_kick_current_player" ? "cannot_kick_current_player"
        : "bad_request";
      cb?.({ code, message: e?.message || String(e) });
    }
  });

  socket.on("transferHost", (payload: { roomId: string; targetId: string }, cb?: (err: any|null, roomData?: any) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(payload.roomId);
      if (!resolvedId) {
        cb?.({ code: "room_not_found", message: "Room not found" });
        return;
      }
      const room = getRoom(resolvedId)!;
      if (refusedInCareer(room, cb)) return;
      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        cb?.({ code: "not_in_room", message: "Not in room" });
        return;
      }
      const newHost = room.players.find((p) => p.id === payload.targetId);
      transferHost(resolvedId, sessionPlayer.id, payload.targetId);
      emitSystemMessage(resolvedId, `${newHost?.name || "Player"} is now the host`);
      const roomData = buildRoomData(getRoom(resolvedId)!);
      io.to(resolvedId).emit("roomUpdate", roomData);
      cb?.(null, roomData);
    } catch (e: any) {
      const code =
        e?.message === "not_host" ? "not_host"
        : e?.message === "already_host" ? "already_host"
        : e?.message === "player_not_found" ? "player_not_found"
        : "bad_request";
      cb?.({ code, message: e?.message || String(e) });
    }
  });

  socket.on("closeRoomAsHost", (payload: { roomId: string }, cb?: (err: any|null) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(payload.roomId);
      if (!resolvedId) {
        cb?.({ code: "room_not_found", message: "Room not found" });
        return;
      }
      const room = getRoom(resolvedId)!;
      if (refusedInCareer(room, cb)) return;
      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        cb?.({ code: "not_in_room", message: "Not in room" });
        return;
      }
      if (room.hostId !== sessionPlayer.id) {
        cb?.({ code: "not_host", message: "not_host" });
        return;
      }
      emitSystemMessage(resolvedId, "The host closed the room");
      io.to(resolvedId).emit("roomClosed", { reason: "host_closed" });
      closeRoomWithCareerTracking(resolvedId);
      cb?.(null);
    } catch (e: any) {
      cb?.({ code: "bad_request", message: e?.message || String(e) });
    }
  });

  socket.on("banPlayer", (payload: { roomId: string; targetId: string }, cb?: (err: any|null) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(payload.roomId);
      if (!resolvedId) {
        cb?.({ code: "room_not_found", message: "Room not found" });
        return;
      }
      const room = getRoom(resolvedId)!;
      if (refusedInCareer(room, cb)) return;
      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        cb?.({ code: "not_in_room", message: "Not in room" });
        return;
      }
      const target = room.players.find((p) => p.id === payload.targetId);
      const targetName = target?.name || "Player";
      const targetSocketId = target?.socketId;
      banPlayerFromRoom(resolvedId, sessionPlayer.id, payload.targetId);
      logServerEvent("player_banned", {
        roomId: resolvedId,
        hostId: sessionPlayer.id,
        targetId: payload.targetId,
      });
      if (targetSocketId) {
        const bannedSocket = io.sockets.sockets.get(targetSocketId);
        bannedSocket?.emit("playerKicked", { playerId: payload.targetId, reason: "banned_by_host" });
        bannedSocket?.leave(resolvedId);
      }
      emitSystemMessage(resolvedId, `${targetName} was banned by the host`);
      const closed = finalizePlayerRemoval(resolvedId);
      if (!closed) emitRoomUpdate(resolvedId);
      cb?.(null);
    } catch (e: any) {
      const code =
        e?.message === "not_host" ? "not_host"
        : e?.message === "cannot_kick_self" ? "cannot_kick_self"
        : e?.message === "player_not_found" ? "player_not_found"
        : "ban_failed";
      cb?.({ code, message: e?.message || String(e) });
    }
  });

  socket.on("setRoomChatMuted", (payload: { roomId: string; muted: boolean }, cb?: (err: any|null, roomData?: any) => void) => {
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
      setRoomChatMuted(resolvedId, sessionPlayer.id, !!payload.muted);
      emitSystemMessage(resolvedId, payload.muted ? "The host muted chat for everyone" : "The host unmuted chat");
      const roomData = buildRoomData(getRoom(resolvedId)!);
      io.to(resolvedId).emit("roomUpdate", roomData);
      cb?.(null, roomData);
    } catch (e: any) {
      cb?.({ code: e?.message === "not_host" ? "not_host" : "bad_request", message: e?.message || String(e) });
    }
  });

  socket.on("mutePlayerChat", (payload: { roomId: string; targetId: string; muted: boolean }, cb?: (err: any|null, roomData?: any) => void) => {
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
      const target = room.players.find((p) => p.id === payload.targetId);
      setPlayerChatMuted(resolvedId, sessionPlayer.id, payload.targetId, !!payload.muted);
      if (target) {
        emitSystemMessage(
          resolvedId,
          payload.muted ? `${target.name}'s chat was muted by the host` : `${target.name}'s chat was unmuted`
        );
      }
      const roomData = buildRoomData(getRoom(resolvedId)!);
      io.to(resolvedId).emit("roomUpdate", roomData);
      cb?.(null, roomData);
    } catch (e: any) {
      cb?.({ code: e?.message === "not_host" ? "not_host" : "bad_request", message: e?.message || String(e) });
    }
  });
}
