"use client";

import { useRemoteGameStore } from "@/store/remoteGameStore";

export default function ConnectionStatusBanner() {
  const { connectionStatus, connected } = useRemoteGameStore();

  if (connectionStatus === "connected" && connected) return null;
  // Not connected yet, or left on purpose: a lost connection is always "reconnecting".
  if (connectionStatus === "disconnected") return null;

  const message = connectionStatus === "connecting" ? "Connecting…" : "Reconnecting — check your network";

  return (
    <div
      className="connection-pill font-ui"
      role="status"
      aria-live="polite"
    >
      {message}
    </div>
  );
}
