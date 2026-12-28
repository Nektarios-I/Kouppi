/**
 * Knockout tournaments for 4 or 8 players, kept in memory like the tables. Entries and prizes
 * are paid together at the end, so a restart costs nobody anything.
 * Rule choices: docs/LATER_FEATURES.md.
 */
import { v4 as uuidv4 } from "uuid";
import type { Server, Socket } from "socket.io";
import {
  countTournamentWins, creditBankroll, getPublicPlayerCosmetics, getRawDb, getUserById, saveTournamentResult,
} from "@kouppi/database";
import { verifyActiveAuthToken } from "../auth/verifyActiveAuth.js";
import { isOn } from "../config/features.js";
import { notify } from "../notifications/push.js";
import { getRoom } from "../rooms.js";
import { runSafely } from "../security/socketGuard.js";
import type { CareerPlayerResult } from "./careerResults.js";
import { getCareerRoomByUserId, openCareerGame } from "./careerRoomManager.js";
import { leaveQueue } from "./queue.js";
import { getAnteOptionById } from "./tiers.js";

/** Entry fee and the table it is played at. */
const ENTRIES: Record<number, string> = { 100: "bronze-1", 200: "bronze-2", 500: "bronze-3" };
const CHEAPEST = 100;
const RUNNER_UP_SHARE = 0.25;
const MAX_TOURNAMENTS = 20;
const OPEN_FOR_MS = 2 * 60 * 60_000;
const SHOW_RESULT_MS = 30 * 60_000;
const PAGE = "tournaments"; // Socket.IO channel of everyone looking at the page

const usual = { noShowMs: 2 * 60_000, matchMs: 15 * 60_000 };
let times = usual;
export function setTournamentTimesForTests(change: Partial<typeof usual> = {}): void {
  times = { ...usual, ...change };
}

type Player = { id: string; username: string; avatarId: string };
type Match = {
  players: (Player | null)[];
  gameRoomId: string | null;
  winnerId: string | null;
  /** When someone missing loses, or the match is decided on chips. */
  deadline: number | null;
  noShow?: ReturnType<typeof setTimeout>;
};
type Tournament = {
  id: string;
  size: 4 | 8;
  entry: number;
  status: "open" | "running" | "finished";
  players: Player[];
  rounds: Match[][];
  winner: Player | null;
  removal: ReturnType<typeof setTimeout>;
};

const tournaments = new Map<string, Tournament>();
/** Who has the tournament page open, and on which connection. */
const here = new Map<string, string>();

export function tournamentOf(userId: string): Tournament | undefined {
  return [...tournaments.values()].find((t) => t.status !== "finished" && t.players.some((p) => p.id === userId));
}

const view = (t: Tournament) => ({
  id: t.id,
  size: t.size,
  entry: t.entry,
  status: t.status,
  players: t.players,
  winner: t.winner,
  prizes: prizes(t.size * t.entry),
  rounds: t.rounds.map((round) =>
    round.map(({ players, gameRoomId, winnerId, deadline }) => ({ players, playing: !!gameRoomId && !winnerId, winnerId, deadline }))
  ),
});
const viewAll = () => [...tournaments.values()].map(view).reverse();
const showAll = (io: Server) => io.to(PAGE).emit("tournament:list", viewAll());

function prizes(pot: number) {
  const second = Math.floor(pot * RUNNER_UP_SHARE);
  return { first: pot - second, second };
}

function remove(t: Tournament): void {
  clearTimeout(t.removal);
  for (const m of t.rounds.flat()) clearTimeout(m.noShow);
  tournaments.delete(t.id);
}

function removeAfter(t: Tournament, ms: number, io: Server): void {
  clearTimeout(t.removal);
  t.removal = setTimeout(() => {
    remove(t);
    showAll(io);
  }, ms);
  t.removal.unref();
}

/** The server is stopping: nobody has paid yet, so nobody loses anything. */
export function cancelTournaments(io: Server): void {
  for (const t of [...tournaments.values()]) {
    remove(t);
    if (t.status !== "finished") io.to(PAGE).emit("tournament:cancelled", { id: t.id });
  }
  showAll(io);
}

// --- Running -----------------------------------------------------------------------

function start(t: Tournament, io: Server): void {
  const broke = t.players.filter((p) => (getUserById(p.id)?.bankroll ?? 0) < t.entry);
  if (broke.length > 0) {
    t.players = t.players.filter((p) => !broke.includes(p));
    return;
  }
  t.status = "running";
  clearTimeout(t.removal);
  const drawn = [...t.players];
  for (let i = drawn.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [drawn[i], drawn[j]] = [drawn[j]!, drawn[i]!];
  }
  for (let matches = t.size / 2, first = true; matches >= 1; matches /= 2, first = false) {
    t.rounds.push(
      Array.from({ length: matches }, (_, i) => ({
        players: first ? [drawn[2 * i]!, drawn[2 * i + 1]!] : [null, null],
        gameRoomId: null, winnerId: null, deadline: null,
      }))
    );
  }
  for (const m of t.rounds[0]!) callPlayers(t, m, io);
}

/** Both opponents are known: play as soon as both are here. */
function callPlayers(t: Tournament, m: Match, io: Server): void {
  m.deadline = Date.now() + times.noShowMs;
  m.noShow = setTimeout(() => {
    runSafely("tournament_no_show", () => {
      // Nobody came: the first one drawn goes on, so that the others can finish.
      const present = m.players.find((p) => p && here.has(p.id)) ?? m.players[0]!;
      finishMatch(t, m, present.id, io);
    });
  }, times.noShowMs);
  m.noShow.unref();
  for (const p of m.players) if (!here.has(p!.id)) notify(io, p!.id, { kind: "tournament" });
  tryToPlay(t, m, io);
}

function tryToPlay(t: Tournament, m: Match, io: Server): void {
  if (m.gameRoomId || m.winnerId) return;
  const seats = m.players.map((p) => p && { ...p, socketId: here.get(p.id) });
  if (!seats.every((s) => s?.socketId && io.sockets.sockets.has(s.socketId))) return;
  clearTimeout(m.noShow);
  const { tier, ante } = getAnteOptionById(ENTRIES[t.entry]!)!;
  const gameRoomId = `career-game-t-${uuidv4().slice(0, 8)}`;
  m.gameRoomId = gameRoomId;
  m.deadline = Date.now() + times.matchMs;
  openCareerGame(
    io,
    gameRoomId,
    { ...ante, maxPlayers: 2 },
    seats.map((s) => ({
      userId: s!.id, username: s!.username, socketId: s!.socketId!, avatarId: s!.avatarId, cosmetics: cosmetics(s!.id),
    })),
    { matchType: "career", tierId: tier.id, anteId: ante.id, tournamentId: t.id }
  );
  for (const s of seats) {
    here.delete(s!.id);
    io.to(s!.socketId!).emit("tournament:matchReady", { gameRoomId });
  }
}

function cosmetics(userId: string) {
  try {
    return getPublicPlayerCosmetics(userId);
  } catch {
    return undefined;
  }
}

const findMatch = (t: Tournament | undefined, gameRoomId: string) => t?.rounds.flat().find((m) => m.gameRoomId === gameRoomId);

/** True when the time is up and one player has more chips: the match ends with this round. */
export function tournamentTimeIsUp(gameRoomId: string): boolean {
  const room = getRoom(gameRoomId);
  const m = room?.metadata?.tournamentId && findMatch(tournaments.get(room.metadata.tournamentId), gameRoomId);
  if (!m || !m.deadline || Date.now() < m.deadline) return false;
  return new Set(room.state?.players.map((p) => p.bankroll)).size > 1;
}

/** A table has its result. Returns what to tell the players there. */
export function finishTournamentGame(gameRoomId: string, results: CareerPlayerResult[], io: Server): string | null {
  const room = getRoom(gameRoomId);
  const t = tournaments.get(room?.metadata?.tournamentId ?? "");
  const m = findMatch(t, gameRoomId);
  if (!t || !m || m.winnerId) return null;
  // Whoever is still seated wins; when both are, time is up and the chips decide.
  const winnerId = room!.players.length === 1 ? room!.players[0]!.id : [...results].sort((a, b) => b.chipsWon - a.chipsWon)[0]!.userId;
  finishMatch(t, m, winnerId, io);
  const name = m.players.find((p) => p?.id === winnerId)!.username;
  return t.winner ? `${name} wins the tournament` : `${name} goes to the next round`;
}

function finishMatch(t: Tournament, m: Match, winnerId: string, io: Server): void {
  if (m.winnerId || tournaments.get(t.id) !== t) return;
  clearTimeout(m.noShow);
  m.winnerId = winnerId;
  m.deadline = null;
  const winner = m.players.find((p) => p?.id === winnerId)!;
  const round = t.rounds.findIndex((r) => r.includes(m));
  const next = t.rounds[round + 1]?.[Math.floor(t.rounds[round]!.indexOf(m) / 2)];
  if (next) {
    next.players[t.rounds[round]!.indexOf(m) % 2] = winner;
    if (next.players.every(Boolean)) callPlayers(t, next, io);
  } else {
    t.status = "finished";
    t.winner = winner;
    pay(t, winner.id, m.players.find((p) => p?.id !== winnerId)!.id);
    removeAfter(t, SHOW_RESULT_MS, io);
  }
  showAll(io);
}

function pay(t: Tournament, winnerId: string, runnerUpId: string): void {
  try {
    getRawDb().transaction(() => {
      let pot = 0;
      for (const { id } of t.players) {
        const paid = Math.min(t.entry, getUserById(id)?.bankroll ?? 0);
        if (paid) creditBankroll(id, -paid);
        pot += paid;
      }
      const { first, second } = prizes(pot);
      if (getUserById(winnerId)) creditBankroll(winnerId, first);
      if (getUserById(runnerUpId)) creditBankroll(runnerUpId, second);
      if (getUserById(winnerId) && getUserById(runnerUpId)) saveTournamentResult({ size: t.size, entry: t.entry, winnerId, runnerUpId });
    })();
  } catch (error) {
    console.error(`[Tournament] ${t.id} was not paid; accounts are unchanged:`, error);
  }
}

// --- The page ----------------------------------------------------------------------

type Reply = (err: unknown, data?: unknown) => void;
type Account = NonNullable<ReturnType<typeof getUserById>>;

export function registerTournamentHandlers(io: Server, socket: Socket): void {
  /** Runs `fn` for a signed-in player while tournaments are switched on. */
  const on = <T extends { token: string }>(event: string, fn: (user: Account, payload: T) => object | void) =>
    socket.on(event, (payload: T, cb?: Reply) => {
      if (!isOn("tournaments")) return cb?.({ code: "not_available", message: "Tournaments are not available" });
      const auth = verifyActiveAuthToken(payload.token);
      const user = auth && getUserById(auth.userId);
      if (!user) return cb?.({ code: "auth_failed", message: "Authentication required" });
      const answer = fn(user, payload) ?? {};
      if ("code" in answer) cb?.(answer);
      else cb?.(null, answer);
    });

  const enter = (user: Account, t: Tournament | undefined, entry: number) => {
    if (tournamentOf(user.id)) return { code: "already_in_tournament", message: "You are already in a tournament" };
    if (getCareerRoomByUserId(user.id)) return { code: "already_in_room", message: "Leave your Career table first" };
    if (user.bankroll < entry || (entry > CHEAPEST && entry > user.bankroll / 4))
      return { code: "insufficient_bankroll", message: "Not enough chips. The entry may cost at most a quarter of your chips" };
    if (!t || t.status !== "open" || t.players.length >= t.size)
      return { code: "not_open", message: "This tournament has already started" };
    leaveQueue(user.id);
    here.set(user.id, socket.id);
    t.players.push({ id: user.id, username: user.username, avatarId: user.avatarId });
    if (t.players.length === t.size) start(t, io);
    return null;
  };

  on("tournament:here", (user) => {
    void socket.join(PAGE);
    here.set(user.id, socket.id);
    const t = tournamentOf(user.id);
    for (const m of t?.rounds.flat() ?? []) if (m.players.some((p) => p?.id === user.id)) tryToPlay(t!, m, io);
    showAll(io);
    const playing = t?.rounds.flat().find((m) => m.gameRoomId && !m.winnerId && m.players.some((p) => p?.id === user.id));
    return { tournaments: viewAll(), wins: countTournamentWins(user.id), entries: Object.keys(ENTRIES).map(Number), gameRoomId: playing?.gameRoomId ?? null };
  });

  on<{ token: string; size: 4 | 8; entry: number }>("tournament:create", (user, { size, entry }) => {
    if (tournaments.size >= MAX_TOURNAMENTS) return { code: "too_many", message: "There are enough tournaments now. Please join one" };
    const t: Tournament = {
      id: uuidv4().slice(0, 8), size, entry, status: "open", players: [], rounds: [], winner: null,
      removal: setTimeout(() => {}, 0),
    };
    const refused = enter(user, t, entry);
    if (refused) return refused;
    tournaments.set(t.id, t);
    removeAfter(t, OPEN_FOR_MS, io);
    showAll(io);
    return { id: t.id };
  });

  on<{ token: string; id: string }>("tournament:join", (user, { id }) => {
    const t = tournaments.get(id);
    const refused = enter(user, t, t?.entry ?? 0);
    if (refused) return refused;
    showAll(io);
    return { id };
  });

  on("tournament:leave", (user) => {
    const t = tournamentOf(user.id);
    if (t?.status !== "open") return { code: "not_open", message: "You can leave only before the tournament starts" };
    t.players = t.players.filter((p) => p.id !== user.id);
    if (t.players.length === 0) remove(t);
    showAll(io);
  });

  const gone = () => {
    void socket.leave(PAGE);
    for (const [userId, socketId] of here) if (socketId === socket.id) here.delete(userId);
  };
  socket.on("tournament:away", gone);
  socket.on("disconnect", gone);
}
