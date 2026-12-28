/** What ranked tables, seasons, tournaments and notifications store. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  calculateNewRating, calculateTrophyChange, closeDatabase, countPairMatches, countTournamentWins, createUser,
  deleteUser, getDatabase, getPushDevices, getRawDb, getSeasonMedals, getSeasonRanking, previousSeason,
  recordSeasonResult, removePushDevice, savePushDevice, saveTableMatch, saveTournamentResult, seasonOf, tableChanges,
} from "../index.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-later-"));
let n = 0;
const user = async () => (await createUser(`later_${++n}`, "password123")).id;

beforeAll(() => {
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
});
afterAll(() => {
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("rating at a table of 3 to 6", () => {
  const p = (rating: number, chips: number, gamesPlayed = 50) => ({ rating, chips, gamesPlayed });

  it("with two players it is exactly the two-player result", () => {
    const [a, b] = tableChanges([p(1250, 20), p(1180, -20)], () => 1);
    expect(a).toEqual({ rating: calculateNewRating(1250, 1180, 1, 50) - 1250, trophies: calculateTrophyChange(1250, 1180, true) });
    expect(b).toEqual({ rating: calculateNewRating(1180, 1250, 0, 50) - 1180, trophies: calculateTrophyChange(1180, 1250, false) });
  });

  it("one match counts as one match: first gains, last loses, the middle hardly moves", () => {
    const [first, middle, last] = tableChanges([p(1200, 150), p(1200, -50), p(1200, -100)], () => 1);
    expect(first).toEqual({ rating: 12, trophies: 30 });
    expect(middle).toEqual({ rating: 0, trophies: 0 });
    expect(last).toEqual({ rating: -12, trophies: -30 });
  });

  it("equal chips are a draw between those two", () => {
    const [, b, c] = tableChanges([p(1200, 200), p(1200, -100), p(1200, -100)], () => 1);
    expect(b).toEqual(c);
    expect(b!.trophies).toBe(-15);
  });

  it("a pair that does not count is left out", () => {
    const [a, b, c] = tableChanges([p(1200, 50), p(1200, 0), p(1200, -50)], (i, j) => (i + j === 1 ? 0 : 1));
    expect([a!.trophies, b!.trophies, c!.trophies]).toEqual([15, 15, -30]);
  });
});

describe("table matches", () => {
  it("count as meetings of every pair, and disappear with the account", async () => {
    const [a, b, c] = [await user(), await user(), await user()];
    const row = (userId: string, chips: number) => ({ userId, placement: 1, chips, rating: 1, trophies: 1 });
    saveTableMatch({ anteId: "bronze-1", rounds: 9, seconds: 100, players: [row(a, 40), row(b, -10), row(c, -30)] });
    expect(countPairMatches(a, c, 0)).toBe(1);
    expect(countPairMatches(a, c, Date.now() + 1000)).toBe(0);
    deleteUser(c);
    expect(getRawDb().prepare("SELECT COUNT(*) AS n FROM table_match_players WHERE user_id = ?").get(c)).toEqual({ n: 0 });
  });
});

describe("seasons", () => {
  const at = (iso: string) => Date.parse(iso);

  it("are calendar months in Cyprus", () => {
    expect(seasonOf(at("2027-01-31T21:59:00Z"))).toBe("2027-01");
    expect(seasonOf(at("2027-01-31T22:00:00Z"))).toBe("2027-02"); // midnight in Cyprus, winter time
    expect(seasonOf(at("2027-07-31T21:00:00Z"))).toBe("2027-08"); // midnight in Cyprus, summer time
    expect(previousSeason("2027-01")).toBe("2026-12");
  });

  it("add up points, never below zero, and rank by points, wins, fewer matches", async () => {
    const [a, b, c] = [await user(), await user(), await user()];
    const when = at("2027-03-10T12:00:00Z");
    recordSeasonResult(a, -30, false, when);
    recordSeasonResult(a, 30, true, when);
    recordSeasonResult(b, 15, true, when);
    recordSeasonResult(b, 15, true, when);
    recordSeasonResult(c, 25, true, when);
    expect(getSeasonRanking("2027-03").map((r) => [r.id, r.points, r.wins, r.matches])).toEqual([
      [b, 30, 2, 2], [a, 30, 1, 2], [c, 25, 1, 1],
    ]);
    expect(getSeasonRanking("2027-04")).toEqual([]);
  });

  it("give medals for finished seasons only, after 5 matches", async () => {
    const [a, b] = [await user(), await user()];
    const when = at("2027-05-10T12:00:00Z");
    for (let i = 0; i < 5; i++) recordSeasonResult(a, 10, true, when);
    recordSeasonResult(b, 90, true, when); // more points, too few matches
    expect(getSeasonMedals(a, when)).toEqual([]);
    expect(getSeasonMedals(a, at("2027-06-01T12:00:00Z"))).toEqual([{ season: "2027-05", place: 1 }]);
    expect(getSeasonMedals(b, at("2027-06-01T12:00:00Z"))).toEqual([]);
  });

  it("do not show blocked players", async () => {
    const a = await user();
    recordSeasonResult(a, 10, true, at("2027-09-10T12:00:00Z"));
    getRawDb().prepare("UPDATE users SET blocked_at = 1 WHERE id = ?").run(a);
    expect(getSeasonRanking("2027-09")).toEqual([]);
  });
});

describe("tournaments", () => {
  it("remember who won", async () => {
    const [a, b] = [await user(), await user()];
    saveTournamentResult({ size: 4, entry: 100, winnerId: a, runnerUpId: b });
    expect([countTournamentWins(a), countTournamentWins(b)]).toEqual([1, 0]);
    deleteUser(b);
    expect(countTournamentWins(a)).toBe(1);
  });
});

describe("notification devices", () => {
  const device = (i: number | string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${i}`, p256dh: "k", auth: "a", language: "en" as const });

  it("keep the newest five, move with the person using the device, and go with the account", async () => {
    const [a, b] = [await user(), await user()];
    for (let i = 0; i < 6; i++) savePushDevice(a, device(i), 1000 + i);
    expect(getPushDevices(a).map((d) => d.endpoint.at(-1))).toEqual(["5", "4", "3", "2", "1"]);
    savePushDevice(b, device(5));
    expect(getPushDevices(a)).toHaveLength(4);
    removePushDevice(device(4).endpoint, b); // not theirs
    expect(getPushDevices(a)).toHaveLength(4);
    removePushDevice(device(4).endpoint, a);
    expect(getPushDevices(a)).toHaveLength(3);
    deleteUser(a);
    expect(getPushDevices(a)).toEqual([]);
  });
});

it("an existing database gets the new tables and keeps its accounts", async () => {
  const file = path.join(dir, "old.db");
  closeDatabase();
  getDatabase(file);
  const id = await user();
  const tables = ["table_match_players", "table_matches", "season_scores", "tournament_results", "push_devices"];
  for (const t of tables) getRawDb().exec(`DROP TABLE ${t}`);
  const before = getRawDb().prepare("SELECT * FROM users").all();
  closeDatabase();
  getDatabase(file);
  expect(getRawDb().prepare("SELECT * FROM users").all()).toEqual(before);
  recordSeasonResult(id, 5, true);
  expect(getSeasonRanking(seasonOf(Date.now()))).toHaveLength(1);
});
