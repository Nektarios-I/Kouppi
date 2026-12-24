import { describe, expect, it } from "vitest";
import { applyAction, initGame } from "../src/reducer";
import type { Card, DeckShufflePolicy, GameState } from "../src/types";

const POLICIES: DeckShufflePolicy[] = ["RESET_EACH_ROUND", "CONTINUOUS_SHOE"];

function newGame(policy: DeckShufflePolicy, players = 2, seed = 7): GameState {
  return initGame({
    players: Array.from({ length: players }, (_, i) => ({ id: `p${i}`, name: `P${i}` })),
    config: { deckCount: 1, shufflePolicy: policy, ante: 10, startingBankroll: 100 },
    seed,
  });
}

function startedRound(policy: DeckShufflePolicy, players = 2, seed = 7): GameState {
  let s = newGame(policy, players, seed);
  s = applyAction(s, { type: "startRound" });
  s = applyAction(s, { type: "ante" });
  return applyAction(s, { type: "determineStarter" });
}

/** Move cards from the deck to the discard until `left` remain. */
function runDown(s: GameState, left: number): GameState {
  const used = s.deck.slice(0, s.deck.length - left);
  return {
    ...s,
    deck: s.deck.slice(s.deck.length - left),
    discard: [...s.discard, ...used],
    shoe: { ...s.shoe, remaining: left },
  };
}

function faceUp(s: GameState): Card[] {
  const up = s.turn?.upcards;
  return up ? [up.a, up.b] : [];
}

function expectEveryCardOnce(s: GameState) {
  const ids = [...s.deck, ...s.discard, ...faceUp(s)].map((c) => c.id);
  expect(ids).toHaveLength(s.shoe.shoeSize);
  expect(new Set(ids).size).toBe(s.shoe.shoeSize);
}

describe.each(POLICIES)("deck runs out mid-round (%s)", (policy) => {
  it("keeps dealing for a round far longer than one deck and keeps the pot", () => {
    let s = startedRound(policy);
    const pot = s.round.pot;
    for (let i = 0; i < 120; i++) {
      s = applyAction(s, { type: "startTurn" });
      expect(s.turn?.upcards).toBeTruthy();
      expectEveryCardOnce(s);
      s = applyAction(s, { type: "pass" });
      s = applyAction(s, { type: "nextPlayer" });
    }
    expect(s.round.pot).toBe(pot);
    expect(s.phase).toBe("Round");
    expect(s.shoe.midRoundReshuffles).toBeGreaterThan(0);
  });

  it.each([0, 1])("deals two upcards when only %i card(s) remain", (left) => {
    const s = applyAction(runDown(startedRound(policy), left), { type: "startTurn" });
    expect(s.turn?.upcards).toBeTruthy();
    expect(s.shoe.remaining).toBe(50);
    expect(s.shoe.remaining).toBe(s.deck.length);
    expect(s.shoe.midRoundReshuffles).toBe(1);
    expect(s.history).toContain("Deck reshuffled");
    expectEveryCardOnce(s);
  });

  it("never deals a face-up card again when the third card needs a reshuffle", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const turn = applyAction(startedRound(policy, 2, seed), { type: "startTurn" });
      const up = faceUp(turn);
      const s = applyAction(runDown(turn, 0), { type: "bet", amount: 10 });
      const reveal = s.lastResolution!.reveal!;
      expect(up.map((c) => c.id)).not.toContain(reveal.id);
      expect(s.deck.map((c) => c.id)).not.toContain(up[0]!.id);
      expect(s.deck.map((c) => c.id)).not.toContain(up[1]!.id);
      expect(s.deck).toHaveLength(49);
      expectEveryCardOnce(s);
    }
  });

  it("recovers cards that disappeared when a player left mid-turn", () => {
    const turn = applyAction(startedRound(policy), { type: "startTurn" });
    // The leaver's face-up cards are in neither the deck nor the discard.
    const abandoned = { ...runDown(turn, 0), turn: null };
    const s = applyAction(abandoned, { type: "startTurn" });
    expectEveryCardOnce(s);
  });

  it("starter selection reshuffles instead of failing", () => {
    let s = newGame(policy, 4);
    s = applyAction(s, { type: "startRound" });
    s = applyAction(s, { type: "ante" });
    s = applyAction(runDown(s, 1), { type: "determineStarter" });
    expect(s.history.some((h) => h.startsWith("Starter decided"))).toBe(true);
    expectEveryCardOnce(s);
  });
});

it("a new round's normal shuffle is not reported as a mid-round reshuffle", () => {
  let s = startedRound("RESET_EACH_ROUND");
  s = applyAction(s, { type: "nextRound" });
  expect(s.shoe.midRoundReshuffles).toBe(0);
  expect(s.history).not.toContain("Deck reshuffled");
});
