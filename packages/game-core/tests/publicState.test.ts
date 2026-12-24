import { describe, expect, it, vi } from "vitest";
import { applyAction, initGame, toPublicState } from "../src/index";

const players = [
  { id: "p1", name: "A" },
  { id: "p2", name: "B" },
];

function liveGame() {
  let s = initGame({ players, seed: 5 });
  for (const type of ["startRound", "ante", "determineStarter", "startTurn"] as const) {
    s = applyAction(s, { type });
  }
  return s;
}

describe("toPublicState", () => {
  it("leaves out the deck, discard, seed and random source", () => {
    const view = toPublicState(liveGame()) as Record<string, unknown>;
    for (const key of ["deck", "discard", "seed", "rng"]) expect(view).not.toHaveProperty(key);
  });

  it("does not contain any undealt card anywhere in the payload", () => {
    const s = liveGame();
    const json = JSON.stringify(toPublicState(s));
    for (const card of s.deck) expect(json).not.toContain(`"${card.id}"`);
  });

  it("keeps what the table needs, including the remaining card count", () => {
    const s = liveGame();
    const view = toPublicState(s);
    expect(view.shoe.remaining).toBe(s.deck.length);
    expect(view.players).toEqual(s.players);
    expect(view.turn).toEqual(s.turn);
    expect(view.round).toEqual(s.round);
    expect(view.config).toEqual(s.config);
    expect(view.phase).toBe("Round");
  });

  it("does not leak fields added to the game state later", () => {
    const s = { ...liveGame(), nextCards: ["secret"] };
    expect(toPublicState(s)).not.toHaveProperty("nextCards");
  });
});

describe("injected random source", () => {
  it("shuffles from the supplied source and stores no seed", () => {
    const rng = vi.fn(() => 0.25);
    const s = initGame({ players, rng });
    expect(rng).toHaveBeenCalledTimes(51);
    expect(s.seed).toBeNull();
    expect(s.rng).toBe(rng);
  });

  it("keeps seeded shuffles reproducible for tests", () => {
    const a = initGame({ players, seed: 99 }).deck.map((c) => c.id);
    const b = initGame({ players, seed: 99 }).deck.map((c) => c.id);
    expect(a).toEqual(b);
  });

  it("does not fall back to a fixed, predictable deck when no seed is given", () => {
    const a = initGame({ players }).deck.map((c) => c.id);
    const b = initGame({ players }).deck.map((c) => c.id);
    expect(a).not.toEqual(b);
  });
});
