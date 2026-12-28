"use client";

import { useState, type FormEvent } from "react";
import { HudButton } from "@/components/game/HudButton";
import { LobbyAlert, LobbyField } from "@/components/game/LobbyUI";
import { useOverlayDialog } from "@/components/game/useOverlayDialog";
import { accountApi, describeDevice } from "@/lib/accountApi";
import { useRemoteGameStore } from "@/store/remoteGameStore";

const REASONS = [
  ["harassment", "Rude or threatening"],
  ["inappropriate", "Offensive name or chat"],
  ["cheating", "Cheating"],
  ["spam", "Spam"],
  ["other", "Something else"],
] as const;

const field = "w-full min-h-11 rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-gray-100 font-ui";

/** One window for both kinds of report. Players can be chosen only while you share a table. */
export default function ReportDialog({ onClose }: { onClose: () => void }) {
  const { playersInRoom, spectatorsInRoom, playerId, reportPlayer } = useRemoteGameStore();
  const others = [...playersInRoom, ...spectatorsInRoom].filter((p) => p.id !== playerId);
  const [about, setAbout] = useState("game");
  const [reason, setReason] = useState<string>("harassment");
  const [text, setText] = useState("");
  const [state, setState] = useState<"open" | "sending" | "sent">("open");
  const [error, setError] = useState("");
  const { panelRef } = useOverlayDialog(true, onClose);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    setState("sending");
    setError("");
    const problem =
      about === "game"
        ? await accountApi("reports", { message: text, device: describeDevice() }).then((r) => (r.ok ? null : r.error))
        : await reportPlayer(about, reason, text).then((r) => (r.success ? null : r.error ?? "Could not send"));
    setError(problem ?? "");
    setState(problem ? "open" : "sent");
  };

  return (
    <div className="modal-overlay z-[70]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="report-title" className="game-modal-panel w-full max-w-md">
        <h2 id="report-title" className="font-display text-xl font-bold text-gold-light tracking-wide mb-4">
          {state === "sent" ? "Thank you" : "Report"}
        </h2>
        {state === "sent" ? (
          <div className="space-y-4">
            <p role="status" className="text-gray-300 font-ui">Your report was sent. The owner of the game will read it.</p>
            <HudButton variant="kouppi" fullWidth onClick={onClose}>
              Close
            </HudButton>
          </div>
        ) : (
          <form onSubmit={send} className="space-y-4">
            {error && <LobbyAlert variant="error">{error}</LobbyAlert>}
            {others.length > 0 && (
              <LobbyField label="What is it about?">
                <select className={field} value={about} onChange={(e) => setAbout(e.target.value)}>
                  <option value="game">A problem with the game</option>
                  {others.map((p) => (
                    <option key={p.id} value={p.id}>
                      Player: {p.name}
                    </option>
                  ))}
                </select>
              </LobbyField>
            )}
            {about !== "game" && (
              <LobbyField label="Reason">
                <select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REASONS.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </LobbyField>
            )}
            <LobbyField label={about === "game" ? "What went wrong?" : "What happened? (optional)"}>
              <textarea
                className={`${field} min-h-28`}
                value={text}
                maxLength={1000}
                required={about === "game"}
                onChange={(e) => setText(e.target.value)}
              />
            </LobbyField>
            <p className="text-xs text-gray-400 font-ui">
              {about === "game"
                ? "Your username, browser and screen size are sent too. Do not write passwords or recovery codes."
                : "The owner sees your name and theirs. The player is not told."}
            </p>
            <div className="flex gap-3">
              <HudButton type="button" variant="ghost" fullWidth onClick={onClose}>
                Cancel
              </HudButton>
              <HudButton type="submit" variant="kouppi" fullWidth disabled={state === "sending"}>
                {state === "sending" ? "Sending…" : "Send"}
              </HudButton>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
