import { expect, type Page } from "@playwright/test";
import { applyAction, initGame } from "@kouppi/game-core";

export async function acceptRules(page: Page) {
  await page.addInitScript(() => localStorage.setItem("kouppi_conduct_accepted_v1", "1"));
}

/** A single player table (you and one bot) where your first cards form a pair and it is your turn. */
export function seedWithPair(): number {
  for (let seed = 1; seed < 100_000; seed++) {
    let s = initGame({
      players: [{ id: "you", name: "You" }, { id: "bot1", name: "Bot 1", isBot: true }],
      seed,
      config: { ante: 10, startingBankroll: 100, deckCount: 1, shufflePolicy: "RESET_EACH_ROUND" },
    });
    for (const type of ["startRound", "ante", "determineStarter", "startTurn"] as const) s = applyAction(s, { type });
    const up = s.turn?.upcards;
    if (s.currentIndex === 0 && up && up.a.rank === up.b.rank) return seed;
  }
  throw new Error("no seed found");
}

/** Every new table picks its shuffle with Math.random, so a fixed value gives known cards. */
export async function fixSeed(page: Page, seed: number) {
  await page.addInitScript((r) => { Math.random = () => r; }, (seed + 0.5) / 1e9);
}

/** The element is inside the screen, nothing covers it, and a finger can hit it. */
export async function expectReachable(page: Page, name: string | RegExp, minHeight = 0) {
  const button = page.getByRole("button", { name }).first();
  await expect(button).toBeVisible();
  const r = await button.evaluate((el) => {
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return {
      inside: b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight + 0.5 && b.right <= innerWidth + 0.5,
      hit: !!hit && (hit === el || el.contains(hit)),
      height: b.height,
      box: `${Math.round(b.left)},${Math.round(b.top)}-${Math.round(b.right)},${Math.round(b.bottom)} of ${innerWidth}x${innerHeight}`,
    };
  });
  expect(r.inside, `${name} is outside the screen: ${r.box}`).toBe(true);
  expect(r.hit, `${name} is covered by something: ${r.box}`).toBe(true);
  expect(r.height).toBeGreaterThanOrEqual(minHeight);
}
