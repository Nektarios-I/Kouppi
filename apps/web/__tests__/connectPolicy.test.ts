/** The browser may talk to every address that lib/serverUrl.ts can choose on a test computer. */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function allowed(env: Record<string, string>): Promise<string[]> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  // @ts-expect-error settings file without types
  const { default: config } = await import("../next.config.mjs");
  const [{ headers }] = await config.headers!();
  const policy = headers.find((h: { key: string }) => h.key === "Content-Security-Policy")!.value;
  return policy.split("; ").find((p: string) => p.startsWith("connect-src"))!.split(" ").slice(1);
}

describe("connect-src", () => {
  it("allows the local game server under both of its names when no address is set", async () => {
    const list = await allowed({ NODE_ENV: "production", NEXT_PUBLIC_SERVER_URL: "" });
    for (const host of ["localhost:4000", "127.0.0.1:4000"]) {
      expect(list).toContain(`http://${host}`);
      expect(list).toContain(`ws://${host}`);
    }
  });

  it("allows only the real game server on the live site", async () => {
    const list = await allowed({ NODE_ENV: "production", NEXT_PUBLIC_SERVER_URL: "https://game.example" });
    expect(list).toEqual(["'self'", "https://game.example", "wss://game.example"]);
  });

  it("allows a phone on the home network while developing", async () => {
    const list = await allowed({ NODE_ENV: "development", NEXT_PUBLIC_SERVER_URL: "" });
    expect(list).toEqual(expect.arrayContaining(["http:", "ws:"]));
  });
});
