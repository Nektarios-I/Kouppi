import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ask, connect, nextEvent, openTable, startTestServer, waitFor, type Table, type TestServer } from "./helpers/table";
import { getRoom, leaveRoom, startTurnTimer, syncGamePlayersToRoom } from "../src/rooms";
import { resetRateLimits } from "../src/security/rateLimit";

let server: TestServer;
let table: Table | undefined;

beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());
beforeEach(() => {
  table?.closeAll();
  table = undefined;
  resetRateLimits();
});

const other = (t: Table) => (t.currentId() === "p1" ? "p2" : "p1");

/** Put the table at the end of a round: the current player takes the whole pot. */
async function winThePot(t: Table) {
  const st = t.room().state!;
  const card = (rank: number, n: number) => ({ id: `test:${n}`, rank, suit: "S" }) as any;
  st.turn = { playerId: t.currentId(), upcards: { a: card(1, 1), b: card(13, 2) } };
  st.deck = [card(7, 3), ...st.deck];
  const reply = await ask(t.sockets[t.currentId()]!, "intent", { roomId: t.roomId, intent: { type: "kouppi" } });
  expect(reply.err).toBeNull();
  expect(reply.data.phase).toBe("RoundEnd");
}

describe("malformed messages get an error reply", () => {
  it.each([
    "intent", "playAgain", "newRound", "roundDecision", "setReady", "kickPlayer", "chatMessage",
    "getChatHistory", "sendEmote", "setAvatar", "startRoom", "joinRoom", "joinAsSpectator", "subscribeCareerRoom",
    "career:auth", "friends:auth",
  ])("%s without a payload", async (event) => {
    const socket = await connect(server.url);
    const { err } = await ask(socket, event);
    expect(err?.code).toBeTruthy();
    expect(err?.message).toBeTruthy();
    socket.close();
  });

  it("rejects a stay/leave answer that is neither", async () => {
    table = await openTable(server.url, "bad-decision");
    await winThePot(table);
    await nextEvent(table.sockets.p1!, "roundDecisionStart", 5000);
    const { err } = await ask(table.sockets.p1!, "roundDecision", { roomId: table.roomId, decision: "maybe" });
    expect(err?.code).toBe("bad_request");
    expect(table.room().decision!.choices.p1).toBeNull();
  }, 10000);
});

describe("hidden cards", () => {
  const SECRET = ["deck", "discard", "seed", "rng"];

  it("no state sent to players, spectators or reconnecting players contains the deck or seed", async () => {
    const seen: { via: string; state: any }[] = [];
    const roomId = "hidden-cards";
    const sockets = [await connect(server.url), await connect(server.url), await connect(server.url)] as const;
    const [host, guest, watcher] = sockets;
    sockets.forEach((s, i) => s.on("state", (state: any) => seen.push({ via: `state event ${i}`, state })));
    const add = (via: string, reply: { err: any; data: any }) => {
      expect(reply.err, via).toBeNull();
      seen.push({ via, state: reply.data });
      return reply;
    };

    add("createRoom", await ask(host, "createRoom", {
      roomId, creator: { id: "p1", name: "Ann" }, config: { maxPlayers: 2, spectatorsAllowed: true },
    }));
    const joined = add("joinRoom", await ask(guest, "joinRoom", { roomId, player: { id: "p2", name: "Bob" } })) as any;
    await ask(guest, "setReady", { roomId, ready: true });
    add("startRoom", await ask(host, "startRoom", { roomId, by: "p1" }));
    add("joinAsSpectator", await ask(watcher, "joinAsSpectator", { roomId, spectator: { id: "s1", name: "Sam" } }));
    await new Promise((r) => setTimeout(r, 350)); // joinRoom allows one call per 300 ms
    add("rejoin", await ask(guest, "joinRoom", {
      roomId, player: { id: "p2", name: "Bob" }, joinSessionToken: joined.extra.joinSessionToken,
    }));
    const st = getRoom(roomId)!.state!;
    const current = st.players[st.currentIndex]!.id === "p1" ? host : guest;
    add("intent", await ask(current, "intent", { roomId, intent: { type: "pass" } }));
    await waitFor(() => seen.some((s) => s.via === "state event 2"));

    const states = seen.filter((s) => s.state);
    expect(states.length).toBeGreaterThan(5);
    for (const { via, state } of states) {
      for (const key of SECRET) expect(state, via).not.toHaveProperty(key);
      expect(typeof state.shoe.remaining, via).toBe("number");
      expect(typeof state.version, via).toBe("number");
    }
    sockets.forEach((s) => s.close());
  });

  it("the next round after Stay/Leave does not leak the new deck", async () => {
    table = await openTable(server.url, "hidden-next-round");
    const states: any[] = [];
    table.sockets.p2!.on("state", (s: any) => states.push(s));
    await winThePot(table);
    await nextEvent(table.sockets.p1!, "roundDecisionStart", 5000);
    const over = nextEvent(table.sockets.p2!, "roundDecisionEnd");
    await ask(table.sockets.p1!, "roundDecision", { roomId: table.roomId, decision: "stay" });
    await ask(table.sockets.p2!, "roundDecision", { roomId: table.roomId, decision: "stay" });
    expect((await over).started).toBe(true);
    for (const state of states) for (const key of SECRET) expect(state).not.toHaveProperty(key);
  }, 10000);

  it("online shuffles do not come from a stored seed", async () => {
    table = await openTable(server.url, "no-seed");
    expect(table.room().seed).toBeUndefined();
    expect(table.room().state!.seed).toBeNull();
  });
});

describe("timers survive rejected moves", () => {
  it("a move from the wrong player leaves the current player's timer running", async () => {
    table = await openTable(server.url, "wrong-player");
    const timer = table.room().turnTimer;
    expect(timer).toBeTruthy();
    const { err } = await ask(table.sockets[other(table)]!, "intent", { roomId: table.roomId, intent: { type: "pass" } });
    expect(err.message).toBe("not_current_player");
    expect(table.room().turnTimer).toBe(timer);
    expect(table.room().timerIntervalId).toBeTruthy();
  });

  it("an illegal bet leaves the timer running", async () => {
    table = await openTable(server.url, "illegal-bet");
    const timer = table.room().turnTimer;
    const { err } = await ask(table.sockets[table.currentId()]!, "intent", {
      roomId: table.roomId, intent: { type: "bet", amount: 999999 },
    });
    expect(err.code).toBe("illegal_action");
    expect(table.room().turnTimer).toBe(timer);
  });

  it("a second move after an accepted one does not freeze the table", async () => {
    table = await openTable(server.url, "double-move");
    const first = table.currentId();
    const socket = table.sockets[first]!;
    await ask(socket, "intent", { roomId: table.roomId, intent: { type: "pass" } });
    await new Promise((r) => setTimeout(r, 150));
    const { err } = await ask(socket, "intent", { roomId: table.roomId, intent: { type: "pass" } });
    expect(err.code).toBe("illegal_action");
    await waitFor(() => table!.currentId() !== first && !!table!.room().state!.turn, 3000);
    expect(table.room().turnTimer).toBeTruthy();
  });
});

describe("the last player at the table", () => {
  it("sees the final round counted when the other runs out of chips", async () => {
    table = await openTable(server.url, "last-hand");
    const st = table.room().state!;
    st.players.find((p) => p.id !== table!.currentId())!.bankroll = 0;
    const summary = nextEvent(table.sockets[table.currentId()]!, "sessionSummary", 5000);
    await winThePot(table);
    expect((await summary).handsPlayed).toBe(1);
  }, 10000);

  it("is told that it is over when the other leaves, and keeps the seat", async () => {
    table = await openTable(server.url, "last-one");
    await winThePot(table);
    await nextEvent(table.sockets.p1!, "roundDecisionStart", 5000);
    const over = nextEvent(table.sockets.p1!, "roundDecisionEnd", 2000);
    await ask(table.sockets.p2!, "roundDecision", { roomId: table.roomId, decision: "leave" });
    expect(await over).toEqual({ started: false, reason: "not_enough_players" });
    expect(table.room().players.map((p) => p.id)).toEqual(["p1"]);
    expect(table.room().decision!.active).toBe(false);
  }, 10000);
});

describe("removing a player for being away", () => {
  it.each([0, 1, 2])("from seat %i gives the next player a full turn", async (seat) => {
    table = await openTable(server.url, `afk-kick-${seat}`, { players: 3 });
    const st = table.room().state!;
    const ids = st.players.map((p) => p.id);
    st.currentIndex = seat;
    st.turn!.playerId = ids[seat]!;
    const discarded = st.discard.length;
    table.room().players.find((p) => p.id === ids[seat])!.afkCount = 1;
    table.room().turnTimeout = 0.2;
    startTurnTimer(table.roomId, table.room().turnTimer._onTimeout);
    table.room().turnTimeout = 30;

    await waitFor(() => table!.room().players.length === 2, 3000);
    await new Promise((r) => setTimeout(r, 50));
    const next = ids[(seat + 1) % 3]!;
    expect(table.currentId()).toBe(next);
    expect(table.room().state!.turn?.playerId).toBe(next);
    expect(table.room().turnTimer).toBeTruthy();
    expect(table.room().state!.discard).toHaveLength(discarded + 2);
  });

  it("does not skip anyone when the player leaves just after their move", async () => {
    table = await openTable(server.url, "left-after-move", { players: 3 });
    const st = table.room().state!;
    const ids = st.players.map((p) => p.id);
    st.currentIndex = 1;
    st.turn!.playerId = ids[1]!;
    await ask(table.sockets[ids[1]!]!, "intent", { roomId: table.roomId, intent: { type: "pass" } });
    leaveRoom(table.roomId, ids[1]!);
    syncGamePlayersToRoom(table.roomId);
    await waitFor(() => !!table!.room().state!.turn, 3000);
    expect(table.currentId()).toBe(ids[2]);
  });
});

describe("starting a room", () => {
  it("the host cannot restart a game in progress", async () => {
    table = await openTable(server.url, "restart");
    const before = structuredClone(table.room().state!.players);
    const { err } = await ask(table.sockets.p1!, "startRoom", { roomId: table.roomId, by: "p1" });
    expect(err?.code).toBe("game_in_progress");
    expect(table.room().state!.players).toEqual(before);
  });

  it("nobody can take over another room's public code", async () => {
    table = await openTable(server.url, "original-room", { start: false });
    const code = table.room().code;
    const intruder = await connect(server.url);
    const byId = await ask(intruder, "createRoom", { roomId: code, creator: { id: "x", name: "Xen" } });
    expect(byId.err?.code).toBe("room_exists");
    resetRateLimits();
    const byCode = await ask(intruder, "createRoom", { roomId: "another-id", code, creator: { id: "x", name: "Xen" } });
    expect(byCode.err?.code).toBe("room_exists");
    intruder.close();
  });
});

describe("disconnects", () => {
  it.each([
    ["password room", { password: "secret" }],
    ["public room", {}],
  ])("are noticed in a %s", async (name, opts) => {
    table = await openTable(server.url, `gone-${name.replace(" ", "-")}`, opts);
    table.sockets.p2!.close();
    await waitFor(() => !!table!.room().players.find((p) => p.id === "p2")?.disconnectedAt);
  });
});

describe("reconnecting during Stay/Leave", () => {
  it("shows the prompt again, with the choices so far, and accepts the answer", async () => {
    table = await openTable(server.url, "decide-again");
    await winThePot(table);
    await nextEvent(table.sockets.p1!, "roundDecisionStart", 5000);
    await ask(table.sockets.p1!, "roundDecision", { roomId: table.roomId, decision: "stay" });
    table.sockets.p2!.close();
    await waitFor(() => !!table!.room().players.find((p) => p.id === "p2")?.disconnectedAt);

    const back = await connect(server.url);
    table.sockets.p2 = back;
    const prompt = nextEvent(back, "roundDecisionStart");
    const summary = nextEvent(back, "sessionSummary");
    const rejoined = await ask(back, "joinRoom", {
      roomId: table.roomId, player: { id: "p2", name: "Player 2" }, joinSessionToken: table.tokens.p2,
    });
    expect(rejoined.err).toBeNull();
    const shown = await prompt;
    expect(shown.choices).toEqual({ p1: "stay", p2: null });
    expect(shown.remaining).toBeGreaterThan(20);
    expect((await summary).handsPlayed).toBe(1);
    const over = nextEvent(back, "roundDecisionEnd");
    await ask(back, "roundDecision", { roomId: table.roomId, decision: "stay" });
    expect((await over).started).toBe(true);
  }, 12000);

  it("sends the turn clock to a player who reconnects mid-turn", async () => {
    table = await openTable(server.url, "clock-again");
    const back = await connect(server.url);
    table.sockets.p2!.close();
    table.sockets.p2 = back;
    await waitFor(() => !!table!.room().players.find((p) => p.id === "p2")?.disconnectedAt);
    const seen: any[] = [];
    back.on("turnTimer", (t: any) => seen.push(t));
    await ask(back, "joinRoom", {
      roomId: table.roomId, player: { id: "p2", name: "Player 2" }, joinSessionToken: table.tokens.p2,
    });
    await waitFor(() => seen.length > 0, 300);
    expect(seen[0].currentPlayerId).toBe(table.currentId());
  });
});

describe("deck runs out online", () => {
  it("reshuffles, keeps the round going and tells the table", async () => {
    table = await openTable(server.url, "deck-out");
    const notice = nextEvent(table.sockets.p2!, "chatMessage", 4000, (m: any) => /reshuffled/i.test(m.message));
    const st = table.room().state!;
    const pot = st.round.pot;
    st.discard.push(...st.deck);
    st.deck = [];
    await ask(table.sockets[table.currentId()]!, "intent", { roomId: table.roomId, intent: { type: "pass" } });
    expect((await notice).isSystem).toBe(true);
    const now = table.room().state!;
    expect(now.turn?.upcards).toBeTruthy();
    expect(now.round.pot).toBe(pot);
    expect(table.room().turnTimer).toBeTruthy();
  });
});
