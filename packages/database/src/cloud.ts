/**
 * Permanent storage in Turso (libsql), without slowing the game down.
 *
 * The game keeps using a fast in-memory SQLite database. It is loaded from the cloud
 * when the server starts, and every committed change is copied back in the background.
 * Waiting for the cloud on each write was measured at 1-2 seconds per match result,
 * during which no table on the server could move.
 *
 * - Triggers record which rows changed, inside the same transaction as the change, so a
 *   rolled-back change is never sent and a committed one is sent whole.
 * - One server at a time owns the data (table `kouppi_server`). Every write to the cloud
 *   checks this, so during a deploy the old server cannot overwrite the new one's data.
 */
import { createClient, type Client, type InStatement } from "@libsql/client";
import type Database from "better-sqlite3";
import { randomUUID } from "crypto";
import { closeDatabase, openMemoryDatabase, setDatabase, setDatabasePaused } from "./client.js";
import { runMigrations } from "./migrations.js";

export type LostReason = "handover" | "taken";

export interface CloudDatabaseOptions {
  client: Client;
  /** Called when another server takes the data, before the last changes are sent. */
  onLost?: (reason: LostReason) => void;
  /** How often this server says it is alive. */
  beatMs?: number;
  /** Pause account actions after this long without contact. Must be below staleMs. */
  suspendMs?: number;
  /** Another server may take over after this long without a sign of life. */
  staleMs?: number;
  /** How often to look for changes to send. */
  pushMs?: number;
  /** Pause between attempts while not in charge of the data. */
  retryMs?: number;
}

export interface CloudDatabase {
  /** Send the last changes, give up ownership and close. */
  stop(): Promise<void>;
}

type Row = Record<string, unknown>;
type Change = { seq: number; tbl: string; rid: number; deleted: number };

const PAGE = 500;
const NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

class LostOwnership extends Error {}

/** Open a connection to Turso, or to a `file:` database in tests. */
export function connectCloud(url: string, authToken?: string): Client {
  return createClient({
    url,
    authToken,
    // Without a limit, a connection that hangs would never be retried.
    fetch: (request: Request) => fetch(request, { signal: AbortSignal.timeout(8_000) }),
  });
}

export function startCloudDatabase(options: CloudDatabaseOptions): CloudDatabase {
  const { client, onLost } = options;
  const beatMs = options.beatMs ?? 5_000;
  const suspendMs = options.suspendMs ?? 10_000;
  const staleMs = options.staleMs ?? 15_000;
  const pushMs = options.pushMs ?? 100;
  const retryMs = options.retryMs ?? 1_000;

  const me = randomUUID();
  let db: Database.Database | null = null;
  let stopping = false;
  let lastContact = 0;
  let lastError = "";

  /** Fails the whole batch when another server owns the data. */
  const stillMine: InStatement = {
    sql: `UPDATE kouppi_server SET owner = CASE WHEN owner = ? THEN owner END, beat = ${NOW} WHERE id = 1 RETURNING wanted`,
    args: [me],
  };

  /** Write to the cloud if this server still owns the data. Returns who asked to take over. */
  async function writeAsOwner(statements: InStatement[]): Promise<string | null> {
    const startedAt = Date.now();
    try {
      const [mine] = await client.batch([stillMine, ...statements], "write");
      lastContact = startedAt;
      return (mine!.rows[0]?.wanted as string | null) ?? null;
    } catch (error) {
      if (message(error).includes("kouppi_server.owner")) throw new LostOwnership();
      throw error;
    }
  }

  function report(error: unknown) {
    const text = message(error);
    if (text !== lastError) console.error("[Database] Cloud problem:", text);
    lastError = text;
  }

  async function claim(first: boolean): Promise<boolean> {
    await client.execute(
      `CREATE TABLE IF NOT EXISTS kouppi_server (id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT NOT NULL, beat INTEGER NOT NULL, wanted TEXT)`
    );
    const results = await client.batch(
      [
        `INSERT OR IGNORE INTO kouppi_server (id, owner, beat) VALUES (1, '', 0)`,
        {
          sql: `UPDATE kouppi_server SET owner = ?, beat = ${NOW}, wanted = NULL
                WHERE id = 1 AND (owner IN ('', ?) OR beat < ${NOW} - ?)`,
          args: [me, me, staleMs],
        },
        // Only a server that has just started may ask; the old one must not ask back.
        {
          sql: `UPDATE kouppi_server SET wanted = ? WHERE id = 1 AND owner != ? AND ?`,
          args: [me, me, first ? 1 : 0],
        },
      ],
      "write"
    );
    return results[1]!.rowsAffected === 1;
  }

  /** Bring the cloud tables up to date, then copy everything into a new local database. */
  async function load(): Promise<Database.Database> {
    const local = openMemoryDatabase();
    try {
      const objects = local
        .prepare(
          `SELECT type, name, sql FROM sqlite_master
           WHERE type IN ('table', 'index') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index', rowid`
        )
        .all() as { type: string; name: string; sql: string }[];
      const tables = objects.filter((o) => o.type === "table").map((o) => o.name);
      const existing = new Set(
        (await client.execute("SELECT name FROM sqlite_master")).rows.map((r) => String(r.name))
      );
      const changes: string[] = objects.filter((o) => !existing.has(o.name) && o.type === "table").map((o) => o.sql);
      const known = tables.filter((t) => existing.has(t));
      const infos = await Promise.all(
        known.map((t) => client.execute(`SELECT name FROM pragma_table_info('${t}')`))
      );
      for (const [i, table] of known.entries()) {
        const have = new Set(infos[i]!.rows.map((r) => String(r.name)));
        for (const c of columnsOf(local, table).filter((c) => !have.has(c.name))) {
          const rule = `${c.notnull ? " NOT NULL" : ""}${c.dflt_value === null ? "" : ` DEFAULT ${c.dflt_value}`}`;
          changes.push(`ALTER TABLE ${quote(table)} ADD COLUMN ${quote(c.name)} ${c.type}${rule}`);
        }
      }
      changes.push(...objects.filter((o) => !existing.has(o.name) && o.type === "index").map((o) => o.sql));
      await writeAsOwner(changes);

      local.pragma("foreign_keys = OFF");
      const copy = async (table: string) => {
        const names = columnsOf(local, table).map((c) => quote(c.name));
        const insert = local.prepare(
          `INSERT INTO ${quote(table)} (rowid, ${names.join(", ")}) VALUES (${"?, ".repeat(names.length)}?)`
        );
        for (let after = 0, more = true; more; ) {
          const page = await client.execute({
            sql: `SELECT rowid AS _rid, ${names.join(", ")} FROM ${quote(table)} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`,
            args: [after],
          });
          local.transaction(() => {
            for (const row of page.rows) insert.run(...page.columns.map((_, i) => row[i]));
          })();
          more = page.rows.length === PAGE;
          if (more) after = Number(page.rows[PAGE - 1]!._rid);
          if (Date.now() - lastContact > beatMs) await writeAsOwner([]);
        }
      };
      await Promise.all(tables.map(copy));
      local.pragma("foreign_keys = ON");
      recordChanges(local, tables);
      runMigrations(local); // a migration that rewrites data must see the loaded rows
      return local;
    } catch (error) {
      local.close();
      throw error;
    }
  }

  /** Read everything not sent yet as one consistent set of statements. */
  function pending(source: Database.Database): { last: number; statements: InStatement[] } {
    return source.transaction(() => {
      const changes = source.prepare("SELECT * FROM _changes ORDER BY seq").all() as Change[];
      if (!changes.length) return { last: 0, statements: [] };
      const rows = new Map<string, Change>();
      for (const c of changes) {
        const key = `${c.tbl}:${c.rid}`;
        rows.set(key, { ...c, deleted: c.deleted || rows.get(key)?.deleted || 0 });
      }
      const order = tableNames(source);
      const sorted = [...rows.values()].sort((a, b) => order.indexOf(a.tbl) - order.indexOf(b.tbl));
      const statements: InStatement[] = sorted
        .filter((c) => c.deleted)
        .reverse() // children before parents
        .map((c) => ({ sql: `DELETE FROM ${quote(c.tbl)} WHERE rowid = ?`, args: [c.rid] }));
      for (const c of sorted) {
        const row = source.prepare(`SELECT * FROM ${quote(c.tbl)} WHERE rowid = ?`).get(c.rid) as Row | undefined;
        if (!row) continue;
        const names = Object.keys(row).map(quote);
        statements.push({
          sql: `INSERT INTO ${quote(c.tbl)} (rowid, ${names.join(", ")}) VALUES (${"?, ".repeat(names.length)}?)
                ON CONFLICT DO UPDATE SET ${names.map((c) => `${c} = excluded.${c}`).join(", ")}`,
          args: [c.rid, ...(Object.values(row) as (string | number | null)[])],
        });
      }
      return { last: changes[changes.length - 1]!.seq, statements };
    })();
  }

  /** Close the local database, then send its last changes and pass ownership on. */
  async function release(source: Database.Database, next: string): Promise<void> {
    const { statements } = pending(source);
    closeDatabase();
    db = null;
    const pass: InStatement = { sql: `UPDATE kouppi_server SET owner = ?, beat = ${NOW}, wanted = NULL WHERE id = 1`, args: [next] };
    for (const deadline = Date.now() + suspendMs; ; ) {
      try {
        await writeAsOwner([...statements, pass]);
        return;
      } catch (error) {
        if (error instanceof LostOwnership) return;
        report(error);
        if (Date.now() > deadline) {
          console.error(`[Database] Gave up sending ${statements.length} last change(s)`);
          return;
        }
        await sleep(retryMs);
      }
    }
  }

  function tellLost(reason: LostReason) {
    try {
      onLost?.(reason);
    } catch (error) {
      report(error);
    }
  }

  /** Stay in charge of the data until told to stop or another server takes over. */
  async function own(source: Database.Database): Promise<void> {
    const watch = setInterval(() => setDatabasePaused(Date.now() - lastContact > suspendMs), Math.min(250, beatMs));
    try {
      while (!stopping) {
        try {
          const { last, statements } = pending(source);
          if (statements.length || last || Date.now() - lastContact >= beatMs) {
            const wanted = await writeAsOwner(statements);
            source.prepare("DELETE FROM _changes WHERE seq <= ?").run(last);
            lastError = "";
            if (wanted && wanted !== me) {
              setDatabasePaused(true);
              clearInterval(watch);
              console.log("[Database] Handing over to a newer server");
              tellLost("handover");
              await release(source, wanted);
              return;
            }
          }
          await sleep(pushMs);
        } catch (error) {
          if (error instanceof LostOwnership) {
            console.error("[Database] Another server took over the data");
            setDatabasePaused(true);
            tellLost("taken");
            closeDatabase();
            db = null;
            return;
          }
          report(error);
          await sleep(retryMs);
        }
      }
    } finally {
      clearInterval(watch);
    }
  }

  async function run(): Promise<void> {
    let first = true;
    while (!stopping) {
      try {
        if (await claim(first)) {
          lastContact = Date.now();
          first = false;
          db = await load();
          setDatabase(db);
          lastError = "";
          console.log("[Database] Cloud data loaded");
          await own(db);
          continue;
        }
      } catch (error) {
        report(error);
      }
      if (!stopping) await sleep(retryMs);
    }
    if (db) await release(db, "");
  }

  const finished = run();
  return {
    async stop() {
      stopping = true;
      await finished;
      client.close();
    },
  };
}

function columnsOf(db: Database.Database, table: string) {
  return db.prepare(`PRAGMA table_info(${quote(table)})`).all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
  }[];
}

/** In creation order, so that parents come before the tables that refer to them. */
function tableNames(db: Database.Database): string[] {
  return (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_changes' ORDER BY rowid`)
      .all() as { name: string }[]
  ).map((t) => t.name);
}

function recordChanges(db: Database.Database, tables: string[]): void {
  db.exec(`CREATE TABLE _changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, rid INTEGER NOT NULL, deleted INTEGER NOT NULL)`);
  for (const table of tables) {
    for (const [event, row, deleted] of [["INSERT", "NEW", 0], ["UPDATE", "NEW", 0], ["DELETE", "OLD", 1]] as const) {
      db.exec(
        `CREATE TRIGGER "_record_${table}_${event}" AFTER ${event} ON ${quote(table)}
         BEGIN INSERT INTO _changes (tbl, rid, deleted) VALUES ('${table}', ${row}.rowid, ${deleted}); END`
      );
    }
  }
}
