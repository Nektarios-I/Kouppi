import type Database from "better-sqlite3";
import { ACCOUNT_SCHEMA_SQL, CASUAL_SCHEMA_SQL, FRIENDS_SCHEMA_SQL } from "./schema.js";
import { nameKey } from "./names.js";
import { REWARD_SCHEMA_SQL } from "./rewards/schema.js";
import { LATER_SCHEMA_SQL } from "./later.js";

function ensureColumn(db: Database.Database, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

/** Apply idempotent schema migrations for existing databases. */
export function runMigrations(db: Database.Database): void {
  const userCols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  const colNames = new Set(userCols.map((c) => c.name));

  if (!colNames.has("casual_games_played")) {
    db.exec("ALTER TABLE users ADD COLUMN casual_games_played INTEGER NOT NULL DEFAULT 0");
  }
  if (!colNames.has("casual_mvp_count")) {
    db.exec("ALTER TABLE users ADD COLUMN casual_mvp_count INTEGER NOT NULL DEFAULT 0");
  }

  ensureColumn(db, "users", "username_key", "username_key TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "users", "blocked_at", "blocked_at INTEGER");
  // Not unique: accounts made before this rule may look alike, and they keep their names.
  const withoutKey = db.prepare("SELECT id, username FROM users WHERE username_key = ''").all() as { id: string; username: string }[];
  const setKey = db.prepare("UPDATE users SET username_key = ? WHERE id = ?");
  for (const u of withoutKey) setKey.run(nameKey(u.username), u.id);

  db.exec(ACCOUNT_SCHEMA_SQL);
  db.exec(CASUAL_SCHEMA_SQL);
  db.exec(FRIENDS_SCHEMA_SQL);
  db.exec(REWARD_SCHEMA_SQL);
  db.exec(LATER_SCHEMA_SQL);

  for (const column of [
    "player1_hands_played",
    "player1_hands_won",
    "player2_hands_played",
    "player2_hands_won",
  ]) {
    ensureColumn(db, "matches", column, `${column} INTEGER NOT NULL DEFAULT 0`);
  }

  // Reward columns added after initial reward_user_state create
  ensureColumn(db, "reward_user_state", "mission_reroll_tokens", "mission_reroll_tokens INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "reward_user_state", "shistri_declared_total", "shistri_declared_total INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "reward_user_state", "shistri_won_total", "shistri_won_total INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "reward_user_state", "bets_placed_total", "bets_placed_total INTEGER NOT NULL DEFAULT 0");
}
