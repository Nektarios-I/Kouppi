"use client";

import { useCallback, useEffect, useRef, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useRemoteGameStore } from "@/store/remoteGameStore";
import { lastSeatRoom, takeLastSeat } from "@/lib/lastSeat";
import { savedGuestName, saveGuest } from "@/lib/guestName";
import { useAuthStore } from "@/store/authStore";
import RoomPasswordModal from "@/components/game/RoomPasswordModal";
import { PreGameShell, PreGameCard } from "@/components/game/LobbyUI";
import { HudButton } from "@/components/game/HudButton";
import ConnectionStatusBanner from "@/components/game/ConnectionStatusBanner";

function JoinContent() {
  const router = useRouter();
  const params = useSearchParams();
  const code = (params.get("code") || "").trim().toUpperCase();

  const { connect, connected, joinRoom, setIdentity, lastError, clearError } = useRemoteGameStore();
  const { isLoggedIn, user } = useAuthStore();
  const [joining, setJoining] = useState(false);
  const [localName, setLocalName] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const tried = useRef(false);

  useEffect(() => {
    connect();
  }, [connect]);

  const join = useCallback(
    async (name: string, withPassword?: string) => {
      if (isLoggedIn() && user) setIdentity(user.id, user.username);
      else setIdentity(saveGuest(name), name);

      setJoining(true);
      clearError();
      const result = await joinRoom(code, withPassword);
      setJoining(false);

      if (result.success) {
        router.replace(`/room/${encodeURIComponent(code)}`);
      } else if (result.code === "wrong_password") {
        clearError();
        setNeedsPassword(true);
        setPasswordError(withPassword ? "Incorrect password" : null);
      } else {
        setNeedsPassword(false);
      }
    },
    [clearError, code, isLoggedIn, joinRoom, router, setIdentity, user]
  );

  // Someone we know goes straight to the table.
  useEffect(() => {
    if (!code || !connected || tried.current) return;
    tried.current = true;
    if (lastSeatRoom() === code) takeLastSeat();
    const name = isLoggedIn() && user ? user.username : savedGuestName();
    setLocalName((typed) => typed || name);
    if (name) void join(name);
  }, [code, connected, isLoggedIn, join, user]);

  if (!code) {
    return (
      <PreGameShell>
        <PreGameCard title="Invalid invite" subtitle="This link is missing a room code.">
          <HudButton variant="ghost" fullWidth onClick={() => router.push("/lobby")}>
            Go to Lobby
          </HudButton>
        </PreGameCard>
      </PreGameShell>
    );
  }

  return (
    <PreGameShell>
      <ConnectionStatusBanner />
      <PreGameCard
        title={`Join ${code}`}
        subtitle={connected ? "Enter your name to join the table" : "Connecting to server…"}
      >
        <input
          className="lobby-input w-full mb-4 font-ui"
          placeholder="Your name"
          value={localName}
          aria-label="Your name"
          onChange={(e) => setLocalName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && connected && localName.trim() && join(localName.trim())}
          maxLength={24}
        />
        {lastError && (
          <p className="text-error text-sm font-ui mb-3" role="alert">
            {lastError}
          </p>
        )}
        <HudButton
          variant="success"
          fullWidth
          disabled={!connected || !localName.trim() || joining}
          onClick={() => join(localName.trim())}
        >
          {joining ? "Joining…" : "Join Room"}
        </HudButton>
        <HudButton variant="ghost" fullWidth className="mt-2" onClick={() => router.push("/lobby")}>
          Back to Lobby
        </HudButton>
      </PreGameCard>
      {needsPassword && (
        <RoomPasswordModal
          roomId={code}
          password={password}
          error={passwordError}
          loading={joining}
          onPasswordChange={setPassword}
          onSubmit={() => join(localName.trim(), password.trim())}
          onCancel={() => setNeedsPassword(false)}
        />
      )}
    </PreGameShell>
  );
}

export default function JoinPage() {
  return (
    <Suspense fallback={<PreGameShell>Loading…</PreGameShell>}>
      <JoinContent />
    </Suspense>
  );
}
