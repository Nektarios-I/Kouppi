"use client";

import { useEffect, useState } from "react";
import { useServerFeatures } from "@/lib/features";
import { notificationState, turnOff, turnOn, type NotificationState } from "@/lib/notifications";
import { LobbyAlert, LobbyCard } from "@/components/game/LobbyUI";
import { HudButton } from "@/components/game/HudButton";

export default function NotificationSettings() {
  const { notifications, pushKey } = useServerFeatures();
  const [state, setState] = useState<NotificationState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (notifications) void notificationState().then(setState);
  }, [notifications]);

  if (!notifications || !pushKey || !state) return null;

  const change = async () => {
    setBusy(true);
    setError(null);
    if (state === "on") await turnOff();
    else setError(await turnOn(pushKey));
    setState(await notificationState());
    setBusy(false);
  };

  return (
    <LobbyCard title="Notifications">
      <div className="space-y-4 font-ui text-sm text-gray-300">
        <p>
          KOUPPI can tell you on this device when a friend invites you to a table, when someone sends you a friend request,
          and when your tournament match is waiting. Nothing else.
        </p>
        {error && <LobbyAlert variant="error">{error}</LobbyAlert>}
        {state === "home-screen-first" ? (
          <p>On an iPhone, first add KOUPPI to your Home Screen (Share, then “Add to Home Screen”), and open it from there.</p>
        ) : state === "unsupported" ? (
          <p>This browser cannot receive notifications</p>
        ) : state === "blocked" ? (
          <p>Notifications are blocked. You can allow them in the settings of your browser or phone.</p>
        ) : (
          <>
            <p role="status">{state === "on" ? "On for this device" : "Off for this device"}</p>
            <HudButton variant={state === "on" ? "ghost" : "kouppi"} fullWidth disabled={busy} onClick={change}>
              {state === "on" ? "Turn off" : "Turn on"}
            </HudButton>
          </>
        )}
      </div>
    </LobbyCard>
  );
}
