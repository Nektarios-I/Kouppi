import { createKouppiServer } from "./serverFactory.js";
import { attachRedisAdapterIfConfigured } from "./redisAdapter.js";
import { initRedisServices } from "./redisClient.js";
import { parseCorsOrigins } from "./config/corsOrigins.js";
import { rememberCrash } from "./security/crash.js";

// Last resort: one unexpected error must not end every live game.
// Before the server is listening there is nothing to protect, so startup errors still exit.
let listening = false;
function onUnexpectedError(kind: string, error: unknown) {
  console.error(`[Server] ${kind}:`, error);
  if (!listening) process.exit(1);
  rememberCrash(kind, error);
}
process.on("uncaughtException", (error) => onUnexpectedError("uncaughtException", error));
process.on("unhandledRejection", (reason) => onUnexpectedError("unhandledRejection", reason));

const corsOrigin = parseCorsOrigins(process.env.CORS_ORIGIN);

async function start() {
  await initRedisServices();

  const { httpServer, io, shutdown } = createKouppiServer({ corsOrigin });

  // Render sends SIGTERM and allows 30 seconds before it stops the program.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      console.log(`[Server] ${signal}: saving and stopping`);
      setTimeout(() => process.exit(1), 28_000).unref();
      shutdown({ graceMs: 10_000 }).then(
        () => process.exit(0),
        (error) => {
          console.error("[Server] Shutdown failed:", error);
          process.exit(1);
        }
      );
    });
  }
  const port = process.env.PORT ? Number(process.env.PORT) : 4000;

  await attachRedisAdapterIfConfigured(io);

  httpServer.listen(port, () => {
    listening = true;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: "server_start",
        port,
        corsOrigin,
        redis: !!process.env.REDIS_URL,
        nodeEnv: process.env.NODE_ENV || "development",
      })
    );
  });
}

start().catch((error) => {
  console.error("[Server] Failed to start:", error);
  process.exit(1);
});
