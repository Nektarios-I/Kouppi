"use client";

import { useEffect, useState } from "react";
import { accountApi } from "@/lib/accountApi";
import { useLanguageStore } from "@/lib/i18n";
import { useAuthStore } from "@/store/authStore";
import { Avatar } from "@/components/AvatarPicker";
import { LobbyAlert, LobbyCard, LobbyEmpty } from "@/components/game/LobbyUI";

type Row = { id: string; username: string; avatarId: string; points: number; matches: number; wins: number };
type Season = {
  season: string;
  players: Row[];
  matchesForMedal: number;
  last: { season: string; winners: Row[] };
  medals: { season: string; place: number }[];
};
const MEDALS = ["🥇", "🥈", "🥉"];
const PLACES = ["First place", "Second place", "Third place"];

/** "2027-01" as "January 2027". */
function Month({ season }: { season: string }) {
  const language = useLanguageStore((s) => s.language);
  const text = new Date(`${season}-15T12:00:00Z`).toLocaleDateString(language, { month: "long", year: "numeric", timeZone: "UTC" });
  return <span translate="no">{text}</span>;
}

const Medal = ({ place }: { place: number }) => (
  <span role="img" aria-label={PLACES[place - 1]}>
    {MEDALS[place - 1]}
  </span>
);

export default function SeasonRanking() {
  const me = useAuthStore((s) => s.user?.id);
  const [season, setSeason] = useState<Season | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void accountApi<Season>("seasons").then((r) => (r.ok ? setSeason(r.data) : setError(r.error)));
  }, []);

  if (error) return <LobbyAlert variant="error">{error}</LobbyAlert>;
  if (!season) return <p className="text-center py-12 text-gray-400 font-ui" role="status">Loading…</p>;

  return (
    <div className="space-y-5">
      <LobbyCard title={<Month season={season.season} />} icon="🏅">
        <p className="text-sm text-gray-400 font-ui mb-3">
          Everyone starts each month with 0 points. Ranked matches add or remove points like trophies. Your trophies, rating
          and chips are never reset.
        </p>
        {season.players.length === 0 ? (
          <LobbyEmpty title="No ranked matches this month yet" />
        ) : (
          <ol className="space-y-2">
            {season.players.map((p, i) => (
              <li key={p.id} className={`lobby-player-row ${p.id === me ? "lobby-player-row-me" : ""}`}>
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span className="w-8 text-center font-display font-bold shrink-0">{i + 1}</span>
                  <Avatar avatar={{ id: p.avatarId }} size="md" />
                  <div className="min-w-0">
                    <div translate="no" className="font-ui font-medium truncate">{p.username}</div>
                    <div className="text-xs text-gray-400">{`Wins ${p.wins} · Matches ${p.matches}`}</div>
                  </div>
                </div>
                <span className="font-display font-bold text-gold shrink-0">{`${p.points} points`}</span>
              </li>
            ))}
          </ol>
        )}
        <p className="text-xs text-gray-400 font-ui mt-3">
          {`The first three with at least ${season.matchesForMedal} matches get a medal when the month ends.`}
        </p>
      </LobbyCard>

      {season.last.winners.length > 0 && (
        <LobbyCard title={<Month season={season.last.season} />} icon="🏆">
          <ul className="space-y-2 font-ui">
            {season.last.winners.map((p, i) => (
              <li key={p.id} className="flex items-center gap-3">
                <Medal place={i + 1} />
                <span translate="no" className="truncate">{p.username}</span>
                <span className="text-gray-400 text-sm ml-auto">{`${p.points} points`}</span>
              </li>
            ))}
          </ul>
        </LobbyCard>
      )}

      {season.medals.length > 0 && (
        <LobbyCard title="Your medals" icon="🎖️">
          <ul className="flex flex-wrap gap-3 font-ui text-sm">
            {season.medals.map((m) => (
              <li key={m.season} className="hud-badge">
                <Medal place={m.place} /> <Month season={m.season} />
              </li>
            ))}
          </ul>
        </LobbyCard>
      )}
    </div>
  );
}
