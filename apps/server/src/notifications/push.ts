/**
 * Notifications on the phone (Web Push, free). Off until FEATURES has "notifications" and the
 * three VAPID settings are there. Rule choices: docs/LATER_FEATURES.md.
 */
import type { Server } from "socket.io";
import webpush from "web-push";
import { getPushDevices, isDatabaseReady, removePushDevice, type PushDevice } from "@kouppi/database";
import { isOn } from "../config/features.js";
import { takeAttempt } from "../security/attemptLimit.js";
import { logServerEvent } from "../security/log.js";
import { isConnected } from "../security/userSockets.js";

const MINUTE = 60_000;
const A_DAY = 24 * 60 * MINUTE;

type Notice =
  | { kind: "invite"; from: { id: string; name: string }; code: string }
  | { kind: "friend"; from: { id: string; name: string } }
  | { kind: "tournament" };
type Message = { title: string; body: string; url: string; tag: string };
export type SentPush = { device: PushDevice; message: Message; ttl: number };

function write(notice: Notice, greek: boolean): { message: Message; ttl: number } {
  const title = "KOUPPI";
  switch (notice.kind) {
    case "invite":
      return {
        ttl: 10 * 60,
        message: {
          title, tag: "invite", url: `/join?code=${encodeURIComponent(notice.code)}`,
          body: greek ? `Πρόσκληση από ${notice.from.name}: έλα στο τραπέζι!` : `${notice.from.name} invites you to a table`,
        },
      };
    case "friend":
      return {
        ttl: A_DAY / 1000,
        message: {
          title, tag: "friend", url: "/lobby",
          body: greek ? `Νέο αίτημα φιλίας από ${notice.from.name}` : `${notice.from.name} wants to be your friend`,
        },
      };
    case "tournament":
      return {
        ttl: 2 * 60,
        message: {
          title, tag: "tournament", url: "/tournament",
          body: greek ? "Ο αγώνας σου στο τουρνουά σε περιμένει" : "Your tournament match is waiting for you",
        },
      };
  }
}

/** The public key for browsers, or null while notifications are off or not set up. */
export function pushKey(): string | null {
  const { VAPID_PUBLIC_KEY: key, VAPID_PRIVATE_KEY: secret, VAPID_SUBJECT: subject } = process.env;
  return isOn("notifications") && key?.trim() && secret?.trim() && subject?.trim() ? key.trim() : null;
}

/** Browsers get their notifications from these services; the server contacts nobody else. */
export function isPushService(endpoint: string): boolean {
  try {
    const { protocol, hostname, port, username, password } = new URL(endpoint);
    return (
      protocol === "https:" && !port && !username && !password &&
      (["fcm.googleapis.com", "web.push.apple.com"].includes(hostname) ||
        /\.(push\.services\.mozilla\.com|notify\.windows\.com)$/.test(hostname))
    );
  } catch {
    return false;
  }
}

/** The encrypted message as it goes to the browser's service. */
export function requestFor(device: PushDevice, message: Message, ttl: number) {
  return webpush.generateRequestDetails(
    { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
    JSON.stringify(message),
    options(ttl)
  );
}

const options = (ttl: number) => ({
  TTL: ttl,
  urgency: "high" as const,
  timeout: 10_000,
  vapidDetails: {
    subject: process.env.VAPID_SUBJECT!.trim(),
    publicKey: process.env.VAPID_PUBLIC_KEY!.trim(),
    privateKey: process.env.VAPID_PRIVATE_KEY!.trim(),
  },
});

async function sendForReal({ device, message, ttl }: SentPush): Promise<void> {
  await webpush.sendNotification(
    { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
    JSON.stringify(message),
    options(ttl)
  );
}
let send = sendForReal;
export function setPushSenderForTests(fake: typeof send | null): void {
  send = fake ?? sendForReal;
}

/** Tell someone who does not have KOUPPI open. Never throws and never makes the caller wait. */
export function notify(io: Server | undefined, userId: string, notice: Notice): void {
  if (!pushKey() || !isDatabaseReady() || (io && isConnected(io, userId))) return;
  const devices = getPushDevices(userId);
  if (devices.length === 0) return;
  const limits = [{ key: `push:${userId}`, max: 20, windowMs: A_DAY }];
  if ("from" in notice) limits.push({ key: `push:${notice.kind}:${notice.from.id}:${userId}`, max: 1, windowMs: 5 * MINUTE });
  if (takeAttempt(limits) !== null) return;

  for (const device of devices) {
    send({ device, ...write(notice, device.language === "el") }).catch((error: { statusCode?: number }) => {
      // 404 and 410: the player removed the app or took the permission back.
      if ((error?.statusCode === 404 || error?.statusCode === 410) && isDatabaseReady()) removePushDevice(device.endpoint);
      else logServerEvent("push_failed", { status: error?.statusCode ?? "no answer" });
    });
  }
}
