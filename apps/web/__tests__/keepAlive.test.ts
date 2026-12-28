import { afterEach, describe, expect, it, vi } from "vitest";
import { checkConnection, checkOnReturn } from "@/lib/keepAlive";

function fakeSocket(connected: boolean, answers: boolean) {
  const close = vi.fn();
  return {
    connected,
    connect: vi.fn(),
    io: { engine: { close } },
    timeout: (ms: number) => ({
      emit: (_: string, cb: (e: Error | null) => void) => {
        if (answers) cb(null);
        else setTimeout(() => cb(new Error("timeout")), ms);
      },
    }),
  } as any;
}

afterEach(() => vi.useRealTimers());

describe("coming back to the page", () => {
  it("reconnects at once when the connection is known to be gone", () => {
    const s = fakeSocket(false, false);
    checkConnection(s);
    expect(s.connect).toHaveBeenCalled();
  });

  it("drops a connection that looks open but does not answer", () => {
    vi.useFakeTimers();
    const s = fakeSocket(true, false);
    checkConnection(s);
    expect(s.io.engine.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3_000);
    expect(s.io.engine.close).toHaveBeenCalled();
  });

  it("keeps a working connection, and checks when the page is shown again", () => {
    const s = fakeSocket(true, true);
    const seen = vi.spyOn(s, "timeout");
    checkOnReturn(() => s);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toHaveBeenCalled();
    expect(s.io.engine.close).not.toHaveBeenCalled();
  });
});
