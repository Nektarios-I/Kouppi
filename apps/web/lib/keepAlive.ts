/**
 * Phones freeze the page when they are locked or another app is open. The connection is
 * usually dead afterwards, but the browser may not notice for 45 seconds. So on every
 * return, ask the server for a sign of life and reconnect at once when there is none.
 */
import type { Socket } from "socket.io-client";

const REPLY_MS = 2_500;

export function checkConnection(socket: Socket | null): void {
  if (!socket) return;
  if (!socket.connected) {
    socket.connect();
    return;
  }
  socket.timeout(REPLY_MS).emit("listRooms", (noReply: Error | null) => {
    // Closing the transport (not the socket) keeps automatic reconnection working.
    if (noReply && socket.connected) socket.io.engine.close();
  });
}

const sockets = new Set<() => Socket | null>();

/** Call once per store; `get` returns its current connection. */
export function checkOnReturn(get: () => Socket | null): void {
  if (typeof document === "undefined") return;
  if (sockets.size === 0) {
    const back = () => {
      if (document.visibilityState === "visible") sockets.forEach((g) => checkConnection(g()));
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    window.addEventListener("online", back);
  }
  sockets.add(get);
}
