/** POST /api/notifications turns them on for this device, POST /api/notifications/remove off. */
import { Router } from "express";
import { z } from "zod";
import { removePushDevice, savePushDevice } from "@kouppi/database";
import { requireAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import { isPushService, pushKey } from "./push.js";

const Device = z.object({
  endpoint: z.string().max(1000).refine(isPushService),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}=?$/), auth: z.string().regex(/^[\w-]{22}(==)?$/) }),
  language: z.enum(["en", "el"]).catch("en"),
});

export const notificationsRouter = Router();

notificationsRouter.post("/", requireAuth, (req: AuthenticatedRequest, res) => {
  if (!pushKey()) {
    res.status(404).json({ success: false, error: "Notifications are not available", code: "not_available" });
    return;
  }
  const parsed = Device.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, error: "This browser cannot receive notifications", code: "validation_error" });
    return;
  }
  const { endpoint, keys, language } = parsed.data;
  savePushDevice(req.user!.userId, { endpoint, ...keys, language });
  res.status(201).json({ success: true });
});

notificationsRouter.post("/remove", requireAuth, (req: AuthenticatedRequest, res) => {
  const { endpoint } = (req.body ?? {}) as { endpoint?: unknown };
  if (typeof endpoint === "string") removePushDevice(endpoint, req.user!.userId);
  res.json({ success: true });
});
