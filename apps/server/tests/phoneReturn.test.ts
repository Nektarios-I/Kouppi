/** A phone that was locked or lost its connection comes back to the same seat. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ask, connect, openTable, startTestServer, waitFor, type TestServer } from "./helpers/table";
import { getRoom, RECONNECT_GRACE_MS } from "../src/rooms";
import { resetRateLimits } from "../src/security/rateLimit";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());
beforeEach(() => resetRateLimits());

describe("returning to a seat", () => {
  it("does not ask a returning player for the room password again", async () => {
    const host = await connect(server.url);
    const guest = await connect(server.url);
    const roomId = "LOCKED1";
    await ask(host, "createRoom", { roomId, creator: { id: "p1", name: "Ann" }, password: "secret", config: { maxPlayers: 2 } });
    const joined = (await ask(guest, "joinRoom", { roomId, player: { id: "p2", name: "Bob" }, password: "secret" })) as any;
    expect(joined.err).toBeNull();
    const token = joined.extra?.joinSessionToken ?? getRoom(getRoomId(roomId))!.players[1].joinSessionToken;

    guest.close();
    const back = await connect(server.url);
    const noToken = await ask(back, "joinRoom", { roomId, player: { id: "p2", name: "Bob" } });
    expect(noToken.err?.code).toBe("wrong_password");
    const reply = await ask(back, "joinRoom", { roomId, player: { id: "p2", name: "Bob" }, joinSessionToken: token });
    expect(reply.err).toBeNull();
    host.close();
    back.close();
  });

  it("does not remove a player for missing turns while their phone is away", async () => {
    const table = await openTable(server.url, "AWAY1");
    const away = table.currentId();
    const player = () => table.room().players.find((p: any) => p.id === away)!;
    table.sockets[away]!.close();
    await waitFor(() => !!player().disconnectedAt);
    const { incrementAfkCount } = await import("../src/rooms");
    for (let i = 0; i < 4; i++) incrementAfkCount(table.roomId, away);
    expect(player().afkCount ?? 0).toBe(0);
    table.closeAll();
  });

  it("holds the seat for two minutes", () => {
    expect(RECONNECT_GRACE_MS).toBeGreaterThanOrEqual(120_000);
  });
});

function getRoomId(id: string) {
  return getRoom(id) ? id : id.toLowerCase();
}
