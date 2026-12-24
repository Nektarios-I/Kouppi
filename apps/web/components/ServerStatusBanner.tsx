"use client";

import { useEffect } from "react";
import { checkServer, useServerStatus, type ServerStatus } from "@/store/serverStatusStore";

const MESSAGES: Record<Exclude<ServerStatus, "ok">, string> = {
  waking: "Server is waking up… this can take about a minute.",
  loading: "Accounts are loading… login and Career will be ready in a moment.",
  restarting: "The server is restarting for an update. New games can start again in about a minute.",
  down: "We cannot reach the game server. We will keep trying.",
};

export default function ServerStatusBanner() {
  const status = useServerStatus((s) => s.status);
  useEffect(checkServer, []);
  if (status === "ok") return null;
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex justify-center px-3 pt-[max(0.5rem,env(safe-area-inset-top))]"
    >
      <p className="rounded-lg border border-amber-400/40 bg-neutral-900/95 px-4 py-2 text-center text-sm text-amber-100 shadow-lg">
        {MESSAGES[status]}
      </p>
    </div>
  );
}
