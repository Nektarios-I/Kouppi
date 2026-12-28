import { SHISTRI_DEFAULT_MIN_CHIP, SHISTRI_DEFAULT_PERCENT, type TableConfig } from "@kouppi/game-core";
import {
  cleanupExpiredSessions,
  closeDatabase,
  connectCloud,
  getDatabase,
  isDatabaseReady,
  removeOldReports,
  startCloudDatabase,
  type CloudDatabase,
  type CloudDatabaseOptions,
} from "@kouppi/database";
import express from "express";
import { createCorsOriginOption } from "./config/corsOrigins.js";
import cors from "cors";
import { cleanupEmptyRooms, closeRoom, getRoom, isCareerRoom, roomsInfo } from "./rooms.js";
import { authRoutes } from "./auth/index.js";
import profileRoutes, { leaderboardRouter, matchesRouter } from "./career/profileRoutes.js";
import casualRoutes from "./casual/casualRoutes.js";
import friendsRoutes from "./friends/friendsRoutes.js";
import careerHttpRoutes from "./career/careerHttpRoutes.js";
import rewardsRoutes from "./rewards/routes.js";
import { ownerRouter, reportRouter } from "./reportRoutes.js";
import { laterRouter } from "./laterRoutes.js";
import { notificationsRouter } from "./notifications/routes.js";
import { logServerEvent } from "./security/log.js";
import { createServer } from "http";
import { Server } from "socket.io";
import { AUTO_TABLE_DECK_POLICY } from "./config/deckRules.js";
import { guardSocket, runSafely } from "./security/socketGuard.js";
import { clearOnMatchFound, runMatchmaking, setOnMatchFound } from "./career/queue.js";
import {
  cancelCareerGame,
  handleMatchFound,
  startCareerStaleRoomCleanup,
  stopCareerStaleRoomCleanup,
} from "./career/careerRoomManager.js";
import { registerCareerHandlers, seatSearchers } from "./career/careerSocketHandlers.js";
import { setCareerGameKickoff } from "./career/careerGameKickoff.js";
import { cancelTournaments, registerTournamentHandlers } from "./career/tournaments.js";
import { registerFriendHandlers } from "./friends/friendSocketHandlers.js";
import { getRoomStore } from "./stores/initRoomStore.js";
import { persistCasualFriendsSessionFromRoom } from "./casual/persistCasualSession.js";
import { createConnection } from "./sockets/connection.js";
import { createTableFlow } from "./sockets/tableFlow.js";
import { registerRoomHandlers } from "./sockets/roomHandlers.js";
import { registerHostHandlers } from "./sockets/hostHandlers.js";
import { registerPlayHandlers } from "./sockets/playHandlers.js";
import { registerSpectatorHandlers } from "./sockets/spectatorHandlers.js";
import { registerChatHandlers } from "./sockets/chatHandlers.js";
import { registerAppearanceHandlers } from "./sockets/appearanceHandlers.js";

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
  "tournament:here", "tournament:create", "tournament:join",
]);
const NEEDS_ACCOUNT = /^(career:|tournament:(?!away)|friends:(?!heartbeat)|subscribeCareerRoom$)/;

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
  app.use("/api/notifications", notificationsRouter);
  app.use("/api", laterRouter);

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

  const flow = createTableFlow(io, !usesDatabase);
  // Career matches start by themselves, with the same turns and clocks as a casual table.
  setCareerGameKickoff(flow.startEligibleTurn);

  io.on("connection", (socket) => {
    guardSocket(socket, (event) => {
      if (isClosing() && STARTS_A_GAME.has(event)) return RESTARTING;
      if (usesDatabase && !isDatabaseReady() && NEEDS_ACCOUNT.test(event)) return DATABASE_UNAVAILABLE;
      return null;
    });
    logServerEvent("socket_connect", { socketId: socket.id });

    registerCareerHandlers(io, socket, defaultConfig);
    registerFriendHandlers(io, socket);
    registerTournamentHandlers(io, socket);

    const connection = createConnection(io, socket, flow, { skipCareerDatabase: !usesDatabase, defaultConfig });
    registerRoomHandlers(connection);
    registerHostHandlers(connection);
    registerPlayHandlers(connection);
    registerSpectatorHandlers(connection);
    registerChatHandlers(connection);
    registerAppearanceHandlers(connection);
  });

  function allRooms() {
    return [...getRoomStore().keys()].map((id) => getRoom(id)).filter((room) => room !== undefined);
  }

  function stopCareerMatches() {
    cancelTournaments(io);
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
