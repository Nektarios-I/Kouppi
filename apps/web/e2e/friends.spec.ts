/** Two phones playing together. Needs the game server (PLAYWRIGHT_SERVER_URL, default port 4000). */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { acceptRules, expectReachable } from "./helpers";

const SERVER = process.env.PLAYWRIGHT_SERVER_URL ?? "http://127.0.0.1:4000";
const PHONE = { width: 390, height: 844 };

test.beforeAll(async ({ request }) => {
  const up = await request.get(`${SERVER}/health`).then((r) => r.ok(), () => false);
  test.skip(!up, "no game server");
});

async function phone(browser: Browser, name?: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: PHONE, hasTouch: true })).newPage();
  await acceptRules(page);
  if (name) await page.addInitScript((n) => localStorage.setItem("kouppi_guest_name", n), name);
  return page;
}

async function createRoom(page: Page, password?: string): Promise<string> {
  await page.goto("/lobby");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await page.getByPlaceholder("Enter your name to join…").fill("Ann");
  await page.getByRole("button", { name: "Set Name" }).click();
  await page.getByRole("button", { name: "Create Room" }).click();
  if (password) await page.getByPlaceholder("Leave empty for public room").fill(password);
  await page.getByRole("button", { name: "Create Room" }).last().click();
  await page.waitForURL(/\/room\//);
  return decodeURIComponent(page.url().split("/room/")[1]!);
}

async function startGame(host: Page, guest: Page) {
  await guest.getByRole("button", { name: "Ready Up" }).click(); // the host is ready from the start
  await host.getByRole("button", { name: "Start Game" }).click();
  for (const p of [host, guest]) await expect(p.locator("[data-seat-anchor]").first()).toBeVisible({ timeout: 10_000 });
}

test("an invite link opens the room at once for a friend who played before", async ({ browser }) => {
  const host = await phone(browser);
  const code = await createRoom(host);
  await expectReachable(host, "Share invite link", 44);

  const known = await phone(browser, "Bob");
  await known.goto(`/join?code=${code}`);
  await known.waitForURL(/\/room\//);
  await expect(host.getByText("Bob").first()).toBeVisible();
  await expectReachable(known, "Ready Up", 44);
  await expectReachable(host, "Start Game", 44);

  const stranger = await phone(browser);
  await stranger.goto(`/join?code=${code}`);
  await stranger.getByPlaceholder("Your name").fill("Cat");
  await stranger.getByRole("button", { name: "Join Room" }).click();
  await stranger.waitForURL(/\/room\//);
});

test("password room: the link asks for the password, and returning does not ask again", async ({ browser }) => {
  const host = await phone(browser);
  const code = await createRoom(host, "secret");
  const guest = await phone(browser, "Bob");
  await guest.goto(`/join?code=${code}`);
  await guest.getByPlaceholder("Room password…").fill("secret");
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await guest.waitForURL(/\/room\//);
  await startGame(host, guest);

  // The phone closes the app, then opens the same page again.
  const seat = await guest.evaluate(() => sessionStorage.getItem("kouppi_player_id"));
  await guest.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    sessionStorage.clear();
  });
  await guest.reload();
  await expect(guest.locator("[data-seat-anchor]").first()).toBeVisible({ timeout: 10_000 });
  expect(await guest.evaluate(() => sessionStorage.getItem("kouppi_player_id"))).toBe(seat);
  await expect(guest.getByPlaceholder("Room password…")).toHaveCount(0);
});

test("a phone that was locked gets its seat back", async ({ browser }) => {
  const host = await phone(browser);
  // Collect the live connections, so the test can silently kill them like a sleeping phone does.
  const guest = await phone(browser, "Bob");
  await guest.addInitScript(() => {
    const Real = window.WebSocket;
    const all: WebSocket[] = ((window as any).__ws = []);
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        all.push(this);
      }
    } as typeof WebSocket;
  });
  const code = await createRoom(host);
  await guest.goto(`/join?code=${code}`);
  await guest.waitForURL(/\/room\//);
  await startGame(host, guest);

  // Nothing goes out and nothing comes in, but the page still thinks it is connected.
  const before = await guest.evaluate(() => {
    const all = (window as any).__ws as WebSocket[];
    for (const ws of all) {
      ws.send = () => {};
      ws.addEventListener("message", (e) => e.stopImmediatePropagation(), true);
      ws.onmessage = null;
    }
    document.dispatchEvent(new Event("visibilitychange"));
    return all.length;
  });
  await expect.poll(() => guest.evaluate(() => (window as any).__ws.length), { timeout: 8_000 }).toBeGreaterThan(before);
  await expect(guest.locator(".connection-pill")).toHaveCount(0, { timeout: 8_000 });
  await expect(guest.locator("[data-seat-anchor]")).toHaveCount(2);
  await expect(host.getByText(/Away/)).toHaveCount(0, { timeout: 8_000 });
});

test("a casual game goes on when the deck runs out", async ({ browser }, info) => {
  test.skip(info.project.name !== "desktop", "the same game rules on every device");
  test.setTimeout(150_000);
  const host = await phone(browser);
  const code = await createRoom(host);
  const guest = await phone(browser, "Bob");
  await guest.goto(`/join?code=${code}`);
  await guest.waitForURL(/\/room\//);
  await startGame(host, guest);

  // Everybody passes: the pot stays, and the 52 cards last for about 26 turns.
  const pass = (p: Page) => p.getByRole("button", { name: "Pass turn" });
  const reshuffled = host.getByText("Deck reshuffled").first();
  const passOnce = async () => {
    await expect.poll(async () => (await pass(host).isVisible()) || (await pass(guest).isVisible()), { timeout: 15_000 }).toBe(true);
    await pass((await pass(host).isVisible()) ? host : guest).click();
  };
  let turns = 0;
  while (turns < 35 && !(await reshuffled.isVisible())) {
    await passOnce();
    turns++;
  }
  await expect(reshuffled).toBeVisible();
  expect(turns).toBeGreaterThan(15);
  await passOnce();
  await passOnce();
});
