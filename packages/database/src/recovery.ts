/** One-time recovery codes: the way back into an account without an email service. */
import { createHash, randomInt } from "node:crypto";
import bcrypt from "bcrypt";
import { getRawDb } from "./client.js";
import { getUserByUsername, SALT_ROUNDS, type User } from "./users.js";

const CODES = 8;
/** 32 signs without the ones that are easily confused: 0 and O, 1 and I. 16 of them make 80 random bits. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const newCode = () =>
  Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")).join("-");

/** The codes are long and random, so a fast hash is enough to keep them secret. */
const hashCode = (code: string) =>
  createHash("sha256").update(code.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");

/** Replace all codes of an account. The codes can be shown only now: only their hashes are kept. */
export function createRecoveryCodes(userId: string): string[] {
  const db = getRawDb();
  const codes = Array.from({ length: CODES }, newCode);
  db.transaction(() => {
    db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
    const insert = db.prepare("INSERT INTO recovery_codes (code_hash, user_id, created_at) VALUES (?, ?, ?)");
    for (const code of codes) insert.run(hashCode(code), userId, Date.now());
  })();
  return codes;
}

export function countRecoveryCodes(userId: string): number {
  const row = getRawDb().prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?").get(userId) as { n: number };
  return row.n;
}

/** Use up one code to set a new password. Ends every login of the account. Null when the code is wrong. */
export async function resetPasswordWithCode(username: string, code: string, password: string): Promise<User | null> {
  // Hash first, so that a wrong code takes as long as a right one.
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const db = getRawDb();
  const user = getUserByUsername(username);
  if (!user) return null;
  return db.transaction(() => {
    const used = db.prepare("DELETE FROM recovery_codes WHERE code_hash = ? AND user_id = ?").run(hashCode(code), user.id);
    if (!used.changes) return null;
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, user.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
    return user;
  })();
}
