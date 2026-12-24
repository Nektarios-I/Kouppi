import type { Request, Response } from "express";

type Counter = { count: number; resetAt: number };
const counters = new Map<string, Counter>();
let nextSweepAt = 0;

export type Limit = { key: string; max: number; windowMs: number };

/**
 * Count one attempt against every limit. Returns null when allowed, otherwise the
 * seconds to wait. A refused attempt is not counted, so waiting always helps.
 */
export function takeAttempt(limits: Limit[], now = Date.now()): number | null {
  if (now >= nextSweepAt) {
    for (const [key, c] of counters) if (c.resetAt <= now) counters.delete(key);
    nextSweepAt = now + 60_000;
  }
  let waitMs = 0;
  for (const { key, max } of limits) {
    const c = counters.get(key);
    if (c && c.resetAt > now && c.count >= max) waitMs = Math.max(waitMs, c.resetAt - now);
  }
  if (waitMs > 0) return Math.ceil(waitMs / 1000);
  for (const { key, windowMs } of limits) {
    const c = counters.get(key);
    if (c && c.resetAt > now) c.count += 1;
    else counters.set(key, { count: 1, resetAt: now + windowMs });
  }
  return null;
}

/** Give an attempt back, e.g. a login that turned out to be correct. */
export function refundAttempt(limits: Limit[]): void {
  for (const { key } of limits) {
    const c = counters.get(key);
    if (c && c.count > 0) c.count -= 1;
  }
}

export function resetAttemptLimits(): void {
  counters.clear();
}

/**
 * The visitor's address. Behind Render the connection itself comes from its proxy, so
 * the address is in a header. A visitor may be able to forge that header, which is why
 * logins are also limited per username whatever the address.
 */
export function clientAddress(req: Request): string {
  if (process.env.RENDER) {
    const forwarded =
      req.get("cf-connecting-ip") ?? req.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded.slice(0, 64);
  }
  return req.socket.remoteAddress ?? "unknown";
}

export function sendTooManyAttempts(res: Response, waitSeconds: number): void {
  const minutes = Math.ceil(waitSeconds / 60);
  res.setHeader("Retry-After", String(waitSeconds));
  res.status(429).json({
    success: false,
    error: `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    code: "rate_limited",
  });
}
