import { buildRoomUpdatePayload, bumpRoomRevision, getRoom, resolveRoomIdentifier } from "../rooms.js";
import { isAvatarId, resolveAvatarId } from "@kouppi/protocol";
import { buildCareerRoomUpdatePayload, getRoomBySocket } from "../career/careerRoomManager.js";
import { getRoomStore } from "../stores/initRoomStore.js";
import type { Connection } from "./connection.js";
import { loadPublicCosmetics } from "./identity.js";

export function registerAppearanceHandlers(connection: Connection): void {
  const {
    io,
    socket,
    skipCareerDatabase,
  } = connection;

  // setAvatar: Update player's avatar in the room
  socket.on("setAvatar", ({ roomId, avatar }, cb?: (err: any|null) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(roomId);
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
      
      // Find the player
      const player = room.players.find((p: any) => p.socketId === socket.id);
      if (!player) {
        const err = { code: "not_in_room", message: "You are not in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Validate avatar (catalog id; normalize legacy payloads)
      const rawId =
        avatar && typeof avatar === "object"
          ? typeof (avatar as { id?: string }).id === "string"
            ? (avatar as { id: string }).id
            : typeof (avatar as { emoji?: string }).emoji === "string"
              ? (avatar as { emoji: string }).emoji
              : null
          : null;
      if (!rawId) {
        const err = { code: "invalid_avatar", message: "Invalid avatar configuration" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      const id = resolveAvatarId(rawId);
      if (!isAvatarId(id)) {
        const err = { code: "invalid_avatar", message: "Unknown avatar id" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      // Update player's avatar
      player.avatar = { id };
      
      bumpRoomRevision(room);
      io.to(resolvedId).emit("roomUpdate", buildRoomUpdatePayload(room));
      
      cb ? cb(null) : void 0;
    } catch (e: any) {
      console.error("setAvatar error", e);
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // syncCosmetics: reload equipped identity cosmetics from DB and broadcast
  socket.on("syncCosmetics", (payload?: { roomId?: string }, cb?: (err: any | null) => void) => {
    try {
      if (skipCareerDatabase) {
        cb ? cb(null) : void 0;
        return;
      }

      const roomId = payload?.roomId;
      let resolvedId = roomId ? resolveRoomIdentifier(roomId) : undefined;
      let room = resolvedId ? getRoom(resolvedId) : undefined;

      if (!room) {
        const careerRoom = getRoomBySocket(socket.id);
        if (careerRoom) {
          const careerPlayer = careerRoom.players.find((p) => p.socketId === socket.id);
          if (careerPlayer) {
            careerPlayer.cosmetics = loadPublicCosmetics(careerPlayer.userId, false);
            io.to(careerRoom.id).emit("career:roomUpdate", buildCareerRoomUpdatePayload(careerRoom));
          }
          // Also refresh in-game seat if career match already started
          if (careerRoom.gameRoomId) {
            const gameRoom = getRoom(careerRoom.gameRoomId);
            const gamePlayer = gameRoom?.players.find((p) => p.id === careerPlayer?.userId);
            if (gameRoom && gamePlayer) {
              gamePlayer.cosmetics = loadPublicCosmetics(gamePlayer.id, false);
              bumpRoomRevision(gameRoom);
              io.to(careerRoom.gameRoomId).emit("roomUpdate", buildRoomUpdatePayload(gameRoom));
            }
          }
          cb ? cb(null) : void 0;
          return;
        }
      }

      if (!room) {
        for (const rid of getRoomStore().keys()) {
          const candidate = getRoom(rid);
          if (candidate?.players.some((p) => p.socketId === socket.id)) {
            room = candidate;
            resolvedId = rid;
            break;
          }
        }
      }

      if (!room || !resolvedId) {
        // Soft-success when not seated — equip still works offline
        cb ? cb(null) : void 0;
        return;
      }

      const player = room.players.find((p) => p.socketId === socket.id);
      if (!player) {
        cb ? cb(null) : void 0;
        return;
      }

      player.cosmetics = loadPublicCosmetics(player.id, false);
      bumpRoomRevision(room);
      io.to(resolvedId).emit("roomUpdate", buildRoomUpdatePayload(room));
      cb ? cb(null) : void 0;
    } catch (e: any) {
      console.error("syncCosmetics error", e);
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });
}
