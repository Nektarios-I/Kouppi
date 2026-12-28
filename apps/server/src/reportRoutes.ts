/**
 * POST /api/reports: a player tells the owner about a problem.
 * /api/owner/*: the owner reads reports and blocks accounts. Everyone else gets "not found".
 */
import { Router, type NextFunction, type Response } from "express";
import type { Server } from "socket.io";
import { z } from "zod";
import { getUserById, getUserByUsername, listBlocked, listReports, saveReport, setBlocked, setReportDone } from "@kouppi/database";
import { optionalAuth, type AuthenticatedRequest } from "./auth/middleware.js";
import { leaveQueue } from "./career/queue.js";
import { clientAddress, sendTooManyAttempts, takeAttempt } from "./security/attemptLimit.js";
import { isOwner } from "./security/owner.js";
import { disconnectAccount } from "./security/userSockets.js";

const HOUR = 60 * 60_000;
const short = z.string().max(300).optional().catch(undefined);

const ReportSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  // Only these are kept, whatever else is sent.
  device: z.object({ screen: short, window: short, browser: short, page: short, language: short }).optional(),
});

/** People paste more than they mean to. */
export function withoutSecrets(text: string): string {
  return text
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[removed]")
    .replace(/\b[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}\b/gi, "[removed]")
    .replace(/\b(password|passwort|pass|pwd|token|code|κωδικ[οό]ς)\s*[:=]\s*\S+/gi, "$1: [removed]");
}

export const reportRouter = Router();

reportRouter.post("/", optionalAuth, (req: AuthenticatedRequest, res) => {
  const parsed = ReportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, error: "Please describe the problem", code: "validation_error" });
    return;
  }
  const wait = takeAttempt([
    { key: `report:${clientAddress(req)}`, max: 10, windowMs: HOUR },
    { key: "report:everyone", max: 300, windowMs: 24 * HOUR },
  ]);
  if (wait !== null) {
    sendTooManyAttempts(res, wait);
    return;
  }
  const { message, device } = parsed.data;
  saveReport({
    kind: "problem",
    reporterId: req.user?.userId,
    reporterName: req.user && getUserById(req.user.userId)?.username,
    details: withoutSecrets(message),
    device: device && { ...device, page: device.page?.split(/[?#]/)[0] },
  });
  res.status(201).json({ success: true });
});

export const ownerRouter = Router();

ownerRouter.use(optionalAuth, (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (isOwner(req.user?.userId)) return next();
  res.status(404).json({ success: false, error: "Not found", code: "not_found" });
});

ownerRouter.get("/reports", (_req, res) => {
  res.json({ success: true, reports: listReports(), blocked: listBlocked() });
});

ownerRouter.post("/reports/:id", (req, res) => {
  const found = setReportDone(req.params.id, req.body?.done === true);
  res.status(found ? 200 : 404).json({ success: found });
});

ownerRouter.post("/block", (req: AuthenticatedRequest, res) => {
  const { username, blocked } = req.body ?? {};
  const user = typeof username === "string" ? getUserByUsername(username.trim()) : null;
  if (!user) {
    res.status(404).json({ success: false, error: "There is no account with that name", code: "user_not_found" });
    return;
  }
  if (typeof blocked !== "boolean" || user.id === req.user!.userId) {
    res.status(400).json({ success: false, error: "You cannot block your own account", code: "bad_request" });
    return;
  }
  setBlocked(user.id, blocked);
  if (blocked) {
    leaveQueue(user.id);
    disconnectAccount(req.app.get("io") as Server | undefined, user.id);
  }
  res.json({ success: true });
});
