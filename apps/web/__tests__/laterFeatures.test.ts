/** Switched features: off unless the server says so; notifications on this device. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFeatures, useFeatures } from "@/lib/features";
import { postRoomExitPath } from "@/lib/careerRoom";
import { forgetDevice, notificationState, turnOff, turnOn } from "@/lib/notifications";
import { useAuthStore } from "@/store/authStore";

const OFF = { tables: false, seasons: false, tournaments: false, notifications: false, pushKey: null };
const answer = (body: object, status = 200) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => useFeatures.setState({ ...OFF, loaded: false }));
afterEach(() => vi.unstubAllGlobals());

describe("features", () => {
  it("stay off when the server is older, asleep or says no", async () => {
    for (const fetch of [answer({ error: "x" }, 404), vi.fn(async () => { throw new Error("offline"); }), answer({ success: true, tables: false })]) {
      vi.stubGlobal("fetch", fetch);
      useFeatures.setState({ loaded: false });
      await loadFeatures();
      expect(useFeatures.getState()).toMatchObject(OFF);
    }
  });

  it("are asked once and shown when on", async () => {
    const fetch = answer({ success: true, tables: true, tournaments: true });
    vi.stubGlobal("fetch", fetch);
    await loadFeatures();
    await loadFeatures();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useFeatures.getState()).toMatchObject({ ...OFF, tables: true, tournaments: true });
  });
});

it("a tournament match leads back to the tournament", () => {
  expect(postRoomExitPath("career-game-t-12345678")).toBe("/tournament");
  expect(postRoomExitPath("career-game-12345678")).toBe("/career");
  expect(postRoomExitPath("ABC123")).toBe("/lobby");
});

describe("notifications on this device", () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/1";
  let current: { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => object } | null;
  const subscription = () => ({
    endpoint,
    unsubscribe: async () => { current = null; return true; },
    toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }),
  });
  let subscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    current = null;
    subscribe = vi.fn(async () => (current = subscription()));
    const registration = { pushManager: { getSubscription: async () => current, subscribe } };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register: vi.fn(async () => registration), getRegistration: async () => registration, ready: Promise.resolve(registration) },
    });
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", { permission: "default", requestPermission: vi.fn(async () => "granted") });
    useAuthStore.setState({ token: "t" });
  });

  it("turn on and off, and tell the server", async () => {
    const fetch = answer({ success: true }, 201);
    vi.stubGlobal("fetch", fetch);
    expect(await notificationState()).toBe("off");
    expect(await turnOn("AAAA")).toBeNull();
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toMatchObject({ endpoint, keys: { p256dh: "p", auth: "a" }, language: "en" });
    expect(await notificationState()).toBe("on");
    await turnOff();
    expect(fetch.mock.calls[1]![0]).toMatch(/notifications\/remove$/);
    expect(await notificationState()).toBe("off");
  });

  it("when the server refuses, the device is not left half on", async () => {
    vi.stubGlobal("fetch", answer({ success: false, error: "This browser cannot receive notifications" }, 400));
    expect(await turnOn("AAAA")).toBe("This browser cannot receive notifications");
    expect(await notificationState()).toBe("off");
  });

  it("a player who says no is not asked again", async () => {
    vi.stubGlobal("Notification", { permission: "denied", requestPermission: vi.fn(async () => "denied") });
    expect(await notificationState()).toBe("blocked");
    expect(await turnOn("AAAA")).toMatch(/blocked/);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("an iPhone browser tab must be on the Home Screen first", async () => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "PushManager");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
    expect(await notificationState()).toBe("home-screen-first");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Old browser");
    expect(await notificationState()).toBe("unsupported");
    vi.restoreAllMocks();
  });

  it("signing out turns them off on this device", async () => {
    const fetch = answer({ success: true });
    vi.stubGlobal("fetch", fetch);
    current = subscription();
    await forgetDevice("old-token");
    expect(current).toBeNull();
    expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe("Bearer old-token");
  });
});
