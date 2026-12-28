/** Pages a signed-in player opens must load without errors. */
import { expect, test } from "@playwright/test";
import { needsGameServer, player } from "./career";

needsGameServer();

test("no page errors for signed-in players", async ({ browser }) => {
  const { page } = await player(browser);
  const errors: string[] = [];
  let where = "";
  page.on("pageerror", (e) => errors.push(`${where}: ${e.message.slice(0, 80)}`));
  for (where of ["/", "/lobby", "/career", "/rewards", "/friends/stats", "/leaderboard", "/play/single", "/join"]) {
    await page.goto(where);
    await page.waitForTimeout(700);
  }
  expect(errors).toEqual([]);
});
