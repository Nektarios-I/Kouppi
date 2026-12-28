/**
 * The game server for browser tests: port 4000, with a new, empty database.
 * POST http://127.0.0.1:4001/restart stops and starts it again, keeping the database,
 * like an update of the live server does. With ?features=tables,seasons it starts with these switched on.
 */
import { spawn } from "node:child_process";
import { createECDH } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "kouppi-e2e-"));
const PORT = "4000";
// New keys every time, for the test of notifications only.
const { publicKey, privateKey } = generateVapidKeys();
const vapid = { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: "mailto:test@example.com" };

function generateVapidKeys() {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  return { publicKey: pair.getPublicKey("base64url"), privateKey: pair.getPrivateKey("base64url").padStart(43, "A") };
}

let features = ""; // docs/LATER_FEATURES.md; off, as on the live server

function start() {
  return spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: serverDir,
    stdio: "inherit",
    env: { ...process.env, PORT, DATABASE_PATH: join(dir, "k.db"), JWT_SECRET: "browser-tests-only-not-a-real-secret",
      RENDER: "true", // believe x-forwarded-for, so that every test player has an own address
      CAREER_COUNTDOWN_SECONDS: "2",
      OWNER_USERNAME: "e2e_owner",
      FEATURES: features,
      ...vapid,
    },
  });
}

let server = start();
function stop() {
  const old = server;
  if (old.exitCode !== null || old.signalCode) return; // already stopped
  return new Promise((resolve) => {
    const force = setTimeout(() => old.kill("SIGKILL"), 15_000);
    old.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    old.kill("SIGTERM");
  });
}

async function healthy() {
  for (let i = 0; i < 150; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/health/ready`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the game server did not start");
}

let restarting = Promise.resolve();
createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "POST" && url.pathname === "/restart") {
    // One at a time: two servers cannot share the port.
    restarting = restarting.then(async () => {
      features = url.searchParams.get("features") ?? "";
      await stop();
      server = start();
    });
    await restarting;
  }
  await healthy().then(() => res.end("ok"), (e) => res.writeHead(500).end(String(e)));
}).listen(4001, "127.0.0.1");

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
}
