/**
 * What the later features store: ranked tables for 3 to 6, seasons, tournaments and
 * notification devices. Rule choices: docs/LATER_FEATURES.md.
 */
import { v4 as uuidv4 } from "uuid";
import { getRawDb } from "./client.js";
import { calculateNewRating, calculateTrophyChange } from "./rating.js";

export const LATER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS table_matches (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  ante_id TEXT NOT NULL,
  rounds INTEGER NOT NULL,
  seconds INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS table_match_players (
  match_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  placement INTEGER NOT NULL,
  chips INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  trophies INTEGER NOT NULL,
  PRIMARY KEY (match_id, user_id),
  FOREIGN KEY (match_id) REFERENCES table_matches(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_table_match_players_user ON table_match_players(user_id);

CREATE TABLE IF NOT EXISTS season_scores (
  season TEXT NOT NULL,
  user_id TEXT NOT NULL,
  points INTEGER NOT NULL,
  matches INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  PRIMARY KEY (season, user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tournament_results (
  id TEXT PRIMARY KEY,
  finished_at INTEGER NOT NULL,
  size INTEGER NOT NULL,
  entry INTEGER NOT NULL,
  winner_id TEXT,
  runner_up_id TEXT,
  FOREIGN KEY (winner_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (runner_up_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS push_devices (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  language TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id);
`;

// --- Ranked tables -----------------------------------------------------------------

/**
 * Rating and trophy changes at one table: every pair is a small match (more chips wins, equal
 * chips is a draw) and the changes are averaged, so a match counts once whatever its size.
 */
export function tableChanges(
  players: { rating: number; gamesPlayed: number; chips: number }[],
  /** How much the pair counts, from 0 to 1. */
  share: (i: number, j: number) => number
): { rating: number; trophies: number }[] {
  return players.map((me, i) => {
    let rating = 0;
    let trophies = 0;
    players.forEach((other, j) => {
      if (i === j) return;
      const score = me.chips === other.chips ? 0.5 : me.chips > other.chips ? 1 : 0;
      const part = share(i, j) / (players.length - 1);
      rating += part * (calculateNewRating(me.rating, other.rating, score, me.gamesPlayed) - me.rating);
      if (score !== 0.5) trophies += part * calculateTrophyChange(me.rating, other.rating, score === 1);
    });
    // "+ 0" turns -0 into 0
    return { rating: Math.round(rating) + 0, trophies: Math.round(trophies) + 0 };
  });
}

export function saveTableMatch(match: {
  anteId: string;
  rounds: number;
  seconds: number;
  players: { userId: string; placement: number; chips: number; rating: number; trophies: number }[];
}): void {
  const db = getRawDb();
  const id = uuidv4();
  db.prepare("INSERT INTO table_matches (id, created_at, ante_id, rounds, seconds) VALUES (?, ?, ?, ?, ?)")
    .run(id, Date.now(), match.anteId, match.rounds, match.seconds);
  const add = db.prepare(
    "INSERT INTO table_match_players (match_id, user_id, placement, chips, rating, trophies) VALUES (?, ?, ?, ?, ?, ?)"
  );
  for (const p of match.players) add.run(id, p.userId, p.placement, p.chips, p.rating, p.trophies);
}

// --- Seasons -----------------------------------------------------------------------

/** Fewer matches than this: no medal. */
export const MATCHES_FOR_MEDAL = 5;

const cyprusMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Nicosia", year: "numeric", month: "2-digit" });

/** A season is a calendar month in Cyprus, written like 2027-01. */
export function seasonOf(ms: number): string {
  const parts = Object.fromEntries(cyprusMonth.formatToParts(ms).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}`;
}

export function previousSeason(season: string): string {
  const [year, month] = season.split("-").map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

export function recordSeasonResult(userId: string, points: number, won: boolean, now = Date.now()): void {
  getRawDb()
    .prepare(
      `INSERT INTO season_scores (season, user_id, points, matches, wins) VALUES (@season, @userId, MAX(0, @points), 1, @won)
       ON CONFLICT(season, user_id) DO UPDATE SET
         points = MAX(0, points + @points), matches = matches + 1, wins = wins + @won`
    )
    .run({ season: seasonOf(now), userId, points, won: won ? 1 : 0 });
}

export type SeasonRow = { id: string; username: string; avatarId: string; points: number; matches: number; wins: number };

export function getSeasonRanking(season: string, limit = 100): SeasonRow[] {
  return getRawDb()
    .prepare(
      `SELECT u.id, u.username, u.avatar_emoji AS avatarId, s.points, s.matches, s.wins
       FROM season_scores s JOIN users u ON u.id = s.user_id
       WHERE s.season = ? AND u.blocked_at IS NULL
       ORDER BY s.points DESC, s.wins DESC, s.matches ASC, u.username_key
       LIMIT ?`
    )
    .all(season, limit) as SeasonRow[];
}

/** The first three with enough matches. */
export const seasonWinners = (season: string): SeasonRow[] =>
  getSeasonRanking(season, 1000).filter((r) => r.matches >= MATCHES_FOR_MEDAL && r.points > 0).slice(0, 3);

/** Medals from finished seasons, newest first. */
export function getSeasonMedals(userId: string, now = Date.now()): { season: string; place: number }[] {
  const seasons = getRawDb()
    .prepare("SELECT season FROM season_scores WHERE user_id = ? AND season < ? AND matches >= ? ORDER BY season DESC")
    .all(userId, seasonOf(now), MATCHES_FOR_MEDAL) as { season: string }[];
  return seasons.flatMap(({ season }) => {
    const place = seasonWinners(season).findIndex((r) => r.id === userId) + 1;
    return place ? [{ season, place }] : [];
  });
}

// --- Tournaments -------------------------------------------------------------------

export function saveTournamentResult(t: { size: number; entry: number; winnerId: string; runnerUpId: string }): void {
  getRawDb()
    .prepare("INSERT INTO tournament_results (id, finished_at, size, entry, winner_id, runner_up_id) VALUES (?, ?, ?, ?, ?, ?)")
    .run(uuidv4(), Date.now(), t.size, t.entry, t.winnerId, t.runnerUpId);
}

export function countTournamentWins(userId: string): number {
  return (getRawDb().prepare("SELECT COUNT(*) AS n FROM tournament_results WHERE winner_id = ?").get(userId) as { n: number }).n;
}

// --- Notifications -----------------------------------------------------------------

export type PushDevice = { endpoint: string; p256dh: string; auth: string; language: "en" | "el" };
const MAX_DEVICES = 5;

/** A device belongs to whoever turned notifications on last; only the newest five are kept. */
export function savePushDevice(userId: string, d: PushDevice, now = Date.now()): void {
  const db = getRawDb();
  db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO push_devices (endpoint, user_id, p256dh, auth, language, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(d.endpoint, userId, d.p256dh, d.auth, d.language, now);
    for (const old of getPushDevices(userId).slice(MAX_DEVICES)) removePushDevice(old.endpoint);
  })();
}

export function getPushDevices(userId: string): PushDevice[] {
  return getRawDb()
    .prepare("SELECT endpoint, p256dh, auth, language FROM push_devices WHERE user_id = ? ORDER BY created_at DESC, rowid DESC")
    .all(userId) as PushDevice[];
}

/** With a user: only when the device is theirs. */
export function removePushDevice(endpoint: string, userId?: string): void {
  getRawDb().prepare("DELETE FROM push_devices WHERE endpoint = ? AND (? IS NULL OR user_id = ?)").run(endpoint, userId ?? null, userId ?? null);
}
