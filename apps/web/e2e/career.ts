/** Two signed-in players for the Career browser tests. */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { acceptRules } from "./helpers";

const SERVER = process.env.PLAYWRIGHT_SERVER_URL ?? "http://127.0.0.1:4000";
const CONTROL = "http://127.0.0.1:4001";

/** Stops and starts the game server, with the given features switched on (none: as on the live server). */
export async function restartServer(features = "") {
  const reply = await fetch(`${CONTROL}/restart?features=${features}`, { method: "POST" });
  expect(reply.ok).toBe(true);
}

/** Skip the tests of a file when e2e/game-server.mjs is not running. */
export function needsGameServer() {
  test.beforeAll(async () => {
    const up = await fetch(CONTROL).then((r) => r.ok, () => false);
    test.skip(!up, "no game server");
  });
}

export type Player = { page: Page; name: string; me: () => Promise<{ rating: number; bankroll: number; trophies: number; gamesPlayed: number }> };

export async function player(browser: Browser): Promise<Player> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  const username = `e2e_${Math.random().toString(36).slice(2, 10)}`;
  const reply = await page.request.post(`${SERVER}/api/auth/register`, {
    data: { username, password: "password123", ageConfirmed: true },
    headers: { "x-forwarded-for": username },
  });
  expect(reply.ok(), await reply.text()).toBe(true);
  const { token, user } = await reply.json();
  await acceptRules(page);
  await page.addInitScript(
    (state) => localStorage.getItem("kouppi-auth") ?? localStorage.setItem("kouppi-auth", JSON.stringify({ state, version: 0 })),
    { token, user }
  );
  await page.goto("/career");
  const me = async () =>
    (await (await page.request.get(`${SERVER}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json()).user;
  return { page, name: username, me };
}

export const play = (p: Player) => p.page.getByRole("button", { name: "Play", exact: true }).click();

export async function startMatch(browser: Browser): Promise<[Player, Player]> {
  const a = await player(browser);
  const b = await player(browser);
  await play(a);
  await expect(a.page.getByText("Searching…")).toBeVisible();
  await play(b);
  for (const p of [a, b]) {
    await p.page.waitForURL(/\/career\/table\//);
    await p.page.getByRole("button", { name: "Ready", exact: true }).click();
  }
  for (const p of [a, b]) {
    await p.page.waitForURL(/\/room\/career-game-/, { timeout: 20_000 });
    await expect(p.page.locator("[data-seat-anchor]").first()).toBeVisible();
  }
  return [a, b];
}
