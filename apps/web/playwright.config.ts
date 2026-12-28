import { defineConfig, devices } from "@playwright/test";

const webPort = process.env.PLAYWRIGHT_WEB_PORT ?? "3000";
const webUrl = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${webPort}`;

const PHONE_TESTS = /(phone|table-layout|friends|learn|greek|access)\.spec\.ts/;

/**
 * Minimal Playwright smoke config.
 * Starts the Next.js web app only. Full Career/MP E2E still needs the game server.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL: webUrl,
    actionTimeout: 8_000,
    trace: "on-first-retry",
  },
  projects: [
    { name: "desktop", use: devices["Desktop Chrome"], testIgnore: /restart/ },
    // The same tests in the browser engine of iPhones, and as an Android phone.
    // Test computers draw without a graphics chip, so at 1x instead of 3x sharpness. The layout is the same.
    { name: "iphone", use: { ...devices["iPhone 13"], deviceScaleFactor: 1 }, testMatch: PHONE_TESTS },
    { name: "android", use: devices["Pixel 7"], testMatch: PHONE_TESTS },
    // Last and alone, because it restarts the game server.
    { name: "restart", use: devices["Desktop Chrome"], testMatch: /restart\.spec\.ts/, dependencies: ["desktop", "iphone", "android"] },
  ],
  webServer: {
    // PLAYWRIGHT_PROD=1 tests the built site (run "next build" first), which is much faster.
    command: `pnpm exec next ${process.env.PLAYWRIGHT_PROD ? "start" : "dev"} -H 127.0.0.1 -p ${webPort}`,
    url: webUrl,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
