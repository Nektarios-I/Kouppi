/** Greek: nothing important stays in English, and the longer words still fit on small phones. */
import { expect, test, type Page } from "@playwright/test";
import { needsGameServer, player } from "./career";
import { acceptRules, expectReachable, startSingle } from "./helpers";

test.use({ viewport: { width: 360, height: 740 } });

const inGreek = (page: Page) => page.addInitScript(() => localStorage.getItem("kouppi_language") ?? localStorage.setItem("kouppi_language", "el"));

/** Names of companies, and words that Greek players use as they are. */
const FINE = /\b(English|Vercel|Render|Turso|GitHub|UptimeRobot|Safari|browser|cookies|email|IP|UTC|Elo|Bot|MVP|portrait-\d+)\b/g;

async function leftovers(page: Page): Promise<string[]> {
  const texts = await page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement!;
      if (!parent.closest('[translate="no"], script, style, noscript') && parent.getClientRects().length) found.push(walker.currentNode.nodeValue!);
    }
    for (const el of document.querySelectorAll("[aria-label], [title], [placeholder], [alt]"))
      if (!el.closest('[translate="no"]') && el.getClientRects().length)
        for (const name of ["aria-label", "title", "placeholder", "alt"]) found.push(el.getAttribute(name) ?? "");
    return found;
  });
  return [...new Set(texts.map((t) => t.trim()).filter((t) => /[A-Za-z]{2}/.test(t.replace(FINE, ""))))];
}

async function check(page: Page, where: string) {
  await expect(page.locator("html")).toHaveAttribute("lang", "el");
  await expect(async () => expect(await leftovers(page), where).toEqual([])).toPass({ timeout: 5000 });
  const wider = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(wider, `${where} is wider than the screen`).toBeLessThanOrEqual(0);
}

test("the language can be changed, is remembered, and can be changed back", async ({ page }) => {
  await acceptRules(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Ελληνικά" }).click();
  await expect(page.getByRole("button", { name: "Μάθε να παίζεις" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Μάθε να παίζεις" })).toBeVisible();
  await page.getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("button", { name: "Learn to play" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("a Greek phone starts in Greek", async ({ browser }) => {
  const context = await browser.newContext({ locale: "el-CY" });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Κανόνες συμπεριφοράς" })).toBeVisible();
  await context.close();
});

test("every page a guest can open", async ({ page }) => {
  await inGreek(page);
  await page.goto("/");
  await check(page, "first visit");
  await acceptRules(page);
  for (const path of ["/", "/learn", "/how-to-play", "/privacy", "/terms", "/play/single", "/lobby", "/career", "/leaderboard", "/rewards", "/account", "/friends/stats", "/join", "/owner"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await check(page, path);
  }
});

test("a game against bots", async ({ page }) => {
  await acceptRules(page);
  await startSingle(page);
  await page.evaluate(() => localStorage.setItem("kouppi_language", "el"));
  await page.reload();
  await page.getByRole("button", { name: "Έναρξη" }).click();
  await expectReachable(page, "Πάσο", 44);
  await expectReachable(page, /^Ποντάρισμα \d+/, 44);
  await check(page, "the table");
  await page.getByRole("button", { name: /^Ποντάρισμα \d+/ }).first().click();
  await check(page, "after a bet");
  await page.getByRole("button", { name: "Άνοιγμα ρυθμίσεων" }).click();
  const tabs = page.getByRole("tab");
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).click();
    await check(page, `settings ${i + 1}`);
  }
});

test.describe("with an account", () => {
  needsGameServer();
  test("the pages of a signed-in player, and a new room", async ({ browser }) => {
    const { page } = await player(browser);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.evaluate(() => localStorage.setItem("kouppi_language", "el"));
    for (const path of ["/career", "/rewards", "/account", "/friends/stats", "/leaderboard", "/lobby"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await check(page, path);
    }
    await page.getByRole("button", { name: "Νέο δωμάτιο" }).first().click();
    await check(page, "new room window");
    await page.locator(".game-modal-panel").getByRole("button", { name: "Νέο δωμάτιο" }).click();
    await expect(page.getByRole("button", { name: "Στείλε πρόσκληση" })).toBeVisible();
    await check(page, "waiting room");
  });
});
