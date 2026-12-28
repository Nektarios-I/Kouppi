import { expect, test } from "@playwright/test";
import { acceptRules, expectReachable, fixSeed, seedWithPair } from "./helpers";

const SIZES = [
  [320, 568], [360, 640], [360, 740], [390, 844], [430, 932], // phones upright
  [667, 375], [844, 390], // phones on their side
  [1280, 720],
] as const;

for (const [width, height] of SIZES) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("the rules window can always be accepted", async ({ page }) => {
      await page.goto("/");
      await expectReachable(page, /I Agree/);
    });

    test("a single player game can be started", async ({ page }) => {
      await acceptRules(page);
      await page.goto("/play/single");
      await expectReachable(page, "Start Game", 44);
      await page.getByRole("button", { name: "Start Game" }).click();
      await expect(page.getByRole("region", { name: "Game actions" })).toBeVisible();
    });

    test("Pass and Bet stay on screen when a pair is dealt", async ({ page }) => {
      await acceptRules(page);
      await fixSeed(page, seedWithPair());
      await page.goto("/play/single");
      await page.getByRole("button", { name: "Start Game" }).evaluate((b: HTMLElement) => b.click());
      await expect(page.getByText(/no winning card/)).toBeVisible();
      await expectReachable(page, "Pass turn", 44);
      await expectReachable(page, /^Bet \d+/, 44);
    });

    test("the sign-in and new room windows fit", async ({ page }) => {
      await acceptRules(page);
      await page.goto("/career");
      await page.getByRole("button", { name: /sign in/i }).first().click();
      await expectReachable(page, "Close");
      await page.getByRole("button", { name: /^sign up$/i }).click();
      await expectReachable(page, "Create Account");
    });
  });
}
