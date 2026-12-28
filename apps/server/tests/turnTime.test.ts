import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ask, connect, startTestServer, type TestServer } from "./helpers/table";
import { getRoom } from "../src/rooms";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

const create = async (roomId: string, turnTimeout: unknown) => {
  const host = await connect(server.url);
  const reply = await ask(host, "createRoom", { roomId, creator: { id: "p1", name: "Ann" }, config: { maxPlayers: 2, turnTimeout } });
  host.close();
  return reply;
};

describe("time per turn", () => {
  it("uses the time chosen for the room", async () => {
    expect((await create("TURN45", 45)).err).toBeNull();
    expect(getRoom("TURN45")!.turnTimeout).toBe(45);
  });

  it("refuses times that would break a game", async () => {
    expect((await create("TURN1", 1)).err).toBeTruthy();
    expect((await create("TURN9999", 9999)).err).toBeTruthy();
  });
});
