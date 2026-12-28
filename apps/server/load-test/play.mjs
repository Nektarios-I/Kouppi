/**
 * How many tables can the free server hold? Four pretend players a table, who think for two to four seconds.
 * Only for a copy on this computer: it refuses any other address. From the root of the repository:
 *
 *   docker build -f apps/server/load-test/Dockerfile -t kouppi-load .
 *   docker run -d --name kouppi-load --cpus 0.1 --memory 512m -p 127.0.0.1:4100:4000 \
 *     -e JWT_SECRET=only-for-measuring-on-this-computer -e CORS_ORIGIN=http://localhost kouppi-load
 *   node apps/server/load-test/play.mjs 5 10 20      # tables, one step after the other
 *   docker rm -f kouppi-load
 */
import { io } from "socket.io-client";

const url = process.env.LOAD_URL ?? "http://127.0.0.1:4100";
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Only for a local copy");
const steps = process.argv.slice(2).map(Number);
const SECONDS = Number(process.env.LOAD_SECONDS ?? 20);
const PLAYERS = 4;

let times = [];
let failed = 0;
let dropped = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const think = () => 2000 + Math.random() * 2000;

const connect = () =>
  new Promise((resolve, reject) => {
    const socket = io(url, { transports: ["websocket"], forceNew: true, timeout: 30_000 });
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", reject);
    socket.on("disconnect", () => dropped++);
  });
const ask = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply to ${event}`)), 30_000);
    socket.emit(event, payload, (err) => {
      clearTimeout(timer);
      if (err) reject(new Error(`${event}: ${err.code}`));
      else resolve();
    });
  });

function playAlong(socket, roomId, id) {
  let planned = false;
  socket.on("roundDecisionStart", () => setTimeout(() => ask(socket, "roundDecision", { roomId, decision: "stay" }).catch(() => failed++), think()));
  socket.on("state", (payload) => {
    const s = payload.state ?? payload;
    if (planned || s.phase !== "Round" || s.awaitNext || !s.turn?.upcards || s.players[s.currentIndex]?.id !== id) return;
    planned = true;
    setTimeout(async () => {
      planned = false;
      const start = performance.now();
      try {
        await ask(socket, "intent", { roomId, intent: Math.random() < 0.3 ? { type: "bet", amount: 10 } : { type: "pass" } });
        times.push(performance.now() - start);
      } catch {
        failed++;
      }
    }, think());
  });
}

async function openTable(n) {
  const roomId = `LOAD${n}`;
  const config = { maxPlayers: PLAYERS, startingBankroll: 1000 };
  for (let i = 0; i < PLAYERS; i++) {
    const socket = await connect();
    const me = { id: `${roomId}-${i}`, name: `P${n} ${i}` };
    playAlong(socket, roomId, me.id);
    if (i === 0) {
      await ask(socket, "createRoom", { roomId, creator: me, config });
      openTable.host = socket;
    } else {
      await ask(socket, "joinRoom", { roomId, player: me });
      await ask(socket, "setReady", { roomId, ready: true });
    }
  }
  await ask(openTable.host, "startRoom", { roomId, by: `${roomId}-0` });
}

const at = (list, share) => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * share))] ?? NaN);
let open = 0;
console.log("tables players  moves  median   95%   99%   worst  failed dropped");
for (const target of steps) {
  while (open < target) await openTable(++open);
  await wait(4000);
  times = [];
  failed = dropped = 0;
  await wait(SECONDS * 1000);
  const t = [...times].sort((a, b) => a - b);
  console.log(
    [target, target * PLAYERS, t.length, `${at(t, 0.5)}ms`, `${at(t, 0.95)}ms`, `${at(t, 0.99)}ms`, `${at(t, 1)}ms`, failed, dropped]
      .map((v) => String(v).padStart(6)).join(" ")
  );
}
process.exit(0);
