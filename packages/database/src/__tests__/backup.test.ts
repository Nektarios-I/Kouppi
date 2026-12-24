import { afterAll, beforeAll, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  backupCloud, checkBackup, closeDatabase, connectCloud, createSession, createUser, creditBankroll,
  getUserById, isDatabaseReady, restoreBackup, startCloudDatabase, validateCredentials,
} from "../index.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-backup-"));
const cloudAt = (name: string) => connectCloud(`file:${path.join(dir, name).replace(/\\/g, "/")}`);
const file = path.join(dir, "backup.enc");
const PASS = "a long passphrase for tests";
let userId = "";

async function ready(name: string) {
  const running = startCloudDatabase({ client: cloudAt(name), pushMs: 5, retryMs: 20 });
  while (!isDatabaseReady()) await new Promise((r) => setTimeout(r, 5));
  return running;
}

beforeAll(async () => {
  closeDatabase();
  const running = await ready("live.db");
  const user = await createUser("Despina", "password123");
  userId = user.id;
  creditBankroll(user.id, 321);
  createSession(user.id);
  await running.stop();
  await backupCloud(cloudAt("live.db"), file, PASS);
});
afterAll(() => {
  closeDatabase();
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // Windows keeps the files of open connections; they are only in the temp folder.
  }
});

it("a backup file reveals nothing without the passphrase", () => {
  const raw = fs.readFileSync(file).toString("latin1");
  expect(raw).not.toMatch(/Despina|SQLite|CREATE TABLE/);
  expect(() => checkBackup(file, "wrong passphrase here")).toThrow(/passphrase/i);
  expect(() => checkBackup(file, PASS)).not.toThrow();
});

it("a damaged file is refused", () => {
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 20]! ^= 1;
  fs.writeFileSync(`${file}.bad`, bytes);
  expect(() => checkBackup(`${file}.bad`, PASS)).toThrow();
});

it("a server can start from a restored backup, and players can log in", async () => {
  await restoreBackup(file, PASS, cloudAt("restored.db"));
  const running = await ready("restored.db");
  expect(getUserById(userId)!.bankroll).toBe(1000 + 321);
  expect((await validateCredentials("despina", "password123"))?.id).toBe(userId);
  await running.stop();
});

it("never overwrites a database that already has players", async () => {
  await expect(restoreBackup(file, PASS, cloudAt("live.db"))).rejects.toThrow(/not empty/i);
});

it("refuses a short passphrase and an empty source", async () => {
  await expect(backupCloud(cloudAt("live.db"), `${file}.x`, "short")).rejects.toThrow(/passphrase/i);
  await expect(backupCloud(cloudAt("nothing.db"), `${file}.x`, PASS)).rejects.toThrow(/no KOUPPI data/i);
});
