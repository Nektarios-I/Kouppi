/** Career with two players. Needs the game server from e2e/game-server.mjs. */
import { expect, test } from "@playwright/test";
import { needsGameServer, play, player, startMatch, type Player } from "./career";

needsGameServer();

/** Whoever's turn it is passes. */
async function passOnce(a: Player, b: Player) {
  const button = (p: Player) => p.page.getByRole("button", { name: "Pass turn" });
  await expect
    .poll(async () => (await button(a).isVisible()) || (await button(b).isVisible()), { timeout: 20_000 })
    .toBe(true);
  await button((await button(a).isVisible()) ? a : b).click();
}

test("a full match: Play, a lost connection, and the ranking afterwards", async ({ browser }) => {
  test.setTimeout(120_000);
  const [a, b] = await startMatch(browser);
  await passOnce(a, b);

  // One phone loses its connection and comes back to the same seat.
  await a.page.context().setOffline(true);
  await a.page.waitForTimeout(1500);
  await a.page.context().setOffline(false);
  await a.page.reload();
  await expect(a.page.locator("[data-seat-anchor]").first()).toBeVisible({ timeout: 20_000 });
  await passOnce(a, b);

  // Leaving a running match loses it.
  a.page.on("dialog", (d) => d.accept());
  await a.page.getByRole("button", { name: /^Leave/ }).first().click();
  const sure = a.page.getByRole("button", { name: /^(Yes, leave|Leave)/ }).last();
  if (await sure.isVisible().catch(() => false)) await sure.click();
  await expect.poll(async () => (await b.me()).gamesPlayed, { timeout: 20_000 }).toBe(1);
  const [loser, winner] = [await a.me(), await b.me()];
  expect(winner.rating).toBe(1220);
  expect(loser.rating).toBe(1180);
  expect(winner.trophies).toBeGreaterThan(0);
  expect(loser.trophies).toBe(0);
  expect(loser.bankroll).toBeLessThan(1000);
});

test("after 20 seconds alone there is something else to do", async ({ browser }) => {
  const a = await player(browser);
  await play(a);
  await a.page.getByRole("button", { name: "Open a table and wait there" }).click({ timeout: 30_000 });
  await a.page.waitForURL(/\/career\/table\//);
  await expect(a.page.getByText("1/2", { exact: true })).toBeVisible();
  // The next player who presses Play sits down there.
  const b = await player(browser);
  await play(b);
  await expect(a.page.getByText("2/2", { exact: true })).toBeVisible();
  expect(b.page.url()).toBe(a.page.url());
});

test("an exact table under Advanced", async ({ browser }) => {
  const a = await player(browser);
  await a.page.getByText("Advanced: choose the exact table").click();
  await a.page.getByRole("button", { name: /Bronze League/ }).click();
  await a.page.getByRole("button", { name: "Open a table" }).first().click();
  await a.page.waitForURL(/\/career\/table\//);
  await expect(a.page.getByText("Waiting table · Ante: 5 · Bet: 5–25")).toBeVisible();
  await a.page.reload();
  await expect(a.page.getByText("1/2", { exact: true })).toBeVisible({ timeout: 15_000 });
});
