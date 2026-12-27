/** What players see when the server is updated in the middle of a match. Run alone: it stops the server for everybody. */
import { expect, test } from "@playwright/test";
import { needsGameServer, play, restartServer, startMatch } from "./career";

needsGameServer();

test("server restart during a Career match: nobody loses chips, and both can play again", async ({ browser }) => {
  test.setTimeout(120_000);
  const [a, b] = await startMatch(browser);
  await restartServer();
  for (const p of [a, b]) {
    await p.page.waitForURL(/\/career$/, { timeout: 30_000 });
    expect(await p.me()).toMatchObject({ bankroll: 1000, rating: 1200, gamesPlayed: 0 });
  }
  await play(a);
  await play(b);
  for (const p of [a, b]) await p.page.waitForURL(/\/career\/table\//, { timeout: 20_000 });
});
