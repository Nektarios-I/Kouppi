/**
 * Matchmaking Queue System
 * 
 * Manages the career mode matchmaking queue with:
 * - Rating-based matching with expanding search
 * - Queue timeouts
 * - Match creation
 */

import { getMatchmakingRange, isMatchmakingCompatible } from "@kouppi/database";
import { v4 as uuidv4 } from "uuid";
import { getAnteOptionById } from "./tiers.js";

/**
 * Queue entry for a player waiting for a match
 */
export interface QueueEntry {
  playerId: string;
  playerName: string;
  rating: number;
  trophies: number;
  socketId: string;
  /** The exact table the player chose; ignored when anteIds is set */
  anteId: string;
  /** Every stake the player accepts ("Play" searches all that fit) */
  anteIds?: string[];
  /** Whom they played last, to avoid an immediate rematch */
  lastOpponentId?: string;
  queuedAt: number;
}

/**
 * Match found result
 */
export interface MatchFound {
  roomId: string;
  player1: QueueEntry;
  player2: QueueEntry;
  /** The stake both accept */
  anteId: string;
}

// In-memory queue
const queue = new Map<string, QueueEntry>();

/** How long the first of the two waited, for the last matches, in seconds */
let recentWaits: number[] = [];

/** The usual waiting time (median), or null when nobody has been matched yet. */
export function getUsualWait(): number | null {
  if (recentWaits.length === 0) return null;
  const sorted = [...recentWaits].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** With nobody else around, a rematch is better than no match. */
export const REMATCH_AFTER_SECONDS = 20;

/**
 * The stake for two players: the highest one both accept. Each budget is a list from the
 * cheapest table up, so this is the lower of their two limits.
 */
function sharedStake(a: QueueEntry, b: QueueEntry): string | null {
  const accepts = (p: QueueEntry) => p.anteIds ?? [p.anteId];
  const buyIn = (id: string) => getAnteOptionById(id)?.ante.buyIn ?? 0;
  const shared = accepts(a).filter((id) => accepts(b).includes(id));
  return shared.sort((x, y) => buyIn(y) - buyIn(x))[0] ?? null;
}

// Injectable clock for deterministic tests
let queueNow: () => number = () => Date.now();

export function setQueueClock(nowFn: () => number): void {
  queueNow = nowFn;
}

export function resetQueueClock(): void {
  queueNow = () => Date.now();
}

function nowMs(): number {
  return queueNow();
}

// Callbacks for match events
let onMatchFoundCallback: ((match: MatchFound) => void) | null = null;

/**
 * Set the callback for when a match is found.
 * Production server factory registers this once per server instance.
 */
export function setOnMatchFound(callback: (match: MatchFound) => void): void {
  onMatchFoundCallback = callback;
}

/** Clear the match-found handler (server shutdown / test cleanup). */
export function clearOnMatchFound(): void {
  onMatchFoundCallback = null;
}

/** Whether a match-found handler is currently registered. */
export function hasMatchFoundHandler(): boolean {
  return onMatchFoundCallback !== null;
}

/**
 * Add a player to the matchmaking queue
 */
export function joinQueue(entry: QueueEntry): { success: boolean; position: number } {
  // Check if already in queue
  if (queue.has(entry.playerId)) {
    const existing = queue.get(entry.playerId)!;
    // Update socket ID and ante if reconnecting / refreshing
    existing.socketId = entry.socketId;
    existing.anteId = entry.anteId;
    existing.anteIds = entry.anteIds;
    // Re-attempt match after reconnect / ante refresh
    tryFindMatch(entry.playerId);
    return { success: true, position: getQueuePosition(entry.playerId) };
  }
  
  // Add to queue
  queue.set(entry.playerId, {
    ...entry,
    queuedAt: nowMs(),
  });
  
  // Try to find a match immediately
  tryFindMatch(entry.playerId);
  
  return { success: true, position: getQueuePosition(entry.playerId) };
}

/**
 * Remove a player from the queue
 */
export function leaveQueue(playerId: string): boolean {
  return queue.delete(playerId);
}

/**
 * Get a player's queue entry
 */
export function getQueueEntry(playerId: string): QueueEntry | undefined {
  return queue.get(playerId);
}

/**
 * Check if a player is in the queue
 */
export function isInQueue(playerId: string): boolean {
  return queue.has(playerId);
}

/**
 * Get queue position for a player
 */
export function getQueuePosition(playerId: string): number {
  let position = 1;
  for (const [id] of queue) {
    if (id === playerId) return position;
    position++;
  }
  return 0;
}

/**
 * Get queue size
 */
export function getQueueSize(): number {
  return queue.size;
}

/**
 * Get wait time for a player in seconds
 */
export function getWaitTime(playerId: string): number {
  const entry = queue.get(playerId);
  if (!entry) return 0;
  return Math.floor((nowMs() - entry.queuedAt) / 1000);
}

/**
 * Try to find a match for a player
 */
export function tryFindMatch(playerId: string): MatchFound | null {
  const player = queue.get(playerId);
  if (!player) return null;
  
  const playerWaitTime = getWaitTime(playerId);
  
  // Find best match
  let bestMatch: QueueEntry | null = null;
  let bestStake = "";
  let bestScore = Infinity;
  
  for (const [otherId, other] of queue) {
    if (otherId === playerId) continue;
    const stake = sharedStake(player, other);
    if (!stake) continue;

    const otherWaitTime = getWaitTime(otherId);
    
    const rematch = player.lastOpponentId === otherId || other.lastOpponentId === playerId;
    if (rematch && Math.min(playerWaitTime, otherWaitTime) < REMATCH_AFTER_SECONDS) continue;

    // Check if compatible based on wait time and rating
    if (isMatchmakingCompatible(player.rating, other.rating, playerWaitTime, otherWaitTime)) {
      // Score based on rating difference (lower is better)
      const score = Math.abs(player.rating - other.rating);
      if (score < bestScore) {
        bestScore = score;
        bestMatch = other;
        bestStake = stake;
      }
    }
  }
  
  if (bestMatch) {
    // Create match
    const match: MatchFound = {
      roomId: `career_${uuidv4().slice(0, 8)}`,
      player1: player,
      player2: bestMatch,
      anteId: bestStake,
    };
    recentWaits = [...recentWaits, Math.max(playerWaitTime, getWaitTime(bestMatch.playerId))].slice(-20);
    
    // Remove both players from queue
    queue.delete(playerId);
    queue.delete(bestMatch.playerId);
    
    // Notify via callback
    if (onMatchFoundCallback) {
      onMatchFoundCallback(match);
    }
    
    return match;
  }
  
  return null;
}

/**
 * Run matchmaking for all players in queue
 * Should be called periodically
 */
export function runMatchmaking(): MatchFound[] {
  const matches: MatchFound[] = [];
  const processed = new Set<string>();
  
  for (const [playerId] of queue) {
    if (processed.has(playerId)) continue;
    
    const match = tryFindMatch(playerId);
    if (match) {
      matches.push(match);
      processed.add(match.player1.playerId);
      processed.add(match.player2.playerId);
    }
  }
  
  return matches;
}

/**
 * Get queue status for a player
 */
export function getQueueStatus(playerId: string): {
  inQueue: boolean;
  position: number;
  waitTime: number;
  searchRange: number;
  queueSize: number;
  fallbackMode?: "expanded" | "cross-tier" | "quick-match";
} {
  const inQueue = isInQueue(playerId);
  const waitTime = getWaitTime(playerId);
  
  // Determine fallback mode
  let fallbackMode: "expanded" | "cross-tier" | "quick-match" | undefined;
  if (waitTime >= 45) {
    fallbackMode = "quick-match";
  } else if (waitTime >= 30) {
    fallbackMode = "cross-tier";
  } else if (waitTime >= 15) {
    fallbackMode = "expanded";
  }
  
  return {
    inQueue,
    position: inQueue ? getQueuePosition(playerId) : 0,
    waitTime,
    searchRange: getMatchmakingRange(waitTime),
    queueSize: getQueueSize(),
    fallbackMode,
  };
}

/** Everyone searching now, with their waiting time in seconds, longest first. */
export function searchingPlayers(): (QueueEntry & { waited: number })[] {
  return [...queue.values()]
    .map((entry) => ({ ...entry, waited: getWaitTime(entry.playerId) }))
    .sort((a, b) => b.waited - a.waited);
}

/**
 * Clear the queue (for testing/reset)
 */
export function clearQueue(): void {
  queue.clear();
  recentWaits = [];
  resetQueueClock();
}
