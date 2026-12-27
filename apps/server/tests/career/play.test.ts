/** The Career "Play" button over real sockets. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeDatabase, createMatch, createUser, getDatabase, getRawDb } from "@kouppi/database";
import { clearQueue, getQueueStatus, setQueueClock } from "../../src/career/queue.js";
import { getAllCareerRooms, cleanupRoom } from "../../src/career/careerRoomManager.js";
import { seatSearchers } from "../../src/career/careerSocketHandlers.js";
import { issueTestAuthToken } from "../helpers/authToken.js";
import { ask, connect, nextEvent, startTestServer, type TestServer } from "../helpers/table.js";

const file = path.join(os.tmpdir(), `kouppi-play-${process.pid}-${Date.now()}.db`);
let server: TestServer;
let sockets: Socket[] = [];
let n = 0;

beforeAll(async () => {
  process.env.DATABASE_PATH = file;
  process.env.JWT_SECRET = "play-test-secret";
  closeDatabase();
  getDatabase(file);
  server = await startTestServer({ corsOrigin: "*" });
});
afterEach(() => {
  sockets.forEach((s) => s.close());
  sockets = [];
  clearQueue();
  getAllCareerRooms().forEach((r) => cleanupRoom(r.id));
});
afterAll(async () => {
  await server.close();
  closeDatabase();
  fs.rmSync(file, { force: true });
});

async function player(bankroll = 1000, rating = 1200) {
  const user = await createUser(`play_${++n}`, "password123");
  getRawDb().prepare("UPDATE users SET bankroll = ?, rating = ? WHERE id = ?").run(bankroll, rating, user.id);
  const socket = await connect(server.url);
  sockets.push(socket);
  const token = issueTestAuthToken(user.id, user.username);
  await ask(socket, "career:auth", { token });
  return { id: user.id, socket, token };
}

describe("career:play", () => {
  it("needs no table choice and seats both players at the lower stake", async () => {
    const rich = await player(2000), poor = await player(1000);
    const seat = nextEvent(rich.socket, "career:roomUpdate");
    const first = await ask(rich.socket, "career:play", { token: rich.token });
    expect(first.err).toBeNull();
    expect(first.data).toMatchObject({ inQueue: true });
    const second = await ask(poor.socket, "career:play", { token: poor.token });
    expect(second.data).toMatchObject({ matched: true });
    expect((await seat).anteId).toBe("bronze-2");
  });

  it("sits down at a fitting table where somebody already waits", async () => {
    const waiting = await player(), late = await player();
    const table = await ask(waiting.socket, "career:createWaitingRoom", { token: waiting.token, anteId: "bronze-2" });
    const reply = await ask(late.socket, "career:play", { token: late.token });
    expect(reply.data).toMatchObject({ matched: true, roomId: table.data.roomId });
    expect(getAllCareerRooms().find((r) => r.id === table.data.roomId)!.players).toHaveLength(2);
  });

  it("does not take a seat that is too expensive, too unequal or against the last opponent", async () => {
    const waiting = await player(2000), poor = await player(1000), strong = await player(2000, 1700), last = await player(2000);
    await ask(waiting.socket, "career:createWaitingRoom", { token: waiting.token, anteId: "bronze-3" });
    createMatch({ player1Id: last.id, player2Id: waiting.id, player1RatingBefore: 1200, player2RatingBefore: 1200 });
    for (const p of [poor, strong, last]) {
      expect((await ask(p.socket, "career:play", { token: p.token })).data).toMatchObject({ inQueue: true });
      await ask(p.socket, "career:leaveQueue", { token: p.token });
    }
  });

  it("somebody who keeps searching is seated at a table opened meanwhile", async () => {
    const a = await player(), b = await player();
    createMatch({ player1Id: a.id, player2Id: b.id, player1RatingBefore: 1200, player2RatingBefore: 1200 });
    await ask(b.socket, "career:play", { token: b.token });
    const table = await ask(a.socket, "career:createWaitingRoom", { token: a.token, anteId: "bronze-1" });
    seatSearchers(server.io);
    expect(getQueueStatus(b.id).inQueue).toBe(true); // too early for a rematch
    const start = Date.now();
    setQueueClock(() => start + 21_000);
    const seat = nextEvent(b.socket, "career:roomUpdate");
    seatSearchers(server.io);
    expect((await seat).roomId).toBe(table.data.roomId);
    expect(getQueueStatus(b.id).inQueue).toBe(false);
  });

  it("explains when no table can be paid", async () => {
    const broke = await player(50);
    expect((await ask(broke.socket, "career:play", { token: broke.token })).err.code).toBe("insufficient_bankroll");
    expect(getQueueStatus(broke.id).inQueue).toBe(false);
  });

  it("refuses a table that costs more than a quarter of the chips", async () => {
    const p = await player(1000);
    for (const event of ["career:joinAnte", "career:createWaitingRoom"]) {
      expect((await ask(p.socket, event, { token: p.token, anteId: "bronze-3" })).err.code).toBe("insufficient_bankroll");
    }
    const tiers = (await ask(p.socket, "career:getTiers", { token: p.token })).data.tiers;
    expect(tiers[0].antes.map((a: any) => a.canAfford)).toEqual([true, true, false]);
  });

  it("tells how many players are here and the usual wait", async () => {
    const a = await player(), b = await player();
    expect((await ask(a.socket, "career:lobbyInfo", { token: a.token })).data).toEqual({ online: 2, searching: 0, usualWait: null });
    await ask(a.socket, "career:play", { token: a.token });
    await ask(b.socket, "career:play", { token: b.token });
    expect((await ask(a.socket, "career:lobbyInfo", { token: a.token })).data.usualWait).toBe(0);
  });
});
