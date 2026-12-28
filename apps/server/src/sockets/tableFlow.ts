import {
  addSystemChatMessage,
  applySystemIntent,
  buildRoomUpdatePayload,
  buildSessionSummary,
  buildStatePayload,
  cancelDisconnectGrace,
  clearTurnTimer,
  closeRoom,
  demoteBankruptPlayers,
  getCurrentPlayerId,
  getPlayerJoinSessionToken,
  getRoom,
  getSpectatorJoinSessionToken,
  getTurnTimerInfo,
  incrementAfkCount,
  isCareerRoom,
  leaveRoom,
  promoteHost,
  recordCareerHandWon,
  shouldKickForAfk,
  startTurnTimer,
  syncGamePlayersToRoom,
} from "../rooms.js";
import { persistCasualFriendsSessionFromRoom } from "../casual/persistCasualSession.js";
import { computeCareerResults } from "../career/careerResults.js";
import { handleCareerGameEnd } from "../career/careerRoomManager.js";
import { finishTournamentGame, tournamentTimeIsUp } from "../career/tournaments.js";
import { getUserById } from "@kouppi/database";
import { runSafely } from "../security/socketGuard.js";
import { ROUND_RESULT_REVEAL_DELAY_MS } from "@kouppi/game-core";
import type { Server, Socket } from "socket.io";

const DECISION_TIMEOUT_SEC = 30;

/** What happens at a table: turns, clocks, the end of a round, and players leaving. One per server. */
export function createTableFlow(io: Server, skipCareerDatabase: boolean) {
  /** Close a room, first saving its Career result or friends session. */
  function closeRoomWithCareerTracking(roomId: string) {
    const room = getRoom(roomId);
    if (room && isCareerRoom(room)) {
      settleCareerMatch(roomId);
    } else if (room && !skipCareerDatabase) {
      try {
        persistCasualFriendsSessionFromRoom(room);
      } catch (error) {
        console.error("[Casual] Failed to persist friends session:", error);
      }
    }
    closeRoom(roomId);
  }

  /** Pay out a Career match. Called as soon as it has a result; later calls do nothing. */
  function settleCareerMatch(roomId: string) {
    const room = getRoom(roomId);
    if (!room?.state || !room.career || room.career.settled) return;
    room.career.settled = true;
    const results = computeCareerResults(room);
    if (room.metadata?.tournamentId) {
      const news = finishTournamentGame(roomId, results, io);
      if (news) emitSystemMessage(roomId, news);
      return;
    }
    handleCareerGameEnd(roomId, results, io);
    const winner = results.find((r) => r.chipsWon > 0);
    emitSystemMessage(
      roomId,
      winner
        ? `Match over: ${getUserById(winner.userId)?.username ?? "Winner"} wins ${winner.chipsWon} chips`
        : "Match over: a draw, no chips change hands"
    );
  }

  function emitRoomUpdate(roomId: string) {
    const room = getRoom(roomId);
    if (!room) return;
    io.to(roomId).emit("roomUpdate", buildRoomUpdatePayload(room));
  }

  function emitState(roomId: string, targetSocket?: Socket) {
    const room = getRoom(roomId);
    if (!room) return;
    const payload = buildStatePayload(room);
    if (!payload) return;
    if (targetSocket) targetSocket.emit("state", payload);
    else io.to(roomId).emit("state", payload);

    const reshuffles = payload.shoe.midRoundReshuffles;
    if (reshuffles > (room.announcedReshuffles ?? 0)) emitSystemMessage(roomId, "Deck reshuffled");
    room.announcedReshuffles = reshuffles;
  }

  function buildDecisionPrompt(
    decision: NonNullable<NonNullable<ReturnType<typeof getRoom>>["decision"]>,
    players: { id: string; name: string }[]
  ) {
    return {
      deadlineTs: decision.deadlineTs,
      remaining: Math.max(0, Math.ceil((decision.deadlineTs - Date.now()) / 1000)),
      players: players.map((p) => ({ id: p.id, name: p.name })),
      choices: decision.choices,
    };
  }

  function emitSystemMessage(roomId: string, message: string) {
    const msg = addSystemChatMessage(roomId, message);
    if (msg) io.to(roomId).emit("chatMessage", msg);
  }

  function buildRoomData(room: NonNullable<ReturnType<typeof getRoom>>) {
    return buildRoomUpdatePayload(room);
  }

  function buildJoinAck(
    room: NonNullable<ReturnType<typeof getRoom>>,
    memberId: string,
    role: "player" | "spectator" = "player"
  ) {
    const base = buildRoomData(room);
    const joinSessionToken =
      role === "spectator"
        ? getSpectatorJoinSessionToken(room.id, memberId)
        : getPlayerJoinSessionToken(room.id, memberId);
    return joinSessionToken ? { ...base, joinSessionToken } : base;
  }

  /** Remove player, promote host if needed, sync state, or close empty room. */
  function finalizePlayerRemoval(roomId: string, removedPlayerId?: string): boolean {
    const room = getRoom(roomId);
    if (!room) return true;

    if (removedPlayerId) {
      const removed = room.players.find((p) => p.id === removedPlayerId);
      cancelDisconnectGrace(removed);
    }

    if (room.players.length === 0) {
      io.to(roomId).emit("roomClosed", { reason: "empty" });
      closeRoomWithCareerTracking(roomId);
      return true;
    }

    promoteHost(room);

    try {
      syncGamePlayersToRoom(roomId);
    } catch (err) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          event: "sync_game_players_failed",
          roomId,
          errorMessage: err instanceof Error ? err.message : "unknown",
        })
      );
    }

    // The clock belonged to a turn that no longer exists.
    if (room.state && !room.state.turn) {
      clearTurnTimer(roomId);
      clearTimerInterval(roomId);
    }

    if (room.state && room.state.phase === "Round" && room.state.players.length <= 1) {
      try {
        if (room.state.players.length === 1) {
          const winner = room.state.players[0];
          winner.bankroll += room.state.round.pot;
          recordCareerHandWon(room, winner.id);
          room.state.history.push(`${winner.name} wins the pot (${room.state.round.pot}) - all other players left`);
          room.state.round.pot = 0;
        }
        room.state.turn = null;
        room.state.phase = "RoundEnd" as any;
        room.state.completedRounds = (room.state.completedRounds ?? 0) + 1;
        room.state.history.push("Round ended - not enough players");
      } catch (err) {
        console.error(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: "force_round_end_failed",
            roomId,
            errorMessage: err instanceof Error ? err.message : "unknown",
          })
        );
      }
    }

    if (room.players.length < 2) settleCareerMatch(roomId);

    if (room.state?.phase === "RoundEnd" && !room.decision?.active) {
      scheduleRoundEndDecision(roomId);
    }

    try {
      if (room.state && room.state.phase === "Round" && !room.state.turn && !room.state.awaitNext && room.state.players.length > 1) {
        startEligibleTurn(roomId);
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          event: "start_eligible_turn_failed",
          roomId,
          errorMessage: err instanceof Error ? err.message : "unknown",
        })
      );
    }

    emitState(roomId);
    io.to(roomId).emit("roomUpdate", buildRoomData(room));
    return false;
  }

  
  // Helper function to start turn timer for a room
  function startTurnTimerForRoom(roomId: string) {
    const room = getRoom(roomId);
    if (!room || !room.state) return;

    clearTimerInterval(roomId);
    // Broadcast timer start
    const timerInfo = { 
      total: room.turnTimeout || 30, 
      remaining: room.turnTimeout || 30,
      currentPlayerId: getCurrentPlayerId(roomId),
    };
    io.to(roomId).emit("turnTimer", timerInfo);
    
    // Start the actual timer
    if (room.state.awaitNext || !room.state.turn?.upcards) {
      return;
    }
    startTurnTimer(roomId, () => {
      runSafely("turn_timeout", () => handleTurnTimeout(roomId));
    });
    
    // Send periodic timer updates
    const intervalId = setInterval(() => {
      const info = getTurnTimerInfo(roomId);
      if (!info || info.remaining <= 0) {
        clearInterval(intervalId);
        return;
      }
      io.to(roomId).emit("turnTimer", { 
        ...info, 
        currentPlayerId: getCurrentPlayerId(roomId) 
      });
    }, 1000);
    
    // Store interval ID so we can clear it later
    room.timerIntervalId = intervalId;
  }

  
  function clearFlowTimer(roomId: string) {
    const room = getRoom(roomId);
    if (room?.flowTimer) {
      clearTimeout(room.flowTimer);
      room.flowTimer = undefined;
    }
  }

  function scheduleFlowStep(roomId: string, delayMs: number, fn: () => void) {
    clearFlowTimer(roomId);
    const room = getRoom(roomId);
    if (!room) return;
    room.flowTimer = setTimeout(() => {
      room.flowTimer = undefined;
      runSafely("flow_step", fn);
    }, delayMs);
  }

  /**
   * After RoundEnd settlement is already in state: wait for result reveal,
   * then open Stay/Leave. Idempotent via revealPending + decision.active.
   */
  function scheduleRoundEndDecision(roomId: string) {
    const room = getRoom(roomId);
    if (!room || !room.state) return;
    if (room.state.phase !== "RoundEnd") return;
    if (room.decision?.active) return;
    if (room.revealPending) return;

    room.revealPending = true;
    emitState(roomId);
    scheduleFlowStep(roomId, ROUND_RESULT_REVEAL_DELAY_MS, () => {
      const r = getRoom(roomId);
      if (!r) return;
      r.revealPending = false;
      if (r.state?.phase === "RoundEnd" && !r.decision?.active) {
        handleRoundEnd(roomId);
      }
    });
  }

  // Helper function to clear timer interval
  function clearTimerInterval(roomId: string) {
    const room = getRoom(roomId);
    if (room?.timerIntervalId) {
      clearInterval(room.timerIntervalId);
      room.timerIntervalId = undefined;
    }
  }

  // Centralized start turn with eligibility + bankrupt auto-pass handling
  function startEligibleTurn(roomId: string) {
    const room = getRoom(roomId);
    if (!room || !room.state) return;

    // If no players or no one with bankroll > 0, close room
    const hasEligible = room.state.players.some((p: any) => (p.bankroll ?? 0) > 0);
    if (!hasEligible || room.state.players.length === 0) {
      io.to(roomId).emit("roomClosed", { reason: !hasEligible ? "no_eligible_players" : "empty" });
      closeRoomWithCareerTracking(roomId);
      return;
    }

    // Start a turn
    applySystemIntent(roomId, { type: "startTurn" });
    emitState(roomId);

    // If round ended during startTurn, enter decision phase after reveal delay
    if (room.state.phase === "RoundEnd") {
      scheduleRoundEndDecision(roomId);
      return;
    }

    // If awaitNext became true (e.g., due to bankrupt auto-pass), advance automatically without starting timer
    if (room.state.awaitNext) {
      scheduleFlowStep(roomId, 800, () => {
        try {
          const r2 = getRoom(roomId);
          if (!r2 || !r2.state) return;
          r2.state = applySystemIntent(roomId, { type: "nextPlayer" }).state;
          startEligibleTurn(roomId);
        } catch (e) {
          console.error("Error advancing after auto-pass:", e);
        }
      });
      return;
    }

    // Otherwise start timer for the active player
    startTurnTimerForRoom(roomId);
  }

  
  // Handle turn timeout (player AFK)
  function handleTurnTimeout(roomId: string) {
    const room = getRoom(roomId);
    if (!room || !room.state || room.state.phase !== "Round") return;
    
    const currentPlayerId = getCurrentPlayerId(roomId);
    if (!currentPlayerId) return;
    
    // Clear timer interval
    clearTimerInterval(roomId);
    
    // Increment AFK count
    const afkCount = incrementAfkCount(roomId, currentPlayerId);
    
    // Notify about timeout
    io.to(roomId).emit("playerTimeout", { 
      playerId: currentPlayerId, 
      afkCount,
      kicked: shouldKickForAfk(roomId, currentPlayerId)
    });
    
    // Check if should kick
    if (shouldKickForAfk(roomId, currentPlayerId)) {
      leaveRoom(roomId, currentPlayerId);
      io.to(roomId).emit("playerKicked", { playerId: currentPlayerId, reason: "afk" });
      // Also starts the next player's turn, so there is nothing left to pass here.
      finalizePlayerRemoval(roomId, currentPlayerId);
      return;
    }
    
    // Auto-pass for the timed-out player
    try {
      if (room.state.turn?.upcards) {
        applySystemIntent(roomId, { type: "pass" });
      }
      applySystemIntent(roomId, { type: "nextPlayer" });
      startEligibleTurn(roomId);
    } catch (e) {
      console.error("Error handling timeout:", e);
    }
  }

  
  // Handle round end -> bankrupt demotion, then Stay/Leave
  function handleRoundEnd(roomId: string) {
    const room = getRoom(roomId);
    if (!room || !room.state) return;
    if (room.decision?.active) return;

    clearTurnTimer(roomId);
    clearTimerInterval(roomId);
    room.revealPending = false;

    // Demote zero-bankroll players after settlement (Issue 2)
    const demoted = demoteBankruptPlayers(roomId);
    for (const d of demoted) {
      const notice =
        "You have been removed from active play because you have no chips remaining. You may continue watching the game.";
      if (d.socketId) {
        io.to(d.socketId).emit("playerBankruptRemoved", {
          playerId: d.id,
          message: notice,
          spectator: d.toSpectator,
        });
      }
      if (d.toSpectator) {
        emitSystemMessage(roomId, `${d.name} is out of chips and is now spectating`);
      } else {
        emitSystemMessage(roomId, `${d.name} is out of chips and left the table`);
      }
    }
    if (demoted.length > 0) {
      const refreshed = getRoom(roomId);
      if (refreshed) {
        io.to(roomId).emit("roomUpdate", buildRoomData(refreshed));
        emitState(roomId);
      }
    }

    const roomAfterDemote = getRoom(roomId);
    if (!roomAfterDemote || !roomAfterDemote.state) return;
    if (roomAfterDemote.players.length === 0) {
      io.to(roomId).emit("roomClosed", { reason: "no_eligible_players" });
      closeRoomWithCareerTracking(roomId);
      return;
    }
    if (!roomAfterDemote.sessionStats) roomAfterDemote.sessionStats = { handsPlayed: 0, biggestPot: 0 };
    roomAfterDemote.sessionStats.handsPlayed += 1;
    if (roomAfterDemote.players.length < 2) {
      settleCareerMatch(roomId);
      io.to(roomId).emit("roundDecisionEnd", { started: false, reason: "not_enough_players" });
      io.to(roomId).emit("sessionSummary", buildSessionSummary(roomAfterDemote));
      return;
    }
    if (tournamentTimeIsUp(roomId)) {
      settleCareerMatch(roomId);
      io.to(roomId).emit("roundDecisionEnd", { started: false, reason: "time_is_up" });
      io.to(roomId).emit("sessionSummary", buildSessionSummary(roomAfterDemote));
      return;
    }

    // Initialize decision phase for remaining active players
    const now = Date.now();
    const deadline = now + DECISION_TIMEOUT_SEC * 1000;
    const choices: Record<string, "stay" | "leave" | null> = {};
    for (const p of roomAfterDemote.players) choices[p.id] = null;
    // If an existing decision phase is running, clear timers
    if (roomAfterDemote.decision?.timer) clearTimeout(roomAfterDemote.decision.timer);
    if (roomAfterDemote.decision?.interval) clearInterval(roomAfterDemote.decision.interval);
    roomAfterDemote.decision = { active: true, deadlineTs: deadline, choices, timer: null, interval: null };

    const summary = buildSessionSummary(roomAfterDemote);
    io.to(roomId).emit("sessionSummary", summary);

    // Broadcast start of decision phase
    io.to(roomId).emit(
      "roundDecisionStart",
      buildDecisionPrompt(roomAfterDemote.decision, roomAfterDemote.players)
    );

    // Periodic updates
    roomAfterDemote.decision.interval = setInterval(() => {
      const r = getRoom(roomId);
      if (!r || !r.decision?.active) {
        if (roomAfterDemote.decision?.interval) clearInterval(roomAfterDemote.decision.interval);
        return;
      }
      const remaining = Math.max(0, Math.ceil((r.decision.deadlineTs - Date.now()) / 1000));
      io.to(roomId).emit("roundDecisionUpdate", {
        remaining,
        choices: r.decision.choices,
      });
      if (remaining <= 0) {
        clearInterval(r.decision.interval);
      }
    }, 1000);

    // Deadline resolution
    roomAfterDemote.decision.timer = setTimeout(() => {
      runSafely("decision_timeout", () => resolveDecisionPhase(roomId));
    }, DECISION_TIMEOUT_SEC * 1000);
  }

  function resolveDecisionPhase(roomId: string) {
    const room = getRoom(roomId);
    if (!room || !room.decision) return;

    // Determine who stays: players still in room (leave decisions already removed), and those whose choice === 'stay'
    const decision = room.decision;
    // Kick any remaining undecided players
    // (not the last one: there is nothing left to decide)
    const remainingIds = new Set(room.players.length < 2 ? [] : room.players.map(p => p.id));
    for (const pid of Array.from(remainingIds)) {
      const ch = decision.choices[pid];
      if (ch === null) {
        leaveRoom(roomId, pid);
        io.to(roomId).emit("playerKicked", { playerId: pid, reason: "no_decision" });
        if (finalizePlayerRemoval(roomId, pid)) {
          if (room.decision?.timer) clearTimeout(room.decision.timer);
          if (room.decision?.interval) clearInterval(room.decision.interval);
          room.decision.active = false;
          return;
        }
      }
    }

    const roomAfterKicks = getRoom(roomId);
    if (!roomAfterKicks || !roomAfterKicks.decision) return;

    // Clean timers and mark inactive
    if (roomAfterKicks.decision.timer) clearTimeout(roomAfterKicks.decision.timer);
    if (roomAfterKicks.decision.interval) clearInterval(roomAfterKicks.decision.interval);
    roomAfterKicks.decision.active = false;

    // If fewer than 2 players remain, do not start a new round
    if (roomAfterKicks.players.length < 2) {
      io.to(roomId).emit("roundDecisionEnd", { started: false, reason: "not_enough_players" });
      return;
    }

    // Sync game state players to room players
    try {
      syncGamePlayersToRoom(roomId);
    } catch (err) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          event: "sync_game_players_after_decision_failed",
          roomId,
          errorMessage: err instanceof Error ? err.message : "unknown",
        })
      );
    }

    // Start the next round automatically: nextRound -> ante -> startTurn (via eligibility)
    try {
      if (roomAfterKicks.state) {
        applySystemIntent(roomId, { type: "nextRound" });
        applySystemIntent(roomId, { type: "ante" });
        startEligibleTurn(roomId);
        emitState(roomId);
        io.to(roomId).emit("roundDecisionEnd", { started: true });
      }
    } catch (e) {
      console.error("Error starting next round after decision:", e);
    }
  }

  return {
    closeRoomWithCareerTracking,
    settleCareerMatch,
    emitRoomUpdate,
    emitState,
    buildDecisionPrompt,
    emitSystemMessage,
    buildRoomData,
    buildJoinAck,
    finalizePlayerRemoval,
    startTurnTimerForRoom,
    clearFlowTimer,
    scheduleFlowStep,
    scheduleRoundEndDecision,
    clearTimerInterval,
    startEligibleTurn,
    handleTurnTimeout,
    handleRoundEnd,
    resolveDecisionPhase,
  };
}

export type TableFlow = ReturnType<typeof createTableFlow>;
