/**
 * Whether the game server is reachable. The free server sleeps when nobody plays and
 * needs up to a minute to start, so a slow answer is normal and not an error.
 */
import { create } from "zustand";
import { getServerUrl } from "@/lib/serverUrl";

export type ServerStatus = "ok" | "waking" | "loading" | "restarting" | "down";

const SLOW_MS = 2_500;
const TIMEOUT_MS = 8_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 180_000;

export const useServerStatus = create<{ status: ServerStatus }>(() => ({ status: "ok" }));

let checking = false;

async function ask(): Promise<ServerStatus> {
  try {
    const response = await Promise.race([
      fetch(`${getServerUrl()}/health/ready`, { cache: "no-store" }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS)),
    ]);
    if (!response.ok) return "waking";
    const body = await response.json();
    return body.database === false ? "loading" : "ok";
  } catch {
    return "waking";
  }
}

/** Ask the server until it is ready. Asking also wakes it. */
export function checkServer(): void {
  if (checking) return;
  checking = true;
  void (async () => {
    const startedAt = Date.now();
    const slow = setTimeout(() => useServerStatus.setState({ status: "waking" }), SLOW_MS);
    for (;;) {
      const status = await ask();
      clearTimeout(slow);
      const tooLong = status === "waking" && Date.now() - startedAt > GIVE_UP_MS;
      useServerStatus.setState({ status: tooLong ? "down" : status });
      if (status === "ok") break;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
    checking = false;
  })();
}

/** Start a check when a request takes long or fails. */
export async function noticeSlowReply<T>(request: Promise<T>): Promise<T> {
  const timer = setTimeout(checkServer, SLOW_MS);
  try {
    return await request;
  } catch (error) {
    checkServer();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The server said it is about to restart. */
export function serverIsRestarting(): void {
  useServerStatus.setState({ status: "restarting" });
  setTimeout(checkServer, 20_000);
}
