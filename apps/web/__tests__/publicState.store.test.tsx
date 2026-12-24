import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers: Record<string, (...args: any[]) => void> = {};
const replies: Record<string, unknown[]> = {};
const emit = vi.fn((event: string, ...args: any[]) => {
  const ack = args[args.length - 1];
  if (typeof ack === "function" && replies[event]) ack(...replies[event]);
});
const socket = {
  connected: true,
  on: (event: string, cb: any) => void (handlers[event] = cb),
  io: { on: vi.fn() },
  removeAllListeners: vi.fn(),
  disconnect: vi.fn(),
  emit,
};
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("socket.io-client", () => ({ io: () => socket }));

import { ToastProvider } from "@/components/game/Toast";
import TableGraphics from "@/components/TableGraphics";
import { useAuthStore } from "@/store/authStore";
import { useGameStore } from "@/store/gameStore";
import { useRemoteGameStore } from "@/store/remoteGameStore";

const store = () => useRemoteGameStore.getState();
const snapshot = (version: number, phase = "Round") => ({ version, phase, players: [{ id: "p1", name: "Ann" }] });

beforeEach(() => {
  emit.mockClear();
  store().connect();
  handlers.connect!();
  useRemoteGameStore.setState({ playerId: "p1", playerName: "Ann", roomId: null, state: null, gameStateVersion: 90 });
});

describe("moving to another table", () => {
  it("shows updates from a new room even after a long game elsewhere", async () => {
    replies.createRoom = [null, null, { roomId: "NEW", code: "NEW", version: 1 }];
    await store().createRoom({});
    handlers.state!(snapshot(1));
    expect(store().state?.phase).toBe("Round");
  });

  it("shows updates from a Career match even after a long game elsewhere", async () => {
    replies.subscribeCareerRoom = [null, snapshot(3), { version: 2, players: [] }];
    await store().subscribeToCareerRoom("career-game-1");
    handlers.state!(snapshot(4, "RoundEnd"));
    expect(store().state?.phase).toBe("RoundEnd");
  });
});

it("claims a Career seat with the login token", async () => {
  useAuthStore.setState({ token: "login-token" });
  replies.subscribeCareerRoom = [null, snapshot(3), { version: 2, players: [] }];
  await store().subscribeToCareerRoom("career-game-1");
  const payload = emit.mock.calls.find(([event]) => event === "subscribeCareerRoom")![1];
  expect(payload.authToken).toBe("login-token");
});

it("single player says when the deck was reshuffled", async () => {
  useGameStore.getState().configureSinglePlayer({
    numberBots: 1, ante: 10, startingBankroll: 100, shistri: true,
    botMode: "deterministic", botDifficulty: "normal", deckCount: 1, shufflePolicy: "RESET_EACH_ROUND",
  });
  render(<ToastProvider><TableGraphics /></ToastProvider>);
  expect(screen.queryByText("Deck reshuffled")).toBeNull();
  act(() => {
    const { state } = useGameStore.getState();
    useGameStore.setState({ state: { ...state, shoe: { ...state.shoe, midRoundReshuffles: 1 } } });
  });
  expect(await screen.findByText("Deck reshuffled")).toBeTruthy();
});

describe("after signing out", () => {
  const user = { id: "account-1", username: "ann" } as any;

  it("the account's ID is not reused as a guest ID", () => {
    useAuthStore.setState({ user, token: "t" });
    store().setIdentity("account-1", "ann");
    useAuthStore.setState({ user: null, token: null });
    expect(store().playerId).toBeNull();
  });

  it("a seat in a running game is kept until the player leaves", () => {
    useAuthStore.setState({ user, token: "t" });
    store().setIdentity("account-1", "ann");
    useRemoteGameStore.setState({ roomId: "R1" });
    useAuthStore.setState({ user: null, token: null });
    expect(store().playerId).toBe("account-1");
    useRemoteGameStore.setState({ roomId: null });
    expect(store().playerId).toBeNull();
  });
});
