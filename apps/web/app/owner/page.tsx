"use client";

import { translate } from "@/lib/i18n";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { HudButton } from "@/components/game/HudButton";
import { LobbyAlert, LobbyCard, LobbyEmpty, LobbyField, LobbyHeader, LobbyInput, LobbyShell } from "@/components/game/LobbyUI";
import { accountApi } from "@/lib/accountApi";
import { useSignedIn } from "@/store/authStore";

type Report = {
  id: string;
  createdAt: number;
  kind: "player" | "problem" | "crash";
  reporterName: string | null;
  targetId: string | null;
  targetName: string | null;
  reason: string | null;
  details: string | null;
  device: Record<string, string> | null;
  done: boolean;
};
type Data = { reports: Report[]; blocked: { id: string; username: string; blockedAt: number }[] };

const KINDS = { player: "Player", problem: "Problem", crash: "Crash" };

/** Only for the owner of the game. The server refuses everyone else. */
export default function OwnerPage() {
  const signedIn = useSignedIn();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [showDone, setShowDone] = useState(false);

  const load = useCallback(async () => {
    const reply = await accountApi<Data>("owner/reports");
    if (reply.ok) setData(reply.data);
    else setError(reply.code === "not_found" ? "This page is only for the owner of the game." : reply.error);
  }, []);
  useEffect(() => {
    if (signedIn) void load();
  }, [signedIn, load]);

  const run = async (path: string, body: object) => {
    const reply = await accountApi(path, body);
    setError(reply.ok ? "" : reply.error);
    if (reply.ok) await load();
  };
  const block = (username: string, blocked: boolean) => {
    if (blocked && !window.confirm(translate(`Block ${username}? They are signed out at once and cannot sign in again.`))) return;
    void run("owner/block", { username, blocked });
  };

  const reports = data?.reports.filter((r) => showDone || !r.done) ?? [];

  return (
    <LobbyShell>
      <LobbyHeader title="Owner" subtitle="Reports and blocked accounts" />
      <div className="max-w-2xl mx-auto space-y-5 font-ui">
        {error && <LobbyAlert variant="error">{error}</LobbyAlert>}
        {!signedIn && <LobbyEmpty title="Sign in first, on the Career page" />}
        {data && (
          <>
            <LobbyCard title="Reports">
              <label className="flex items-center gap-3 min-h-11 text-sm text-gray-300">
                <input type="checkbox" className="h-5 w-5" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
                Show finished reports
              </label>
              {reports.length === 0 && <LobbyEmpty title="Nothing to read" />}
              <ul className="space-y-3">
                {reports.map((r) => (
                  <li key={r.id} className="rounded-xl border border-white/10 bg-black/35 p-3 text-sm text-gray-200 space-y-2">
                    <p className="text-gold-light">
                      {KINDS[r.kind]}
                      {r.targetName ? `: ${r.targetName}` : ""}
                      {r.reason ? ` (${r.reason})` : ""}
                    </p>
                    {r.details && <p className="whitespace-pre-wrap break-words">{r.details}</p>}
                    <p className="text-xs text-gray-400 break-words">
                      {new Date(r.createdAt).toLocaleString()} · from {r.reporterName ?? "a guest"}
                      {r.device ? ` · ${Object.values(r.device).join(" · ")}` : ""}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <HudButton size="sm" variant="ghost" onClick={() => run(`owner/reports/${r.id}`, { done: !r.done })}>
                        {r.done ? "Open again" : "Finished"}
                      </HudButton>
                      {r.targetId && r.targetName && (
                        <HudButton size="sm" variant="danger" onClick={() => block(r.targetName!, true)}>
                          Block {r.targetName}
                        </HudButton>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </LobbyCard>

            <LobbyCard title="Blocked accounts">
              <form
                className="flex flex-col sm:flex-row gap-3 sm:items-end mb-4"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  block(name.trim(), true);
                }}
              >
                <LobbyField label="Username">
                  <LobbyInput value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="none" required />
                </LobbyField>
                <HudButton type="submit" variant="danger">
                  Block
                </HudButton>
              </form>
              {data.blocked.length === 0 && <LobbyEmpty title="Nobody is blocked" />}
              <ul className="space-y-2">
                {data.blocked.map((u) => (
                  <li key={u.id} className="flex items-center justify-between gap-3 text-sm text-gray-200">
                    <span translate="no" className="truncate">{u.username}</span>
                    <HudButton size="sm" variant="ghost" onClick={() => block(u.username, false)}>
                      Unblock
                    </HudButton>
                  </li>
                ))}
              </ul>
            </LobbyCard>
          </>
        )}
      </div>
    </LobbyShell>
  );
}
