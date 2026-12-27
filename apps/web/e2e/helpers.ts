import { expect, type Page } from "@playwright/test";
import { applyAction, initGame } from "@kouppi/game-core";

export async function acceptRules(page: Page) {
  await page.addInitScript(() => localStorage.setItem("kouppi_conduct_accepted_v1", "1"));
}

/** A shuffle where you play first; `pair` also deals you two equal cards. */
export function findSeed({ bots = 1, pair = false } = {}): number {
  for (let seed = 1; seed < 200_000; seed++) {
    const players = Array.from({ length: bots + 1 }, (_, i) => (i ? { id: `bot${i}`, name: `Bot ${i}`, isBot: true } : { id: "you", name: "You" }));
    let s = initGame({ players, seed, config: { ante: 10, startingBankroll: 100, deckCount: 1, shufflePolicy: "RESET_EACH_ROUND" } });
    for (const type of ["startRound", "ante", "determineStarter", "startTurn"] as const) s = applyAction(s, { type });
    const up = s.turn?.upcards;
    if (s.currentIndex !== 0 || !up) continue;
    if (pair ? up.a.rank === up.b.rank : Math.abs(up.a.rank - up.b.rank) > 4) return seed;
  }
  throw new Error("no seed found");
}

/** Every new table picks its shuffle with Math.random, so a fixed value gives known cards. */
export async function fixSeed(page: Page, seed: number) {
  await page.addInitScript((r) => { Math.random = () => r; }, (seed + 0.5) / 1e9);
}

export async function startSingle(page: Page, { bots = 1, pair = false, myTurn = true } = {}) {
  if (myTurn) await fixSeed(page, findSeed({ bots, pair }));
  await page.addInitScript((n) => localStorage.setItem("kouppi_single_settings", JSON.stringify({ numberBots: n })), bots);
  await page.goto("/play/single");
  await page.getByRole("button", { name: "Start Game" }).click();
  await expect(page.getByRole("button", { name: "Pass turn" })).toBeVisible();
}

/** The element is inside the screen, nothing covers it, and a finger can hit it. */
export async function expectReachable(page: Page, name: string | RegExp, minHeight = 0) {
  const button = page.getByRole("button", { name }).first();
  await expect(button).toBeVisible();
  // New buttons ignore taps for a moment, so give them time.
  await expect(async () => {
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
  }).toPass({ timeout: 8000 });
}
