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

  // Nobody may leave while chips are in the pot, so both play for all of it until it is empty.
  const button = (p: Player, name: RegExp) => p.page.getByRole("button", { name });
  const empty = a.page.getByText("The pot is empty.");
  for (let i = 0; i < 80 && !(await empty.isVisible()) && (await a.me()).gamesPlayed === 0; i++) {
    for (const p of [a, b]) {
      if (!(await button(p, /^Pass turn/).isVisible())) continue;
      const kouppi = button(p, /^KOUPPI \d+, all in/);
      if ((await kouppi.isVisible()) && (await kouppi.isEnabled())) {
        await kouppi.click();
        await button(p, /^Yes, KOUPPI/).click({ delay: 400 });
      } else {
        await button(p, /, set the bet$/).last().click();
        await button(p, /^Bet \d+/).click();
      }
    }
    await a.page.waitForTimeout(400);
  }
  if (await empty.isVisible()) await button(a, /^Leave$/).click();
  await expect.poll(async () => (await b.me()).gamesPlayed, { timeout: 30_000 }).toBe(1);

  // Equal chips are a draw, and a draw between equals changes no ranking.
  const [loser, winner] = [await a.me(), await b.me()].sort((x, y) => x.bankroll - y.bankroll);
  const draw = loser!.bankroll === winner!.bankroll;
  expect([loser!.rating, winner!.rating]).toEqual(draw ? [1200, 1200] : [1180, 1220]);
  if (draw) return;
  expect(winner!.trophies).toBeGreaterThan(0);
  expect(loser!.trophies).toBe(0);
  expect(loser!.bankroll).toBeLessThan(1000);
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
  await b.page.waitForURL(a.page.url());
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
