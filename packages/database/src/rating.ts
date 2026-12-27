/**
 * Rating Module - Elo rating and trophy calculations
 */

/**
 * Calculate expected score (probability of winning) for player A against player B
 * Using the standard Elo formula
 */
export function calculateExpectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

/**
 * Determine K-factor based on games played
 * - New players (< 30 games): K=40 for faster adjustment
 * - Intermediate (30-100 games): K=24 
 * - Established (100+ games): K=16 for stability
 */
export function getKFactor(gamesPlayed: number): number {
  if (gamesPlayed < 30) return 40;
  if (gamesPlayed < 100) return 24;
  return 16;
}

/**
 * Calculate rating change after a match
 */
export function calculateRatingChange(
  playerRating: number,
  opponentRating: number,
  won: boolean,
  playerGamesPlayed: number
): number {
  const expected = calculateExpectedScore(playerRating, opponentRating);
  const actual = won ? 1 : 0;
  const k = getKFactor(playerGamesPlayed);
  
  return Math.round(k * (actual - expected));
}

/**
 * Calculate trophy change after a match
 * Trophy changes are more visible/simple than Elo
 * 
 * Base: +30 for win, -30 for loss
 * Adjustment: ±5 per 100 rating difference
 */
export function calculateTrophyChange(
  playerRating: number,
  opponentRating: number,
  won: boolean
): number {
  const ratingDiff = opponentRating - playerRating;
  const adjustment = Math.floor(ratingDiff / 100) * 5;
  
  if (won) {
    // Win vs higher rated = more trophies (max +45, min +20)
    return Math.min(45, Math.max(20, 30 + adjustment));
  } else {
    // Loss vs lower rated = more trophies lost (max -40, min -10)
    return -Math.min(40, Math.max(10, 30 - adjustment));
  }
}

/**
 * Calculate match results for both players
 */
export interface MatchResult {
  player1RatingChange: number;
  player2RatingChange: number;
  player1TrophyChange: number;
  player2TrophyChange: number;
}

export function calculateMatchResults(
  player1Rating: number,
  player2Rating: number,
  player1GamesPlayed: number,
  player2GamesPlayed: number,
  player1Won: boolean
): MatchResult {
  const player1RatingChange = calculateRatingChange(
    player1Rating,
    player2Rating,
    player1Won,
    player1GamesPlayed
  );
  
  const player2RatingChange = calculateRatingChange(
    player2Rating,
    player1Rating,
    !player1Won,
    player2GamesPlayed
  );
  
  const player1TrophyChange = calculateTrophyChange(
    player1Rating,
    player2Rating,
    player1Won
  );
  
  const player2TrophyChange = calculateTrophyChange(
    player2Rating,
    player1Rating,
    !player1Won
  );
  
  return {
    player1RatingChange,
    player2RatingChange,
    player1TrophyChange,
    player2TrophyChange,
  };
}

/**
 * Get matchmaking rating range based on wait time
 * Range expands as player waits longer
 * 
 * @param waitTimeSeconds How long the player has been waiting
 * @returns Allowed rating difference
 */
export function getMatchmakingRange(waitTimeSeconds: number): number {
  // Start with ±100, expand by 50 every 5 seconds, max ±500
  const base = 100;
  const expansion = Math.floor(waitTimeSeconds / 5) * 50;
  return Math.min(500, base + expansion);
}

/**
 * Check if two players are compatible for matchmaking
 * Includes fallback logic for low-concurrency scenarios
 */
export function isMatchmakingCompatible(
  rating1: number,
  rating2: number,
  waitTime1: number,
  waitTime2: number
): boolean {
  // The newer player decides: someone who has just arrived should first get a fair opponent.
  const waited = Math.min(waitTime1, waitTime2);
  if (waited >= 45) return true;
  let range = getMatchmakingRange(waited);
  if (waited >= 15) range = Math.max(range, 250);
  if (waited >= 30) range = Math.max(range, 400);
  return Math.abs(rating1 - rating2) <= range;
}

/** Ratings further apart than this: the match is for chips only. */
export const MAX_RANKED_GAP = 400;

/**
 * How much of the ranking change counts, from 1 (all) to 0 (none).
 * Friends playing each other all day must not climb by it.
 */
export function rankedShare(ratingA: number, ratingB: number, earlierMatchesToday: number): number {
  if (Math.abs(ratingA - ratingB) > MAX_RANKED_GAP) return 0;
  return [1, 1, 0.5, 0.25][earlierMatchesToday] ?? 0;
}

/**
 * Calculate new rating after a match (returns absolute rating, not change)
 */
export function calculateNewRating(
  playerRating: number,
  opponentRating: number,
  score: number, // 1 = win, 0 = loss, 0.5 = draw
  gamesPlayed: number = 50
): number {
  const expected = calculateExpectedScore(playerRating, opponentRating);
  const k = getKFactor(gamesPlayed);
  const change = Math.round(k * (score - expected));
  return playerRating + change;
}
