/** Names, recovery codes, deletion, blocking and reports. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeDatabase, countRecoveryCodes, createMatch, createRecoveryCodes, createSession, createUser, deleteUser, getDatabase,
  countOpenReports, getPublicProfileById, getRawDb, getUserById, isNameTaken, listReports, nameKey, removeOldReports, resetPasswordWithCode, saveCrash, saveReport,
  setBlocked, setReportDone, validateCredentials, validateSession,
} from "../index.js";
import { runMigrations } from "../migrations.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-accounts-db-"));
beforeAll(() => {
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
});
afterAll(() => {
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
let n = 0;
const user = (name = `user_${++n}`) => createUser(name, "password123");

describe("names", () => {
  it("look-alikes have the same key", () => {
    const key = nameKey("Kapiras");
    for (const same of ["KAPIRAS", " kapiras ", "Ka pi ras", "K_a_p_i_r_a_s", "Kapiras.", "Kápiras", "Κapiras", "Kаpiras", "Ka\u200bpiras", "Ｋapiras"])
      expect(nameKey(same), same).toBe(key);
    for (const other of ["Kapira", "Kapiras2", "Maria"]) expect(nameKey(other)).not.toBe(key);
  });

  it("keeps names in Greek different from each other", () => {
    expect(nameKey("Μαρία")).not.toBe(nameKey("Γιώργος"));
    expect(nameKey("Γιώργος")).toBe(nameKey("γιωργοσ"));
  });

  it("a second account cannot take a look-alike", async () => {
    const u = await user("Look_Alike");
    await expect(user("lookalike")).rejects.toThrow("already taken");
    expect(isNameTaken("L o o k alike")).toBe(true);
    expect(isNameTaken("Look alike", u.id)).toBe(false);
    expect(isNameTaken("😀")).toBe(false);
  });

  it("existing accounts get their key, and none are lost", () => {
    const old = new Database(":memory:");
    getRawDb().prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get();
    old.exec("CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, bankroll INTEGER)");
    old.exec("CREATE TABLE matches (id TEXT)");
    old.exec("INSERT INTO users VALUES ('1', 'Old_Name', 5), ('2', 'oldname', 7)");
    runMigrations(old);
    runMigrations(old);
    expect(old.prepare("SELECT id, bankroll, username_key FROM users ORDER BY id").all()).toEqual([
      { id: "1", bankroll: 5, username_key: "oldname" },
      { id: "2", bankroll: 7, username_key: "oldname" },
    ]);
    old.close();
  });
});

describe("recovery codes", () => {
  it("set a new password once, and end every login", async () => {
    const u = await user();
    const session = createSession(u.id);
    const codes = createRecoveryCodes(u.id);
    expect(new Set(codes).size).toBe(8);
    expect(codes[0]).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    expect(JSON.stringify(getRawDb().prepare("SELECT * FROM recovery_codes").all())).not.toContain(codes[0]);

    expect(await resetPasswordWithCode(u.username, "AAAA-AAAA-AAAA-AAAA", "newpass1")).toBeNull();
    // Typed by hand: small letters, no dashes.
    expect((await resetPasswordWithCode(u.username, codes[0]!.toLowerCase().replaceAll("-", " "), "newpass1"))?.id).toBe(u.id);
    expect(await validateCredentials(u.username, "password123")).toBeNull();
    expect((await validateCredentials(u.username, "newpass1"))?.id).toBe(u.id);
    expect(validateSession(session.token)).toBeNull();
    expect(await resetPasswordWithCode(u.username, codes[0]!, "newpass2")).toBeNull();
    expect(countRecoveryCodes(u.id)).toBe(7);
  });

  it("new codes replace the old ones, and codes belong to one account", async () => {
    const a = await user(), b = await user();
    const [old] = createRecoveryCodes(a.id);
    const [fresh] = createRecoveryCodes(a.id);
    expect(await resetPasswordWithCode(a.username, old!, "newpass1")).toBeNull();
    expect(await resetPasswordWithCode(b.username, fresh!, "newpass1")).toBeNull();
    expect(countRecoveryCodes(a.id)).toBe(8);
  });
});

describe("private data", () => {
  it("other players do not see chips, earnings or login times", async () => {
    const profile = getPublicProfileById((await user()).id)!;
    for (const secret of ["bankroll", "totalEarnings", "lastLoginAt"]) expect(profile).not.toHaveProperty(secret);
    expect(profile).toHaveProperty("username");
  });

  it("deleting an account removes everything that names it", async () => {
    const a = await user("Gone_Player"), b = await user();
    createSession(a.id);
    createRecoveryCodes(a.id);
    createMatch({ player1Id: a.id, player2Id: b.id, player1RatingBefore: 1200, player2RatingBefore: 1200 });
    const db = getRawDb();
    db.prepare("INSERT INTO casual_sessions (id, room_code, started_at, ended_at) VALUES ('s', 'R', 1, 2)").run();
    db.prepare("INSERT INTO casual_session_players (session_id, user_id, display_name) VALUES ('s', ?, 'Gone_Player')").run(a.id);
    saveReport({ kind: "player", reporterId: a.id, reporterName: "Gone_Player", targetId: b.id, targetName: b.username, reason: "spam" });
    saveReport({ kind: "player", reporterId: b.id, reporterName: b.username, targetId: a.id, targetName: "Gone_Player", reason: "spam" });
    expect(deleteUser(a.id)).toBe(true);

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    for (const { name } of tables) {
      const text = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all());
      expect(text.includes(a.id) || text.includes("Gone_Player"), `left in ${name}`).toBe(false);
    }
    expect(getUserById(b.id)).not.toBeNull();
    expect((await user("Gone_Player")).username).toBe("Gone_Player");
  });
});

describe("blocking and reports", () => {
  it("a blocked account is signed out until it is unblocked", async () => {
    const u = await user();
    const session = createSession(u.id);
    expect(setBlocked(u.id, true)).toBe(true);
    expect(validateSession(session.token)).toBeNull();
    expect(getUserById(u.id)!.blockedAt).toBeGreaterThan(0);
    setBlocked(u.id, false);
    expect(getUserById(u.id)!.blockedAt).toBeNull();
  });

  it("reports are listed newest first, can be closed, and disappear after 90 days", () => {
    getRawDb().exec("DELETE FROM reports");
    const now = Date.now();
    const old = saveReport({ kind: "problem", details: "old" }, now - 91 * 86_400_000);
    const first = saveReport({ kind: "problem", details: "first", device: { screen: "390x844" } }, now - 5000);
    const second = saveReport({ kind: "player", targetName: "Bob", reason: "spam" }, now);
    expect(listReports().map((r) => r.id)).toEqual([second, first, old]);
    expect(listReports()[1]).toMatchObject({ details: "first", device: { screen: "390x844" }, done: false });
    setReportDone(first, true);
    expect(listReports()[1]!.done).toBe(true);
    removeOldReports(now);
    expect(listReports().map((r) => r.id)).toEqual([second, first]);
  });
});

describe("crashes", () => {
  it("the same crash is saved once until the owner has closed it", () => {
    getRawDb().exec("DELETE FROM reports");
    const first = saveCrash("Website", "TypeError: x is undefined");
    expect(first).toBeTruthy();
    expect(saveCrash("Website", "TypeError: x is undefined")).toBeNull();
    expect(saveCrash("Website", "TypeError: y is undefined")).toBeTruthy();
    expect(countOpenReports()).toEqual({ player: 0, problem: 0, crash: 2 });
    setReportDone(first!, true);
    expect(countOpenReports().crash).toBe(1);
    expect(saveCrash("Website", "TypeError: x is undefined")).toBeTruthy();
  });

  it("never fills the storage", () => {
    getRawDb().exec("DELETE FROM reports");
    for (let i = 0; i < 60; i++) saveCrash("Website", `Error ${i} ${"x".repeat(5000)}`);
    expect(countOpenReports().crash).toBe(50);
    expect(listReports()[0]!.details!.length).toBeLessThanOrEqual(2000);
  });
});
