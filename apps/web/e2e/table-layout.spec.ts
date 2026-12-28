import { expect, test, type Page } from "@playwright/test";
import { acceptRules, expectReachable, startSingle } from "./helpers";

const SIZES = [
  [320, 568], [360, 640], [360, 740], [375, 667], [390, 844], [430, 932], // upright
  [568, 320], [667, 375], [740, 360], [844, 390], [932, 430], // on the side
  [768, 1024], [1280, 720], [1440, 900],
] as const;

/** Everything on the table that must never cover anything else. */
async function overlaps(page: Page) {
  return page.evaluate(() => {
    const region = document.querySelector(".game-screen-table-region")!.getBoundingClientRect();
    const boxes: { name: string; r: DOMRect }[] = [];
    const add = (name: string, selector: string) =>
      document.querySelectorAll(selector).forEach((el, i) => {
        const r = el.getBoundingClientRect();
        if (r.width > 1 && r.height > 1) boxes.push({ name: `${name}${i}`, r });
      });
    add("seat", "[data-seat-anchor]");
    add("pot", "[data-pot-chip-stack]");
    add("message", ".table-dealer-banner");
    add("card", ".table-center-cards-anchor .playing-card-shell");
    add("chips", "[data-bankroll-anchor]");
    add("round-button", ".chat-fab, .emote-fab");
    const problems: string[] = [];
    const show = (r: DOMRect) => `${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`;
    boxes.forEach((a, i) => {
      if (a.r.left < region.left - 1 || a.r.right > region.right + 1 || a.r.top < region.top - 1 || a.r.bottom > region.bottom + 1)
        problems.push(`${a.name} ${show(a.r)} leaves the table area ${show(region)}`);
      for (const b of boxes.slice(i + 1)) {
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 1 && h > 1) problems.push(`${a.name} ${show(a.r)} covers ${b.name} ${show(b.r)}`);
      }
    });
    return problems;
  });
}

for (const players of [2, 4, 6, 8]) {
  test(`${players} players: nothing overlaps at any size`, async ({ page }) => {
    await acceptRules(page);
    await startSingle(page, { bots: players - 1 });
    // Wait until the cards are dealt.
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => (a as CSSAnimation).animationName !== "card-deal" || a.playState === "finished")
    );
    const problems: string[] = [];
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      // The table moves to its new place after a turn of the phone; judge it once it stands still.
      let now = ["not measured"];
      for (let i = 0; i < 8 && now.length; i++) {
        await page.waitForTimeout(250);
        now = await overlaps(page);
      }
      for (const p of now) problems.push(`${width}x${height}: ${p}`);
    }
    expect(problems.join("\n")).toBe("");
  });
}

for (const [width, height] of SIZES) {
  test(`${width}x${height}: all four actions are on screen, and KOUPPI asks first`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await acceptRules(page);
    await startSingle(page, { bots: 1, myTurn: true });
    for (const name of ["Pass turn", /^Bet \d+/, /^KOUPPI \d+, all in/, /^SHISTRI/]) await expectReachable(page, name, 44);
    await page.getByRole("button", { name: /^KOUPPI \d+, all in/ }).click();
    await expectReachable(page, /^Yes, KOUPPI/, 44);
    await expectReachable(page, "Cancel", 44);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Pass turn" })).toBeVisible();
  });
}
