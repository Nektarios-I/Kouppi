import { expect, test } from "@playwright/test";
import { acceptRules, expectReachable } from "./helpers";

for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 720]] as const) {
  test(`${width}x${height}: the tutorial can be played to the end`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await acceptRules(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Learn to play" }).click();
    for (const [i, action] of [/^Bet/, /^Bet/, /^Pass/, /^KOUPPI/, /^SHISTRI/].entries()) {
      await expect(page.getByLabel(`Step ${i + 1} of 5`)).toBeVisible();
      await expectReachable(page, action, 44);
      await page.getByRole("button", { name: action }).click();
      await expectReachable(page, "Next", 44);
      // All of the explanation can be read without scrolling.
      const text = page.locator(".learn-text p");
      const box = (await text.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await page.getByRole("button", { name: "Next" }).click();
    }
    await expect(page.getByRole("heading", { name: "You know KOUPPI!" })).toBeVisible();
    await page.getByRole("link", { name: "Play against bots" }).click();
    await expect(page).toHaveURL(/play\/single/);
  });
}
