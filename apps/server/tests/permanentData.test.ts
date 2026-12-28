/** Accounts kept in the cloud: startup, outages, restarts and shutdown. */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, connectCloud, isDatabaseReady } from "@kouppi/database";
import { createKouppiServer } from "../src/serverFactory";
import { chips, newAccount, startCareerMatch } from "./helpers/career";
import { ask, connect, nextEvent } from "./helpers/table";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-perm-"));
const FAST = { beatMs: 40, suspendMs: 400, staleMs: 3000, pushMs: 5, retryMs: 20 };
let n = 0;
let cloudUrl: string;
let server: ReturnType<typeof createKouppiServer> | null = null;
let link: { down: boolean };

const until = async (check: () => unknown, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function startServer(down = false): Promise<string> {
  const real = connectCloud(cloudUrl);
  link = { down };
  const guard = <T>(fn: () => Promise<T>) => (link.down ? Promise.reject(new Error("refused")) : fn());
  const client = {
    execute: (s: any) => guard(() => real.execute(s)),
    batch: (s: any, m: any) => guard(() => real.batch(s, m)),
    close: () => real.close(),
  } as any;
  server = createKouppiServer({ cloud: { client, ...FAST } });
  await new Promise<void>((r) => server!.httpServer.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
}

const post = (url: string, route: string, body: unknown) =>
  fetch(`${url}/api/auth/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function inCloud(sql: string) {
  const c = connectCloud(cloudUrl);
  try {
    // The "cloud" here is a file, which is locked while the server writes to it.
    for (let tries = 0; ; tries++) {
      try {
        return (await c.execute(sql)).rows as any[];
      } catch (error: any) {
        if (tries > 50 || !/BUSY|LOCKED/.test(String(error.code))) throw error;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
  } finally {
    c.close();
  }
}

beforeEach(() => {
  closeDatabase();
  process.env.JWT_SECRET = "test-secret";
  cloudUrl = `file:${path.join(dir, `c${n++}.db`).replace(/\\/g, "/")}`;
});
afterEach(async () => {
  if (link) link.down = false;
  await server?.shutdown({ graceMs: 0 });
  server = null;
  closeDatabase();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

describe("before the data is ready", () => {
  it("refuses logins with a clear message, keeps casual play open, then recovers", async () => {
    const url = await startServer(true);
    const res = await post(url, "login", { username: "maria", password: "password123", ageConfirmed: true });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ success: false, code: "database_unavailable" });
    expect(await fetch(`${url}/health/ready`).then((r) => r.json())).toMatchObject({ ok: true, database: false });

    const s = await connect(url);
    expect((await ask(s, "career:auth", { token: "x" })).err.code).toBe("database_unavailable");
    expect((await ask(s, "friends:auth", { token: "x" })).err.code).toBe("database_unavailable");
    const casual = await ask(s, "createRoom", {
      roomId: "early-room", config: {}, creator: { id: "guest-1", name: "Guest" }, authToken: "stale",
    });
    expect(casual.err).toBeNull();

    link.down = false;
    await until(isDatabaseReady);
    expect((await post(url, "register", { username: "maria", password: "password123", ageConfirmed: true })).status).toBeLessThan(300);
    s.close();
  });
});

describe("shutdown and deploy", () => {
  it("warns players, starts no new games and saves the data", async () => {
    const url = await startServer();
    await until(isDatabaseReady);
    const a = await newAccount(777);
    const s = await connect(url);
    const notice = nextEvent(s, "serverNotice", 3000);
    await ask(s, "createRoom", { roomId: "busy-room", config: {}, creator: { id: "p1", name: "One" } });
    const { getRoom } = await import("../src/rooms");
    getRoom("busy-room")!.state = { phase: "Round" } as any; // a round is being played
    const done = server!.shutdown({ graceMs: 400 });
    expect((await notice).code).toBe("server_restarting");
    const refused = await ask(s, "createRoom", { roomId: "late-room", config: {}, creator: { id: "p1", name: "One" } });
    expect(refused.err.code).toBe("server_restarting");
    await done;
    server = null;
    expect((await inCloud(`SELECT bankroll FROM users WHERE id = '${a.id}'`))[0].bankroll).toBe(777);
    expect((await inCloud("SELECT owner FROM kouppi_server"))[0].owner).toBe("");
    s.close();
  });

  it("a Career match cut short by a shutdown changes no account", async () => {
    const url = await startServer();
    await until(isDatabaseReady);
    const [a, b] = [await newAccount(900), await newAccount(800)];
    const match = await startCareerMatch(url, a, b);
    const closed = nextEvent(match.sockets[a.id]!, "roomClosed", 3000);
    await server!.shutdown({ graceMs: 0 });
    server = null;
    expect((await closed).reason).toBe("server_restarting");
    const rows = await inCloud("SELECT bankroll FROM users ORDER BY bankroll");
    expect(rows.map((r) => r.bankroll)).toEqual([800, 900]);
    expect(await inCloud("SELECT * FROM matches")).toEqual([]);
    match.close();
  });

  it("when a newer server asks for the data, Career stops fairly and accounts wait", async () => {
    const url = await startServer();
    await until(isDatabaseReady);
    const [a, b] = [await newAccount(900), await newAccount(800)];
    const match = await startCareerMatch(url, a, b);
    expect(chips(a)).toBe(900);
    const closed = nextEvent(match.sockets[b.id]!, "roomClosed", 3000);
    await inCloud("UPDATE kouppi_server SET wanted = 'newer' RETURNING id");
    expect((await closed).reason).toBe("server_restarting");
    await until(async () => (await inCloud("SELECT owner FROM kouppi_server"))[0].owner === "newer");
    expect((await post(url, "login", { username: a.username, password: "password123", ageConfirmed: true })).status).toBe(503);
    const s = await connect(url);
    const refused = await ask(s, "createRoom", { roomId: "x-room", config: {}, creator: { id: "p1", name: "One" } });
    expect(refused.err.code).toBe("server_restarting");
    const rows = await inCloud("SELECT bankroll FROM users ORDER BY bankroll");
    expect(rows.map((r) => r.bankroll)).toEqual([800, 900]);

    // The newer server never comes alive: this one carries on, and players can play again.
    await until(isDatabaseReady);
    const again = await startCareerMatch(url, a, b);
    again.close();
    match.close();
    s.close();
  }, 20000);
});

describe("the real server program", () => {
  const children: ChildProcess[] = [];
  let output = "";
  async function launch(): Promise<{ url: string; child: ChildProcess }> {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const tsx = createRequire(import.meta.url).resolve("tsx/esm");
    const child = spawn(process.execPath, ["--import", `file://${tsx.replace(/\\/g, "/").replace(/^(?!\/)/, "/")}`, "src/server.ts"], {
      cwd: path.resolve(__dirname, ".."),
      env: { ...process.env, PORT: String(port), TURSO_DATABASE_URL: cloudUrl, JWT_SECRET: "test-secret", NODE_ENV: "test", DATABASE_PATH: "" },
    });
    children.push(child);
    child.stdout!.on("data", (d) => (output += d));
    child.stderr!.on("data", (d) => (output += d));
    const url = `http://127.0.0.1:${port}`;
    await until(async () => (await fetch(`${url}/health/ready`).then((r) => r.json(), () => null))?.database, 25000).catch(() => {
      throw new Error(`not ready: ${output.slice(-1500)}`);
    });
    return { url, child };
  }
  const gone = (c: ChildProcess) => new Promise<number | null>((r) => c.once("exit", (code) => r(code)));
  afterAll(() => children.forEach((c) => c.kill("SIGKILL")));

  it("an account survives the program being killed and started again", async () => {
    const first = await launch();
    expect((await post(first.url, "register", { username: "eleni", password: "password123", ageConfirmed: true })).status).toBeLessThan(300);
    await until(async () => (await inCloud("SELECT id FROM users")).length === 1);
    const dead = gone(first.child);
    first.child.kill("SIGKILL");
    await dead;
    const second = await launch(); // waits for the dead server's claim to run out
    expect((await post(second.url, "login", { username: "eleni", password: "password123", ageConfirmed: true })).status).toBe(200);
  }, 60000);

  it.skipIf(process.platform === "win32")("SIGTERM saves and exits cleanly", async () => {
    const { url, child } = await launch();
    await post(url, "register", { username: "petros", password: "password123", ageConfirmed: true });
    const code = gone(child);
    child.kill("SIGTERM");
    expect(await code).toBe(0);
    expect((await inCloud("SELECT username FROM users")).map((r) => r.username)).toEqual(["petros"]);
    expect((await inCloud("SELECT owner FROM kouppi_server"))[0].owner).toBe("");
  }, 60000);
});
