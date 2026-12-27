"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { checkServer, useServerStatus, type ServerStatus } from "@/store/serverStatusStore";

const MESSAGES: Record<Exclude<ServerStatus, "ok">, string> = {
  waking: "Server is waking up… this can take about a minute.",
  loading: "Accounts are loading… login and Career will be ready in a moment.",
  restarting: "The server is restarting for an update. New games can start again in about a minute.",
  down: "We cannot reach the game server. We will keep trying.",
};

/** Pages that never need the game server. */
const WORKS_OFFLINE = /^\/(play|how-to-play|privacy|terms)(\/|$)/;

export default function ServerStatusBanner() {
  const status = useServerStatus((s) => s.status);
  const path = usePathname() ?? "/";
  useEffect(checkServer, []);
  if (status === "ok" || WORKS_OFFLINE.test(path)) return null;
  // At a table the top bar must stay free; elsewhere the message takes its own space.
  const atTable = path.startsWith("/room/");
  return (
    <div
      role="status"
      className={`flex justify-center px-3 ${
        atTable
          ? "pointer-events-none fixed inset-x-0 top-[calc(var(--safe-top)+3.75rem)] z-[45]"
          : "relative z-20 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2"
      }`}
    >
      <p className="rounded-lg border border-amber-400/40 bg-neutral-900/95 px-4 py-2 text-center text-sm text-amber-100 shadow-lg">
        {MESSAGES[status]}
      </p>
    </div>
  );
}
