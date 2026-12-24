/**
 * Database Client - SQLite connection and initialization
 */

import Database from "better-sqlite3";
import { SCHEMA_SQL } from "./schema.js";
import { runMigrations } from "./migrations.js";
import path from "path";
import fs from "fs";

let db: Database.Database | null = null;
let paused = false;

/**
 * Initialize and return the database connection
 */
export function getDatabase(dbPath?: string): Database.Database {
  if (db) return db;

  // Default to data/kouppi.db in the server directory
  const finalPath = dbPath ?? getDefaultDbPath();
  
  // Ensure directory exists
  const dir = path.dirname(finalPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new Database(finalPath);
  
  // Enable WAL mode for better concurrent performance
  db.pragma("journal_mode = WAL");
  
  createSchema(db);
  
  console.log(`[Database] Connected to ${finalPath}`);
  
  return db;
}

function createSchema(target: Database.Database): void {
  target.exec(SCHEMA_SQL);
  runMigrations(target);
}

/** An empty database with the current schema, held in memory. Used for the cloud copy. */
export function openMemoryDatabase(): Database.Database {
  const memory = new Database(":memory:");
  createSchema(memory);
  return memory;
}

/** Make this the database the game uses. */
export function setDatabase(next: Database.Database): void {
  closeDatabase();
  paused = false;
  db = next;
}

/** Stop accepting account actions while the permanent copy cannot be reached. */
export function setDatabasePaused(value: boolean): void {
  paused = value;
}

/** Whether logins and other account actions can be accepted now. */
export function isDatabaseReady(): boolean {
  return db !== null && !paused;
}

/**
 * Get default database path
 */
function getDefaultDbPath(): string {
  // Use environment variable if set
  if (process.env.DATABASE_PATH) {
    return process.env.DATABASE_PATH;
  }
  
  // Default to data/kouppi.db relative to working directory
  return path.join(process.cwd(), "data", "kouppi.db");
}

/**
 * Close the database connection
 */
export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
    paused = false;
    console.log("[Database] Connection closed");
  }
}

/**
 * Get raw database instance (for advanced queries)
 */
export function getRawDb(): Database.Database {
  if (!db) {
    throw new Error("Database not initialized. Call getDatabase() first.");
  }
  return db;
}
