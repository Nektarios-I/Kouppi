/** Ranked tables for 3 to 6 players, and seasons: only when switched on. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, deleteUser, getDatabase, getRawDb, getSeasonRanking, getUserById, seasonOf } from "@kouppi/database";
import { clearAllCareerRoomsForTests, getCareerRoom, resetAutoStartDelayMsForTests, setAutoStartDelayMsForTests } from "../../src/career/careerRoomManager";
import { resetRateLimits } from "../../src/security/rateLimit";
import { getRoom } from "../../src/rooms";
import { chips, newAccount, startCareerMatch, type Account } from "../helpers/career";
import { ask, connect, nextEvent, startTestServer, waitFor, type TestServer } from "../helpers/table";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-big-tables-"));
let server: TestServer;
let open: Socket[] = [];

beforeAll(async () => {
  process.env.JWT_SECRET = "big-tables-test";
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
  server = await startTestServer({ corsOrigin: "*", websocketOnly: true });
});
afterAll(async () => {
  resetAutoStartDelayMsForTests();
  delete process.env.FEATURES;
  await server.close();
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  clearAllCareerRoomsForTests();
  resetRateLimits();
  setAutoStartDelayMsForTests(20);
  process.env.FEATURES = "tables";
});
afterEach(() => {
  open.forEach((s) => s.close());
  open = [];
});

async function lobby(account: Account) {
  const socket = await connect(server.url);
  open.push(socket);
  await ask(socket, "career:auth", { token: account.token });
  return socket;
}
const openTable = (s: Socket, a: Account, seats?: number) =>
  ask(s, "career:createWaitingRoom", { token: a.token, anteId: "bronze-1", ...(seats ? { seats } : {}) });

/** Three players at a table of `seats`, all Ready, match running. */
async function threeAtTable(seats = 5) {
  const accounts = [await newAccount(), await newAccount(), await newAccount()];
  const sockets = [];
  for (const a of accounts) sockets.push(await lobby(a));
  const { data, err } = await openTable(sockets[0]!, accounts[0]!, seats);
  expect(err).toBeNull();
  for (const i of [1, 2]) await ask(sockets[i]!, "career:joinWaitingRoom", { token: accounts[i]!.token, roomId: data.roomId });
  const started = nextEvent(sockets[0]!, "career:transitionToGame", 5000);
  for (const i of [0, 1, 2]) await ask(sockets[i]!, "career:setReady", { token: accounts[i]!.token, ready: true });
  const { gameRoomId } = await started;
  for (const [i, a] of accounts.entries()) {
    const s = await connect(server.url);
    open.push(s);
    expect((await ask(s, "subscribeCareerRoom", { roomId: gameRoomId, playerId: a.id, authToken: a.token })).err).toBeNull();
    sockets[i] = s;
  }
  return { accounts, sockets, gameRoomId: gameRoomId as string, careerRoomId: data.roomId as string };
}

/** Give everyone at the table exact stacks. */
function setStacks(gameRoomId: string, stacks: Record<string, number>, pot = 0) {
  const state = getRoom(gameRoomId)!.state!;
  for (const p of state.players) p.bankroll = stacks[p.id]!;
  state.round.pot = pot;
}
const account = (a: Account) => getUserById(a.id)!;

describe("the switch", () => {
  it("off: no bigger tables, and two seats work as before", async () => {
    delete process.env.FEATURES;
    const a = await newAccount();
    const s = await lobby(a);
    expect((await openTable(s, a, 4)).err.code).toBe("not_available");
    const { data } = await openTable(s, a);
    expect(getCareerRoom(data.roomId)!.maxPlayers).toBe(2);
  });

  it("the site can ask what is on", async () => {
    const ask = async () => (await fetch(`${server.url}/api/features`)).json();
    delete process.env.FEATURES;
    expect(await ask()).toEqual({ success: true, tables: false, seasons: false, tournaments: false, notifications: false });
    process.env.FEATURES = " Tables, seasons ,unknown";
    expect(await ask()).toMatchObject({ tables: true, seasons: true, tournaments: false });
  });
});

describe("starting", () => {
  it("only 2 to 6 seats", async () => {
    const a = await newAccount();
    const s = await lobby(a);
    for (const seats of [1, 7, 2.5]) expect((await openTable(s, a, seats)).err, String(seats)).toBeTruthy();
  });

  it("starts with three Ready players, without waiting for empty seats, but not with two", async () => {
    const [a, b] = [await newAccount(), await newAccount()];
    const [s1, s2] = [await lobby(a), await lobby(b)];
    const { data } = await openTable(s1, a, 4);
    await ask(s2, "career:joinWaitingRoom", { token: b.token, roomId: data.roomId });
    await ask(s1, "career:setReady", { token: a.token, ready: true });
    await ask(s2, "career:setReady", { token: b.token, ready: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(getCareerRoom(data.roomId)!.status).toBe("waiting");

    const { gameRoomId } = await threeAtTable(5);
    expect(getRoom(gameRoomId)!.state!.players).toHaveLength(3);
  });

  it("Play never puts someone at a bigger table", async () => {
    const [a, b] = [await newAccount(), await newAccount()];
    await openTable(await lobby(a), a, 3);
    const { data } = await ask(await lobby(b), "career:play", { token: b.token });
    expect(data.inQueue).toBe(true);
  });
});

describe("the result", () => {
  it("goes on after one leaves; chips move, nothing is created, and ranking follows the chips", async () => {
    process.env.FEATURES = "tables,seasons";
    const { accounts: [a, b, c], sockets, gameRoomId } = await threeAtTable();
    const before = [a, b, c].map((x) => account(x!).trophies);
    setStacks(gameRoomId, { [a!.id]: 190, [b!.id]: 80, [c!.id]: 30 });
    await ask(sockets[2]!, "leaveRoom", { roomId: gameRoomId });
    await new Promise((r) => setTimeout(r, 50));
    expect(chips(c!)).toBe(1000); // paid only at the end
    // Still at this match: no second Career table meanwhile.
    expect((await ask(await lobby(c!), "career:play", { token: c!.token })).err.code).toBe("already_in_room");

    setStacks(gameRoomId, { [a!.id]: 200, [b!.id]: 70 });
    await ask(sockets[1]!, "leaveRoom", { roomId: gameRoomId });
    await waitFor(() => chips(a!) !== 1000, 4000);
    const granted = (x: Account) =>
      (getRawDb().prepare("SELECT COALESCE(SUM(amount_chips), 0) AS n FROM reward_ledger WHERE user_id = ?").get(x.id) as { n: number }).n;
    expect([a, b, c].map((x) => chips(x!) - granted(x!))).toEqual([1100, 970, 930]);
    expect(account(a!).trophies).toBeGreaterThan(before[0]!);
    expect(account(a!).gamesWon).toBe(1);
    expect(account(a!).rating).toBeGreaterThan(account(b!).rating);
    expect(account(b!).rating).toBeGreaterThan(account(c!).rating);
    expect([a, b, c].map((x) => account(x!).gamesPlayed)).toEqual([1, 1, 1]);
    const season = getSeasonRanking(seasonOf(Date.now()));
    expect(season[0]).toMatchObject({ id: a!.id, points: 30, wins: 1 });

    const seen = await fetch(`${server.url}/api/seasons`, { headers: { Authorization: `Bearer ${a!.token}` } }).then((r) => r.json());
    expect(seen).toMatchObject({ success: true, season: seasonOf(Date.now()), medals: [] });
    expect(seen.players[0].username).toBe(a!.username);
  });

  it("winners share only what the losers can really pay", async () => {
    const { accounts: [a, b, c], sockets, gameRoomId } = await threeAtTable();
    getRawDb().prepare("UPDATE users SET bankroll = 40 WHERE id = ?").run(c!.id);
    setStacks(gameRoomId, { [a!.id]: 180, [b!.id]: 120, [c!.id]: 0 });
    await ask(sockets[2]!, "leaveRoom", { roomId: gameRoomId });
    setStacks(gameRoomId, { [a!.id]: 180, [b!.id]: 120 });
    await ask(sockets[1]!, "leaveRoom", { roomId: gameRoomId });
    await waitFor(() => chips(c!) === 0, 4000);
    expect(chips(b!)).toBe(1008); // 20 of 100 lost chips, but only 40 were there
  });
});

it("a player who deletes the account during the match does not spoil it for the others", async () => {
  const { accounts: [a, b, c], sockets, gameRoomId } = await threeAtTable();
  setStacks(gameRoomId, { [a!.id]: 180, [b!.id]: 90, [c!.id]: 30 });
  await ask(sockets[2]!, "leaveRoom", { roomId: gameRoomId });
  deleteUser(c!.id);
  setStacks(gameRoomId, { [a!.id]: 180, [b!.id]: 90 });
  await ask(sockets[1]!, "leaveRoom", { roomId: gameRoomId });
  await waitFor(() => chips(b!) === 990, 4000);
  expect(account(a!).gamesWon).toBe(1);
});

describe("seasons switched off", () => {
  it("a match leaves no season points and the page has nothing", async () => {
    delete process.env.FEATURES;
    const [a, b] = [await newAccount(), await newAccount()];
    const count = () => (getRawDb().prepare("SELECT COUNT(*) AS n FROM season_scores").get() as { n: number }).n;
    const before = count();
    const match = await startCareerMatch(server.url, a, b);
    setStacks(match.gameRoomId, { [a.id]: 120, [b.id]: 80 });
    await ask(match.sockets[b.id]!, "leaveRoom", { roomId: match.gameRoomId });
    await waitFor(() => account(a).gamesPlayed === 1, 4000);
    match.close();
    expect(count()).toBe(before);
    expect((await fetch(`${server.url}/api/seasons`)).status).toBe(404);
  });

  it("switched on, a two-player match counts too", async () => {
    process.env.FEATURES = "seasons";
    const [a, b] = [await newAccount(), await newAccount()];
    const match = await startCareerMatch(server.url, a, b);
    setStacks(match.gameRoomId, { [a.id]: 120, [b.id]: 80 });
    await ask(match.sockets[b.id]!, "leaveRoom", { roomId: match.gameRoomId });
    await waitFor(() => account(a).gamesPlayed === 1, 4000);
    match.close();
    const row = (x: Account) => getSeasonRanking(seasonOf(Date.now())).find((r) => r.id === x.id);
    expect(row(a)).toMatchObject({ points: 30, wins: 1, matches: 1 });
    expect(row(b)).toMatchObject({ points: 0, wins: 0, matches: 1 });
  });
});
