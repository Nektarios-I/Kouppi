import { describeDevice } from "@/lib/accountApi";
import { resolveAuthApiBase } from "@/lib/serverUrl";

const MAX_PER_VISIT = 3;
/** Lost connections, blocked sounds, a page from before an update, browser add-ons: nothing to repair. */
const QUIET_NAMES = ["AbortError", "NotAllowedError", "ChunkLoadError"];
const QUIET_TEXT = /failed to fetch|load failed|networkerror|loading (css )?chunk|script error|resizeobserver|-extension:\/\//i;

const sent = new Set<string>();

export function resetCrashReporter(): void {
  sent.clear();
}

/** Tell the owner about an error in the website. Sends no name and nothing the player typed. */
export function reportCrash(error: unknown): void {
  try {
    if (!(error instanceof Error) || QUIET_NAMES.includes(error.name)) return;
    const title = `${error.name}: ${error.message}`;
    const text = `${title}\n${(error.stack ?? "").replace(title, "").trim()}`.slice(0, 2000);
    if (QUIET_TEXT.test(text) || sent.has(title) || sent.size >= MAX_PER_VISIT) return;
    sent.add(title);
    const base = resolveAuthApiBase();
    if (!base.ok) return;
    void fetch(`${base.url}/api/reports/crash`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, device: describeDevice() }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // A failing report must not become a second error.
  }
}

export function installCrashReporter(): () => void {
  const onError = (event: ErrorEvent) => reportCrash(event.error);
  const onRejection = (event: PromiseRejectionEvent) => reportCrash(event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
