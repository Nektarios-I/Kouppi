import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerStatusBanner from "@/components/ServerStatusBanner";
import { checkServer, noticeSlowReply, useServerStatus } from "@/store/serverStatusStore";

const fetchMock = vi.fn();
const reply = (body: object, ok = true) => Promise.resolve({ ok, json: async () => body });
const never = () => new Promise(() => {});
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useServerStatus.setState({ status: "ok" });
});
afterEach(async () => {
  fetchMock.mockImplementation(() => reply({ ok: true, database: true }));
  await wait(20_000); // let the check finish
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("server status", () => {
  it("shows nothing when the server answers quickly", async () => {
    fetchMock.mockImplementation(() => reply({ ok: true, database: true }));
    render(<ServerStatusBanner />);
    await wait(5000);
    expect(screen.queryByRole("status")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says the server is waking up while it does not answer, then disappears", async () => {
    fetchMock.mockImplementation(never);
    render(<ServerStatusBanner />);
    await wait(3000);
    expect(screen.getByRole("status").textContent).toMatch(/server is waking up/i);
    fetchMock.mockImplementation(() => reply({ ok: true, database: true }));
    await wait(15_000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("treats a proxy error page as still waking up", async () => {
    fetchMock.mockImplementation(() => reply({}, false));
    render(<ServerStatusBanner />);
    await wait(100);
    expect(screen.getByRole("status").textContent).toMatch(/waking up/i);
  });

  it("says accounts are loading while the database is not ready", async () => {
    fetchMock.mockImplementation(() => reply({ ok: true, database: false }));
    render(<ServerStatusBanner />);
    await wait(100);
    expect(screen.getByRole("status").textContent).toMatch(/accounts/i);
  });

  it("stops promising after three minutes", async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error("down")));
    render(<ServerStatusBanner />);
    await wait(185_000);
    expect(screen.getByRole("status").textContent).toMatch(/cannot reach/i);
  });

  it("a slow login starts the check", async () => {
    render(<ServerStatusBanner />);
    fetchMock.mockImplementation(never);
    void noticeSlowReply(never());
    await wait(9000);
    expect(screen.getByRole("status").textContent).toMatch(/waking up/i);
  });

  it("runs one check at a time", async () => {
    fetchMock.mockImplementation(never);
    checkServer();
    checkServer();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
