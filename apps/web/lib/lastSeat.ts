export const SESSION_ROOM_KEY = "kouppi_active_room_code";
export const SESSION_ROOM_ID_KEY = "kouppi_active_room_id";
export const SESSION_SPECTATOR_KEY = "kouppi_active_room_spectator";
export const SESSION_JOIN_TOKEN_KEY = "kouppi_join_session_token";

/**
 * Phones close apps in the background, which empties sessionStorage. Keep a copy of the
 * seat, so the player can go back to it. Not used automatically: another tab may be playing.
 */
const LAST_SEAT_KEY = "kouppi_last_seat";
const LAST_SEAT_MS = 10 * 60_000;
const SEAT_KEYS = [SESSION_ROOM_KEY, SESSION_ROOM_ID_KEY, SESSION_SPECTATOR_KEY, SESSION_JOIN_TOKEN_KEY, "kouppi_player_id", "kouppi_player_name"];

export function copySeat() {
  try {
    const seat = Object.fromEntries(SEAT_KEYS.map((k) => [k, sessionStorage.getItem(k)]));
    if (seat[SESSION_JOIN_TOKEN_KEY]) localStorage.setItem(LAST_SEAT_KEY, JSON.stringify({ at: Date.now(), seat }));
  } catch {
    // Storage is full or blocked: going back after closing the app will not work.
  }
}

/** Code of the room this phone was playing in before the app was closed, if any. */
export function lastSeatRoom(): string | null {
  try {
    const { at, seat } = JSON.parse(localStorage.getItem(LAST_SEAT_KEY) || "null") ?? {};
    if (!seat || Date.now() - at > LAST_SEAT_MS || sessionStorage.getItem(SESSION_JOIN_TOKEN_KEY)) return null;
    return seat[SESSION_ROOM_KEY] || null;
  } catch {
    return null;
  }
}

export function takeLastSeat(): void {
  const { seat } = JSON.parse(localStorage.getItem(LAST_SEAT_KEY) || "{}");
  for (const [k, v] of Object.entries(seat ?? {})) if (typeof v === "string") sessionStorage.setItem(k, v);
}

export function forgetLastSeat(): void {
  localStorage.removeItem(LAST_SEAT_KEY);
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") copySeat();
  });
}
