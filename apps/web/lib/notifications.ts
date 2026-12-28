/** Notifications on this device (Web Push). Only used when the server has them switched on. */
import { accountApi } from "@/lib/accountApi";
import { useLanguageStore } from "@/lib/i18n";
import { resolveAuthApiBase } from "@/lib/serverUrl";

export type NotificationState = "on" | "off" | "blocked" | "home-screen-first" | "unsupported";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function subscription(): Promise<PushSubscription | null> {
  if (!supported()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function notificationState(): Promise<NotificationState> {
  // Safari on the iPhone has them only for websites that were added to the Home Screen.
  if (!supported()) return /iPhone|iPad/.test(navigator.userAgent) ? "home-screen-first" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return (await subscription()) ? "on" : "off";
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Call from a tap: browsers ask for permission only then. Returns what went wrong, or null. */
export async function turnOn(pushKey: string): Promise<string | null> {
  if ((await Notification.requestPermission()) !== "granted")
    return "Notifications are blocked. You can allow them in the settings of your browser or phone.";
  try {
    await navigator.serviceWorker.register("/sw.js");
    const registration = await navigator.serviceWorker.ready;
    await (await registration.pushManager.getSubscription())?.unsubscribe(); // it may belong to an older key
    const made = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(pushKey) });
    const reply = await accountApi("notifications", { ...made.toJSON(), language: useLanguageStore.getState().language });
    if (reply.ok) return null;
    await made.unsubscribe();
    return reply.error;
  } catch {
    return "This browser cannot receive notifications";
  }
}

export async function turnOff(): Promise<void> {
  const current = await subscription();
  if (!current) return;
  await accountApi("notifications/remove", { endpoint: current.endpoint });
  await current.unsubscribe();
}

/** After signing out: the next person on this device must not see them. */
export async function forgetDevice(token: string): Promise<void> {
  const current = await subscription().catch(() => null);
  if (!current) return;
  await current.unsubscribe().catch(() => false);
  const base = resolveAuthApiBase();
  if (!base.ok) return;
  await fetch(`${base.url}/api/notifications/remove`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ endpoint: current.endpoint }),
  }).catch(() => undefined);
}
