/** Notifications on the phone: only when switched on, only to browsers' own services, never too many. */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Socket } from "socket.io-client";
import webpush from "web-push";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { acceptFriendRequest, closeDatabase, getDatabase, getPushDevices, sendFriendRequest } from "@kouppi/database";
import { setPushSenderForTests, type SentPush } from "../src/notifications/push";
import { resetAttemptLimits } from "../src/security/attemptLimit";
import { resetRateLimits } from "../src/security/rateLimit";
import { newAccount, type Account } from "./helpers/career";
import { ask, connect, startTestServer, waitFor, type TestServer } from "./helpers/table";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kouppi-push-"));
let server: TestServer;
let sent: SentPush[] = [];
let answer: { statusCode: number } | null = null;
let open: Socket[] = [];

function turnOn() {
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  Object.assign(process.env, { FEATURES: "notifications", VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: "mailto:owner@example.com" });
  return publicKey;
}
const forget = () => ["FEATURES", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"].forEach((k) => delete process.env[k]);

beforeAll(async () => {
  process.env.JWT_SECRET = "push-test";
  closeDatabase();
  getDatabase(path.join(dir, "t.db"));
  server = await startTestServer({ corsOrigin: "*", websocketOnly: true });
  setPushSenderForTests(async (push) => {
    sent.push(push);
    if (answer) throw answer;
  });
});
afterAll(async () => {
  forget();
  setPushSenderForTests(null);
  await server.close();
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  turnOn();
  sent = [];
  answer = null;
  resetAttemptLimits();
  resetRateLimits();
});
afterEach(() => {
  open.forEach((s) => s.close());
  open = [];
});

const post = (path: string, body: object, a?: Account) =>
  fetch(`${server.url}/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(a ? { Authorization: `Bearer ${a.token}` } : {}) },
    body: JSON.stringify(body),
  });
const ecdh = crypto.createECDH("prime256v1");
ecdh.generateKeys();
const keys = { p256dh: ecdh.getPublicKey("base64url"), auth: crypto.randomBytes(16).toString("base64url") };
let n = 0;
const device = (over: object = {}) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${++n}`, keys, language: "en", ...over });

async function friends() {
  const [a, b] = [await newAccount(), await newAccount()];
  const { request } = sendFriendRequest(a.id, { username: b.username }) as any;
  acceptFriendRequest(request.id, b.id);
  return [a, b] as const;
}
async function invite(a: Account, b: Account) {
  const s = await connect(server.url);
  open.push(s);
  await ask(s, "friends:auth", { token: a.token });
  return ask(s, "friends:invite", { friendId: b.id, roomCode: "ABC123", roomId: "r1" });
}
const quiet = () => new Promise((r) => setTimeout(r, 60));

describe("the switch", () => {
  it("off, or without all three keys: the site is told no, and nothing can be saved or sent", async () => {
    const [a, b] = await friends();
    await post("notifications", device(), b);
    for (const missing of ["FEATURES", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) {
      turnOn();
      delete process.env[missing];
      const features = await (await fetch(`${server.url}/api/features`)).json();
      expect(features.notifications, missing).toBe(false);
      expect(features.pushKey).toBeUndefined();
      expect((await post("notifications", device(), a)).status).toBe(404);
      await invite(a, b);
    }
    await quiet();
    expect(sent).toEqual([]);
  });

  it("on: the site gets the public key only", async () => {
    const publicKey = turnOn();
    const text = await (await fetch(`${server.url}/api/features`)).text();
    expect(JSON.parse(text)).toMatchObject({ notifications: true, pushKey: publicKey });
    expect(text).not.toContain(process.env.VAPID_PRIVATE_KEY!);
  });
});

describe("saving a device", () => {
  it("needs a login and one of the four known services", async () => {
    const a = await newAccount();
    expect((await post("notifications", device())).status).toBe(401);
    for (const endpoint of [
      "http://fcm.googleapis.com/x", "https://example.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com.evil.example/x",
      "https://evilpush.apple.com.example/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "nonsense",
    ]) expect((await post("notifications", device({ endpoint }), a)).status, endpoint).toBe(400);
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/a", "https://updates.push.services.mozilla.com/wpush/v2/a",
      "https://web.push.apple.com/a", "https://db5p.notify.windows.com/w/?token=a",
    ]) expect((await post("notifications", device({ endpoint }), a)).status, endpoint).toBe(201);
    expect(getPushDevices(a.id)).toHaveLength(4);
  });

  it("can be undone", async () => {
    const a = await newAccount();
    const d = device();
    await post("notifications", d, a);
    expect((await post("notifications/remove", { endpoint: d.endpoint }, a)).status).toBe(200);
    expect(getPushDevices(a.id)).toEqual([]);
  });
});

describe("sending", () => {
  it("an invitation reaches a friend who is away, in their language, once in 5 minutes", async () => {
    const [a, b] = await friends();
    await post("notifications", device({ language: "el" }), b);
    await invite(a, b);
    await invite(a, b);
    await waitFor(() => sent.length > 0);
    await quiet();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toMatchObject({ url: "/join?code=ABC123" });
    expect(sent[0]!.message.body).toContain(a.username);
    expect(sent[0]!.message.body).toMatch(/[α-ω]/);
  });

  it("nothing while the friend has KOUPPI open", async () => {
    const [a, b] = await friends();
    await post("notifications", device(), b);
    const s = await connect(server.url);
    open.push(s);
    await ask(s, "friends:auth", { token: b.token });
    await invite(a, b);
    await quiet();
    expect(sent).toEqual([]);
  });

  it("a friend request is announced", async () => {
    const [a, b] = [await newAccount(), await newAccount()];
    await post("notifications", device(), b);
    expect((await post("friends/request", { username: b.username }, a)).ok).toBe(true);
    await waitFor(() => sent.length === 1);
    expect(sent[0]!.message.body).toContain(a.username);
  });

  it("at most 20 a day", async () => {
    const b = await newAccount();
    await post("notifications", device(), b);
    const { notify } = await import("../src/notifications/push");
    for (let i = 0; i < 25; i++) notify(server.io, b.id, { kind: "tournament" });
    await quiet();
    expect(sent).toHaveLength(20);
  });

  it("forgets a device that is gone, keeps it after a passing problem", async () => {
    const [a, b] = await friends();
    await post("notifications", device(), b);
    answer = { statusCode: 500 };
    await invite(a, b);
    await waitFor(() => sent.length === 1);
    await quiet();
    expect(getPushDevices(b.id)).toHaveLength(1);
    answer = { statusCode: 410 };
    resetAttemptLimits();
    await invite(a, b);
    await waitFor(() => getPushDevices(b.id).length === 0);
  });

  it("the real message is encrypted for the device", async () => {
    const { requestFor } = await import("../src/notifications/push");
    const d = device();
    const request = requestFor({ endpoint: d.endpoint, ...keys, language: "en" }, { title: "KOUPPI", body: "secret words", url: "/", tag: "t" }, 60);
    expect(request.method).toBe("POST");
    expect(request.headers.Authorization).toMatch(/^vapid /);
    expect(request.body.toString("latin1")).not.toContain("secret words");
  });
});
