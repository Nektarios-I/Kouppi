import { beforeEach, describe, expect, it, vi } from "vitest";
import { installCrashReporter, reportCrash, resetCrashReporter } from "@/lib/crashReporter";

const sent = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => ({ url: String(c[0]), ...JSON.parse(c[1].body) }));

describe("crash reports", () => {
  beforeEach(() => {
    resetCrashReporter();
    process.env.NEXT_PUBLIC_SERVER_URL = "http://localhost:4000";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  });

  it("sends an error once, with the place in the code and the device", () => {
    const error = new TypeError("x is undefined");
    reportCrash(error);
    reportCrash(error);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ url: "http://localhost:4000/api/reports/crash", device: { page: "/" } });
    expect(sent()[0].message).toContain("TypeError: x is undefined");
    expect(sent()[0].message).toContain("crashReporter.test");
  });

  it("stays quiet about lost connections, stopped requests and other people's scripts", () => {
    for (const quiet of [
      new TypeError("Failed to fetch"),
      new TypeError("Load failed"),
      new DOMException("The play() request was interrupted", "AbortError"),
      new DOMException("play() needs a tap", "NotAllowedError"),
      Object.assign(new Error("Loading chunk 12 failed"), { name: "ChunkLoadError" }),
      "Script error.",
      Object.assign(new Error("boom"), { stack: "Error: boom\n at chrome-extension://abc/x.js:1:1" }),
      undefined,
    ])
      reportCrash(quiet);
    expect(sent()).toHaveLength(0);
  });

  it("sends at most three for each visit, and never fails itself", () => {
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("offline"); }));
    for (let i = 0; i < 9; i++) expect(() => reportCrash(new Error(`e${i}`))).not.toThrow();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("hears errors nobody caught", () => {
    const stop = installCrashReporter();
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("from an event") }));
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("from a promise") }));
    expect(sent().map((s) => s.message.split("\n")[0])).toEqual(["Error: from an event", "Error: from a promise"]);
    stop();
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("later") }));
    expect(sent()).toHaveLength(2);
  });
});
