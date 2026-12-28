import type { LastResolutionView } from "@/components/game/useCenterCardsPresentation";

export type Lesson = {
  title: string;
  /** Said before the player acts. */
  before: string;
  /** Said when the third card is on the table. */
  after: string;
  pot: number;
  bankroll: number;
  action: LastResolutionView["kind"];
  bet?: number;
  a: { rank: number; suit: string };
  b: { rank: number; suit: string };
  third?: { rank: number; suit: string };
};

/** One small thing at a time. A test plays every lesson with the real rules. */
export const LESSONS: Lesson[] = [
  {
    title: "Will the next card fall between?",
    before: "You get two cards: 4 and 10. If the next card falls between them, you win. 5, 6, 7, 8 and 9 all win, so bet.",
    after: "The 7 is between 4 and 10. You take your bet, 10 chips, out of the pot.",
    pot: 40, bankroll: 90, action: "bet", bet: 10,
    a: { rank: 4, suit: "H" }, b: { rank: 10, suit: "S" }, third: { rank: 7, suit: "D" },
  },
  {
    title: "The same card loses",
    before: "Now 5 and 9. Only 6, 7 and 8 win. Try a small bet.",
    after: "Another 9. It is not between them, so you lose, and your 10 chips go into the pot.",
    pot: 30, bankroll: 100, action: "bet", bet: 10,
    a: { rank: 5, suit: "C" }, b: { rank: 9, suit: "H" }, third: { rank: 9, suit: "S" },
  },
  {
    title: "When nothing can win, pass",
    before: "No card falls between 7 and 8, or between two equal cards. Passing costs nothing.",
    after: "Well done. You keep your chips, and the next player gets two new cards.",
    pot: 40, bankroll: 90, action: "pass",
    a: { rank: 7, suit: "D" }, b: { rank: 8, suit: "C" },
  },
  {
    title: "KOUPPI: the whole pot",
    before: "The ace is the lowest card and the king the highest, so almost every card wins. KOUPPI plays for the whole pot at once.",
    after: "You win the whole pot: 60 chips. With a losing card you would have paid 60 chips into it.",
    pot: 60, bankroll: 90, action: "kouppi",
    a: { rank: 1, suit: "S" }, b: { rank: 13, suit: "H" }, third: { rank: 6, suit: "C" },
  },
  {
    title: "SHISTRI: a small bet for everything",
    before: "Only the 7 wins between 6 and 8. SHISTRI costs just 7 chips here, and the 7 wins the whole pot.",
    after: "There is the 7! You risked 7 chips and win the whole pot: 100 chips.",
    pot: 100, bankroll: 90, action: "shistri", bet: 7,
    a: { rank: 6, suit: "S" }, b: { rank: 8, suit: "D" }, third: { rank: 7, suit: "H" },
  },
];
