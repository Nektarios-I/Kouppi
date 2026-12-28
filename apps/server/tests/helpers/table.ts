/** Shared helpers for socket tests that need a live table. */
import type { AddressInfo } from "node:net";
import { io as clientIo, type Socket } from "socket.io-client";
import { createKouppiServer } from "../../src/serverFactory";
import { getRoom } from "../../src/rooms";

export type TestServer = { url: string; io: ReturnType<typeof createKouppiServer>["io"]; close: () => Promise<void> };

export async function startTestServer(
  opts: Parameters<typeof createKouppiServer>[0] = { corsOrigin: "*", skipCareerDatabase: true }
): Promise<TestServer> {
  const created = createKouppiServer(opts);
  await new Promise<void>((resolve) => created.httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = created.httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    io: created.io,
    close: async () => {
      created.stopCleanup();
      await new Promise<void>((resolve) => created.io.close(() => resolve()));
    },
  };
}

export function connect(url: string): Promise<Socket> {
  const socket = clientIo(url, { transports: ["websocket"], reconnection: false, forceNew: true });
  return new Promise((resolve, reject) => {
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", reject);
  });
}

export type Ack = { err: any; data: any; extra: any };

/** Emit and wait for the acknowledgement; fails when the server never answers. */
export function ask(socket: Socket, event: string, ...args: unknown[]): Promise<Ack> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply to ${event}`)), 1500);
    socket.emit(event, ...args, (err: any, data: any, extra: any) => {
      clearTimeout(timer);
      resolve({ err, data, extra });
    });
  });
}

export function nextEvent<T = any>(
  socket: Socket,
  event: string,
  ms = 2000,
  match: (value: T) => boolean = () => true
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`no ${event} within ${ms}ms`));
    }, ms);
    const handler = (value: T) => {
      if (!match(value)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(value);
    };
    socket.on(event, handler);
  });
}

export async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 15));
  }
}

export type Table = {
  roomId: string;
  sockets: Record<string, Socket>;
  tokens: Record<string, string>;
  room: () => NonNullable<ReturnType<typeof getRoom>>;
  currentId: () => string;
  closeAll: () => void;
};

/** Create a room with players p1..pN (p1 hosts), all ready, and start it unless told not to. */
export async function openTable(
  url: string,
  roomId: string,
  opts: { players?: number; password?: string; config?: object; start?: boolean } = {}
): Promise<Table> {
  const count = opts.players ?? 2;
  const sockets: Record<string, Socket> = {};
  const tokens: Record<string, string> = {};
  for (let i = 1; i <= count; i++) {
    const id = `p${i}`;
    const socket = await connect(url);
    sockets[id] = socket;
    const reply =
      i === 1
        ? await ask(socket, "createRoom", {
            roomId,
            creator: { id, name: `Player ${i}` },
            config: { maxPlayers: Math.max(2, count), spectatorsAllowed: true, ...opts.config },
            password: opts.password,
          })
        : await ask(socket, "joinRoom", {
            roomId,
            player: { id, name: `Player ${i}` },
            password: opts.password,
          });
    if (reply.err) throw new Error(`${id}: ${reply.err.code}`);
    tokens[id] = reply.extra.joinSessionToken;
    if (i > 1) await ask(socket, "setReady", { roomId, ready: true });
  }
  if (opts.start !== false) {
    const started = await ask(sockets.p1!, "startRoom", { roomId, by: "p1" });
    if (started.err) throw new Error(started.err.code);
  }
  return {
    roomId,
    sockets,
    tokens,
    room: () => getRoom(roomId)!,
    currentId: () => {
      const st = getRoom(roomId)!.state!;
      return st.players[st.currentIndex]!.id;
    },
    closeAll: () => Object.values(sockets).forEach((s) => s.close()),
  };
}
