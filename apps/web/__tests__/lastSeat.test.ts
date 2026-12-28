import { beforeEach, describe, expect, it, vi } from "vitest";
import { copySeat, forgetLastSeat, lastSeatRoom, SESSION_JOIN_TOKEN_KEY, SESSION_ROOM_KEY, takeLastSeat } from "@/lib/lastSeat";
import { savedGuestName, saveGuest } from "@/lib/guestName";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
});

function playing() {
  saveGuest("Ann", "p1");
  sessionStorage.setItem(SESSION_ROOM_KEY, "ABCD");
  sessionStorage.setItem(SESSION_JOIN_TOKEN_KEY, "token");
  copySeat();
}

describe("the phone closed the app during a game", () => {
  it("offers the same seat, with the same identity", () => {
    playing();
    expect(lastSeatRoom()).toBeNull(); // still playing in this tab
    sessionStorage.clear();
    expect(lastSeatRoom()).toBe("ABCD");
    takeLastSeat();
    expect(sessionStorage.getItem("kouppi_player_id")).toBe("p1");
    expect(sessionStorage.getItem(SESSION_JOIN_TOKEN_KEY)).toBe("token");
  });

  it("forgets the seat after leaving or after ten minutes", () => {
    playing();
    sessionStorage.clear();
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000 });
    expect(lastSeatRoom()).toBeNull();
    vi.useRealTimers();
    forgetLastSeat();
    expect(lastSeatRoom()).toBeNull();
  });

  it("remembers a guest's name for the next invite, but gives a new id", () => {
    const first = saveGuest("Ann");
    sessionStorage.clear();
    expect(savedGuestName()).toBe("Ann");
    expect(saveGuest("Ann")).not.toBe(first);
  });
});
