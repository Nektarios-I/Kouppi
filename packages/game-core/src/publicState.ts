import type { GameState } from "./types.js";

/** What players and spectators may see. Deck order, discard and seed stay on the server. */
export type PublicGameState = Omit<GameState, "seed" | "rng" | "deck" | "discard">;

/**
 * The only way game state may leave the server. Fields are listed one by one,
 * so anything added to GameState stays private until it is added here.
 */
export function toPublicState(state: GameState): PublicGameState {
  return {
    players: state.players,
    currentIndex: state.currentIndex,
    round: state.round,
    config: state.config,
    shoe: state.shoe,
    turn: state.turn,
    history: state.history,
    phase: state.phase,
    lastResolution: state.lastResolution,
    awaitNext: state.awaitNext,
    completedRounds: state.completedRounds,
  };
}
