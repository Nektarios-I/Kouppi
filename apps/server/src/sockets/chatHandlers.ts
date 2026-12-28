import {
  addChatMessage,
  checkChatRateLimit,
  findPlayerBySocket,
  getChatMessages,
  getRoom,
  isChatSendBlocked,
  recordChatSend,
  resolveRoomIdentifier,
} from "../rooms.js";
import { logServerEvent } from "../security/log.js";
import { isDatabaseReady, saveReport } from "@kouppi/database";
import { withoutSecrets } from "../security/redact.js";
import { sanitizeChatText, sanitizeEmote } from "../security/sanitize.js";
import type { Connection } from "./connection.js";
import { isRegisteredId } from "./identity.js";

export function registerChatHandlers(connection: Connection): void {
  const {
    io,
    socket,
    checkRateLimit,
    markRateLimit,
    skipCareerDatabase,
  } = connection;

  socket.on(
    "reportPlayer",
    (payload: { roomId: string; targetId: string; reason: string; details?: string }, cb?: (err: any|null) => void) => {
      try {
        const resolvedId = resolveRoomIdentifier(payload.roomId);
        if (!resolvedId) {
          cb?.({ code: "room_not_found", message: "Room not found" });
          return;
        }
        const room = getRoom(resolvedId)!;
        const reporter = findPlayerBySocket(room, socket.id);
        if (!reporter) {
          cb?.({ code: "not_in_room", message: "Not in room" });
          return;
        }
        const target =
          room.players.find((p) => p.id === payload.targetId) ||
          room.spectators?.find((s) => s.id === payload.targetId);
        if (!checkRateLimit("reportPlayer", 5, 0, cb)) return;
        markRateLimit("reportPlayer");
        const validReasons = new Set(["harassment", "spam", "inappropriate", "cheating", "other"]);
        if (!validReasons.has(payload.reason)) {
          cb?.({ code: "bad_request", message: "Invalid report reason" });
          return;
        }
        logServerEvent("player_reported", {
          roomId: resolvedId,
          reporterId: reporter.id,
          reporterName: reporter.name,
          targetId: payload.targetId,
          targetName: target?.name || "unknown",
          reason: payload.reason,
          details: payload.details?.slice(0, 200) || null,
        });
        if (!skipCareerDatabase && isDatabaseReady()) {
          const account = (id: string) => (isRegisteredId(id) ? id : null);
          saveReport({
            kind: "player",
            reporterId: account(reporter.id),
            reporterName: reporter.name,
            targetId: account(payload.targetId),
            targetName: target?.name ?? "unknown",
            reason: payload.reason,
            details: payload.details && withoutSecrets(payload.details.slice(0, 1000)),
          });
        }
        cb?.(null);
      } catch (e: any) {
        cb?.({ code: "report_failed", message: e?.message || String(e) });
      }
    }
  );

  // Chat: Send message
  socket.on("chatMessage", ({ roomId, message }, cb?: (err: any|null, msg?: any) => void) => {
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
      
      // Find the player sending the message
      const player = room.players.find((p: any) => p.socketId === socket.id);
      if (!player) {
        const err = { code: "not_in_room", message: "You are not in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      if (isChatSendBlocked(room, player.id)) {
        const err = {
          code: room.chatMutedAll ? "chat_muted_all" : "chat_muted",
          message: room.chatMutedAll ? "Chat is muted for this room" : "Chat is muted for you",
        };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Validate message
      if (!message || typeof message !== "string" || message.trim().length === 0) {
        const err = { code: "invalid_message", message: "Message cannot be empty" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      const rate = checkChatRateLimit(player);
      if (!rate.allowed) {
        const err = {
          code: "rate_limited",
          message: `Slow down — wait ${Math.ceil((rate.retryAfterMs || 1000) / 1000)}s before sending another message`,
        };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      recordChatSend(player);

      const cleanMessage = sanitizeChatText(message);
      if (!cleanMessage) {
        const err = { code: "invalid_message", message: "Message cannot be empty" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Add message to room
      const chatMsg = addChatMessage(resolvedId, player.id, player.name, cleanMessage);
      if (!chatMsg) {
        const err = { code: "failed", message: "Failed to send message" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Broadcast to all players in the room
      io.to(resolvedId).emit("chatMessage", chatMsg);
      
      cb ? cb(null, chatMsg) : undefined;
    } catch (e: any) {
      console.error("chatMessage error", e);
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  
  // Chat: Get message history
  socket.on("getChatHistory", ({ roomId }, cb?: (err: any|null, messages?: any[]) => void) => {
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
      
      // Find the player requesting history
      const player = room.players.find((p: any) => p.socketId === socket.id);
      if (!player) {
        const err = { code: "not_in_room", message: "You are not in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      const messages = getChatMessages(resolvedId);
      cb ? cb(null, messages) : socket.emit("chatHistory", messages);
    } catch (e: any) {
      console.error("getChatHistory error", e);
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // Emote: Send an emote that broadcasts to all players in the room
  socket.on("sendEmote", ({ roomId, emote }, cb?: (err: any|null) => void) => {
    try {
      if (!checkRateLimit("sendEmote", 40, 500, cb)) return;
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
      
      // Find the player sending the emote
      const player = room.players.find((p: any) => p.socketId === socket.id);
      if (!player) {
        const err = { code: "not_in_room", message: "You are not in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      if (isChatSendBlocked(room, player.id)) {
        const err = {
          code: room.chatMutedAll ? "chat_muted_all" : "chat_muted",
          message: room.chatMutedAll ? "Chat is muted for this room" : "Chat is muted for you",
        };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      const cleanEmote = sanitizeEmote(emote);
      if (!cleanEmote) {
        const err = { code: "invalid_emote", message: "Invalid emote" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }
      
      // Create emote event
      const emoteEvent = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        playerId: player.id,
        playerName: player.name,
        emote: cleanEmote,
        timestamp: Date.now(),
      };
      
      // Broadcast to all players in the room (including sender for consistency)
      io.to(resolvedId).emit("emote", emoteEvent);
      markRateLimit("sendEmote");
      
      cb ? cb(null) : void 0;
    } catch (e: any) {
      console.error("sendEmote error", e);
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });
}
