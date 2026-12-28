import type { Socket } from "socket.io";
import { rememberCrash } from "./crash.js";
import { logServerEvent } from "./log.js";
import { SOCKET_PAYLOADS } from "./socketPayloads.js";
import { rememberAccount } from "./userSockets.js";

type Reply = (err: { code: string; message: string }) => void;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run timer and disconnect code so that an error is logged instead of ending the process. */
export function runSafely(label: string, fn: () => unknown): void {
  const report = (error: unknown) => {
    logServerEvent("handler_error", { label, errorMessage: errorMessage(error) });
    rememberCrash(label, error);
  };
  try {
    const result = fn();
    if (result instanceof Promise) result.catch(report);
  } catch (error) {
    report(error);
  }
}

function errorChannel(event: string): string {
  if (event.startsWith("career:")) return "career:error";
  if (event.startsWith("friends:")) return "friends:error";
  return "error";
}

/**
 * Wrap `socket.on` so that every handler registered afterwards:
 *  - receives `(payload, ack)` with a payload that matches SOCKET_PAYLOADS,
 *  - gets `ack` only when the client really sent a function,
 *  - cannot stop the process, whether it throws or rejects.
 */
export function guardSocket(
  socket: Socket,
  /** Return an error to turn the event away before its handler runs. */
  refuse: (event: string) => { code: string; message: string } | null = () => null
): void {
  const register = socket.on.bind(socket) as (event: string, fn: (...args: any[]) => void) => Socket;

  socket.on = ((event: string, handler: (...args: any[]) => unknown) => {
    if (event === "disconnect") {
      return register(event, (...args) => runSafely(event, () => handler(...args)));
    }
    const schema = SOCKET_PAYLOADS[event];
    if (!schema) throw new Error(`No payload schema for socket event "${event}"`);

    return register(event, (...args) => {
      const last = args[args.length - 1];
      const ack = typeof last === "function" ? last : undefined;
      const sent = typeof args[0] === "function" ? undefined : args[0];
      const fail: Reply = (err) => {
        if (ack) ack(err);
        else socket.emit(errorChannel(event), err);
      };

      const parsed = schema.safeParse(sent ?? {});
      if (!parsed.success) {
        fail({ code: "bad_request", message: "Invalid request" });
        return;
      }
      const refusal = refuse(event);
      if (refusal) {
        fail(refusal);
        return;
      }
      runSafely(event, async () => {
        rememberAccount(socket, parsed.data);
        try {
          await handler(parsed.data, ack);
        } catch (error) {
          fail({ code: "server_error", message: "Something went wrong" });
          throw error;
        }
      });
    });
  }) as typeof socket.on;
}
