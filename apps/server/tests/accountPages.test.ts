/** Recovery codes, deleting an account, protected names, private chips, reports and the owner's page. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Socket } from "socket.io-client";
import { closeDatabase, countRecoveryCodes, getDatabase, getRawDb, getUserById, listReports, nameKey } from "@kouppi/database";
import { newAccount, startCareerMatch, type Account } from "./helpers/career";
import { ask, connect, startTestServer, waitFor, type TestServer } from "./helpers/table";
import { resetRateLimits } from "../src/security/rateLimit";
import { resetAttemptLimits } from "../src/security/attemptLimit";
import { runSafely } from "../src/security/socketGuard";
import { getRoom } from "../src/rooms";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-pages-"));
let server: TestServer;
let account: Account;
let open: Socket[] = [];
let n = 0;

beforeAll(async () => {
  process.env.JWT_SECRET = "account-pages-test";
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
  server = await startTestServer({ corsOrigin: "*" });
});
afterAll(async () => {
  delete process.env.OWNER_USERNAME;
  await server.close();
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(async () => {
  open.forEach((s) => s.close());
  open = [];
  resetRateLimits();
  resetAttemptLimits();
  delete process.env.OWNER_USERNAME;
  account = await newAccount(777);
});

const api = async (method: string, route: string, body?: object, token?: string) => {
  const res = await fetch(`${server.url}/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, data: await res.json() };
};
const client = async () => {
  const s = await connect(server.url);
  open.push(s);
  return s;
};
const PASSWORD = "password123";

describe("registering", () => {
  const register = (username: string, extra: object = { ageConfirmed: true }) =>
    api("POST", "auth/register", { username, password: PASSWORD, ...extra });

  it("asks for an age of 13 or more, and gives recovery codes", async () => {
    const username = `age_${Date.now() % 1e8}`;
    expect((await register(username, {})).data.code).toBe("age_required");
    expect((await register(username, { ageConfirmed: false })).status).toBe(400);
    const { status, data } = await register(username);
    expect(status).toBe(201);
    expect(data.recoveryCodes).toHaveLength(8);
  });

  it.each(["fuck_you", "xXfuckXx", "Sh1t", "b1tch", "malaka", "KOUPPI", "Admin", "s_y_s_t_e_m"])("refuses the name %s", async (name) => {
    expect((await register(name)).data.code).toBe("inappropriate_name");
  });

  it("refuses a name that looks like another account", async () => {
    expect((await register(account.username.replaceAll("_", "").toUpperCase())).status).toBe(409);
  });
});

describe("a forgotten password", () => {
  it("is replaced with a recovery code", async () => {
    const made = await api("POST", "auth/recovery-codes", { password: PASSWORD }, account.token);
    expect(made.data.codes).toHaveLength(8);
    const reset = await api("POST", "auth/reset", { username: account.username, code: made.data.codes[2], password: "brand-new-1" });
    expect(reset.status).toBe(200);
    expect(reset.data.codesLeft).toBe(7);
    expect((await api("GET", "auth/me", undefined, reset.data.token)).data.user.id).toBe(account.id);
    expect((await api("GET", "auth/me", undefined, account.token)).status).toBe(401);
    expect((await api("POST", "auth/login", { username: account.username, password: PASSWORD })).status).toBe(401);
    expect((await api("POST", "auth/login", { username: account.username, password: "brand-new-1" })).status).toBe(200);
  });

  it("new codes need the password", async () => {
    expect((await api("POST", "auth/recovery-codes", { password: "wrong" }, account.token)).status).toBe(403);
    expect((await api("POST", "auth/recovery-codes", { password: PASSWORD })).status).toBe(401);
    expect(countRecoveryCodes(account.id)).toBe(0);
  });

  it("codes cannot be guessed: tries are limited, and an unknown name gives the same answer", async () => {
    const guess = (username: string) => api("POST", "auth/reset", { username, code: "AAAA-AAAA-AAAA-AAAA", password: "brand-new-1" });
    const wrong = await guess(account.username);
    const unknown = await guess("nobody_here");
    expect([wrong.status, wrong.data]).toEqual([unknown.status, unknown.data]);
    for (let i = 0; i < 9; i++) await guess(account.username);
    expect((await guess(account.username)).status).toBe(429);
  });
});

describe("deleting an account", () => {
  it("needs the password, and then everything is gone", async () => {
    expect((await api("POST", "auth/delete", { password: "wrong" }, account.token)).status).toBe(403);
    expect(getUserById(account.id)).not.toBeNull();
    const socket = await client();
    await ask(socket, "career:auth", { token: account.token });
    expect((await api("POST", "auth/delete", { password: PASSWORD }, account.token)).status).toBe(200);
    expect(getUserById(account.id)).toBeNull();
    expect((await api("GET", "auth/me", undefined, account.token)).status).toBe(401);
  });

  it("waits until a running match is over", async () => {
    const other = await newAccount();
    const match = await startCareerMatch(server.url, account, other);
    expect((await api("POST", "auth/delete", { password: PASSWORD }, account.token)).data.code).toBe("in_match");
    match.close();
  });
});

describe("names", () => {
  const openRoom = async (creator: object, extra: object = {}) => {
    const socket = await client();
    const roomId = `names-${n++}`;
    return { socket, roomId, ...(await ask(socket, "createRoom", { roomId, creator, config: { spectatorsAllowed: true }, ...extra })) };
  };

  it("nobody can show another account's name, or one that looks like it", async () => {
    const other = await newAccount();
    const look = account.username.toUpperCase().replaceAll("_", " _ ");
    const { roomId } = await openRoom({ id: "h", name: "Host" });
    for (const name of [account.username, ` ${account.username.toUpperCase()} `, look]) {
      expect((await openRoom({ id: "g", name })).err?.code, name).toBe("name_taken");
      expect((await openRoom({ id: other.id, name }, { authToken: other.token })).err?.code, name).toBe("name_taken");
      expect((await ask(await client(), "joinRoom", { roomId, player: { id: "g2", name } })).err?.code, name).toBe("name_taken");
      expect((await ask(await client(), "joinAsSpectator", { roomId, spectator: { id: "g3", name } })).err?.code, name).toBe("name_taken");
    }
    expect((await openRoom({ id: account.id, name: account.username }, { authToken: account.token })).err).toBeNull();
  });

  it("a guest who comes back to a seat cannot change to an account's name there", async () => {
    const { roomId } = await openRoom({ id: "h", name: "Host" });
    const guest = await client();
    const seat = await ask(guest, "joinRoom", { roomId, player: { id: "g", name: "Guest" } });
    const joinSessionToken = seat.extra.joinSessionToken;
    guest.close();
    const back = await ask(await client(), "joinRoom", { roomId, joinSessionToken, player: { id: "g", name: account.username } });
    expect(back.err).toBeNull();
    expect(getRoom(roomId)!.players.map((p) => p.name)).toEqual(["Host", "Guest"]);
  });

  it("names of the game itself are refused", async () => {
    expect((await openRoom({ id: "g", name: "System" })).err?.code).toBe("inappropriate_name");
    expect((await openRoom({ id: "g", name: "K0UPPI".replace("0", "O") })).err?.code).toBe("inappropriate_name");
  });
});

describe("private chips", () => {
  const SECRET = /bankroll|totalEarnings|lastLoginAt/i;
  it("only the owner sees the balance", async () => {
    const other = await newAccount();
    getRawDb().prepare("INSERT INTO matches (id, player1_id, player2_id, player1_rating_before, player2_rating_before, player1_final_bankroll) VALUES (?, ?, ?, 1200, 1200, 777)").run(`m${n++}`, account.id, other.id);
    for (const route of [`profile/${account.id}`, `profile/username/${account.username}`, "leaderboard", `matches/${account.id}`, "matches/recent"])
      for (const token of [undefined, other.token]) {
        const { status, data } = await api("GET", route, undefined, token);
        expect(status, route).toBe(200);
        expect(JSON.stringify(data), route).not.toMatch(SECRET);
      }
    expect((await api("GET", "profile", undefined, account.token)).data.profile.bankroll).toBe(777);
    expect((await api("GET", "auth/me", undefined, account.token)).data.user.bankroll).toBe(777);
  });

  it("the leaderboard can be filtered by arena and says whether there is more", async () => {
    getRawDb().prepare("UPDATE users SET arena = 3, trophies = 700 WHERE id = ?").run(account.id);
    const { data } = await api("GET", "leaderboard?arena=3&limit=1");
    expect(data.players.map((p: any) => p.id)).toEqual([account.id]);
    expect(data.hasMore).toBe(false);
    expect((await api("GET", "leaderboard?limit=1")).data.hasMore).toBe(true);
  });
});

describe("reports", () => {
  beforeEach(() => getRawDb().exec("DELETE FROM reports"));

  it("a reported player is saved for the owner", async () => {
    const host = await client();
    const roomId = `report-${n++}`;
    await ask(host, "createRoom", { roomId, creator: { id: account.id, name: account.username }, config: {}, authToken: account.token });
    await ask(await client(), "joinRoom", { roomId, player: { id: "bad", name: "Rude" } });
    expect((await ask(host, "reportPlayer", { roomId, targetId: "bad", reason: "harassment", details: "Shouted at me" })).err).toBeNull();
    expect(listReports()).toMatchObject([{ kind: "player", reporterId: account.id, targetName: "Rude", targetId: null, reason: "harassment", details: "Shouted at me" }]);
  });

  it("a problem report keeps the device, but no tokens, passwords or web address details", async () => {
    const device = { screen: "390x844", browser: "Safari", page: "/room/abc?password=secret", password: "x", token: "y" };
    const { status } = await api("POST", "reports", { message: `Frozen. ${account.token} password: hunter2`, device }, account.token);
    expect(status).toBe(201);
    const [report] = listReports();
    expect(report).toMatchObject({ kind: "problem", reporterName: account.username, device: { screen: "390x844", browser: "Safari", page: "/room/abc" } });
    expect(JSON.stringify(report)).not.toMatch(/secret|hunter2|eyJ|"password"|"token"/);
  });

  it("a crash in a browser is saved once, without secrets", async () => {
    const device = { browser: "Safari", page: "/room/abc?password=secret" };
    const send = () => api("POST", "reports/crash", { message: `TypeError: boom ${account.token}`, device });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    expect(listReports()).toMatchObject([{ kind: "crash", reason: "Website", reporterName: null, device: { browser: "Safari", page: "/room/abc" } }]);
    expect(JSON.stringify(listReports())).not.toMatch(/eyJ|secret/);
  });

  it("an error in the server is saved for the owner, and never causes another one", async () => {
    runSafely("turn_timeout", () => { throw new Error("cards are gone"); });
    runSafely("turn_timeout", async () => { throw new Error("cards are gone"); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listReports()).toMatchObject([{ kind: "crash", reason: "Server: turn_timeout" }]);
    expect(listReports()[0]!.details).toContain("cards are gone");
    getRawDb().exec("ALTER TABLE reports RENAME TO reports_away");
    try {
      expect(() => runSafely("other", () => { throw new Error("no table"); })).not.toThrow();
    } finally {
      getRawDb().exec("ALTER TABLE reports_away RENAME TO reports");
    }
  });

  it("guests may report too, but nobody can flood the storage", async () => {
    const send = () => api("POST", "reports", { message: "Hello" });
    expect((await send()).status).toBe(201);
    expect((await api("POST", "reports", { message: "" })).status).toBe(400);
    for (let i = 0; i < 9; i++) await send();
    expect((await send()).status).toBe(429);
  });
});

describe("the owner's page", () => {
  const owner = () => (process.env.OWNER_USERNAME = account.username);

  it("is closed for everyone else, and when no owner is set", async () => {
    const other = await newAccount();
    expect((await api("GET", "owner/reports", undefined, account.token)).status).toBe(404);
    owner();
    for (const token of [undefined, other.token]) expect((await api("GET", "owner/reports", undefined, token)).status).toBe(404);
    expect((await api("GET", "owner/reports", undefined, account.token)).status).toBe(200);
    expect((await api("GET", "auth/me", undefined, account.token)).data.isOwner).toBe(true);
    expect((await api("GET", "auth/me", undefined, other.token)).data.isOwner).toBe(false);
  });

  it("the owner's account cannot be deleted, so that nobody can take its name", async () => {
    owner();
    expect((await api("POST", "auth/delete", { password: PASSWORD }, account.token)).data.code).toBe("owner_account");
  });

  it("reports can be closed", async () => {
    owner();
    await api("POST", "reports", { message: "Broken" });
    const { id } = (await api("GET", "owner/reports", undefined, account.token)).data.reports[0];
    expect((await api("POST", `owner/reports/${id}`, { done: true }, account.token)).status).toBe(200);
    expect(listReports().find((r) => r.id === id)!.done).toBe(true);
  });

  it("a blocked player is signed out, leaves the table and cannot come back until unblocked", async () => {
    owner();
    const bad = await newAccount();
    const socket = await client();
    const roomId = `block-${n++}`;
    const made = await ask(socket, "createRoom", { roomId, creator: { id: bad.id, name: bad.username }, config: {}, authToken: bad.token });
    const block = (blocked: boolean) => api("POST", "owner/block", { username: bad.username, blocked }, account.token);
    expect((await block(true)).status).toBe(200);
    await waitFor(() => !socket.connected);
    expect((await api("POST", "auth/login", { username: bad.username, password: PASSWORD })).data.code).toBe("account_blocked");
    const back = await ask(await client(), "joinRoom", {
      roomId, joinSessionToken: made.extra.joinSessionToken, player: { id: bad.id, name: bad.username },
    });
    expect(back.err?.code).toBe("account_blocked");
    expect((await api("GET", "owner/reports", undefined, account.token)).data.blocked.map((u: any) => u.username)).toEqual([bad.username]);
    await block(false);
    expect((await api("POST", "auth/login", { username: bad.username, password: PASSWORD })).status).toBe(200);
  });

  it("the owner cannot block themselves", async () => {
    owner();
    expect((await api("POST", "owner/block", { username: account.username, blocked: true }, account.token)).status).toBe(400);
  });
});

it("answers carry safety headers and do not name the software", async () => {
  const { headers } = await api("GET", "leaderboard");
  expect(headers.get("x-powered-by")).toBeNull();
  expect(headers.get("x-content-type-options")).toBe("nosniff");
  expect(headers.get("x-frame-options")).toBe("DENY");
});

it("the key of a test account differs from its name", () => {
  expect(nameKey(account.username)).toBe(account.username.replaceAll("_", ""));
});
