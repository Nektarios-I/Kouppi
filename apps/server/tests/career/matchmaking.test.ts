/** One Play button: search every affordable stake, avoid rematches, widen by the shorter wait. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearQueue, getUsualWait, joinQueue, resetQueueClock, runMatchmaking, setOnMatchFound, setQueueClock, type MatchFound, type QueueEntry,
} from "../../src/career/queue.js";
import { offeredStakes } from "../../src/career/tiers.js";

let now = 0;
let found: MatchFound[] = [];
const wait = (seconds: number) => {
  now += seconds * 1000;
  runMatchmaking();
};
const player = (id: string, o: Partial<QueueEntry> = {}): QueueEntry => ({
  playerId: id, playerName: id, rating: 1200, trophies: 0, socketId: `s-${id}`, anteId: "bronze-1", queuedAt: 0, ...o,
});

beforeEach(() => {
  clearQueue();
  now = 1_000_000;
  found = [];
  setQueueClock(() => now);
  setOnMatchFound((m) => found.push(m));
});
afterEach(() => {
  clearQueue();
  resetQueueClock();
});

describe("stakes", () => {
  it("offers tables up to a quarter of the chips", () => {
    expect(offeredStakes({ bankroll: 1000, rating: 1200 })).toEqual(["bronze-1", "bronze-2"]);
    expect(offeredStakes({ bankroll: 2000, rating: 1200 })).toEqual(["bronze-1", "bronze-2", "bronze-3", "silver-1"]);
    expect(offeredStakes({ bankroll: 2000, rating: 1000 })).toEqual(["bronze-1", "bronze-2", "bronze-3"]);
  });

  it("always offers the cheapest table while it is affordable", () => {
    expect(offeredStakes({ bankroll: 150, rating: 1200 })).toEqual(["bronze-1"]);
    expect(offeredStakes({ bankroll: 99, rating: 1200 })).toEqual([]);
  });

  it("two players with different budgets meet at the lower one", () => {
    joinQueue(player("rich", { anteIds: ["bronze-1", "bronze-2", "bronze-3"] }));
    joinQueue(player("poor", { anteIds: ["bronze-1", "bronze-2"] }));
    expect(found[0]?.anteId).toBe("bronze-2");
  });

  it("someone who chose one exact table is matched only there", () => {
    joinQueue(player("exact", { anteId: "bronze-3" }));
    joinQueue(player("any", { anteIds: ["bronze-1", "bronze-2"] }));
    expect(found).toHaveLength(0);
    joinQueue(player("any2", { anteIds: ["bronze-1", "bronze-2", "bronze-3"] }));
    // "any2" fits both; whoever it meets, the stake is one both accepted.
    expect(found).toHaveLength(1);
  });
});

describe("opponents", () => {
  it("widens the search by the shorter waiting time", () => {
    joinQueue(player("old"));
    wait(60);
    joinQueue(player("new", { rating: 1500 }));
    expect(found).toHaveLength(0); // the new player has not agreed to an unequal match yet
    wait(25);
    expect(found).toHaveLength(1);
  });

  it("does not repeat the last opponent while others may come", () => {
    joinQueue(player("a", { lastOpponentId: "b" }));
    joinQueue(player("b", { lastOpponentId: "a" }));
    expect(found).toHaveLength(0);
    joinQueue(player("c"));
    expect([found[0]!.player1.playerId, found[0]!.player2.playerId]).toContain("c");
  });

  it("allows a rematch after 20 seconds without anybody else", () => {
    joinQueue(player("a", { lastOpponentId: "b" }));
    joinQueue(player("b", { lastOpponentId: "a" }));
    wait(21);
    expect(found).toHaveLength(1);
  });

  it("knows the usual waiting time", () => {
    expect(getUsualWait()).toBeNull();
    for (const [i, seconds] of [4, 10, 60].entries()) {
      joinQueue(player(`x${i}`, { rating: 1200 }));
      now += seconds * 1000;
      joinQueue(player(`y${i}`, { rating: 1200 }));
    }
    expect(getUsualWait()).toBe(10);
  });
});
