/** Reports from players: about another player, or about a problem with the game. */
import { randomUUID } from "node:crypto";
import { getRawDb } from "./client.js";

const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

export interface NewReport {
  kind: "player" | "problem" | "crash";
  reporterId?: string | null;
  reporterName?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  reason?: string | null;
  details?: string | null;
  device?: Record<string, unknown> | null;
}

export interface Report extends Required<NewReport> {
  id: string;
  createdAt: number;
  done: boolean;
}

export function saveReport(report: NewReport, now = Date.now()): string {
  const id = randomUUID();
  getRawDb()
    .prepare(
      `INSERT INTO reports (id, created_at, kind, reporter_id, reporter_name, target_id, target_name, reason, details, device)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id, now, report.kind, report.reporterId ?? null, report.reporterName ?? null, report.targetId ?? null,
      report.targetName ?? null, report.reason ?? null, report.details ?? null,
      report.device ? JSON.stringify(report.device) : null
    );
  return id;
}

export function listReports(limit = 200): Report[] {
  const rows = getRawDb().prepare("SELECT * FROM reports ORDER BY created_at DESC LIMIT ?").all(limit) as any[];
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    kind: r.kind,
    reporterId: r.reporter_id,
    reporterName: r.reporter_name,
    targetId: r.target_id,
    targetName: r.target_name,
    reason: r.reason,
    details: r.details,
    device: r.device ? JSON.parse(r.device) : null,
    done: r.done === 1,
  }));
}

export function setReportDone(id: string, done: boolean): boolean {
  return getRawDb().prepare("UPDATE reports SET done = ? WHERE id = ?").run(done ? 1 : 0, id).changes > 0;
}

/** Reports are kept for 90 days. */
export function removeOldReports(now = Date.now()): number {
  return getRawDb().prepare("DELETE FROM reports WHERE created_at < ?").run(now - KEEP_MS).changes;
}
