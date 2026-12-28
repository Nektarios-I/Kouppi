/** What players see when the server is updated in the middle of a match. Run alone: it stops the server for everybody. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { needsGameServer, play, player, restartServer, startMatch, type Player } from "./career";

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

test("features that are switched off cannot be seen", async ({ browser }) => {
  const { page } = await player(browser);
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tournaments" })).toHaveCount(0);
  await openLeague(page);
  await expect(page.getByText("Seats at a table you open")).toHaveCount(0);
  await page.goto("/leaderboard");
  await expect(page.getByText("Top players ranked by trophies")).toBeVisible();
  await expect(page.getByRole("button", { name: "This month" })).toHaveCount(0);
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Recovery codes" })).toBeVisible();
  await expect(page.getByText("Off for this device")).toHaveCount(0);
  await page.goto("/tournament");
  await expect(page.getByText("Tournaments are not available")).toBeVisible();
});

test.describe("switched on", () => {
  test.beforeAll(() => restartServer("tables,seasons,tournaments,notifications"));
  test.afterAll(() => restartServer());

  test("three players at one ranked table, then the month's ranking", async ({ browser }) => {
    test.setTimeout(240_000);
    const players = [await player(browser), await player(browser), await player(browser)];
    const [a, ...others] = players as [Player, Player, Player];
    await openLeague(a.page);
    await a.page.getByRole("button", { name: "4", exact: true }).click();
    await a.page.getByRole("button", { name: "Open a table" }).first().click();
    await a.page.waitForURL(/\/career\/table\//);
    await expect(a.page.getByText("At least 3 players are needed")).toBeVisible();
    await accessible(a.page, "table of four");
    for (const p of others) {
      await p.page.getByText("Advanced: choose the exact table").click();
      await p.page.getByRole("button", { name: "Join", exact: true }).first().click();
      await p.page.waitForURL(/\/career\/table\//);
    }
    for (const p of players) await p.page.getByRole("button", { name: "Ready", exact: true }).click();
    for (const p of players) {
      await p.page.waitForURL(/\/room\/career-game-/, { timeout: 20_000 });
      await expect(p.page.locator("[data-seat-anchor]")).toHaveCount(3);
    }
    await playUntilOneIsLeft(players);
    await expect(async () => expect((await a.me()).gamesPlayed).toBe(1)).toPass({ timeout: 15_000 });
    const chips = await Promise.all(players.map(async (p) => (await p.me()).bankroll));
    expect(chips.reduce((x, y) => x + y)).toBeGreaterThanOrEqual(3000); // rewards may add some, nothing is lost

    await a.page.goto("/leaderboard");
    await a.page.getByRole("button", { name: "This month" }).click();
    await expect(a.page.getByText(/^Wins [01] · Matches 1$/).nth(2)).toBeVisible();
    await accessible(a.page, "season");
    await shot(a.page, "season");
  });

  test("a tournament from the first entry to the prize", async ({ browser }) => {
    test.setTimeout(420_000);
    const players = [await player(browser), await player(browser), await player(browser), await player(browser)];
    const [a, ...others] = players as [Player, Player, Player, Player];
    await a.page.getByRole("button", { name: "Tournaments" }).click();
    await a.page.getByRole("button", { name: "Open the tournament" }).click();
    await expect(a.page.getByText("It starts by itself when it is full. Stay on this page.")).toBeVisible();
    await accessible(a.page, "open tournament");
    await shot(a.page, "tournament-open");
    for (const p of others) {
      await p.page.goto("/tournament");
      await p.page.getByRole("button", { name: "Enter for 100 chips" }).click();
    }
    for (const p of players) await p.page.waitForURL(/\/room\/career-game-t-/, { timeout: 20_000 });

    const tables = [...new Set(players.map((p) => p.page.url()))];
    expect(tables).toHaveLength(2);
    const pairs = tables.map((url) => players.filter((p) => p.page.url() === url));
    const finalists = await Promise.all(pairs.map(playUntilOneIsLeft));
    for (const p of finalists) await backToTournament(p.page);
    await Promise.all(finalists.map(async ({ page }) => {
      // Someone whose page was loading when the match started finds a button instead.
      const back = page.getByRole("button", { name: "Back to your match" });
      await expect(async () => {
        if (await back.isVisible()) await back.click();
        expect(page.url()).toContain("/room/career-game-t-");
      }).toPass({ timeout: 30_000 });
    }));
    const winner = await playUntilOneIsLeft(finalists);
    await shot(winner.page, "tournament-won-table");
    await backToTournament(winner.page);
    await expect(winner.page.getByText("Tournaments you won: 1")).toBeVisible();
    await expect(winner.page.getByText("Finished")).toBeVisible();
    await accessible(winner.page, "finished tournament");
    await shot(winner.page, "tournament-finished");
    const chips = await Promise.all(players.map(async (p) => (await p.me()).bankroll));
    expect([...chips].sort((x, y) => x - y)).toEqual([900, 900, 1000, 1200]);
    expect((await winner.me()).bankroll).toBe(1200);
    expect((await winner.me()).trophies).toBe(0);
  });

  test("notifications: turn on, receive one, turn off", async ({ playwright }) => {
    const browser = await playwright.chromium.launch({ channel: "chromium" }); // the small test browser blocks notifications
    const { page } = await player(browser);
    await page.context().grantPermissions(["notifications"]);
    // The test browser has no connection to Google's service, so it gets an address from here.
    await page.addInitScript(() => {
      let on = false;
      const subscription = {
        endpoint: "https://fcm.googleapis.com/fcm/send/test",
        toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } }),
        unsubscribe: async () => !(on = false),
      };
      PushManager.prototype.subscribe = async () => ((on = true), subscription as unknown as PushSubscription);
      PushManager.prototype.getSubscription = async () => (on ? (subscription as unknown as PushSubscription) : null);
    });
    await page.goto("/account");
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByText("On for this device")).toBeVisible();
    await accessible(page, "account with notifications");

    const cdp = await page.context().newCDPSession(page);
    const found = new Promise<string>((resolve) =>
      cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => registrations[0] && resolve(registrations[0].registrationId))
    );
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.deliverPushMessage", {
      origin: new URL(page.url()).origin,
      registrationId: await found,
      data: JSON.stringify({ title: "KOUPPI", body: "Maria invites you to a table", url: "/join?code=ABC123", tag: "invite" }),
    });
    await expect(async () => {
      const shown = await page.evaluate(async () =>
        (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.data.url]));
      expect(shown).toEqual([["KOUPPI", "Maria invites you to a table", "/join?code=ABC123"]]);
    }).toPass({ timeout: 10_000 });

    await page.getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByText("Off for this device")).toBeVisible();
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
    await browser.close();
  });
});

async function accessible(page: Page, where: string) {
  await page.waitForTimeout(400);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect.soft(violations.flatMap((v) => v.nodes.map((n) => `${where}: ${v.id} ${n.target.join(" ")}`))).toEqual([]);
}

/** For a look by eye, when SHOTS names a folder. */
async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
}

async function openLeague(page: Page) {
  await page.getByText("Advanced: choose the exact table").click();
  await page.getByRole("button", { name: /Bronze League/ }).click();
  await expect(page.getByRole("button", { name: "Open a table" }).first()).toBeVisible();
}

/** Everybody bets as much as possible, and all but the first leave when a round ends. Returns who stayed. */
async function playUntilOneIsLeft(players: Player[]): Promise<Player> {
  let left = [...players];
  const until = Date.now() + 150_000;
  while (left.length > 1) {
    expect(Date.now(), "the match takes too long").toBeLessThan(until);
    for (const p of [...left]) {
      if (p.page.url().endsWith("/tournament")) {
        // The page went back by itself: out of chips, or both lost everything and chance decided.
        const prize = p.page.locator(".hud-result-win");
        const goesOn = p.page.getByText(/^(You won!|Your match starts)/).or(prize.filter({ hasText: p.name }));
        if (await goesOn.isVisible()) return p;
        if (await prize.or(p.page.getByText("You are out.")).first().isVisible()) left = left.filter((x) => x !== p);
        continue;
      }
      if (await p.page.getByText(/no chips remaining/).isVisible()) {
        left = left.filter((x) => x !== p);
        continue;
      }
      if (await p.page.getByRole("heading", { name: "Match over" }).isVisible()) return p;
      const leave = p.page.getByRole("button", { name: /^Leave( table| Table)?$/ });
      const stay = p.page.getByRole("button", { name: /^Stay/ });
      if (p !== left[0] && (await stay.isVisible()) && (await leave.first().isVisible())) {
        await leave.first().click().catch(() => {});
        left = left.filter((x) => x !== p);
        continue;
      }
      const kouppi = p.page.getByRole("button", { name: /^KOUPPI \d+, all in/ });
      // New buttons ignore taps for a moment, so "Yes" may need a second try.
      const allIn = p.page.getByRole("button", { name: /^Pot \d+, set the bet/ });
      const bet = p.page.getByRole("button", { name: /^Bet/i });
      const taps = (await kouppi.isEnabled({ timeout: 200 }).catch(() => false)) ? [kouppi, p.page.getByRole("button", { name: "Yes, KOUPPI" })] : [allIn, bet];
      for (const button of taps)
        if ((await button.isVisible()) && (await button.isEnabled())) await button.click({ timeout: 1500 }).catch(() => {});
    }
    await left[0]!.page.waitForTimeout(250);
  }
  return left[0]!;
}

async function backToTournament(page: Page) {
  if (/\/tournament$/.test(page.url())) return;
  await page.goto("/tournament");
}
