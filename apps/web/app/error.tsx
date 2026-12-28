"use client";

import { useEffect } from "react";
import Link from "next/link";
import { HudButton } from "@/components/game/HudButton";
import { LobbyCard, LobbyShell } from "@/components/game/LobbyUI";
import { reportCrash } from "@/lib/crashReporter";

/** Shown instead of a page that failed. */
export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => reportCrash(error), [error]);
  return (
    <LobbyShell>
      <LobbyCard title="Something went wrong">
        <div className="space-y-4 font-ui text-sm text-gray-300">
          <p>The page had a problem. If you were at a table, your seat is kept for two minutes.</p>
          <HudButton variant="success" size="lg" onClick={reset} className="w-full">
            Try again
          </HudButton>
          <Link href="/" className="block py-3 text-center text-gold hover:text-gold-light underline">
            Home
          </Link>
        </div>
      </LobbyCard>
    </LobbyShell>
  );
}
