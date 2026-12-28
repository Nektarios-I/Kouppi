"use client";

import { translate } from "@/lib/i18n";
import { useMemo } from "react";
import { HudButton } from "./HudButton";
import { LobbyInput } from "./LobbyUI";

export default function RoomInvitePanel({
  roomCode,
  onCopyLink,
}: {
  roomCode: string;
  onCopyLink: () => void;
}) {
  const joinUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    return `${window.location.origin}/join?code=${encodeURIComponent(roomCode)}`;
  }, [roomCode]);

  const handleShare = async () => {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({
          title: translate("Join my KOUPPI game"),
          text: translate(`Join room ${roomCode}`),
          url: joinUrl,
        });
        return;
      } catch (e) {
        // Closing the share sheet is not a request to copy.
        if ((e as Error)?.name === "AbortError") return;
      }
    }
    onCopyLink();
  };

  return (
    <div className="space-y-3">
      <div className="text-center py-3 rounded-xl bg-black/30 border border-gold/20">
        <p className="text-xs text-gray-400 font-ui uppercase tracking-widest mb-1">Room Code</p>
        <p className="font-display text-3xl sm:text-4xl font-bold text-gold-light tracking-[0.35em]">
          <span translate="no">{roomCode}</span>
        </p>
      </div>
      <HudButton variant="success" size="lg" fullWidth onClick={handleShare}>
        Share invite link
      </HudButton>
      <div className="flex gap-2">
        <LobbyInput readOnly aria-label="Invite link" value={joinUrl} className="flex-1 text-xs sm:text-sm" />
        <HudButton variant="bet" size="sm" onClick={onCopyLink}>
          Copy
        </HudButton>
      </div>
    </div>
  );
}
