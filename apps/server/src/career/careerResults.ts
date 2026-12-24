import type { Room } from "../types.js";

export type CareerPlayerResult = {
  userId: string;
  /** Chips on the table when the match ended */
  finalBankroll: number;
  /** Net chips won or lost; the results of one match always add up to zero */
  chipsWon: number;
  handsWon: number;
  handsPlayed: number;
};

/**
 * Work out what each player won or lost in a Career match.
 *
 * Both players brought one buy-in. Stacks of players who already left come from
 * `room.career.stacks`. Chips still in the pot go to the last player seated; when
 * several are seated nobody can win them any more, so they are shared equally.
 */
export function computeCareerResults(room: Room): CareerPlayerResult[] {
  const state = room.state;
  const career = room.career;
  if (!state || !career) return [];

  const stacks: Record<string, number> = { ...career.stacks };
  for (const p of state.players) stacks[p.id] = p.bankroll;

  const seated = state.players.length > 0 ? state.players.map((p) => p.id) : Object.keys(stacks);
  let pot = state.round.pot;
  seated.forEach((id, i) => {
    const share = Math.ceil(pot / (seated.length - i));
    stacks[id] = (stacks[id] ?? 0) + share;
    pot -= share;
  });

  const handsPlayed = state.completedRounds ?? 0;
  return Object.entries(stacks).map(([userId, stack]) => ({
    userId,
    finalBankroll: stack,
    chipsWon: stack - state.config.startingBankroll,
    handsWon: career.handsWon[userId] ?? 0,
    handsPlayed,
  }));
}
