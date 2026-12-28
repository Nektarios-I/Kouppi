import { checkEventRateLimit, recordEvent } from "../security/rateLimit.js";
import { buildSessionSummary, getCurrentPlayerId, getRoom, getTurnTimerInfo, isCareerRoom } from "../rooms.js";
import { roomRequiresPassword, verifyRoomPassword } from "../security/password.js";
import type { Server, Socket } from "socket.io";
import type { TableConfig } from "@kouppi/game-core";
import type { TableFlow } from "./tableFlow.js";

/** Everything the handlers of one player's connection share. */
export function createConnection(
  io: Server,
  socket: Socket,
  flow: TableFlow,
  options: { skipCareerDatabase: boolean; defaultConfig: TableConfig }
) {
  const { buildDecisionPrompt } = flow;

  function checkRateLimit(
    event: string,
    maxPerMinute: number,
    minIntervalMs = 0,
    cb?: (err: any | null) => void
  ): boolean {
    const rate = checkEventRateLimit(socket.id, event, maxPerMinute, minIntervalMs);
    if (!rate.allowed) {
      const err = {
        code: "rate_limited",
        message: `Too many ${event} requests — wait ${Math.ceil((rate.retryAfterMs || 1000) / 1000)}s`,
      };
      cb ? cb(err) : socket.emit("error", err);
      return false;
    }
    return true;
  }

  function markRateLimit(event: string): void {
    recordEvent(socket.id, event);
  }

  function verifyPrivateRoomAccess(
    room: NonNullable<ReturnType<typeof getRoom>>,
    password: string | undefined,
    cb?: (err: any | null) => void
  ): boolean {
    if (!roomRequiresPassword(room)) return true;
    if (!password || !room.passwordHash || !verifyRoomPassword(password, room.passwordHash)) {
      const err = { code: "wrong_password", message: "Incorrect password" };
      cb ? cb(err) : socket.emit("error", err);
      return false;
    }
    return true;
  }

  /** Career opponents are equals, so host actions do not exist there. */
  function refusedInCareer(room: NonNullable<ReturnType<typeof getRoom>>, cb?: (err: any) => void): boolean {
    if (!isCareerRoom(room)) return false;
    const err = { code: "not_allowed_in_career", message: "Not available in Career matches" };
    cb ? cb(err) : socket.emit("error", err);
    return true;
  }

  /** Send this socket the clock or Stay/Leave prompt it missed while it was away. */
  function replayTableStatus(roomId: string) {
    const room = getRoom(roomId);
    if (!room?.state) return;
    if (room.decision?.active) {
      socket.emit("sessionSummary", buildSessionSummary(room));
      socket.emit("roundDecisionStart", buildDecisionPrompt(room.decision, room.players));
      return;
    }
    const timerInfo = getTurnTimerInfo(roomId);
    if (timerInfo && !room.state.awaitNext) {
      socket.emit("turnTimer", { ...timerInfo, currentPlayerId: getCurrentPlayerId(roomId) });
    }
  }

  return {
    ...flow,
    ...options,
    io,
    socket,
    checkRateLimit,
    markRateLimit,
    verifyPrivateRoomAccess,
    refusedInCareer,
    replayTableStatus,
  };
}

export type Connection = ReturnType<typeof createConnection>;
