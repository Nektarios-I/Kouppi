/**
 * Runs the real server entry point in its own process and sends it malformed
 * messages. A handler error must never take the process down.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "./helpers/table";

const EVENTS = [
  "createRoom", "joinRoom", "setReady", "kickPlayer", "transferHost", "closeRoomAsHost", "banPlayer",
  "setRoomChatMuted", "mutePlayerChat", "reportPlayer", "subscribeCareerRoom", "intent", "playAgain",
  "newRound", "startRoom", "roundDecision", "leaveRoom", "joinAsSpectator", "leaveSpectator",
  "chatMessage", "getChatHistory", "sendEmote", "setAvatar", "syncCosmetics", "listRooms",
  "career:auth", "career:getTiers", "career:joinAnte", "career:leaveQueue", "career:getQueueStatus",
  "career:listWaitingRooms", "career:createWaitingRoom", "career:joinWaitingRoom", "career:setReady",
  "career:leaveRoom", "career:getRoomInfo",
  "friends:auth", "friends:heartbeat", "friends:invite", "friends:setStatus", "friends:notifyRequest",
  "friends:notifyAccepted", "friends:notifyRemoved",
];
const BAD_ARGS: unknown[][] = [
  [], [null], [undefined], [42], ["text"], [[]], [{}],
  [{ roomId: { trim: 1 }, token: 5, intent: null, playerId: {}, requestId: {}, friendId: [] }],
  [null, "not a function"], [{}, { also: "not a function" }], [{ roomId: 7 }, 7],
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-crash-"));
const port = 20000 + Math.floor(Math.random() * 20000);
const url = `http://127.0.0.1:${port}`;
let child: ChildProcess;
let output = "";

beforeAll(async () => {
  const tsx = createRequire(import.meta.url).resolve("tsx/cli");
  child = spawn(process.execPath, [tsx, "src/server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(port), DATABASE_PATH: path.join(dir, "t.db"), JWT_SECRET: "test", NODE_ENV: "test" },
  });
  child.stdout!.on("data", (d) => (output += d));
  child.stderr!.on("data", (d) => (output += d));
  for (let i = 0; i < 200; i++) {
    if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start: ${output}`);
}, 30000);

afterAll(async () => {
  if (child.exitCode === null) {
    const gone = new Promise((r) => child.once("exit", r));
    child.kill();
    await gone;
  }
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

it("survives malformed payloads and acknowledgements on every event", async () => {
  const crashedBy: string[] = [];
  for (const event of EVENTS) {
    const socket = await connect(url).catch(() => null);
    if (!socket) break;
    for (const args of BAD_ARGS) socket.emit(event, ...args);
    // A reply to this proves everything sent before it was processed.
    const alive = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1500);
      socket.emit("listRooms", () => (clearTimeout(timer), resolve(true)));
    });
    socket.close();
    if (!alive) {
      crashedBy.push(event);
      break;
    }
  }
  expect(crashedBy, output.slice(-600)).toEqual([]);
  expect(child.exitCode).toBeNull();
  expect((await fetch(`${url}/health`)).ok).toBe(true);
}, 60000);
