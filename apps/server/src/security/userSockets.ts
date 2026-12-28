import type { Server, Socket } from "socket.io";
import { verifyActiveAuthToken } from "../auth/verifyActiveAuth.js";

const channel = (userId: string) => `account:${userId}`;

/** Remember which account a connection used, so that it can be closed with the account. */
export function rememberAccount(socket: Socket, payload: unknown): void {
  const sent = payload as { token?: unknown; authToken?: unknown } | undefined;
  const token = sent?.token || sent?.authToken;
  if (typeof token !== "string" || !token || socket.data.accountToken === token) return;
  const account = verifyActiveAuthToken(token);
  if (!account) return;
  socket.data.accountToken = token;
  void socket.join(channel(account.userId));
}

/** Has the account KOUPPI open somewhere? */
export function isConnected(io: Server, userId: string): boolean {
  return (io.sockets.adapter.rooms.get(channel(userId))?.size ?? 0) > 0;
}

/** End every connection of an account. */
export function disconnectAccount(io: Server | undefined, userId: string): void {
  io?.in(channel(userId)).disconnectSockets(true);
}
