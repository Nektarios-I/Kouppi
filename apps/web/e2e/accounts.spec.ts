/** Accounts on a phone: sign-up, a lost password, reports, the owner's page, deletion and safety headers. */
import { expect, test, type Page } from "@playwright/test";
import { needsGameServer, player } from "./career";
import { acceptRules, expectReachable } from "./helpers";

needsGameServer();
test.use({ viewport: { width: 360, height: 740 } });

const SERVER = process.env.PLAYWRIGHT_SERVER_URL ?? "http://127.0.0.1:4000";
const name = () => `e2e_${Math.random().toString(36).slice(2, 10)}`;
const button = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });

test("sign up, save the codes, forget the password, come back, and delete the account", async ({ page }) => {
  const username = name();
  await acceptRules(page);
  await page.goto("/career");
  await button(page, "Sign In").first().click();
  await button(page, "Sign up").click();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel(/^Password/).fill("password123");
  await page.getByLabel(/^Confirm password/).fill("password123");
  const dialog = page.locator(".game-modal-panel");
  await button(page, "Create Account").click();
  await expect(dialog.getByRole("list", { name: "Recovery codes" })).toHaveCount(0); // the age box is needed
  await page.getByRole("checkbox").check();
  await button(page, "Create Account").click();
  const shown = dialog.getByRole("list", { name: "Recovery codes" }).getByRole("listitem");
  await expect(shown).toHaveCount(8);
  await expectReachable(page, "I have saved them", 44);
  const codes = await shown.allInnerTexts();
  await button(page, "I have saved them").click();
  await button(page, "Logout").click();

  await button(page, "Sign In").first().click();
  await expect(page.getByLabel(/^Password/)).toHaveValue(""); // nothing left for the next person
  await button(page, "Forgot your password?").click();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Recovery code").fill(codes[0]!);
  await page.getByLabel(/^New password/).fill("another-pass");
  await page.getByLabel(/^Confirm password/).fill("another-pass");
  await button(page, "Set new password").click();
  await expect(button(page, "Logout")).toBeVisible();

  await button(page, "Account").click();
  await expect(page.getByText("You have 7 unused codes.")).toBeVisible();
  await button(page, "Delete my account").click();
  await page.getByLabel("Your password").fill("wrong-password");
  await button(page, "Delete for good").click();
  await expect(page.getByText("That password is not correct")).toBeVisible();
  await page.getByLabel("Your password").fill("another-pass");
  await button(page, "Delete for good").click();
  await expect(page.getByText("Your account and its data have been deleted.", { exact: false })).toBeVisible();
  const again = await page.request.post(`${SERVER}/api/auth/login`, { data: { username, password: "another-pass" } });
  expect(again.status()).toBe(401);
});

test("a report reaches the owner, who can close it and block a player", async ({ browser, page }) => {
  const bad = await player(browser);
  const badName = (await bad.me() as unknown as { username: string }).username;
  const text = `The cards froze ${name()}`;
  await acceptRules(page);
  await page.goto("/");
  await button(page, "Report a problem").click();
  await page.getByLabel("What went wrong?").fill(text);
  await button(page, "Send").click();
  await expect(page.getByText("Your report was sent.", { exact: false })).toBeVisible();

  const credentials = { username: "e2e_owner", password: "password123" };
  await page.request.post(`${SERVER}/api/auth/register`, { data: { ...credentials, ageConfirmed: true } });
  const { token, user } = await (await page.request.post(`${SERVER}/api/auth/login`, { data: credentials })).json();
  await page.evaluate((state) => localStorage.setItem("kouppi-auth", JSON.stringify({ state, version: 0 })), { token, user });
  await page.goto("/owner");
  const report = page.getByRole("listitem").filter({ hasText: text });
  await expect(report).toContainText("360x740");
  await report.getByRole("button", { name: "Finished" }).click();
  await expect(report).toHaveCount(0);

  page.on("dialog", (d) => void d.accept());
  await page.getByLabel("Username").fill(badName);
  await button(page, "Block").click();
  await expect(page.getByRole("listitem").filter({ hasText: badName })).toBeVisible();
  await bad.page.goto("/owner");
  await expect(bad.page.getByText("Nothing to read")).toHaveCount(0);
  const login = await page.request.post(`${SERVER}/api/auth/login`, { data: { username: badName, password: "password123" } });
  expect((await login.json()).code).toBe("account_blocked");
});

test("a guest with somebody else's name is asked for another one", async ({ browser, page }) => {
  const known = await player(browser);
  const username = (await known.me() as unknown as { username: string }).username;
  await known.page.goto("/lobby");
  await button(known.page, "Create Room").click();
  await button(known.page, "Create Room").last().click();
  await known.page.waitForURL(/\/room\//);
  const link = known.page.url();

  await acceptRules(page);
  await page.goto(link);
  await page.getByLabel("Your name").fill(username.toUpperCase());
  await button(page, "Join").click();
  await expect(page.getByText("That name belongs to another player.", { exact: false })).toBeVisible();
  await page.getByLabel("Your name").fill("Andreas");
  await button(page, "Join").click();
  await expect(page.getByText("Andreas").first()).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveCount(0);
});

test("the leaderboard lists players", async ({ browser }) => {
  const { page, me } = await player(browser);
  await page.goto("/leaderboard");
  await expect(page.getByText("No players found in this arena")).toHaveCount(0);
  await expect(page.locator(".lobby-player-row").first()).toBeVisible();
  await button(page, "Legend").click();
  await expect(page.getByText("No players found in this arena")).toBeVisible();
  expect((await me()).bankroll).toBe(1000);
});

test("pages cannot be shown inside another site, and the safety rules block nothing of ours", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && /Content Security|Refused/i.test(m.text()) && problems.push(m.text()));
  page.on("request", (r) => {
    const { hostname, protocol } = new URL(r.url());
    if (protocol.startsWith("http") && !["localhost", "127.0.0.1"].includes(hostname)) problems.push(`asks ${hostname}`);
  });
  await acceptRules(page);
  for (const path of ["/", "/lobby", "/career", "/how-to-play", "/privacy", "/play/single"]) {
    const reply = await page.goto(path);
    expect(reply!.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(reply!.headers()["x-frame-options"]).toBe("DENY");
    await page.waitForTimeout(400);
  }
  await button(page, "Start Game").click();
  await page.waitForTimeout(1500);
  expect(problems).toEqual([]);
});
