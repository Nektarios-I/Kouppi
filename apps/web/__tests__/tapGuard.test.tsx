import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GameActionPanel from "@/components/game/GameActionPanel";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function panel() {
  const onPass = vi.fn();
  render(
    <GameActionPanel
      bet={10} onBetChange={() => {}} minBet={10} maxBet={50} bankroll={100} pot={50}
      canKouppi shistriEligible={false} shistriAmount={0}
      onPass={onPass} onBet={() => {}} onKouppi={() => {}} onShistri={() => {}}
    />
  );
  const tap = (pointerType: string) => {
    const button = screen.getByRole("button", { name: "Pass turn" });
    const down = new MouseEvent("pointerdown", { bubbles: true });
    Object.defineProperty(down, "pointerType", { value: pointerType });
    fireEvent(button, down);
    fireEvent.click(button);
  };
  return { onPass, tap };
}

it("ignores a finger that lands the moment the buttons appear, then works", () => {
  const { onPass, tap } = panel();
  tap("touch");
  expect(onPass).not.toHaveBeenCalled();
  vi.advanceTimersByTime(400);
  tap("touch");
  expect(onPass).toHaveBeenCalledTimes(1);
});

it("never blocks a mouse", () => {
  const { onPass, tap } = panel();
  tap("mouse");
  expect(onPass).toHaveBeenCalledTimes(1);
});
