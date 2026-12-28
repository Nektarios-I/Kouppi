import { z } from "zod";
import { PresenceStatus } from "@kouppi/protocol";

/** Shape of every message a client may send. Checked before the handler runs. */

const id = z.string().min(1).max(128);
/** A missing or malformed token becomes "", which every handler rejects as not signed in. */
const token = z.string().max(4096).catch("");
const optionalText = (max: number) =>
  z.string().max(max).nullish().transform((v) => v ?? undefined);

const anything = z.object({}).passthrough();
const room = z.object({ roomId: id });
const roomTarget = room.extend({ targetId: id });

export const SOCKET_PAYLOADS: Record<string, z.ZodTypeAny> = {
  // These four parse the full protocol schema themselves.
  createRoom: anything,
  joinRoom: anything,
  joinAsSpectator: anything,
  startRoom: anything,

  setReady: room.extend({ ready: z.boolean() }),
  kickPlayer: roomTarget,
  banPlayer: roomTarget,
  transferHost: roomTarget,
  closeRoomAsHost: room,
  setRoomChatMuted: room.extend({ muted: z.boolean() }),
  mutePlayerChat: roomTarget.extend({ muted: z.boolean() }),
  reportPlayer: roomTarget.extend({ reason: z.string().max(64), details: optionalText(2000) }),
  subscribeCareerRoom: room.extend({ playerId: optionalText(128), authToken: token }),
  intent: room.extend({ intent: anything }),
  playAgain: room,
  newRound: room,
  roundDecision: room.extend({ decision: z.enum(["stay", "leave"]) }),
  leaveRoom: room,
  leaveSpectator: room,
  chatMessage: room.extend({ message: z.string().max(4000) }),
  getChatHistory: room,
  sendEmote: room.extend({ emote: z.string().max(256) }),
  setAvatar: room.extend({ avatar: z.unknown() }),
  syncCosmetics: z.object({ roomId: optionalText(128) }),
  listRooms: anything,

  "career:auth": z.object({ token }),
  "career:getTiers": z.object({ token }),
  "career:play": z.object({ token }),
  "career:lobbyInfo": z.object({ token }),
  "career:joinAnte": z.object({ token, anteId: id }),
  "career:leaveQueue": z.object({ token }),
  "career:getQueueStatus": z.object({ token }),
  "career:listWaitingRooms": z.object({ token, anteId: optionalText(128) }),
  "career:createWaitingRoom": z.object({ token, anteId: id, seats: z.number().int().min(2).max(6).optional() }),
  "career:joinWaitingRoom": z.object({ token, roomId: id }),
  "career:setReady": z.object({ token, ready: z.boolean() }),
  "career:leaveRoom": anything,
  "career:getRoomInfo": anything,

  "tournament:here": z.object({ token }),
  "tournament:away": anything,
  "tournament:create": z.object({ token, size: z.union([z.literal(4), z.literal(8)]), entry: z.union([z.literal(100), z.literal(200), z.literal(500)]) }),
  "tournament:join": z.object({ token, id }),
  "tournament:leave": z.object({ token }),

  "friends:auth": z.object({ token }),
  "friends:heartbeat": anything,
  "friends:invite": z.object({ friendId: id, roomCode: z.string().max(64), roomId: id }),
  "friends:setStatus": z.object({
    status: PresenceStatus,
    roomCode: optionalText(64),
    roomId: optionalText(128),
  }),
  "friends:notifyRequest": z.object({ requestId: id }),
  "friends:notifyAccepted": z.object({ requestId: id }),
  "friends:notifyRemoved": z.object({ friendId: id }),
};
