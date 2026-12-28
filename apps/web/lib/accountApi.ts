import { AUTH_NETWORK_USER_MESSAGE, resolveAuthApiBase } from "@/lib/serverUrl";
import { useAuthStore } from "@/store/authStore";

export type ApiReply<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

/** Ask the game server something for the signed-in account, or for a guest. */
export async function accountApi<T = unknown>(path: string, body?: object): Promise<ApiReply<T>> {
  const base = resolveAuthApiBase();
  if (!base.ok) return { ok: false, error: base.userMessage };
  try {
    const response = await fetch(`${base.url}/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...useAuthStore.getState().getAuthHeader() },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    if (response.ok && data.success) return { ok: true, data };
    return { ok: false, error: data.error || "Something went wrong. Please try again.", code: data.code };
  } catch {
    return { ok: false, error: AUTH_NETWORK_USER_MESSAGE };
  }
}

/** What helps to find a problem. No name, no account, nothing typed by the player. */
export function describeDevice() {
  return {
    screen: `${window.screen.width}x${window.screen.height} at ${window.devicePixelRatio}`,
    window: `${window.innerWidth}x${window.innerHeight}`,
    browser: navigator.userAgent.slice(0, 300),
    page: window.location.pathname,
    language: navigator.language,
  };
}
