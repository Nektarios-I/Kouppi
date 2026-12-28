/** Start a real Career match between two registered accounts, over sockets. */
import type { Socket } from "socket.io-client";
import { createUser, getRawDb, getUserById } from "@kouppi/database";
import { getCareerRoom, setAutoStartDelayMsForTests } from "../../src/career/careerRoomManager";
import { getRoom } from "../../src/rooms";
import { issueTestAuthToken } from "./authToken";
import { ask, connect, nextEvent } from "./table";

export type Account = { id: string; username: string; token: string };
let n = 0;

export async function newAccount(bankroll = 1000): Promise<Account> {
  const user = await createUser(`acct_${process.pid % 1000}_${Date.now() % 1e6}_${n++}`.slice(0, 20), "password123");
  getRawDb().prepare("UPDATE users SET bankroll = ? WHERE id = ?").run(bankroll, user.id);
  return { id: user.id, username: user.username, token: issueTestAuthToken(user.id, user.username) };
}

export const chips = (account: Account) => getUserById(account.id)!.bankroll;

export type CareerMatch = {
  gameRoomId: string;
  careerRoomId: string;
  lobby: Socket[];
  sockets: Record<string, Socket>;
  room: () => NonNullable<ReturnType<typeof getRoom>>;
  close: () => void;
};

/** `join: false` stops after the hand-off, before either player opens the game screen. */
export async function startCareerMatch(
  url: string,
  a: Account,
  b: Account,
  opts: { anteId?: string; join?: boolean } = {}
): Promise<CareerMatch> {
  setAutoStartDelayMsForTests(20);
  const lobby = [await connect(url), await connect(url)];
  for (const [i, acc] of [a, b].entries()) {
    const { err } = await ask(lobby[i]!, "career:auth", { token: acc.token });
    if (err) throw new Error(err.code);
  }
  const created = await ask(lobby[0]!, "career:createWaitingRoom", { token: a.token, anteId: opts.anteId ?? "bronze-1" });
  if (created.err) throw new Error(created.err.code);
  const careerRoomId = created.data.roomId as string;
  const joined = await ask(lobby[1]!, "career:joinWaitingRoom", { token: b.token, roomId: careerRoomId });
  if (joined.err) throw new Error(joined.err.code);
  const started = nextEvent(lobby[0]!, "career:transitionToGame", 10_000);
  await ask(lobby[0]!, "career:setReady", { token: a.token, ready: true });
  await ask(lobby[1]!, "career:setReady", { token: b.token, ready: true });
  const { gameRoomId } = await started;

  const sockets: Record<string, Socket> = {};
  if (opts.join !== false) {
    for (const acc of [a, b]) {
      const socket = await connect(url);
      const { err } = await ask(socket, "subscribeCareerRoom", {
        roomId: gameRoomId, playerId: acc.id, authToken: acc.token,
      });
      if (err) throw new Error(err.code);
      sockets[acc.id] = socket;
    }
  }
  return {
    gameRoomId,
    careerRoomId,
    lobby,
    sockets,
    room: () => getRoom(gameRoomId)!,
    close: () => [...lobby, ...Object.values(sockets)].forEach((s) => s.close()),
  };
}

export const careerRoomStatus = (id: string) => getCareerRoom(id)?.status;
