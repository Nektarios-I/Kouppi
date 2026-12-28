/** The name a guest used last, kept on this phone so an invite link can join straight away. */
const NAME_KEY = "kouppi_guest_name";

export function savedGuestName(): string {
  try {
    return sessionStorage.getItem("kouppi_player_name") || localStorage.getItem(NAME_KEY) || "";
  } catch {
    return "";
  }
}

/** Remember the guest and return their id; every browser tab gets its own id. */
export function saveGuest(name: string, currentId?: string | null): string {
  const id =
    currentId ||
    sessionStorage.getItem("kouppi_player_id") ||
    `player_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  sessionStorage.setItem("kouppi_player_id", id);
  sessionStorage.setItem("kouppi_player_name", name);
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Storage blocked: they will type the name again next time.
  }
  return id;
}
