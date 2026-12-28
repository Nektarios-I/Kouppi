/**
 * Season 2 takes over from Season 1 by itself on 1 January 2027.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import path from "path";
import fs from "fs";
import os from "os";
import { claimTrack, closeDatabase, createUser, getDatabase, getRewardPublicState } from "../index.js";
import { applyRewardGrant } from "../rewards/grant.js";

const tmpDb = path.join(os.tmpdir(), `kouppi-season2-${process.pid}-${Date.now()}.db`);
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const earnXp = (userId: string, seasonXp: number, key: string) =>
  applyRewardGrant({ userId, idempotencyKey: key, kind: "test", grant: { seasonXp } });

describe("Season 2", () => {
  beforeAll(() => {
    closeDatabase();
    getDatabase(tmpDb);
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterAll(() => {
    vi.useRealTimers();
    closeDatabase();
    fs.rmSync(tmpDb, { force: true });
  });

  it("starts on 1 January 2027 and ends on 28 February", async () => {
    at("2026-12-31T23:59:59Z");
    const { id } = await createUser("seasonswitch", "password123");
    expect(getRewardPublicState(id).season.id).toBe("S1");

    at("2027-01-01T00:00:00Z");
    const season = getRewardPublicState(id).season;
    expect(season.name).toBe("Season 2 — Winter Tables");
    expect(season.startsAt).toBe(Date.parse("2027-01-01T00:00:00Z"));
    expect(season.endsAt).toBe(Date.parse("2027-02-28T23:59:59Z"));
    expect(season.levels).toHaveLength(30);
  });

  it("starts everyone at 0 XP, even if their first XP arrives before they open Rewards", async () => {
    at("2026-12-30T12:00:00Z");
    const { id } = await createUser("seasoncarry", "password123");
    getRewardPublicState(id);
    earnXp(id, 500, "old");

    at("2027-01-02T12:00:00Z");
    earnXp(id, 100, "new");
    expect(getRewardPublicState(id).season.xp).toBe(100);
  });

  it("lets a level claimed last season be claimed again, and has its own last rewards", async () => {
    at("2026-12-30T12:00:00Z");
    const { id } = await createUser("seasonclaim", "password123");
    getRewardPublicState(id);
    earnXp(id, 250, "s1-xp");
    claimTrack(id, 2);

    at("2027-01-02T12:00:00Z");
    earnXp(id, 36_500, "s2-xp");
    for (const level of [2, 24, 30]) claimTrack(id, level);
    const owned = getRewardPublicState(id).unlocks.map((u) => u.id);
    expect(owned).toEqual(expect.arrayContaining(["badge_season2_24", "frame_s2_finale"]));
    expect(owned).not.toContain("frame_s1_finale");
  });
});
