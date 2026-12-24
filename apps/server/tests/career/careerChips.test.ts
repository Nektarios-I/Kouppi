import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getDatabase, getPlayerMatches, getRawDb, getUserById } from "@kouppi/database";
import {
  cleanupRoom,
  clearAllCareerRoomsForTests,
  getCareerRoomByUserId,
  resetAutoStartDelayMsForTests,
  setAutoStartDelayMsForTests,
} from "../../src/career/careerRoomManager";
import { resetRateLimits } from "../../src/security/rateLimit";
import { startTurnTimer } from "../../src/rooms";
import { chips, newAccount, startCareerMatch, type Account, type CareerMatch } from "../helpers/career";
import { ask, connect, nextEvent, startTestServer, waitFor, type TestServer } from "../helpers/table";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-career-chips-"));
let server: TestServer;
let a: Account;
let b: Account;
let outsider: Account;
let match: CareerMatch | undefined;

beforeAll(async () => {
  process.env.JWT_SECRET = "career-chips-test";
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
  server = await startTestServer({ corsOrigin: "*", websocketOnly: true });
});
afterAll(async () => {
  resetAutoStartDelayMsForTests();
  await server.close();
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(async () => {
  clearAllCareerRoomsForTests();
  resetRateLimits();
  a = await newAccount(1000);
  b = await newAccount(300);
});
afterEach(() => {
  match?.close();
  match = undefined;
});

const card = (rank: number, n: number) => ({ id: `test:${n}`, rank, suit: "S" }) as any;
const current = (m: CareerMatch) => m.room().state!.players[m.room().state!.currentIndex]!.id;
const stack = (m: CareerMatch, id: string) => m.room().state!.players.find((p) => p.id === id)!.bankroll;

/** Let the current player bet with a known outcome. */
async function bet(m: CareerMatch, amount: number, win: boolean) {
  const st = m.room().state!;
  st.turn = { playerId: current(m), upcards: { a: card(3, 1), b: card(9, 2) } };
  st.deck = [card(win ? 6 : 12, 3), ...st.deck];
  const intent = amount === st.round.pot ? { type: "kouppi" } : { type: "bet", amount };
  const reply = await ask(m.sockets[current(m)]!, "intent", { roomId: m.gameRoomId, intent });
  expect(reply.err).toBeNull();
}

/** Chips each account holds, minus anything the reward system granted. */
function matchChips(account: Account): number {
  const granted = getRawDb()
    .prepare("SELECT COALESCE(SUM(amount_chips), 0) AS total FROM reward_ledger WHERE user_id = ?")
    .get(account.id) as { total: number };
  return chips(account) - granted.total;
}

const settled = () => waitFor(() => getPlayerMatches(a.id).length > 0, 6000);

describe("Career stakes", () => {
  it("both players sit down with the table's buy-in, whatever their balance", async () => {
    match = await startCareerMatch(server.url, a, b);
    const st = match.room().state!;
    expect(st.config.startingBankroll).toBe(100);
    expect(st.players.map((p) => p.bankroll + 5)).toEqual([100, 100]); // 5 already paid as ante
  });

  it("accounts do not change while the match is running", async () => {
    match = await startCareerMatch(server.url, a, b);
    await bet(match, 5, false);
    await new Promise((r) => setTimeout(r, 100));
    expect([chips(a), chips(b)]).toEqual([1000, 300]);
  });

  it("does not start when a player can no longer afford the buy-in", async () => {
    setAutoStartDelayMsForTests(150);
    const poor = await newAccount(100);
    const [s1, s2] = [await connect(server.url), await connect(server.url)];
    await ask(s1, "career:auth", { token: a.token });
    await ask(s2, "career:auth", { token: poor.token });
    const { data } = await ask(s1, "career:createWaitingRoom", { token: a.token, anteId: "bronze-1" });
    await ask(s2, "career:joinWaitingRoom", { token: poor.token, roomId: data.roomId });
    await ask(s1, "career:setReady", { token: a.token, ready: true });
    await ask(s2, "career:setReady", { token: poor.token, ready: true });
    getRawDb().prepare("UPDATE users SET bankroll = 40 WHERE id = ?").run(poor.id);
    const failed = await nextEvent(s1, "career:error", 2000);
    expect(failed.code).toBe("insufficient_bankroll");
    s1.close();
    s2.close();
  });
});

describe("Career settlement moves chips, never creates or destroys them", () => {
  it("when a player leaves after a round", async () => {
    match = await startCareerMatch(server.url, a, b);
    const winner = current(match);
    const loser = winner === a.id ? b : a;
    await bet(match, 10, true); // takes the whole pot: +5 net
    expect(match.room().state!.phase).toBe("RoundEnd");
    await ask(match.sockets[loser.id]!, "leaveRoom", { roomId: match.gameRoomId });
    await settled();
    expect(matchChips(a) + matchChips(b)).toBe(1300);
    const before = { [a.id]: 1000, [b.id]: 300 };
    const won = winner === a.id ? a : b;
    expect(matchChips(won)).toBe(before[won.id]! + 5);
    expect(matchChips(loser)).toBe(before[loser.id]! - 5);
  });

  it("when a player disconnects mid-round, the other takes the pot at once", async () => {
    match = await startCareerMatch(server.url, a, b);
    await bet(match, 10, false);
    const quitter = match.room().players.find((p) => p.id === b.id)!;
    match.sockets[b.id]!.close();
    await waitFor(() => !!quitter.disconnectedAt);
    const lost = 100 - stack(match, b.id);
    (quitter.pendingRemovalTimer as any)._onTimeout(); // the 45 s wait is over
    await settled();
    expect(matchChips(b)).toBe(300 - lost);
    expect(matchChips(a)).toBe(1000 + lost);
  });

  it("when a player is removed for being away", async () => {
    match = await startCareerMatch(server.url, a, b);
    const away = current(match);
    match.room().players.find((p) => p.id === away)!.afkCount = 1;
    match.room().turnTimeout = 0.1;
    startTurnTimer(match.gameRoomId, match.room().turnTimer._onTimeout);
    await settled();
    expect(matchChips(a) + matchChips(b)).toBe(1300);
    expect(matchChips(away === a.id ? a : b)).toBe((away === a.id ? 1000 : 300) - 5);
  });

  it("when every chip is in the pot and nobody can play, both get their buy-in back", async () => {
    match = await startCareerMatch(server.url, a, b);
    const st = match.room().state!;
    for (const p of st.players) {
      st.round.pot += p.bankroll;
      p.bankroll = 0;
    }
    await ask(match.sockets[current(match)]!, "intent", { roomId: match.gameRoomId, intent: { type: "pass" } });
    await settled();
    expect([matchChips(a), matchChips(b)]).toEqual([1000, 300]);
    expect(getPlayerMatches(a.id)[0]!.winnerId).toBeNull();
    expect([getUserById(a.id)!.gamesWon, getUserById(b.id)!.gamesWon]).toEqual([0, 0]);
  }, 10000);

  it("when a player goes bust the match ends without waiting for the table to close", async () => {
    match = await startCareerMatch(server.url, a, b);
    const st = match.room().state!;
    const winner = current(match);
    const loser = st.players.find((p) => p.id !== winner)!;
    st.round.pot += loser.bankroll;
    loser.bankroll = 0;
    // A winning SHISTRI takes the entire pot, leaving the opponent with nothing.
    st.turn = { playerId: winner, upcards: { a: card(3, 1), b: card(5, 2) } };
    st.deck = [card(4, 3), ...st.deck];
    const reply = await ask(match.sockets[winner]!, "intent", { roomId: match.gameRoomId, intent: { type: "shistri" } });
    expect(reply.data.phase).toBe("RoundEnd");
    await settled();
    expect(matchChips(winner === a.id ? a : b)).toBe((winner === a.id ? 1000 : 300) + 100);
    expect(matchChips(winner === a.id ? b : a)).toBe((winner === a.id ? 300 : 1000) - 100);
  }, 10000);

  it("settles once, even if the winner stays and then leaves", async () => {
    match = await startCareerMatch(server.url, a, b);
    const winner = current(match);
    await bet(match, 10, true);
    const loser = winner === a.id ? b.id : a.id;
    await ask(match.sockets[loser]!, "leaveRoom", { roomId: match.gameRoomId });
    await settled();
    const after = [chips(a), chips(b)];
    await ask(match.sockets[winner]!, "leaveRoom", { roomId: match.gameRoomId });
    await new Promise((r) => setTimeout(r, 100));
    expect([chips(a), chips(b)]).toEqual(after);
    expect(getPlayerMatches(a.id)).toHaveLength(1);
    expect(getRawDb().prepare("SELECT COUNT(*) AS n FROM casual_sessions").get()).toEqual({ n: 0 });
  });
});

describe("Career match record", () => {
  it("stores hands played and won, rounds, and rating changes", async () => {
    match = await startCareerMatch(server.url, a, b);
    const first = current(match);
    const second = first === a.id ? b.id : a.id;
    await bet(match, 5, false);
    await waitFor(() => current(match!) === second && !!match!.room().state!.turn, 3000);
    await bet(match, match.room().state!.round.pot, true);
    await ask(match.sockets[first]!, "leaveRoom", { roomId: match.gameRoomId });
    await settled();
    const row = getPlayerMatches(a.id)[0]!;
    const hands = (id: string) =>
      row.player1Id === id
        ? [row.player1HandsPlayed, row.player1HandsWon]
        : [row.player2HandsPlayed, row.player2HandsWon];
    expect(hands(first)).toEqual([1, 0]);
    expect(hands(second)).toEqual([1, 1]);
    expect(row.winnerId).toBe(second);
    expect(row.roundsPlayed).toBe(1);
    expect(row.player1RatingChange).toBeGreaterThan(0);
    expect(row.player2RatingChange).toBeLessThan(0);
  }, 10000);
});

describe("Career host has no special powers over the opponent", () => {
  it.each(["kickPlayer", "banPlayer", "transferHost", "closeRoomAsHost", "playAgain", "newRound", "startRoom"])(
    "%s is refused",
    async (event) => {
      match = await startCareerMatch(server.url, a, b);
      const host = a.id; // created the table, so holds the first seat
      const target = host === a.id ? b.id : a.id;
      const { err } = await ask(match.sockets[host]!, event, { roomId: match.gameRoomId, targetId: target, by: host });
      expect(err?.code).toBe("not_allowed_in_career");
      expect(match.room().players).toHaveLength(2);
    }
  );
});

describe("leaving the lobby screen", () => {
  it("does not remove a player from a match in progress", async () => {
    match = await startCareerMatch(server.url, a, b);
    const { err } = await ask(match.lobby[1]!, "career:leaveRoom", { token: b.token });
    expect(err?.code).toBe("game_in_progress");
  });

  it("does not let a new table be forgotten when the last one is cleaned up", async () => {
    match = await startCareerMatch(server.url, a, b);
    const first = match.careerRoomId;
    const leaver = current(match) === a.id ? b : a;
    await bet(match, 10, true); // nobody may leave while there are chips in the pot
    await ask(match.sockets[leaver.id]!, "leaveRoom", { roomId: match.gameRoomId });
    await settled();
    const { data } = await ask(match.lobby[0]!, "career:createWaitingRoom", { token: a.token, anteId: "bronze-1" });
    cleanupRoom(first);
    expect(getCareerRoomByUserId(a.id)?.id).toBe(data.roomId);
  });
});

describe("one Career match at a time", () => {
  it("a second tab cannot queue while the account is already at a table", async () => {
    match = await startCareerMatch(server.url, a, b);
    const tab = await connect(server.url);
    const { err } = await ask(tab, "career:joinAnte", { token: a.token, anteId: "bronze-1" });
    expect(err?.code).toBe("already_in_room");
    tab.close();
  });
});

describe("Career seats", () => {
  it.each([
    ["no token", () => ({ playerId: a.id })],
    ["another account's token", () => ({ playerId: a.id, authToken: b.token })],
    ["an outsider's token", () => ({ playerId: a.id, authToken: outsider.token })],
    ["a broken token", () => ({ playerId: a.id, authToken: "x.y.z" })],
  ])("cannot be taken with %s", async (_name, credentials) => {
    outsider = await newAccount();
    match = await startCareerMatch(server.url, a, b);
    const seat = match.room().players.find((p) => p.id === a.id)!;
    const owner = seat.socketId;
    const thief = await connect(server.url);
    const { err, data } = await ask(thief, "subscribeCareerRoom", { roomId: match.gameRoomId, ...credentials() });
    expect(["auth_required", "seat_mismatch", "not_in_room"]).toContain(err?.code);
    expect(data).toBeUndefined();
    expect(seat.socketId).toBe(owner);
    thief.close();
  });

  it("is kept when the owner reconnects in time", async () => {
    match = await startCareerMatch(server.url, a, b);
    const seat = match.room().players.find((p) => p.id === a.id)!;
    match.sockets[a.id]!.close();
    await waitFor(() => !!seat.disconnectedAt);
    const back = await connect(server.url);
    match.sockets[a.id] = back;
    const { err } = await ask(back, "subscribeCareerRoom", {
      roomId: match.gameRoomId, playerId: a.id, authToken: a.token,
    });
    expect(err).toBeNull();
    expect(seat.socketId).toBe(back.id);
    expect(seat.disconnectedAt).toBeUndefined();
    expect(seat.pendingRemovalTimer).toBeUndefined();
  });
});
