import { describe, expect, it } from "vitest";
import { computeCareerResults } from "../../src/career/careerResults";
import {
  applySystemIntent, closeRoom, createRoomWithCreator, getRoom, handleClientIntent, joinRoom, leaveRoom,
  setPlayerReady, startRoom, syncGamePlayersToRoom,
} from "../../src/rooms";

const BUY_IN = 100;

function newMatch(id: string, seed: number) {
  createRoomWithCreator(
    id,
    { id: "a", name: "Ann", socketId: "sa" },
    { ante: 5, startingBankroll: BUY_IN, minBetPolicy: { type: "fixed", value: 1 } } as any,
    seed, undefined, undefined, undefined,
    { matchType: "career", tierId: "bronze", anteId: "bronze-1" }
  );
  joinRoom(id, { id: "b", name: "Bob", socketId: "sb" });
  setPlayerReady(id, "a", true);
  setPlayerReady(id, "b", true);
  startRoom(id, "a");
  return getRoom(id)!;
}

describe("Career results", () => {
  it("always add up to zero, however the match is played and wherever it stops", () => {
    let rnd = 7;
    const random = () => (rnd = (rnd * 48271) % 2147483647) / 2147483647;
    for (let game = 0; game < 300; game++) {
      const id = `sim-${game}`;
      const room = newMatch(id, game + 1);
      const moves = Math.floor(random() * 60);
      for (let m = 0; m < moves; m++) {
        const st = room.state!;
        if (!st.players.some((p) => p.bankroll > 0)) break;
        if (st.phase === "RoundEnd") {
          if (st.players.some((p) => p.bankroll <= 0)) break;
          applySystemIntent(id, { type: "nextRound" } as any);
          applySystemIntent(id, { type: "ante" } as any);
          continue;
        }
        if (st.awaitNext) {
          applySystemIntent(id, { type: "nextPlayer" } as any);
          continue;
        }
        if (!st.turn) {
          applySystemIntent(id, { type: "startTurn" } as any);
          continue;
        }
        const me = st.players[st.currentIndex]!;
        const most = Math.min(me.bankroll, st.round.pot);
        const options = [
          { type: "pass" },
          { type: "bet", amount: 1 + Math.floor(random() * most) },
          { type: "kouppi" },
          { type: "shistri" },
        ];
        try {
          handleClientIntent(id, me.id, options[Math.floor(random() * 4)] as any);
        } catch {
          handleClientIntent(id, me.id, { type: "pass" } as any);
        }
      }
      const leaves = random() < 0.5;
      if (leaves) {
        leaveRoom(id, random() < 0.5 ? "a" : "b");
        syncGamePlayersToRoom(id);
      }
      const results = computeCareerResults(room);
      expect(results, id).toHaveLength(2);
      expect(results[0]!.chipsWon + results[1]!.chipsWon, id).toBe(0);
      for (const r of results) {
        expect(r.finalBankroll, id).toBeGreaterThanOrEqual(0);
        expect(r.chipsWon, id).toBeGreaterThanOrEqual(-BUY_IN);
      }
      closeRoom(id);
    }
  });
});
