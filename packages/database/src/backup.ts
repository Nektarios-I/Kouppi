/**
 * Encrypted backups of the cloud database.
 *
 * File layout: "KOUPPI1\n", 16 bytes salt, 12 bytes nonce, 16 bytes tag, then the
 * gzipped JSON contents encrypted with AES-256-GCM.
 */
import type { Client, InStatement } from "@libsql/client";
import crypto from "crypto";
import fs from "fs";
import zlib from "zlib";

type Value = string | number | null;
type Table = { name: string; sql: string; columns: string[]; rows: Value[][] };
type Backup = { createdAt: string; tables: Table[]; indexes: string[] };

const MAGIC = Buffer.from("KOUPPI1\n");
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const LIST = `SELECT type, name, sql FROM sqlite_master
  WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'
    AND name NOT LIKE 'libsql_%' AND name != 'kouppi_server' ORDER BY rowid`;

function keyFor(passphrase: string, salt: Buffer): Buffer {
  if (passphrase.length < 16) throw new Error("The backup passphrase must have at least 16 characters");
  return crypto.scryptSync(passphrase, salt, 32);
}

/** Copy everything into one encrypted file. Returns the number of rows per table. */
export async function backupCloud(client: Client, file: string, passphrase: string): Promise<Record<string, number>> {
  const salt = crypto.randomBytes(16);
  const key = keyFor(passphrase, salt);
  const objects = (await client.execute(LIST)).rows.map((r) => ({ type: String(r.type), name: String(r.name), sql: String(r.sql) }));
  const tables = objects.filter((o) => o.type === "table");
  if (!tables.some((t) => t.name === "users")) throw new Error("There is no KOUPPI data at this address");
  // One read transaction, so that a match being saved is either wholly in or wholly out.
  const results = await client.batch(tables.map((t) => `SELECT rowid AS _rid, * FROM ${quote(t.name)} ORDER BY rowid`), "read");
  const backup: Backup = {
    createdAt: new Date().toISOString(),
    indexes: objects.filter((o) => o.type === "index").map((o) => o.sql),
    tables: tables.map((t, i) => ({
      name: t.name,
      sql: t.sql,
      columns: results[i]!.columns.slice(1),
      rows: results[i]!.rows.map((row) => results[i]!.columns.map((_, c) => row[c] as Value)),
    })),
  };
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(zlib.gzipSync(JSON.stringify(backup))), cipher.final()]);
  fs.writeFileSync(file, Buffer.concat([MAGIC, salt, nonce, cipher.getAuthTag(), body]));
  return count(backup);
}

function open(file: string, passphrase: string): Backup {
  const data = fs.readFileSync(file);
  if (!data.subarray(0, 8).equals(MAGIC)) throw new Error("This is not a KOUPPI backup file");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFor(passphrase, data.subarray(8, 24)), data.subarray(24, 36));
  decipher.setAuthTag(data.subarray(36, 52));
  let packed: Buffer;
  try {
    packed = Buffer.concat([decipher.update(data.subarray(52)), decipher.final()]);
  } catch {
    throw new Error("Wrong passphrase, or the backup file is damaged");
  }
  return JSON.parse(zlib.gunzipSync(packed).toString("utf8")) as Backup;
}

const count = (backup: Backup) => Object.fromEntries(backup.tables.map((t) => [t.name, t.rows.length]));

/** Decrypt and read a backup without writing it anywhere. */
export function checkBackup(file: string, passphrase: string): Record<string, number> {
  return count(open(file, passphrase));
}

/** Put a backup into an empty database, then check that every row arrived. */
export async function restoreBackup(file: string, passphrase: string, client: Client): Promise<Record<string, number>> {
  const backup = open(file, passphrase);
  if ((await client.execute(LIST)).rows.length > 0) throw new Error("The target database is not empty");
  // Tables are listed parents first, so foreign keys hold at every step.
  const statements: InStatement[] = backup.tables.map((t) => t.sql);
  for (const t of backup.tables) {
    const sql = `INSERT INTO ${quote(t.name)} (rowid, ${t.columns.map(quote).join(", ")}) VALUES (${"?, ".repeat(t.columns.length)}?)`;
    for (const row of t.rows) statements.push({ sql, args: row });
  }
  await client.batch([...statements, ...backup.indexes], "write");
  const expected = count(backup);
  for (const [table, rows] of Object.entries(expected)) {
    const found = Number((await client.execute(`SELECT count(*) AS c FROM ${quote(table)}`)).rows[0]!.c);
    if (found !== rows) throw new Error(`${table}: expected ${rows} rows, found ${found}`);
  }
  return expected;
}
