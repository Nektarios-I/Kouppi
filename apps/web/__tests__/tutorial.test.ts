import { describe, expect, it } from "vitest";
import { applyAction, initGame } from "@kouppi/game-core";
import { LESSONS } from "@/lib/tutorial";

/** Play the lesson with the real rules. */
function play(l: (typeof LESSONS)[number]) {
  const players = [{ id: "you", name: "You" }, { id: "bot", name: "Bot", isBot: true }];
  let s = initGame({ players, seed: 1 });
  for (const type of ["startRound", "ante", "determineStarter", "startTurn"] as const) s = applyAction(s, { type });
  s.currentIndex = 0;
  s.players[0]!.bankroll = l.bankroll;
  s.round.pot = l.pot;
  s.turn = { ...s.turn!, playerId: "you", upcards: { a: l.a, b: l.b } as any };
  if (l.third) s.deck = s.deck.map(() => l.third!) as any;
  s = applyAction(s, l.action === "bet" ? { type: "bet", amount: l.bet! } : { type: l.action });
  return { pot: s.round.pot, bankroll: s.players[0]!.bankroll, stake: s.lastResolution?.kind === "shistri" ? l.bet : undefined };
}

describe("the tutorial teaches the real rules", () => {
  const results = [
    { pot: 30, bankroll: 100 },
    { pot: 40, bankroll: 90 },
    { pot: 40, bankroll: 90 },
    { pot: 0, bankroll: 150 },
    { pot: 0, bankroll: 190 },
  ];
  LESSONS.forEach((lesson, i) => it(lesson.title, () => expect(play(lesson)).toMatchObject(results[i]!)));

  it("a lost SHISTRI costs the 7 chips it promises", () => {
    const shistri = LESSONS.find((l) => l.action === "shistri")!;
    expect(play({ ...shistri, third: { rank: 2, suit: "S" } })).toMatchObject({ pot: 107, bankroll: 83 });
  });

  it("covers all four actions", () => {
    expect(new Set(LESSONS.map((l) => l.action))).toEqual(new Set(["pass", "bet", "kouppi", "shistri"]));
  });
});
