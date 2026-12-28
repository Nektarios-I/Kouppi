/** Knockout tournaments: only when switched on. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, countTournamentWins, getDatabase, getRawDb, getUserById } from "@kouppi/database";
import { clearAllCareerRoomsForTests } from "../../src/career/careerRoomManager";
import { cancelTournaments, setTournamentTimesForTests } from "../../src/career/tournaments";
import { resetRateLimits } from "../../src/security/rateLimit";
import { getRoom } from "../../src/rooms";
import { chips, newAccount, type Account } from "../helpers/career";
import { ask, connect, nextEvent, startTestServer, waitFor, type TestServer } from "../helpers/table";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-tournaments-"));
let server: TestServer;
let open: Socket[] = [];

beforeAll(async () => {
  process.env.JWT_SECRET = "tournaments-test";
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
  server = await startTestServer({ corsOrigin: "*", websocketOnly: true });
});
afterAll(async () => {
  delete process.env.FEATURES;
  await server.close();
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  clearAllCareerRoomsForTests();
  cancelTournaments(server.io);
  resetRateLimits();
  setTournamentTimesForTests();
  process.env.FEATURES = "tournaments";
});
afterEach(() => {
  open.forEach((s) => s.close());
  open = [];
});

type Player = { a: Account; s: Socket };
/** A player with the tournament page open. */
async function onPage(bankroll = 1000): Promise<Player> {
  const a = await newAccount(bankroll);
  const s = await connect(server.url);
  open.push(s);
  expect((await ask(s, "tournament:here", { token: a.token })).err).toBeNull();
  return { a, s };
}
const create = (p: Player, size = 4, entry = 100) => ask(p.s, "tournament:create", { token: p.a.token, size, entry });
const join = (p: Player, id: string) => ask(p.s, "tournament:join", { token: p.a.token, id });
const list = async (p: Player) => (await ask(p.s, "tournament:here", { token: p.a.token })).data.tournaments as any[];
const match = (t: any, p: Player) => t.rounds.flat().findLast((m: any) => m.players.some((x: any) => x?.id === p.a.id));

/** Four players, tournament full. Returns the players and the id. */
async function fullTournament(entry = 100) {
  const players = [await onPage(), await onPage(), await onPage(), await onPage()];
  const { data } = await create(players[0]!, 4, entry);
  const ready = players.map((p) => nextEvent(p.s, "tournament:matchReady", 4000));
  for (const p of players.slice(1)) expect((await join(p, data.id)).err).toBeNull();
  return { players, id: data.id as string, ready };
}

/** Sit down at the match and leave it: the other player wins. */
async function lose(p: Player, gameRoomId: string) {
  const s = await connect(server.url);
  open.push(s);
  expect((await ask(s, "subscribeCareerRoom", { roomId: gameRoomId, playerId: p.a.id, authToken: p.a.token })).err).toBeNull();
  const { round, players } = getRoom(gameRoomId)!.state!;
  players[0]!.bankroll += round.pot; // you can leave only while the pot is empty
  round.pot = 0;
  expect((await ask(s, "leaveRoom", { roomId: gameRoomId })).err).toBeNull();
}

describe("entering", () => {
  it("nothing is available while switched off", async () => {
    delete process.env.FEATURES;
    const a = await newAccount();
    const s = await connect(server.url);
    open.push(s);
    expect((await ask(s, "tournament:here", { token: a.token })).err.code).toBe("not_available");
    expect((await ask(s, "tournament:create", { token: a.token, size: 4, entry: 100 })).err.code).toBe("not_available");
  });

  it("needs a login, a known size and entry, and enough chips", async () => {
    const p = await onPage(300);
    expect((await ask(p.s, "tournament:create", { token: "x", size: 4, entry: 100 })).err.code).toBe("auth_failed");
    expect((await create(p, 5)).err).toBeTruthy();
    expect((await create(p, 4, 150)).err).toBeTruthy();
    expect((await create(p, 4, 200)).err.code).toBe("insufficient_bankroll");
    expect((await create(p, 4, 100)).err).toBeNull(); // the smallest is open to everyone who has it
    expect((await create(await onPage(99))).err.code).toBe("insufficient_bankroll");
  });

  it("one thing at a time: no second tournament, no Career table meanwhile, and the other way round", async () => {
    const [p, q] = [await onPage(), await onPage()];
    const { data } = await create(p);
    expect((await create(p)).err.code).toBe("already_in_tournament");
    expect((await join(p, data.id)).err.code).toBe("already_in_tournament");
    await ask(p.s, "career:auth", { token: p.a.token });
    for (const [event, more] of [["career:play", {}], ["career:joinAnte", { anteId: "bronze-1" }], ["career:createWaitingRoom", { anteId: "bronze-1" }]] as const)
      expect((await ask(p.s, event, { token: p.a.token, ...more })).err.code, event).toBe("in_tournament");

    await ask(q.s, "career:createWaitingRoom", { token: q.a.token, anteId: "bronze-1" });
    expect((await join(q, data.id)).err.code).toBe("already_in_room");
  });

  it("you can leave until it starts, and an empty one disappears", async () => {
    const [p, q] = [await onPage(), await onPage()];
    const { data } = await create(p);
    await join(q, data.id);
    expect((await ask(q.s, "tournament:leave", { token: q.a.token })).err).toBeNull();
    expect((await list(p))[0].players).toHaveLength(1);
    await ask(p.s, "tournament:leave", { token: p.a.token });
    expect(await list(p)).toEqual([]);
  });
});

describe("playing", () => {
  it("when both lose all their chips to the pot, one of them still goes on", async () => {
    const { players, ready } = await fullTournament();
    const [roomId] = (await Promise.all(ready)).map((e) => e.gameRoomId as string);
    const p = players[0]!;
    const s = await connect(server.url);
    open.push(s);
    await ask(s, "subscribeCareerRoom", { roomId, playerId: p.a.id, authToken: p.a.token });
    const st = getRoom(roomId!)!.state!;
    st.round.pot += st.players.reduce((sum, x) => sum + x.bankroll, 0);
    for (const x of st.players) x.bankroll = 0;
    const closed = nextEvent(s, "roomClosed", 5000);
    getRoom(roomId!)!.turnTimer._onTimeout(); // the turn runs out
    expect((await closed).reason).toBe("no_eligible_players");
    const m = (await list(p))[0].rounds[0].find((r: any) => r.players.some((x: any) => x.id === p.a.id));
    expect(m.playing).toBe(false);
    expect(m.players.map((x: any) => x.id)).toContain(m.winnerId);
  }, 10_000);

  it("two rounds, then the entries go to the winner and the other finalist; ranking stays", async () => {
    const { players, ready } = await fullTournament();
    const rooms = (await Promise.all(ready)).map((e) => e.gameRoomId as string);
    expect(new Set(rooms).size).toBe(2);
    const before = players.map((p) => getUserById(p.a.id)!);
    expect(getRoom(rooms[0]!)!.state!.config.startingBankroll).toBe(100);

    // One of each pair leaves.
    const byRoom = [...new Set(rooms)].map((r) => players.filter((_, i) => rooms[i] === r));
    const winners = byRoom.map(([w]) => w!);
    for (const [, loser] of byRoom) await lose(loser!, rooms[players.indexOf(loser!)]!);
    expect(players.map((p) => chips(p.a))).toEqual([1000, 1000, 1000, 1000]); // paid at the end only

    const next = nextEvent(winners[0]!.s, "tournament:matchReady", 4000);
    for (const w of winners) await list(w); // both back on the page
    const final = (await next).gameRoomId as string;
    await lose(winners[1]!, final);
    await waitFor(() => chips(winners[0]!.a) !== 1000, 4000);

    expect(chips(winners[0]!.a)).toBe(1200); // -100 + 300
    expect(chips(winners[1]!.a)).toBe(1000); // -100 + 100
    for (const [, loser] of byRoom) expect(chips(loser!.a)).toBe(900);
    expect(countTournamentWins(winners[0]!.a.id)).toBe(1);
    for (const [i, p] of players.entries()) {
      const now = getUserById(p.a.id)!;
      expect([now.rating, now.trophies, now.gamesPlayed]).toEqual([before[i]!.rating, before[i]!.trophies, before[i]!.gamesPlayed]);
    }
    const [t] = await list(players[0]!);
    expect(t).toMatchObject({ status: "finished", winner: { id: winners[0]!.a.id } });
    expect((await create(players[0]!)).err).toBeNull(); // free for the next one
  });

  it("someone who does not come to the match loses it", async () => {
    setTournamentTimesForTests({ noShowMs: 300 });
    const players = [await onPage(), await onPage(), await onPage(), await onPage()];
    const { data } = await create(players[0]!);
    for (const p of players.slice(1, 3)) await join(p, data.id);
    players[1]!.s.close();
    await new Promise((r) => setTimeout(r, 50));
    await join(players[3]!, data.id);
    await waitFor(() => false, 500).catch(() => {});
    const [t] = await list(players[0]!);
    const m = t.rounds[0].find((x: any) => x.players.some((q: any) => q.id === players[1]!.a.id));
    expect(m.winnerId).toBeTruthy();
    expect(m.winnerId).not.toBe(players[1]!.a.id);
  });

  it("after the time limit the player with more chips wins at the end of the round", async () => {
    setTournamentTimesForTests({ matchMs: 0 });
    const { players, ready } = await fullTournament();
    const gameRoomId = (await ready[0]!).gameRoomId as string;
    const room = getRoom(gameRoomId)!;
    const s = await connect(server.url);
    open.push(s);
    const state = room.state!;
    const current = players.find((p) => p.a.id === state.players[state.currentIndex]!.id)!;
    await ask(s, "subscribeCareerRoom", { roomId: gameRoomId, playerId: current.a.id, authToken: current.a.token });
    const card = (rank: number, n: number) => ({ id: `t:${n}`, rank, suit: "S" }) as any;
    state.turn = { playerId: current.a.id, upcards: { a: card(3, 1), b: card(9, 2) } };
    state.deck = [card(6, 3), ...state.deck];
    expect((await ask(s, "intent", { roomId: gameRoomId, intent: { type: "kouppi" } })).err).toBeNull();
    await waitFor(() => room.career!.settled, 8000);
    const [t] = await list(players.find((p) => p !== current)!);
    expect(match(t, current).winnerId ?? match(t, current).players.length).toBeTruthy();
    expect(t.rounds[0].find((m: any) => m.players.some((x: any) => x.id === current.a.id)).winnerId).toBe(current.a.id);
  }, 15_000);

  it("a cancelled tournament costs nothing", async () => {
    const { players, ready } = await fullTournament(200);
    await Promise.all(ready);
    const told = nextEvent(players[0]!.s, "tournament:cancelled", 1000);
    cancelTournaments(server.io);
    await told;
    expect(players.map((p) => chips(p.a))).toEqual([1000, 1000, 1000, 1000]);
    expect(await list(players[0]!)).toEqual([]);
  });

  it("starts only with players who can still pay", async () => {
    const [p, q, r, x] = [await onPage(), await onPage(), await onPage(), await onPage()];
    const { data } = await create(p);
    await join(q, data.id);
    await join(r, data.id);
    getRawDb().prepare("UPDATE users SET bankroll = 50 WHERE id = ?").run(q.a.id);
    await join(x, data.id);
    const [t] = await list(p);
    expect(t.status).toBe("open");
    expect(t.players.map((y: any) => y.id)).toEqual([p.a.id, r.a.id, x.a.id]);
  });

  it("the list never shows chips or connections", async () => {
    const p = await onPage();
    await create(p);
    expect(Object.keys((await list(p))[0].players[0]).sort()).toEqual(["avatarId", "id", "username"]);
  });
});
