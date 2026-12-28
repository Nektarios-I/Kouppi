"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useServerFeatures } from "@/lib/features";
import { parseSocketAck } from "@/lib/socketAck";
import { useAuthStore, useSignedIn } from "@/store/authStore";
import { useCareerLobbyStore } from "@/store/careerLobbyStore";
import AuthModal from "@/components/AuthModal";
import { HudButton } from "@/components/game/HudButton";
import { LobbyAlert, LobbyCard, LobbyEmpty, LobbyFooterLink, LobbyHeader, LobbyShell } from "@/components/game/LobbyUI";

type Player = { id: string; username: string; avatarId: string };
type Match = { players: (Player | null)[]; playing: boolean; winnerId: string | null; deadline: number | null };
type Tournament = {
  id: string;
  size: number;
  entry: number;
  status: "open" | "running" | "finished";
  players: Player[];
  winner: Player | null;
  prizes: { first: number; second: number };
  rounds: Match[][];
};
type Here = { tournaments: Tournament[]; wins: number; entries: number[]; gameRoomId: string | null };

const ROUND_NAMES = ["Final", "Semi-finals", "Quarter-finals"];

export default function TournamentPage() {
  const router = useRouter();
  const { tournaments: available, loaded } = useServerFeatures();
  const signedIn = useSignedIn();
  const { user, token } = useAuthStore();
  const { socket, isConnected, connect } = useCareerLobbyStore();
  const [page, setPage] = useState<Here | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showSignIn, setShowSignIn] = useState(false);

  useEffect(() => {
    if (available && signedIn && token && !socket) connect(token);
  }, [available, signedIn, token, socket, connect]);

  // While this page is open the server knows that we are ready to play.
  useEffect(() => {
    if (!available || !socket || !isConnected || !token) return;
    const onList = (tournaments: Tournament[]) => setPage((p) => p && { ...p, tournaments });
    const onMatch = ({ gameRoomId }: { gameRoomId: string }) => router.push(`/room/${gameRoomId}`);
    const onCancelled = () => setError("The server restarted, so the tournament was cancelled. Nobody paid anything.");
    socket.on("tournament:list", onList);
    socket.on("tournament:matchReady", onMatch);
    socket.on("tournament:cancelled", onCancelled);
    socket.emit("tournament:here", { token }, (err: unknown, data?: unknown) => {
      const reply = parseSocketAck<Here>(err, data);
      if (reply.ok) setPage(reply.data);
      else setError(reply.error);
    });
    return () => {
      socket.off("tournament:list", onList);
      socket.off("tournament:matchReady", onMatch);
      socket.off("tournament:cancelled", onCancelled);
      socket.emit("tournament:away", {});
    };
  }, [available, socket, isConnected, token, router]);

  const send = useCallback(
    (event: string, more: object = {}) => {
      if (!socket || !token) return;
      setBusy(true);
      setError(null);
      socket.emit(event, { token, ...more }, (err: unknown, data?: unknown) => {
        const reply = parseSocketAck<object>(err, data);
        setBusy(false);
        if (!reply.ok) setError(reply.error);
      });
    },
    [socket, token]
  );

  const mine = page?.tournaments.find((t) => t.status !== "finished" && t.players.some((p) => p.id === user?.id));
  const others = page?.tournaments.filter((t) => t !== mine) ?? [];

  return (
    <LobbyShell>
      <LobbyHeader title="Tournaments" subtitle="Win every match and take the prize" />
      <div className="max-w-2xl mx-auto space-y-5">
        {error && (
          <LobbyAlert variant="error" onDismiss={() => setError(null)}>
            {error}
          </LobbyAlert>
        )}
        {!available ? (
          <LobbyCard title="Tournaments">
            <LobbyEmpty title={loaded ? "Tournaments are not available" : "Connecting…"} />
          </LobbyCard>
        ) : !signedIn ? (
          <LobbyCard title="Tournaments">
            <LobbyEmpty title="Sign in to play in a tournament" />
            <HudButton variant="kouppi" fullWidth onClick={() => setShowSignIn(true)}>
              Sign In
            </HudButton>
          </LobbyCard>
        ) : !page ? (
          <LobbyCard title="Tournaments">
            <LobbyEmpty title="Connecting…" />
          </LobbyCard>
        ) : (
          <>
            {mine ? (
              <TournamentCard t={mine} me={user!.id}>
                <MyStatus t={mine} me={user!.id} gameRoomId={page.gameRoomId} />
                {mine.status === "open" && (
                  <HudButton variant="danger" fullWidth disabled={busy} onClick={() => send("tournament:leave")}>
                    Leave the tournament
                  </HudButton>
                )}
              </TournamentCard>
            ) : (
              <NewTournament entries={page.entries} busy={busy} onOpen={(size, entry) => send("tournament:create", { size, entry })} />
            )}
            {others.map((t) => (
              <TournamentCard key={t.id} t={t} me={user!.id}>
                {!mine && t.status === "open" && (
                  <HudButton variant="success" fullWidth disabled={busy} onClick={() => send("tournament:join", { id: t.id })}>
                    {`Enter for ${t.entry} chips`}
                  </HudButton>
                )}
              </TournamentCard>
            ))}
            {!mine && others.length === 0 && (
              <LobbyCard title="Open tournaments">
                <LobbyEmpty title="No tournaments now. Open one and tell your friends!" />
              </LobbyCard>
            )}
            {page.wins > 0 && <p className="text-center font-ui text-gold">{`Tournaments you won: ${page.wins}`}</p>}
            <details className="settings-advanced">
              <summary>How tournaments work</summary>
              <ul className="list-disc pl-5 pt-3 space-y-1 font-ui text-sm text-gray-300">
                <li>Each match is between two players with equal chips. You win when the other player has no chips left or leaves.</li>
                <li>After 15 minutes, the player with more chips at the end of the round wins.</li>
                <li>If both lose all their chips to the pot, chance decides who goes on.</li>
                <li>Be on this page when your match starts. If you are away for 2 minutes, you lose it.</li>
                <li>All entries go to the two finalists: 75% to the winner, 25% to the other.</li>
                <li>Entries are paid when the tournament ends. Until then you cannot sit at a Career table.</li>
                <li>Tournaments do not change your trophies or rating.</li>
              </ul>
            </details>
          </>
        )}
      </div>
      <LobbyFooterLink href="/career">← Career</LobbyFooterLink>
      <AuthModal isOpen={showSignIn} onClose={() => setShowSignIn(false)} />
    </LobbyShell>
  );
}

function Choice<T extends number>({ label, options, value, onChange, show = String }: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  show?: (value: T) => string;
}) {
  return (
    <fieldset>
      <legend className="text-xs text-gray-400 uppercase tracking-wide font-ui mb-2">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <HudButton key={o} variant={o === value ? "primary" : "ghost"} aria-pressed={o === value} onClick={() => onChange(o)}>
            {show(o)}
          </HudButton>
        ))}
      </div>
    </fieldset>
  );
}

function NewTournament({ entries, busy, onOpen }: { entries: number[]; busy: boolean; onOpen: (size: number, entry: number) => void }) {
  const [size, setSize] = useState(4);
  const [entry, setEntry] = useState(entries[0] ?? 100);
  return (
    <LobbyCard title="Open a tournament" icon="🏆">
      <div className="space-y-4">
        <Choice label="Number of players" options={[4, 8]} value={size} onChange={setSize} />
        <Choice label="Entry in chips" options={entries} value={entry} onChange={setEntry} />
        <HudButton variant="kouppi" fullWidth disabled={busy} onClick={() => onOpen(size, entry)}>
          Open the tournament
        </HudButton>
      </div>
    </LobbyCard>
  );
}

function TournamentCard({ t, me, children }: { t: Tournament; me: string; children?: React.ReactNode }) {
  return (
    <LobbyCard
      title={`Tournament for ${t.size}`}
      icon="🏆"
      badge={<span className="hud-badge">{t.status === "open" ? `${t.players.length}/${t.size}` : t.status === "running" ? "Playing" : "Finished"}</span>}
    >
      <div className="space-y-4 font-ui">
        <p className="text-sm text-gray-400">
          {`Entry ${t.entry} · Winner gets ${t.prizes.first} · Other finalist gets ${t.prizes.second}`}
        </p>
        {t.winner && (
          <p className="hud-result-win text-center py-3 font-display text-lg">
            🏆 <span translate="no">{t.winner.username}</span>
          </p>
        )}
        {t.status === "open" ? (
          <ul className="flex flex-wrap gap-2">
            {t.players.map((p) => (
              <li key={p.id} translate="no" className={`hud-badge ${p.id === me ? "!text-gold" : ""}`}>{p.username}</li>
            ))}
          </ul>
        ) : (
          <div className="grid sm:grid-flow-col sm:auto-cols-fr gap-4">
            {t.rounds.map((round, i) => (
              <section key={i}>
                <h3 className="text-xs text-gray-400 uppercase tracking-wide mb-2">{ROUND_NAMES[t.rounds.length - 1 - i]}</h3>
                <ul className="space-y-2">
                  {round.map((m, j) => (
                    <li key={j} className="rounded-lg border border-white/10 bg-black/30 p-2 text-sm">
                      {m.players.map((p, k) => (
                        <div key={k} className={`flex justify-between gap-2 ${m.winnerId && m.winnerId !== p?.id ? "text-gray-400 line-through" : p?.id === me ? "text-gold" : "text-white"}`}>
                          {p ? <span translate="no" className="truncate">{p.username}</span> : <span className="text-gray-400">Not known yet</span>}
                          {m.winnerId === p?.id && p && <span role="img" aria-label="Winner">✓</span>}
                        </div>
                      ))}
                      {m.playing && <div className="text-xs text-success">Playing now</div>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {children}
      </div>
    </LobbyCard>
  );
}

function MyStatus({ t, me, gameRoomId }: { t: Tournament; me: string; gameRoomId: string | null }) {
  const router = useRouter();
  const mine = t.rounds.flat().filter((m) => m.players.some((p) => p?.id === me));
  const last = mine[mine.length - 1];
  const banner = (text: React.ReactNode) => <div className="hud-status-banner text-center !py-3 text-sm" role="status">{text}</div>;

  if (t.status === "open") return banner("It starts by itself when it is full. Stay on this page.");
  if (!last) return null;
  if (last.winnerId && last.winnerId !== me) return banner("You are out. Your entry is paid when the tournament ends.");
  if (last.playing) {
    return gameRoomId ? (
      <HudButton variant="success" fullWidth onClick={() => router.push(`/room/${gameRoomId}`)}>
        Back to your match
      </HudButton>
    ) : null;
  }
  if (last.players.includes(null)) return banner("You won! Waiting for the other match to finish.");
  return (
    <>
      {banner("Your match starts as soon as your opponent is on this page.")}
      {last.deadline && <Countdown until={last.deadline} />}
    </>
  );
}

function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <p className="text-center text-sm text-gray-400">{`Whoever is missing loses in ${Math.max(0, Math.ceil((until - now) / 1000))} s`}</p>;
}
