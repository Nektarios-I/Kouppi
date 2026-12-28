import { isDatabaseReady, saveCrash } from "@kouppi/database";
import { withoutSecrets } from "./redact.js";

/** Keep an unexpected error for the owner to read. Never fails itself. */
export function rememberCrash(where: string, error: unknown): void {
  try {
    if (!isDatabaseReady()) return;
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    saveCrash(`Server: ${where}`, withoutSecrets(text));
  } catch (failure) {
    console.error("[Server] Could not save a crash report:", failure);
  }
}
