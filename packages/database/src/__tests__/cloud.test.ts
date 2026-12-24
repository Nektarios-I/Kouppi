/**
 * The cloud copy of the database. Runs against a local libsql file, or against a real
 * libsql server when TEST_LIBSQL_URL is set (CI does this).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient, type Client } from "@libsql/client";
import fs from "fs";
import os from "os";
import path from "path";
import {
  closeDatabase, createSession, createUser, creditBankroll, deleteUser, getRawDb, getUserById,
  isDatabaseReady, startCloudDatabase, validateCredentials, type CloudDatabase,
} from "../index.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 }); // a remote server is slower than a file

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-cloud-"));
const FAST = { beatMs: 40, suspendMs: 250, staleMs: 2000, pushMs: 5, retryMs: 20 };
let n = 0;
let admin: Client;
let url: string;
let running: CloudDatabase[] = [];

/** A connection that can be cut or slowed down. */
function connection() {
  const real = createClient({ url });
  const link = { down: false, delayMs: 0, writes: 0 };
  const through = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (link.delayMs) await new Promise((r) => setTimeout(r, link.delayMs));
    if (link.down) throw new Error("connection refused");
    return fn();
  };
  const client = {
    execute: (s: any) => through(() => real.execute(s)),
    batch: (s: any, mode: any) => through(() => (link.writes++, real.batch(s, mode))),
    close: () => real.close(),
  } as unknown as Client;
  return { client, link };
}

function start(opts: Partial<Parameters<typeof startCloudDatabase>[0]> = {}) {
  const { client, link } = connection();
  const cloud = startCloudDatabase({ client, ...FAST, ...opts });
  running.push(cloud);
  return { cloud, link };
}

async function until(check: () => unknown, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const remote = async (sql: string, args: any[] = []) => (await admin.execute({ sql, args })).rows as any[];
const remoteChips = async (id: string) => (await remote("SELECT bankroll FROM users WHERE id = ?", [id]))[0]?.bankroll;

beforeEach(async () => {
  closeDatabase();
  url = process.env.TEST_LIBSQL_URL ?? `file:${path.join(dir, `r${n++}.db`).replace(/\\/g, "/")}`;
  admin = createClient({ url });
  // Children first, so that a shared test server starts empty.
  const tables = await remote("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name = 'users', rowid DESC");
  for (const t of tables) await admin.execute(`DROP TABLE IF EXISTS "${t.name}"`);
});

afterEach(async () => {
  await Promise.all(running.map((c) => c.stop().catch(() => {})));
  running = [];
  closeDatabase();
  admin.close();
});

describe("permanent data", () => {
  it("accounts and chips survive a restart", async () => {
    const a = start();
    expect(isDatabaseReady()).toBe(false);
    await until(isDatabaseReady);
    const user = await createUser("Maria", "password123");
    creditBankroll(user.id, 250);
    await a.cloud.stop();
    expect(isDatabaseReady()).toBe(false);

    start();
    await until(isDatabaseReady);
    expect(getUserById(user.id)!.bankroll).toBe(user.bankroll + 250);
    expect((await validateCredentials("maria", "password123"))?.id).toBe(user.id);
  });

  it("changes reach the cloud on their own, without a shutdown", async () => {
    start();
    await until(isDatabaseReady);
    const user = await createUser("Nikos", "password123");
    creditBankroll(user.id, -100);
    await until(async () => (await remoteChips(user.id)) === user.bankroll - 100);
  });

  it("a rolled-back transaction never reaches the cloud, a committed one arrives whole", async () => {
    const { cloud } = start();
    await until(isDatabaseReady);
    const a = await createUser("Anna", "password123");
    const b = await createUser("Bob", "password123");
    expect(() =>
      getRawDb().transaction(() => {
        creditBankroll(a.id, 500);
        throw new Error("no");
      })()
    ).toThrow("no");
    getRawDb().transaction(() => {
      creditBankroll(a.id, 70);
      creditBankroll(b.id, -70);
    })();
    await cloud.stop();
    expect([await remoteChips(a.id), await remoteChips(b.id)]).toEqual([a.bankroll + 70, b.bankroll - 70]);
  });

  it("deleting an account removes what belongs to it, and the name can be used again", async () => {
    const { cloud } = start();
    await until(isDatabaseReady);
    const old = await createUser("Eleni", "password123");
    createSession(old.id);
    await until(async () => (await remote("SELECT * FROM sessions")).length === 1);
    deleteUser(old.id);
    const fresh = await createUser("Eleni", "password456");
    await cloud.stop();
    expect((await remote("SELECT id FROM users")).map((r) => r.id)).toEqual([fresh.id]);
    expect(await remote("SELECT * FROM sessions")).toEqual([]);
  });

  it("many changes in a burst are sent together", async () => {
    const { cloud, link } = start({ beatMs: 100_000, suspendMs: 200_000, staleMs: 300_000 });
    await until(isDatabaseReady);
    const user = await createUser("Burst", "password123");
    link.writes = 0;
    for (let i = 0; i < 300; i++) creditBankroll(user.id, 1);
    await cloud.stop();
    expect(await remoteChips(user.id)).toBe(user.bankroll + 300);
    expect(link.writes).toBeLessThan(6);
  });

  it("columns added by a newer version are added to existing cloud data", async () => {
    const { cloud } = start();
    await until(isDatabaseReady);
    const user = await createUser("Older", "password123");
    await cloud.stop();
    await admin.execute("ALTER TABLE matches DROP COLUMN player1_hands_won");
    await admin.execute("ALTER TABLE users DROP COLUMN casual_mvp_count");
    start();
    await until(isDatabaseReady);
    expect(getUserById(user.id)!.username).toBe("Older");
    expect((await remote("SELECT casual_mvp_count AS c FROM users"))[0].c).toBe(0);
    expect((await remote("SELECT name FROM pragma_table_info('matches')")).map((r) => r.name)).toContain("player1_hands_won");
  });

  it("loads more rows than fit in one page", async () => {
    const { cloud } = start();
    await until(isDatabaseReady);
    const user = await createUser("Pages", "password123");
    getRawDb().transaction(() => {
      for (let i = 0; i < 1201; i++) createSession(user.id);
    })();
    await cloud.stop();
    start();
    await until(isDatabaseReady);
    expect((getRawDb().prepare("SELECT count(*) AS c FROM sessions").get() as any).c).toBe(1201);
  });
});

describe("connection problems", () => {
  it("is not ready until the cloud answers, then starts by itself", async () => {
    const { client, link } = connection();
    link.down = true;
    const cloud = startCloudDatabase({ client, ...FAST });
    running.push(cloud);
    await new Promise((r) => setTimeout(r, 100));
    expect(isDatabaseReady()).toBe(false);
    link.down = false;
    await until(isDatabaseReady);
  });

  it("pauses during an outage and keeps changes made just before it", async () => {
    const { link } = start();
    await until(isDatabaseReady);
    const user = await createUser("Outage", "password123");
    await until(async () => (await remoteChips(user.id)) === user.bankroll);
    link.down = true;
    creditBankroll(user.id, 33);
    await until(() => !isDatabaseReady());
    link.down = false;
    await until(isDatabaseReady);
    await until(async () => (await remoteChips(user.id)) === user.bankroll + 33);
  });

  it("game code never waits for a slow cloud", async () => {
    const { link } = start({ suspendMs: 5000 });
    await until(isDatabaseReady);
    const user = await createUser("Slow", "password123");
    link.delayMs = 300;
    const t = performance.now();
    for (let i = 0; i < 50; i++) creditBankroll(user.id, 1);
    expect(performance.now() - t).toBeLessThan(150);
  });
});

/** Both "servers" share this process, so a second module copy stands in for the new one. */
describe("two servers during a deploy", () => {
  async function secondServer() {
    vi.resetModules();
    return (await import("../index.js")) as typeof import("../index.js");
  }

  it("the old server hands over without losing its last changes", async () => {
    const lost: string[] = [];
    start({ onLost: (why) => lost.push(why) });
    await until(isDatabaseReady);
    const user = await createUser("Deploy", "password123");

    const next = await secondServer();
    const cloud2 = next.startCloudDatabase({ client: connection().client, ...FAST });
    running.push(cloud2);
    creditBankroll(user.id, 11);
    await until(next.isDatabaseReady);
    expect(lost).toEqual(["handover"]);
    expect(isDatabaseReady()).toBe(false);
    expect(next.getUserById(user.id)!.bankroll).toBe(user.bankroll + 11);
    next.creditBankroll(user.id, 5);
    await new Promise((r) => setTimeout(r, 150));
    expect(isDatabaseReady()).toBe(false); // the old one does not take it back
    await cloud2.stop();
    expect(await remoteChips(user.id)).toBe(user.bankroll + 16);
  });

  it("the old server takes over again when the new one dies", async () => {
    start({ staleMs: 1000 });
    await until(isDatabaseReady);
    const user = await createUser("Rollback", "password123");
    const next = await secondServer();
    const conn = connection();
    running.push(next.startCloudDatabase({ client: conn.client, ...FAST }));
    await until(next.isDatabaseReady);
    conn.link.down = true;
    await until(isDatabaseReady, 6000);
    expect(getUserById(user.id)!.username).toBe("Rollback");
    // The other one comes back to life: its late writes must be refused.
    next.getRawDb().prepare("UPDATE users SET bankroll = 999999 WHERE id = ?").run(user.id);
    conn.link.down = false;
    await until(() => !next.isDatabaseReady());
    await new Promise((r) => setTimeout(r, 100));
    expect(await remoteChips(user.id)).toBe(user.bankroll);
  });
});
