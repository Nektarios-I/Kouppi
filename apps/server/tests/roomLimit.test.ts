import { beforeEach, describe, expect, it } from "vitest";
import { createRoomWithCreator, joinRoom, resetAllRoomsForTests } from "../src/rooms.js";

const player = (n: number) => ({ id: `p${n}`, name: `Player ${n}`, socketId: `s${n}` });

describe("room size limit", () => {
  beforeEach(() => resetAllRoomsForTests());

  it("seats at most 8, even when a client asks for more", () => {
    const room = createRoomWithCreator("BIGONE", player(1), { maxPlayers: 20 }, undefined);
    expect(room.maxPlayers).toBe(8);
    expect(room.config.maxPlayers).toBe(8);
    for (let n = 2; n <= 8; n++) joinRoom("BIGONE", player(n));
    expect(() => joinRoom("BIGONE", player(9))).toThrow("room_full");
  });

  it("keeps a smaller size", () => {
    expect(createRoomWithCreator("SMALL1", player(1), { maxPlayers: 4 }, undefined).maxPlayers).toBe(4);
  });
});
