import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Socket } from "socket.io-client";
import {
  acceptFriendRequest, closeDatabase, getDatabase, removeFriend, sendFriendRequest,
} from "@kouppi/database";
import { newAccount, type Account } from "./helpers/career";
import { ask, connect, nextEvent, startTestServer, type TestServer } from "./helpers/table";
import { resetRateLimits } from "../src/security/rateLimit";
import { resetAttemptLimits } from "../src/security/attemptLimit";
import { getUserSocketCount } from "../src/friends/friendSocketHandlers";
import { getRoom } from "../src/rooms";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-accounts-"));
let server: TestServer;
let account: Account;
let open: Socket[] = [];

beforeAll(async () => {
  process.env.JWT_SECRET = "account-safety-test";
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
  server = await startTestServer({ corsOrigin: "*" });
});
afterAll(async () => {
  await server.close();
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(async () => {
  open.forEach((s) => s.close());
  open = [];
  resetRateLimits();
  resetAttemptLimits();
  account = await newAccount();
});
const client = async () => {
  const s = await connect(server.url);
  open.push(s);
  return s;
};
let n = 0;
const openRoom = async (creator: object = { id: "host", name: "Host" }, extra: object = {}) => {
  const host = await client();
  const roomId = `acct-room-${n++}`;
  const reply = await ask(host, "createRoom", { roomId, creator, config: { spectatorsAllowed: true }, ...extra });
  return { host, roomId, ...reply };
};

describe("guests cannot use a registered player's ID", () => {
  it.each([
    ["no token", undefined],
    ["an expired token", "x.y.z"],
  ])("create, join and watch are refused with %s", async (_name, authToken) => {
    const who = { id: account.id, name: "Impostor" };
    expect((await openRoom(who, { authToken })).err?.code).toBe("auth_required");
    const { roomId } = await openRoom();
    const guest = await client();
    expect((await ask(guest, "joinRoom", { roomId, player: who, authToken })).err?.code).toBe("auth_required");
    expect((await ask(guest, "joinAsSpectator", { roomId, spectator: who, authToken })).err?.code).toBe("auth_required");
  });

  it("the account owner and ordinary guests still get in", async () => {
    const { roomId } = await openRoom();
    const [owner, guest] = [await client(), await client()];
    const own = await ask(owner, "joinRoom", { roomId, player: { id: account.id, name: "Me" }, authToken: account.token });
    expect(own.err).toBeNull();
    expect((await ask(guest, "joinRoom", { roomId, player: { id: "guest-1", name: "Gus" } })).err).toBeNull();
    expect(getRoom(roomId)!.players.map((p) => p.id)).toEqual(["host", account.id, "guest-1"]);
  });

  it("a player whose login expired mid-game can still reclaim their own seat", async () => {
    const { roomId } = await openRoom();
    const owner = await client();
    const player = { id: account.id, name: "Me" };
    const seat = await ask(owner, "joinRoom", { roomId, player, authToken: account.token });
    owner.close();
    const back = await client();
    const again = await ask(back, "joinRoom", { roomId, player, joinSessionToken: seat.extra.joinSessionToken });
    expect(again.err).toBeNull();
  });

  it("nobody can use the ID of system messages", async () => {
    expect((await openRoom({ id: "system", name: "Sys" })).err?.code).toBe("bad_request");
  });

  it("a banned account cannot come back as a spectator under another ID", async () => {
    const { host, roomId } = await openRoom();
    const player = await client();
    await ask(player, "joinRoom", { roomId, player: { id: account.id, name: "Me" }, authToken: account.token });
    await ask(host, "banPlayer", { roomId, targetId: account.id });
    const { err } = await ask(player, "joinAsSpectator", {
      roomId, spectator: { id: "someone-else", name: "Me" }, authToken: account.token,
    });
    expect(err?.code).toBe("player_banned");
  });
});

describe("room settings", () => {
  it.each([
    ["huge stakes", { config: { ante: 1e12, startingBankroll: 1e15 } }],
    ["a huge password", { password: "x".repeat(5000) }],
    ["a Career-style room ID", { roomId: "career-game-12345678" }],
    ["a very long room ID", { roomId: "r".repeat(500) }],
  ])("refuses %s", async (_name, extra) => {
    expect((await openRoom(undefined, extra)).err?.code).toBe("bad_request");
  });
});

const post = (route: string, body: string | object) =>
  fetch(`${server.url}/api/auth/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const login = (username: string, password: string) => post("login", { username, password });

describe("login and registration limits", () => {
  it("stops password guessing, even with the right password at the end", async () => {
    for (let i = 0; i < 10; i++) expect((await login(account.username, "wrong")).status).toBe(401);
    const blocked = await login(account.username, "password123");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await blocked.json()).code).toBe("rate_limited");
    // Changing the letter case is not a way around it, and other accounts still work.
    expect((await login(account.username.toUpperCase(), "wrong")).status).toBe(429);
    const other = await newAccount();
    expect((await login(other.username, "password123")).status).toBe(200);
  }, 20000);

  it("does not count successful logins as guesses", async () => {
    for (let i = 0; i < 12; i++) expect((await login(account.username, "password123")).status).toBe(200);
  }, 20000);

  it("counts guesses sent at the same time", async () => {
    const replies = await Promise.all(Array.from({ length: 20 }, () => login(account.username, "wrong")));
    expect(replies.filter((r) => r.status === 401)).toHaveLength(10);
  }, 20000);

  it("limits new accounts per address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await post("register", { username: `new_${n++}_${i}`, password: "password123", ageConfirmed: true })).status);
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  }, 20000);
});

describe("request size", () => {
  it("refuses oversized and broken bodies with a JSON error", async () => {
    const big = await login("a", "x".repeat(20_000));
    expect([big.status, (await big.json()).code]).toEqual([413, "too_large"]);
    const broken = await post("login", "{not json");
    expect([broken.status, (await broken.json()).code]).toEqual([400, "bad_request"]);
    expect((await login("a", "x".repeat(500))).status).toBe(400);
  });

  it("drops a client that sends a huge socket message", async () => {
    const s = await client();
    const gone = nextEvent(s, "disconnect");
    s.emit("listRooms", { junk: "x".repeat(100_000) });
    await gone;
  });
});

describe("paging", () => {
  it.each(["-1", "0", "abc", "1e9"])("limit=%s never returns more than the maximum", async (limit) => {
    for (let i = 0; i < 3; i++) await newAccount();
    const res = await fetch(`${server.url}/api/leaderboard?limit=${limit}&offset=-5`);
    const { players } = await res.json();
    expect(res.status).toBe(200);
    expect(players.length).toBeGreaterThan(0);
    expect(players.length).toBeLessThanOrEqual(limit === "-1" ? 1 : 100);
  });
});

describe("friend notifications", () => {
  let a: Account, b: Account, c: Account;
  let sa: Socket, sb: Socket, sc: Socket;
  beforeEach(async () => {
    [a, b, c] = [await newAccount(), await newAccount(), await newAccount()];
    [sa, sb, sc] = [await client(), await client(), await client()];
    for (const [s, who] of [[sa, a], [sb, b], [sc, c]] as const) await ask(s, "friends:auth", { token: who.token });
  });
  const request = () => (sendFriendRequest(a.id, { userId: b.id }) as any).request.id as string;
  const hears = (s: Socket, event: string) => nextEvent(s, event, 250).then(() => true, () => false);

  it("only the sender of a pending request can announce it", async () => {
    const requestId = request();
    let heard = hears(sb, "friends:request");
    sc.emit("friends:notifyRequest", { requestId });
    expect(await heard).toBe(false);
    heard = hears(sb, "friends:request");
    sa.emit("friends:notifyRequest", { requestId });
    expect(await heard).toBe(true);
  });

  it("only the person who accepted can announce an accepted request", async () => {
    const requestId = request();
    let heard = hears(sa, "friends:accepted");
    sb.emit("friends:notifyAccepted", { requestId });
    expect(await heard).toBe(false); // still pending
    acceptFriendRequest(requestId, b.id);
    heard = hears(sa, "friends:accepted");
    sc.emit("friends:notifyAccepted", { requestId });
    expect(await heard).toBe(false);
    heard = hears(sa, "friends:accepted");
    sb.emit("friends:notifyAccepted", { requestId });
    expect(await heard).toBe(true);
  });

  it("a removal is announced only once the friendship is really gone", async () => {
    acceptFriendRequest(request(), b.id);
    let heard = hears(sb, "friends:removed");
    sa.emit("friends:notifyRemoved", { friendId: b.id });
    expect(await heard).toBe(false);
    removeFriend(a.id, b.id);
    heard = hears(sb, "friends:removed");
    sa.emit("friends:notifyRemoved", { friendId: b.id });
    expect(await heard).toBe(true);
  });

  it("signing in twice on one connection counts as one connection", async () => {
    await ask(sa, "friends:auth", { token: a.token });
    expect(getUserSocketCount(a.id)).toBe(1);
  });

  it("limits how many invites a player can send", async () => {
    acceptFriendRequest(request(), b.id);
    const codes: (string | undefined)[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push((await ask(sa, "friends:invite", { friendId: b.id, roomCode: "ABCD", roomId: "ABCD" })).err?.code);
    }
    expect(codes.slice(0, 10).every((x) => x === undefined)).toBe(true);
    expect(codes[10]).toBe("rate_limited");
  });
});
