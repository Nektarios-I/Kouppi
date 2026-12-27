/** Career ranking: the loser loses, new players move fast, farming does not pay. */
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server } from "socket.io";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase, createUser, getDatabase, getPlayerMatches, getRawDb, getRewardPublicState,
  getUserById, onMatchFinished,
} from "@kouppi/database";
import {
  cleanupRoom, createCareerRoom, handleCareerGameEnd, markRoomInGame, type CareerPlayer,
} from "../../src/career/careerRoomManager.js";

const file = path.join(os.tmpdir(), `kouppi-ranking-${process.pid}-${Date.now()}.db`);
let io: Server;
let n = 0;

beforeAll(() => {
  process.env.DATABASE_PATH = file;
  process.env.JWT_SECRET = "ranking-test-secret";
  closeDatabase();
  getDatabase(file);
  io = new Server(createServer());
});
afterAll(() => {
  io.close();
  closeDatabase();
  fs.rmSync(file, { force: true });
});

async function user(rating = 1200, gamesPlayed = 0, trophies = 500) {
  const u = await createUser(`rank_${++n}`, "password123");
  getRawDb().prepare("UPDATE users SET rating = ?, games_played = ?, trophies = ? WHERE id = ?").run(rating, gamesPlayed, trophies, u.id);
  return getUserById(u.id)!;
}
type User = Awaited<ReturnType<typeof user>>;

function seat(u: User): CareerPlayer {
  const now = getUserById(u.id)!;
  return {
    odlayerId: u.id, odlayerName: u.username, odlating: now.rating, odankroll: now.bankroll, odocketId: `s-${u.id}`,
    userId: u.id, username: u.username, rating: now.rating, bankroll: now.bankroll, socketId: `s-${u.id}`,
    avatarId: "portrait-01", joinedAt: Date.now(), ready: false,
  };
}

/** One finished match; returns what changed for both. */
function play(winner: User, loser: User) {
  const before = [getUserById(winner.id)!, getUserById(loser.id)!] as const;
  const room = createCareerRoom("bronze-1")!;
  room.players.push(seat(winner), seat(loser));
  const gameId = `career-game-${++n}`;
  markRoomInGame(room.id, gameId);
  const result = (u: User, chipsWon: number) => ({
    userId: u.id, chipsWon, finalBankroll: 100 + chipsWon, handsPlayed: 5, handsWon: chipsWon > 0 ? 3 : 2,
  });
  handleCareerGameEnd(gameId, [result(winner, 20), result(loser, -20)] as any, io);
  cleanupRoom(room.id);
  const after = [getUserById(winner.id)!, getUserById(loser.id)!] as const;
  const change = (i: 0 | 1) => ({ trophies: after[i].trophies - before[i].trophies, rating: after[i].rating - before[i].rating });
  return { winner: change(0), loser: change(1) };
}

describe("trophies and rating", () => {
  it("the winner gains trophies and the loser loses them", async () => {
    const r = play(await user(), await user());
    expect(r.winner.trophies).toBeGreaterThan(0);
    expect(r.loser.trophies).toBeLessThan(0);
  });

  it("trophies never go below zero", async () => {
    const loser = await user(1200, 0, 5);
    play(await user(), loser);
    expect(getUserById(loser.id)!.trophies).toBe(0);
  });

  it("ratings move faster during the first 30 matches", async () => {
    expect(play(await user(1200, 0), await user(1200, 0)).winner.rating).toBe(20);
    expect(play(await user(1200, 29), await user(1200, 0)).winner.rating).toBe(20);
    expect(play(await user(1200, 30), await user(1200, 0)).winner.rating).toBe(12);
  });

  it("a very unequal match changes chips but not the ranking", async () => {
    const strong = await user(1700), weak = await user(1200);
    const r = play(strong, weak);
    expect(r).toEqual({ winner: { trophies: 0, rating: 0 }, loser: { trophies: 0, rating: 0 } });
    expect(getUserById(weak.id)!.bankroll).toBe(980);
    expect(getPlayerMatches(strong.id)).toHaveLength(1);
  });

  it("the same two players earn less and less on one day", async () => {
    const a = await user(), b = await user();
    const gains = [1, 2, 3, 4, 5].map(() => {
      getRawDb().prepare("UPDATE users SET rating = 1200, games_played = 0 WHERE id IN (?, ?)").run(a.id, b.id);
      return play(a, b).winner;
    });
    expect(gains.map((g) => g.rating)).toEqual([20, 20, 10, 5, 0]);
    expect(gains[4]!.trophies).toBe(0);
    // A different opponent still counts in full.
    expect(play(a, await user()).winner.rating).toBe(20);
  });
});

describe("missions from casual rooms", () => {
  let u: User;
  let event = 0;
  beforeEach(async () => {
    u = await user();
  });
  /** Replaces the first weekly mission, because missions are drawn at random. */
  const giveMission = (definition: string, target: number) => {
    getRewardPublicState(u.id);
    getRawDb()
      .prepare("UPDATE reward_mission_slots SET definition_id = ?, target = ?, progress = 0 WHERE user_id = ? AND period_type = 'weekly' AND slot_index = 0")
      .run(definition, target, u.id);
  };
  const progress = () =>
    (getRawDb()
      .prepare("SELECT progress FROM reward_mission_slots WHERE user_id = ? AND period_type = 'weekly' AND slot_index = 0")
      .get(u.id) as { progress: number }).progress;
  const casual = (won: boolean, handsPlayed = 10) =>
    onMatchFinished({ eventId: `casual-${++event}`, userId: u.id, mode: "multiplayer", placement: 1, chipsWon: 500, potWon: 500, won, handsPlayed });

  it("winning against friends never counts as a win", () => {
    giveMission("w_win_5", 5);
    casual(true);
    expect(progress()).toBe(0);
  });

  it("only real games count, and at most three a day", () => {
    giveMission("w_play_10", 10);
    casual(false, 2);
    expect(progress()).toBe(0);
    for (let i = 0; i < 6; i++) casual(false);
    expect(progress()).toBe(3);
  });
});
