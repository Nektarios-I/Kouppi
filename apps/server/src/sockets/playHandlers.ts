import {
  applySystemIntent,
  buildStatePayload,
  clearTurnTimer,
  findPlayerBySocket,
  getRoom,
  handleClientIntent,
  leaveRoom,
  resetAfkCount,
  resetRoomForPlayAgain,
  resolveRoomIdentifier,
  trackSessionPot,
} from "../rooms.js";
import { ClientIntent } from "@kouppi/protocol";
import type { Connection } from "./connection.js";

export function registerPlayHandlers(connection: Connection): void {
  const {
    io,
    socket,
    checkRateLimit,
    markRateLimit,
    refusedInCareer,
    emitState,
    emitSystemMessage,
    buildRoomData,
    finalizePlayerRemoval,
    clearFlowTimer,
    scheduleFlowStep,
    scheduleRoundEndDecision,
    clearTimerInterval,
    startEligibleTurn,
    resolveDecisionPhase,
  } = connection;

  socket.on("intent", ({ roomId, intent }, cb?: (err: any|null, snapshot?: any) => void) => {
    try {
      if (!checkRateLimit("intent", 120, 100, cb)) return;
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

      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) {
        const err = { code: "not_in_room", message: "Not a player in this room" };
        cb ? cb(err) : socket.emit("error", err);
        return;
      }

      const i = ClientIntent.parse(intent) as any;
      const playerId = sessionPlayer.id;

      // Throws when the move is not allowed, leaving every timer as it was.
      handleClientIntent(resolvedId, playerId, i);
      resetAfkCount(resolvedId, playerId);
      clearTurnTimer(resolvedId);
      clearTimerInterval(resolvedId);
      clearFlowTimer(resolvedId);

      const afterIntent = getRoom(resolvedId);
      if (afterIntent) trackSessionPot(afterIntent);
      emitState(resolvedId);
      const updated = getRoom(resolvedId);
      const ackState = updated ? buildStatePayload(updated) : undefined;
      markRateLimit("intent");
      cb ? cb(null, ackState) : (ackState ? socket.emit("state", ackState) : undefined);
      
      const r = getRoom(resolvedId);
      
      // Handle game flow
      if (!r || !r.state) return;
      
      // If round ended — hold result reveal, then Stay/Leave
      if (r.state.phase === "RoundEnd") {
        scheduleRoundEndDecision(resolvedId);
        return;
      }
      
      // If awaiting next turn (after pass/bet), continue to next player after a short delay
      if (r.state.awaitNext) {
        scheduleFlowStep(resolvedId, 1500, () => {
          try {
            const room2 = getRoom(resolvedId);
            if (!room2 || !room2.state) return;

            room2.state = applySystemIntent(resolvedId, { type: "nextPlayer" }).state;
            startEligibleTurn(resolvedId);
          } catch (e) {
            console.error("Error in intent flow:", e);
          }
        });
        return;
      }
      
      // Robust guard: if we're in Round with no turn and not awaiting a result, start a turn.
      // This prevents a stuck state where no cards/actions are available.
      if (r.state.phase === "Round" && !r.state.turn && !r.state.awaitNext) {
        try {
          startEligibleTurn(resolvedId);
        } catch (e) {
          console.error("Error auto-starting turn:", e);
        }
      }
    } catch (e: any) {
      const code =
        e?.code === "illegal_action" || e?.name === "IllegalActionError"
          ? "illegal_action"
          : "intent_error";
      const err = { code, message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  
  // Play again — return same players to waiting room (host only)
  socket.on("playAgain", ({ roomId }, cb?: (err: any|null, roomData?: any) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(roomId);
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
      resetRoomForPlayAgain(resolvedId, sessionPlayer.id);
      emitSystemMessage(resolvedId, "Host reset the table — ready up for another round!");
      const roomData = buildRoomData(getRoom(resolvedId)!);
      io.to(resolvedId).emit("roomUpdate", roomData);
      io.to(resolvedId).emit("tableReset");
      io.to(resolvedId).emit("sessionSummary", null);
      cb?.(null, roomData);
    } catch (e: any) {
      const code =
        e?.message === "not_host"
          ? "not_host"
          : e?.message === "game_in_progress"
            ? "game_in_progress"
            : e?.message === "decision_in_progress"
              ? "decision_in_progress"
              : "bad_request";
      cb?.({ code, message: e?.message || String(e) });
    }
  });

  // Request new round (host only, after round end)
  socket.on("newRound", ({ roomId }, cb?: (err: any|null, snapshot?: any) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(roomId);
      if (!resolvedId) throw new Error("room_not_found");
      const room = getRoom(resolvedId);
      if (!room) throw new Error("room_not_found");
      if (refusedInCareer(room, cb)) return;

      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) throw new Error("not_in_room");
      if (room.hostId !== sessionPlayer.id) throw new Error("not_host");
      if (!room.state || room.state.phase !== "RoundEnd") throw new Error("game_not_ended");
      if (room.decision?.active) throw new Error("decision_in_progress");
      if (room.state.players.length < 2) throw new Error("not_enough_players");
      
      // Start new round
      room.state = applySystemIntent(resolvedId, { type: "nextRound" }).state;
      room.state = applySystemIntent(resolvedId, { type: "ante" }).state;
      startEligibleTurn(resolvedId);
      
      // Reset all AFK counts
      room.players.forEach(p => p.afkCount = 0);
      
      // State broadcast and timer are handled by startEligibleTurn
      cb ? cb(null, buildStatePayload(room)) : undefined;
    } catch (e: any) {
      const err = { code: "error", message: e.message };
      cb ? cb(err) : socket.emit("error", err);
    }
  });

  // Record player decision and resolve early if all decided
  socket.on("roundDecision", ({ roomId, decision }: { roomId: string; decision: "stay"|"leave" }, cb?: (err: any|null) => void) => {
    try {
      const resolvedId = resolveRoomIdentifier(roomId);
      if (!resolvedId) return cb ? cb({ code: "room_not_found", message: "Room not found" }) : undefined;
      const room = getRoom(resolvedId);
      if (!room || !room.decision?.active) return cb ? cb({ code: "no_decision_phase", message: "No active decision phase" }) : undefined;

      const sessionPlayer = findPlayerBySocket(room, socket.id);
      if (!sessionPlayer) return cb ? cb({ code: "not_in_room", message: "Not a player in this room" }) : undefined;

      const playerId = sessionPlayer.id;
      if (!(playerId in room.decision.choices)) return cb ? cb({ code: "not_in_room", message: "Player not in room" }) : undefined;
      // Ignore duplicate
      if (room.decision.choices[playerId] !== null) return cb ? cb(null) : undefined;

      room.decision.choices[playerId] = decision;

      // If player chose leave, remove immediately from room (and broadcast)
      if (decision === "leave") {
        leaveRoom(resolvedId, playerId);
        if (finalizePlayerRemoval(resolvedId, playerId)) {
          return cb ? cb(null) : undefined;
        }
      }

      // Broadcast update of choices
      io.to(resolvedId).emit("roundDecisionUpdate", {
        remaining: Math.max(0, Math.ceil(((room.decision.deadlineTs) - Date.now()) / 1000)),
        choices: room.decision.choices,
      });

      // Check if all decided (for remaining players)
      const undecided = room.players.some(p => room.decision!.choices[p.id] === null);
      if (!undecided || room.players.length < 2) {
        resolveDecisionPhase(resolvedId);
      }
      cb ? cb(null) : undefined;
    } catch (e: any) {
      cb ? cb({ code: "error", message: e.message }) : undefined;
    }
  });
}
