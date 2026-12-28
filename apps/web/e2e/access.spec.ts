/** Screen readers, contrast and keyboard. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { needsGameServer, player } from "./career";
import { acceptRules, startSingle } from "./helpers";

async function check(page: Page, where: string) {
  await page.waitForTimeout(400); // windows fade in
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const found = violations.flatMap((v) => v.nodes.map((n) => `${where}: ${v.id} ${n.target.join(" ")} | ${n.any[0]?.message ?? n.failureSummary ?? ""}`.slice(0, 260)));
  expect.soft(found).toEqual([]);
}

test("pages for guests", async ({ page }) => {
  await page.goto("/");
  await check(page, "first visit");
  await acceptRules(page);
  for (const path of ["/", "/learn", "/how-to-play", "/privacy", "/terms", "/play/single", "/lobby", "/career", "/leaderboard", "/rewards", "/account"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await check(page, path);
  }
});

test("the table and its settings", async ({ page }) => {
  await acceptRules(page);
  await startSingle(page, { bots: 3 });
  await check(page, "table");
  await page.getByRole("button", { name: "Open game settings" }).click();
  const tabs = page.getByRole("tab");
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).click();
    await check(page, `settings ${i + 1}`);
  }
});

test.describe("with an account", () => {
  needsGameServer();
  test("pages of a signed-in player and a waiting room", async ({ browser }) => {
    const { page } = await player(browser);
    for (const path of ["/career", "/rewards", "/account", "/lobby"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await check(page, path);
    }
    await page.getByRole("button", { name: "Create Room" }).first().click();
    await check(page, "new room window");
    await page.locator(".game-modal-panel").getByRole("button", { name: "Create Room" }).click();
    await expect(page.getByRole("button", { name: "Share invite link" })).toBeVisible();
    await check(page, "waiting room");
  });
});

test("a game can be started and played with the keyboard alone", async ({ page, isMobile }) => {
  test.skip(isMobile, "phones have no keyboard");
  await acceptRules(page);
  await startSingle(page);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "");
  for (let i = 0; i < 40 && !/^Pass/.test(await focused()); i++) await page.keyboard.press("Tab");
  expect(await focused()).toMatch(/^Pass/);
  // The focus can be seen.
  const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return s.outlineStyle !== "none" || s.boxShadow !== "none"; });
  expect(ring).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator('button[aria-label="Pass turn"]:enabled')).toHaveCount(0);
});

test("a window keeps the focus inside, closes with Escape and gives the focus back", async ({ page, isMobile }) => {
  test.skip(isMobile, "phones have no keyboard");
  await acceptRules(page);
  await page.goto("/career");
  const opener = page.getByRole("button", { name: "Sign In", exact: true }).first();
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});
