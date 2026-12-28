import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import { CreateRoomPayload, JoinRoomPayload, ClientIntent, StartRoomPayload, JoinAsSpectatorPayload, resolveAvatarId, isAvatarId } from "@kouppi/protocol";
import { 
  createRoomWithCreator, joinRoom, joinSpectator, leaveRoom, closeRoom, handleClientIntent, applySystemIntent, isCareerRoom, recordCareerHandWon, getRoom, roomsInfo, startRoom,
  startTurnTimer, clearTurnTimer, getTurnTimerInfo, resetAfkCount, incrementAfkCount, shouldKickForAfk,
  startFirstTurn, getCurrentPlayerId, syncGamePlayersToRoom, findPlayerBySocket, promoteHost,
  beginDisconnectGrace, cancelDisconnectGrace, RECONNECT_GRACE_MS,
  beginSpectatorDisconnectGrace, cancelSpectatorDisconnectGrace, removeSpectator,
  addChatMessage, getChatMessages, clearChatMessages, cleanupEmptyRooms,
  resolveRoomIdentifier, resolveRoomIdentifierAsync, buildRoomUpdatePayload, buildStatePayload, bumpStateRevision, bumpRoomRevision, setPlayerReady, kickPlayer, transferHost,
  banPlayerFromRoom, setRoomChatMuted, setPlayerChatMuted, isChatSendBlocked, isPlayerBanned,
  startGraceTickBroadcast, stopGraceTickBroadcast, generateRoomCode,
  addSystemChatMessage, checkChatRateLimit, recordChatSend,
  trackSessionPot, buildSessionSummary, resetRoomForPlayAgain,
  getPlayerJoinSessionToken, getSpectatorJoinSessionToken, roomsInfoAsync,
  demoteBankruptPlayers,
} from "./rooms.js";
import { ownerRouter, reportRouter, withoutSecrets } from "./reportRoutes.js";
import type { TableConfig } from "@kouppi/game-core";
import {
  SHISTRI_DEFAULT_MIN_CHIP,
  SHISTRI_DEFAULT_PERCENT,
  ROUND_RESULT_REVEAL_DELAY_MS,
} from "@kouppi/game-core";
import { applyAction } from "@kouppi/game-core";

// Career Mode imports
import {
  closeDatabase, connectCloud, getDatabase, cleanupExpiredSessions, isDatabaseReady, isNameTaken, removeOldReports, saveReport,
  startCloudDatabase,
  type CloudDatabase, type CloudDatabaseOptions,
} from "@kouppi/database";
import { authRoutes } from "./auth/index.js";
import profileRoutes, { leaderboardRouter, matchesRouter } from "./career/profileRoutes.js";
import careerHttpRoutes from "./career/careerHttpRoutes.js";
import casualRoutes from "./casual/casualRoutes.js";
import friendsRoutes from "./friends/friendsRoutes.js";
import rewardsRoutes from "./rewards/routes.js";
import { persistCasualFriendsSessionFromRoom } from "./casual/persistCasualSession.js";
import { seatSearchers, registerCareerHandlers } from "./career/careerSocketHandlers.js";
import { registerFriendHandlers, updateAndBroadcastPresence } from "./friends/friendSocketHandlers.js";
import { computeCareerResults } from "./career/careerResults.js";
import { cancelCareerGame, handleCareerGameEnd, handleMatchFound, startCareerStaleRoomCleanup, stopCareerStaleRoomCleanup, getRoomBySocket, buildCareerRoomUpdatePayload } from "./career/careerRoomManager.js";
import { setCareerGameKickoff } from "./career/careerGameKickoff.js";
import {
  setOnMatchFound,
  clearOnMatchFound,
  runMatchmaking,
} from "./career/queue.js";
import { createCorsOriginOption } from "./config/corsOrigins.js";
import { verifyRoomPassword, roomRequiresPassword } from "./security/password.js";
import { sanitizeDisplayName, sanitizeChatText, sanitizeEmote } from "./security/sanitize.js";
import { checkEventRateLimit, recordEvent, clearRateLimitsForSocket } from "./security/rateLimit.js";
import { logServerEvent } from "./security/log.js";
import { guardSocket, runSafely } from "./security/socketGuard.js";
import { verifyActiveAuthToken } from "./auth/verifyActiveAuth.js";
import { getRoomStore } from "./stores/initRoomStore.js";
import { getUserById, getPublicPlayerCosmetics } from "@kouppi/database";
import type { AvatarConfig, PlayerCosmetics } from "./types.js";
import { AUTO_TABLE_DECK_POLICY } from "./config/deckRules.js";
const SERVER_ALLOWED_DECK_COUNTS = [1, 3, 5, 7, 9] as const;

const RESTARTING = {
  code: "server_restarting",
  message: "The server is restarting for an update. New games can start again in about a minute.",
};
const DATABASE_UNAVAILABLE = {
  code: "database_unavailable",
  message: "Accounts are not available right now. Please try again in a moment.",
};
const STARTS_A_GAME = new Set([
  "createRoom", "startRoom", "playAgain", "newRound",
  "career:play", "career:joinAnte", "career:createWaitingRoom", "career:joinWaitingRoom", "career:setReady",
]);
const NEEDS_ACCOUNT = /^(career:|friends:(?!heartbeat)|subscribeCareerRoom$)/;

function loadPublicCosmetics(userId: string, skipCareerDatabase: boolean): PlayerCosmetics | undefined {
  if (skipCareerDatabase) return undefined;
  try {
    return getPublicPlayerCosmetics(userId);
  } catch {
    return undefined;
  }
}

function identityError(code: string): { code: string; message: string } {
  return {
    code,
    message:
      code === "auth_required"
        ? "That player ID belongs to an account. Please sign in again."
        : code === "name_taken"
          ? "That name belongs to another player. Please choose another one."
          : code === "account_blocked"
            ? "This account has been blocked by the owner of the game."
            : "Invalid player",
  };
}

function isRegisteredId(id: string): boolean {
  try {
    return !!getUserById(id);
  } catch {
    // No database: accounts cannot be used at all, but casual play still works.
    return false;
  }
}

function isBlockedId(id: string): boolean {
  try {
    return !!getUserById(id)?.blockedAt;
  } catch {
    return false;
  }
}

function belongsToAnother(name: string, userId?: string): boolean {
  try {
    return isNameTaken(name, userId);
  } catch {
    return false;
  }
}

type JoinIdentity =
  | { identity: { id: string; name: string; avatar?: AvatarConfig; cosmetics?: PlayerCosmetics } }
  | { error: string };

/** Who sits down, and under which name. Nobody may use the name of someone else's account. */
function resolveJoinIdentity(
  wanted: { id: string; name: string; avatar?: AvatarConfig },
  authToken: string | undefined,
  skipCareerDatabase: boolean,
  /** The seat the client already has here, proved with its own secret. */
  seat?: { name: string }
): JoinIdentity {
  if (!skipCareerDatabase && isBlockedId(wanted.id)) return { error: "account_blocked" };
  const result = findIdentity(wanted, authToken, skipCareerDatabase, !!seat);
  if ("error" in result || skipCareerDatabase) return result;
  const { identity } = result;
  if (!belongsToAnother(identity.name, identity.id)) return result;
  return seat ? { identity: { ...identity, name: seat.name } } : { error: "name_taken" };
}

function findIdentity(
  identity: { id: string; name: string; avatar?: AvatarConfig },
  authToken: string | undefined,
  skipCareerDatabase: boolean,
  /** The client proved with the seat's own secret that this ID is already theirs here. */
  ownsSeat: boolean
): JoinIdentity {
  // Chat uses this ID for messages from the server itself.
  if (identity.id === "system") return { error: "bad_request" };
  const guest =
    !skipCareerDatabase && !ownsSeat && isRegisteredId(identity.id)
      ? { error: "auth_required" }
      : { identity: { id: identity.id, name: identity.name, avatar: identity.avatar } };
  if (!authToken) {
    return guest;
  }
  const payload = verifyActiveAuthToken(authToken);
  if (!payload) {
    // Stale browser JWT after a database reset: the account is gone, so its old ID
    // may play as a guest. If the account still exists, a new login is needed.
    logServerEvent("auth_token_stale_guest_fallback", {
      playerId: identity.id,
      skipCareerDatabase,
    });
    return guest;
  }
  if (!skipCareerDatabase) {
    const user = getUserById(payload.userId);
    if (!user) {
      logServerEvent("auth_token_user_missing_guest_fallback", {
        playerId: identity.id,
        userId: payload.userId,
      });
      return guest;
    }
    return {
      identity: {
        id: user.id,
        name: identity.name || user.username,
        avatar: identity.avatar ?? { id: user.avatarId },
        cosmetics: loadPublicCosmetics(user.id, skipCareerDatabase),
      },
    };
  }
  return {
    identity: {
      id: payload.userId,
      name: identity.name || payload.username,
      avatar: identity.avatar,
      cosmetics: loadPublicCosmetics(payload.userId, skipCareerDatabase),
    },
  };
}

export function createKouppiServer(opts?: {
  corsOrigin?: string | string[];
  config?: TableConfig;
  /** Skip career database init (used in tests). */
  skipCareerDatabase?: boolean;
  /** Force websocket-only transport (defaults to true when NODE_ENV=production). */
  websocketOnly?: boolean;
  /** Permanent storage; by default Turso when TURSO_DATABASE_URL is set, else a local file. */
  cloud?: CloudDatabaseOptions;
}) {
  const usesDatabase = !opts?.skipCareerDatabase;
  let cloud: CloudDatabase | null = null;
  let shuttingDown = false;
  let handedOver = false;
  /** Another server is taking over, or this one is stopping: start nothing new. */
  const isClosing = () => shuttingDown || (handedOver && !isDatabaseReady());
  /** True only when SQLite was actually initialized (not skipped for unit tests). */
  let careerDbInitialized = false;
  let sessionCleanup: ReturnType<typeof setInterval> | undefined;
  // Initialize database for Career Mode
  if (!opts?.skipCareerDatabase) {
    try {
      const cloudUrl = process.env.TURSO_DATABASE_URL?.trim();
      const cloudOptions =
        opts?.cloud ?? (cloudUrl ? { client: connectCloud(cloudUrl, process.env.TURSO_AUTH_TOKEN?.trim()) } : null);
      if (cloudOptions) {
        cloud = startCloudDatabase({
          ...cloudOptions,
          onLost: () => {
            handedOver = true;
            stopCareerMatches();
            io.emit("serverNotice", RESTARTING);
          },
        });
      } else {
        getDatabase();
        if (process.env.NODE_ENV === "production") {
          console.warn("[Database] TURSO_DATABASE_URL is not set: accounts are lost when this server restarts");
        }
      }
      careerDbInitialized = true;
      console.log("[Career Mode] Database initialized");

      // Cleanup expired sessions periodically (every hour)
      sessionCleanup = setInterval(() => {
        if (!isDatabaseReady()) return;
        const cleaned = cleanupExpiredSessions();
        if (cleaned > 0) {
          console.log(`[Career Mode] Cleaned ${cleaned} expired session(s)`);
        }
      }, 60 * 60 * 1000);
    } catch (error) {
      careerDbInitialized = false;
      console.error("[Career Mode] Failed to initialize database:", error);
      // Continue without Career Mode if DB fails
    }
  }

  const app = express();
  const corsOriginOption = createCorsOriginOption(opts?.corsOrigin ?? "*");
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(cors({ origin: corsOriginOption }));
  app.use(express.json({ limit: "16kb" }));

  // Root route so visiting http://localhost:4000 doesn't look broken.
  app.get("/", (_req, res) => {
    res
      .status(200)
      .type("text/plain")
      .send("KOUPPI multiplayer server is running. Try GET /health or connect via Socket.IO.");
  });

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      rooms: roomsInfo().length,
      ts: new Date().toISOString(),
    });
  });

  app.use("/api", (_req, res, next) => {
    if (!usesDatabase || isDatabaseReady()) return next();
    const { code, message } = isClosing() ? RESTARTING : DATABASE_UNAVAILABLE;
    res.setHeader("Retry-After", "5");
    res.status(503).json({ success: false, error: message, code });
  });

  // Career Mode API routes
  app.use("/api/auth", authRoutes);
  app.use("/api/profile", profileRoutes);
  app.use("/api/leaderboard", leaderboardRouter);
  app.use("/api/matches", matchesRouter);
  app.use("/api/casual", casualRoutes);
  app.use("/api/friends", friendsRoutes);
  app.use("/api/career", careerHttpRoutes);
  app.use("/api/rewards", rewardsRoutes);
  app.use("/api/reports", reportRouter);
  app.use("/api/owner", ownerRouter);

  // Oversized or broken request bodies get the same JSON error shape as everything else.
  app.use((error: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    const status = typeof error?.status === "number" && error.status < 500 ? error.status : 500;
    if (status === 500) logServerEvent("http_error", { errorMessage: String(error?.message ?? error) });
    const code = status === 413 ? "too_large" : status === 500 ? "server_error" : "bad_request";
    res.status(status).json({ success: false, error: status === 413 ? "Request too large" : "Invalid request", code });
  });

  const httpServer = createServer(app);
  const websocketOnly = opts?.websocketOnly ?? process.env.NODE_ENV === "production";
  const io = new Server(httpServer, {
    cors: { origin: corsOriginOption },
    transports: websocketOnly ? ["websocket"] : ["websocket", "polling"],
    maxHttpBufferSize: 32 * 1024, // the largest real message is a few KB
  });

  app.set("io", io); // for routes that end connections

  app.get("/health/ready", (_req, res) => {
    res.json({
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      rooms: roomsInfo().length,
      connections: io.engine.clientsCount,
      transport: websocketOnly ? "websocket" : "websocket,polling",
      redis: !!process.env.REDIS_URL,
      database: !usesDatabase || isDatabaseReady(),
      storage: cloud ? "cloud" : "local",
      ts: new Date().toISOString(),
    });
  });

  const defaultConfig: TableConfig =
    opts?.config ??
    ({
      ante: 10,
      startingBankroll: 100,
      minBetPolicy: { type: "fixed", value: 10 },
      shistri: { enabled: true, percent: SHISTRI_DEFAULT_PERCENT, minChip: SHISTRI_DEFAULT_MIN_CHIP },
      maxPlayers: 8,
      deckCount: AUTO_TABLE_DECK_POLICY.deckCount,
      shufflePolicy: AUTO_TABLE_DECK_POLICY.shufflePolicy,
      deckPolicy: "single_no_reshuffle_until_empty",
      allowKouppi: true,
      spectatorsAllowed: false,
      language: "en",
    } satisfies TableConfig);

  const DECISION_TIMEOUT_SEC = 30;
  
  let nextReportCleanup = 0;

  // Periodic cleanup of empty rooms (every 30 seconds)
  const cleanupInterval = setInterval(() => {
    const cleaned = cleanupEmptyRooms();
    if (cleaned > 0) {
      console.log(`[Cleanup] Removed ${cleaned} empty room(s)`);
    }
    if (usesDatabase && isDatabaseReady() && Date.now() >= nextReportCleanup) {
      nextReportCleanup = Date.now() + 60 * 60_000;
      runSafely("report_cleanup", removeOldReports);
    }
  }, 30000);

  // Career matchmaking: register once per server instance when Career DB is available.
  // Immediate matches also fire from joinQueue → tryFindMatch when a compatible pair exists.
  // Skipped when skipCareerDatabase (most unit tests) to avoid leaked timers / open handles.
  let matchmakingInterval: ReturnType<typeof setInterval> | null = null;
  if (careerDbInitialized) {
    setOnMatchFound((match) => {
      handleMatchFound(match, io);
    });
    const MATCHMAKING_INTERVAL_MS = 2000;
    matchmakingInterval = setInterval(() => {
      runMatchmaking();
      seatSearchers(io);
    }, MATCHMAKING_INTERVAL_MS);
    startCareerStaleRoomCleanup(60_000);
  }

  io.on("connection", (socket) => {
    guardSocket(socket, (event) => {
      if (isClosing() && STARTS_A_GAME.has(event)) return RESTARTING;
      if (usesDatabase && !isDatabaseReady() && NEEDS_ACCOUNT.test(event)) return DATABASE_UNAVAILABLE;
      return null;
    });
    logServerEvent("socket_connect", { socketId: socket.id });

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

    // Register Career Mode socket handlers
    registerCareerHandlers(io, socket, defaultConfig);
    registerFriendHandlers(io, socket);

    /** Close a room, first saving its Career result or friends session. */
    function closeRoomWithCareerTracking(roomId: string) {
      const room = getRoom(roomId);
      if (room && isCareerRoom(room)) {
        settleCareerMatch(roomId);
      } else if (room && !opts?.skipCareerDatabase) {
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
      handleCareerGameEnd(roomId, results, io);
      const winner = results.find((r) => r.chipsWon > 0);
      emitSystemMessage(
        roomId,
        winner
          ? `Match over: ${getUserById(winner.userId)?.username ?? "Winner"} wins ${winner.chipsWon} chips`
          : "Match over: a draw, no chips change hands"
      );
    }

    /** Career opponents are equals, so host actions do not exist there. */
    function refusedInCareer(room: NonNullable<ReturnType<typeof getRoom>>, cb?: (err: any) => void): boolean {
      if (!isCareerRoom(room)) return false;
      const err = { code: "not_allowed_in_career", message: "Not available in Career matches" };
      cb ? cb(err) : socket.emit("error", err);
      return true;
    }

    function emitRoomUpdate(roomId: string) {
      const room = getRoom(roomId);
      if (!room) return;
      io.to(roomId).emit("roomUpdate", buildRoomUpdatePayload(room));
    }

    function emitState(roomId: string, targetSocket?: import("socket.io").Socket) {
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
          !!opts?.skipCareerDatabase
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
          !!opts?.skipCareerDatabase,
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
          if (usesDatabase && isDatabaseReady()) {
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
        const auth = opts?.skipCareerDatabase ? null : verifyActiveAuthToken(authToken);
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

    // Career auto-start uses the same eligible-turn + timer path as casual startRoom.
    setCareerGameKickoff((gameRoomId) => {
      startEligibleTurn(gameRoomId);
    });
    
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
      if (roomAfterDemote.players.length < 2) {
        settleCareerMatch(roomId);
        io.to(roomId).emit("roundDecisionEnd", { started: false, reason: "not_enough_players" });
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

      if (!roomAfterDemote.sessionStats) roomAfterDemote.sessionStats = { handsPlayed: 0, biggestPot: 0 };
      roomAfterDemote.sessionStats.handsPlayed += 1;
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
        if (!undecided) {
          resolveDecisionPhase(resolvedId);
        }
        cb ? cb(null) : undefined;
      } catch (e: any) {
        cb ? cb({ code: "error", message: e.message }) : undefined;
      }
    });

    function resolveDecisionPhase(roomId: string) {
      const room = getRoom(roomId);
      if (!room || !room.decision) return;

      // Determine who stays: players still in room (leave decisions already removed), and those whose choice === 'stay'
      const decision = room.decision;
      // Kick any remaining undecided players
      const remainingIds = new Set(room.players.map(p => p.id));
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
          !!opts?.skipCareerDatabase,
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
        if (opts?.skipCareerDatabase) {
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
  });

  function allRooms() {
    return [...getRoomStore().keys()].map((id) => getRoom(id)).filter((room) => room !== undefined);
  }

  function stopCareerMatches() {
    for (const room of allRooms()) {
      if (!isCareerRoom(room) || room.career?.settled) continue;
      const roomId = room.id;
      if (room.career) room.career.settled = true; // nothing may be paid out after this
      io.to(roomId).emit("roomClosed", { reason: "server_restarting" });
      cancelCareerGame(roomId, io);
      closeRoom(roomId);
    }
  }

  const stopCleanup = () => {
    clearInterval(cleanupInterval);
    clearInterval(sessionCleanup);
    if (matchmakingInterval) clearInterval(matchmakingInterval);
    clearOnMatchFound();
    stopCareerStaleRoomCleanup();
    setCareerGameKickoff(null);
  };

  /** Warn players, let rounds finish for up to `graceMs`, save everything and close. */
  async function shutdown({ graceMs }: { graceMs: number }): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    io.emit("serverNotice", RESTARTING);
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && allRooms().some((r) => r.state?.phase === "Round")) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (usesDatabase && isDatabaseReady()) {
      for (const room of allRooms().filter((r) => r.state && !isCareerRoom(r))) {
        runSafely("save_session", () => persistCasualFriendsSessionFromRoom(room));
      }
    }
    stopCareerMatches();
    await new Promise((resolve) => setTimeout(resolve, 50)); // rewards of those sessions
    stopCleanup();
    if (cloud) await cloud.stop();
    else if (usesDatabase) closeDatabase();
    await new Promise<void>((resolve) => io.close(() => resolve()));
  }

  // Return server components with cleanup function
  return { 
    shutdown,
    app, 
    httpServer, 
    io,
    // Call this to stop intervals and clear matchmaking handler when shutting down
    stopCleanup,
    /** True when createKouppiServer registered the Career matchmaking callback. */
    careerMatchmakingWired: careerDbInitialized,
  };
}
