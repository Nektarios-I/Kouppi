"use client";

import { translate } from "@/lib/i18n";
import React, { useEffect, useState, useCallback, useRef } from "react";
import { useRouter, useParams } from "next/navigation";
import { useRemoteGameStore, type AvatarConfig } from "@/store/remoteGameStore";
import { lastSeatRoom, takeLastSeat } from "@/lib/lastSeat";
import { saveGuest } from "@/lib/guestName";
import { formatSocketError } from "@/lib/errorMessages";
import { useAuthStore } from "@/store/authStore";
import dynamic from "next/dynamic";
import Chat from "../../../components/Chat";
import EmotePanel from "../../../components/EmotePanel";
import { getDefaultAvatar, normalizeAvatarConfig } from "@/lib/avatars";
import {
  loadPlayerAvatarPreference,
  patchProfileAvatar,
  savePlayerAvatarPreference,
} from "@/lib/playerAvatarPreference";
import { useToast } from "@/components/game/Toast";
import WaitingRoom from "@/components/game/WaitingRoom";
import RoomPasswordModal from "@/components/game/RoomPasswordModal";
import {
  LobbyShell,
  PreGameShell,
  PreGameCard,
  PreGameLoader,
  LobbyInput,
  LobbyAlert,
} from "@/components/game/LobbyUI";
import ConnectionStatusBanner from "@/components/game/ConnectionStatusBanner";
import { HudButton } from "@/components/game/HudButton";
import { isCareerGameRoomId, isTournamentRoomId, postRoomExitPath } from "@/lib/careerRoom";
import { useCareerLobbyStore } from "@/store/careerLobbyStore";

const MultiplayerTable = dynamic(
  () => import("../../../components/MultiplayerTableGraphics"),
  { ssr: false }
);

const RECOVERABLE_JOIN_CODES = new Set(["room_full", "game_in_progress"]);

export default function RoomPage() {
  const router = useRouter();
  const params = useParams();
  const roomIdParam = params.id as string;
  const decodedRoomId = decodeURIComponent(roomIdParam);

  const {
    connect,
    connected,
    roomId,
    hostId,
    isHost,
    isSpectator,
    playersInRoom,
    spectatorsInRoom,
    gameStarted,
    state,
    playerId,
    playerName,
    playerAvatar,
    setIdentity,
    setAvatar,
    joinRoom,
    subscribeToCareerRoom,
    joinAsSpectator,
    leaveSpectator,
    roomCode,
    roomConfig,
    setReady,
    kickPlayer,
    transferHost,
    closeRoomAsHost,
    startGame,
    leaveRoom,
    lastError,
    clearError,
    chatMessages,
    reportPlayer,
    banPlayer,
    setRoomChatMuted,
    mutePlayerChat,
    chatMutedAll,
    chatMutedPlayerIds,
  } = useRemoteGameStore();

  const [starting, setStarting] = useState(false);
  const [localName, setLocalName] = useState("");
  const [joinAttempted, setJoinAttempted] = useState(false);
  const [joinErrorCode, setJoinErrorCode] = useState<string | null>(null);
  const [showSpectatorOption, setShowSpectatorOption] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [passwordModalMode, setPasswordModalMode] = useState<"player" | "spectator">("player");
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const isCareerGame = isCareerGameRoomId(roomIdParam);
  const { user, isLoggedIn, token } = useAuthStore();
  const { showToast } = useToast();
  const clearCareerGameSession = useCareerLobbyStore((s) => s.clearGameSession);
  const careerSubscribeKeyRef = useRef<string | null>(null);

  const lastSystemChatIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!Array.isArray(chatMessages) || chatMessages.length === 0) return;
    const latest = [...chatMessages].reverse().find((m) => m.isSystem || m.playerId === "system");
    if (!latest || latest.id === lastSystemChatIdRef.current) return;
    lastSystemChatIdRef.current = latest.id;
    showToast(latest.message, "info");
  }, [chatMessages, showToast]);

  useEffect(() => {
    connect();
  }, [connect]);

  useEffect(() => {
    setJoinAttempted(false);
    setJoinErrorCode(null);
    setShowSpectatorOption(false);
    setShowPasswordModal(false);
    setPasswordInput("");
    setPasswordError(null);
    careerSubscribeKeyRef.current = null;
  }, [roomIdParam]);

  useEffect(() => {
    if (isLoggedIn() && user) {
      setIdentity(user.id, user.username);
      setLocalName(user.username);
      const avatar: AvatarConfig = normalizeAvatarConfig(user.avatarId);
      setAvatar(avatar);
      return;
    }
    // Career games must use the authenticated user id (server seats by userId).
    // Do not fall back to a casual multiplayer sessionStorage identity.
    if (isCareerGame) return;
    // The phone closed the app in the middle of this game: take the same seat again.
    if (!sessionStorage.getItem("kouppi_player_id") && lastSeatRoom() === decodedRoomId) takeLastSeat();
    const savedId = sessionStorage.getItem("kouppi_player_id");
    const savedName = sessionStorage.getItem("kouppi_player_name");
    if (savedId && savedName) {
      setIdentity(savedId, savedName);
      setLocalName(savedName);
    }
    setAvatar(loadPlayerAvatarPreference());
  }, [isLoggedIn, user, setIdentity, setAvatar, isCareerGame, decodedRoomId]);

  const attemptJoin = useCallback(
    async (password?: string) => {
      setJoining(true);
      clearError();
      const result = await joinRoom(decodedRoomId, password);
      setJoining(false);
      setJoinAttempted(true);

      if (result.success) {
        setShowPasswordModal(false);
        setPasswordInput("");
        setPasswordError(null);
        setJoinErrorCode(null);
        setShowSpectatorOption(false);
        return;
      }

      const code = result.code || "join_failed";
      setJoinErrorCode(code);

      if (code === "wrong_password") {
        setPasswordModalMode("player");
        setShowPasswordModal(true);
        setPasswordError("Incorrect password");
        return;
      }

      if (RECOVERABLE_JOIN_CODES.has(code)) {
        setShowSpectatorOption(true);
        clearError();
        return;
      }

      if (code === "room_not_found") {
        router.push(postRoomExitPath(decodedRoomId));
      }
    },
    [joinRoom, decodedRoomId, clearError, router]
  );

  useEffect(() => {
    if (connected && playerId && playerName && !roomId && roomIdParam && !joinAttempted && !isCareerGame) {
      attemptJoin();
    }
  }, [connected, playerId, playerName, roomId, roomIdParam, joinAttempted, isCareerGame, attemptJoin]);

  useEffect(() => {
    if (!connected || !playerId || !playerName || roomId || !roomIdParam || !isCareerGame) return;
    const key = `${decodedRoomId}:${playerId}`;
    if (careerSubscribeKeyRef.current === key) return;
    careerSubscribeKeyRef.current = key;

    const trySubscribe = async () => {
      const result = await subscribeToCareerRoom(decodedRoomId);
      setJoinAttempted(true);
      if (!result.success) {
        setJoinErrorCode(result.error || "subscribe_failed");
        if (result.error?.includes("not found") || result.error === "room_not_found") {
          clearCareerGameSession();
          router.push("/career");
        }
      }
    };
    void trySubscribe();
  }, [
    connected,
    playerId,
    playerName,
    roomId,
    roomIdParam,
    isCareerGame,
    subscribeToCareerRoom,
    decodedRoomId,
    router,
    clearCareerGameSession,
  ]);

  useEffect(() => {
    if (connected && playerId && !roomId && lastError && joinErrorCode === "room_not_found") {
      router.push(postRoomExitPath(decodedRoomId));
    }
  }, [connected, playerId, roomId, lastError, joinErrorCode, router, decodedRoomId]);

  // The table was closed, or the server restarted: explain and go back to where a new game starts.
  const wasSeated = useRef(false);
  useEffect(() => {
    if (roomId) {
      wasSeated.current = true;
    } else if (wasSeated.current && lastError) {
      wasSeated.current = false;
      if (isCareerGame) clearCareerGameSession();
      showToast(lastError, "info");
      clearError();
      router.push(postRoomExitPath(decodedRoomId));
    }
  }, [roomId, lastError, isCareerGame, clearCareerGameSession, showToast, clearError, router, decodedRoomId]);

  const handleSetName = () => {
    if (!localName.trim()) return;
    setIdentity(saveGuest(localName.trim(), playerId), localName.trim());
    setJoinErrorCode(null);
    setJoinAttempted(false);
    clearError();

    if (!playerAvatar) {
      const newAvatar = getDefaultAvatar();
      setAvatar(newAvatar);
      savePlayerAvatarPreference(newAvatar);
    }
  };

  const handleAvatarChange = (newAvatar: AvatarConfig) => {
    const normalized = normalizeAvatarConfig(newAvatar);
    setAvatar(normalized);
    savePlayerAvatarPreference(normalized);
    if (isLoggedIn() && token) {
      void patchProfileAvatar(token, normalized);
    }
  };

  const handleStartGame = async () => {
    setStarting(true);
    clearError();
    const result = await startGame();
    setStarting(false);
    if (!result.success) {
      showToast(`Failed to start: ${result.error}`, "error");
    }
  };

  const handleLeave = async () => {
    if (isSpectator) {
      leaveSpectator();
      if (isCareerGame) clearCareerGameSession();
      router.push(postRoomExitPath(decodedRoomId));
      return;
    }
    const result = await leaveRoom();
    if (!result.success) {
      showToast(result.error || "Could not leave room", "error");
      return;
    }
    if (isCareerGame) clearCareerGameSession();
    router.push(postRoomExitPath(decodedRoomId));
  };

  const handleJoinAsSpectator = async (password?: string) => {
    setJoining(true);
    clearError();
    const result = await joinAsSpectator(decodedRoomId, password);
    setJoining(false);

    if (result.success) {
      setShowPasswordModal(false);
      setShowSpectatorOption(false);
      setPasswordInput("");
      setPasswordError(null);
      return;
    }

    if (result.code === "wrong_password") {
      setPasswordModalMode("spectator");
      setShowPasswordModal(true);
      setPasswordError("Incorrect password");
      return;
    }

    showToast(`Failed to join as spectator: ${result.error}`, "error");
  };

  const handlePasswordSubmit = () => {
    if (!passwordInput.trim()) {
      setPasswordError("Please enter a password");
      return;
    }
    setPasswordError(null);
    if (passwordModalMode === "spectator") {
      handleJoinAsSpectator(passwordInput.trim());
    } else {
      attemptJoin(passwordInput.trim());
    }
  };

  const handleCopyLink = () => {
    const code = roomCode || decodedRoomId;
    const url = `${window.location.origin}/join?code=${encodeURIComponent(code)}`;
    navigator.clipboard.writeText(url).then(
      () => showToast("Invite link copied", "success"),
      () => showToast(`Could not copy. Tell your friends the code: ${code}`, "warning")
    );
  };

  const handleSetReady = async (ready: boolean) => {
    const result = await setReady(ready);
    if (!result.success) {
      showToast(result.error || "Could not update ready state", "error");
    }
  };

  const handleKickPlayer = async (targetId: string) => {
    const result = await kickPlayer(targetId);
    if (!result.success) {
      const message =
        result.code === "cannot_kick_current_player"
          ? "Cannot kick the player whose turn it is"
          : result.error || "Could not kick player";
      showToast(message, "error");
    }
  };

  const handleTransferHost = async (targetId: string) => {
    const result = await transferHost(targetId);
    if (!result.success) {
      showToast(result.error || "Could not transfer host", "error");
    } else {
      showToast("Host transferred", "success");
    }
  };

  const handleCloseRoom = async () => {
    if (!window.confirm(translate("Close this room for everyone?"))) return;
    const result = await closeRoomAsHost();
    if (!result.success) {
      showToast(result.error || "Could not close room", "error");
      return;
    }
    if (isCareerGame) clearCareerGameSession();
    router.push(postRoomExitPath(decodedRoomId));
  };

  const handleReportPlayer = async (targetId: string, reason: string) => {
    const result = await reportPlayer(targetId, reason);
    if (result.success) showToast("Report submitted — thank you", "success");
    else showToast(result.error || "Could not submit report", "error");
  };

  const handleBanPlayer = async (targetId: string) => {
    if (!window.confirm(translate("Ban this player from rejoining this room?"))) return;
    const result = await banPlayer(targetId);
    if (result.success) showToast("Player banned from room", "warning");
    else showToast(result.error || "Could not ban player", "error");
  };

  const handleMutePlayerChat = async (targetId: string, muted: boolean) => {
    const result = await mutePlayerChat(targetId, muted);
    if (!result.success) showToast(result.error || "Could not update chat mute", "error");
  };

  const handleToggleRoomChatMuted = async (muted: boolean) => {
    const result = await setRoomChatMuted(muted);
    if (result.success) showToast(muted ? "Chat muted for everyone" : "Chat unmuted", "info");
    else showToast(result.error || "Could not update chat mute", "error");
  };

  const nameRefused = !roomId && (joinErrorCode === "name_taken" || joinErrorCode === "inappropriate_name");
  if ((!playerName || nameRefused) && !isCareerGame) {
    return (
      <PreGameShell>
        <PreGameCard
          title="Enter Your Name"
          subtitle={<>To join room: <strong translate="no" className="text-gold-light">{decodedRoomId}</strong></>}
        >
          {nameRefused && <LobbyAlert variant="error">{formatSocketError(joinErrorCode!)}</LobbyAlert>}
          <div className="flex flex-col sm:flex-row gap-3">
            <LobbyInput
              placeholder="Your name…"
              aria-label="Your name"
              value={localName}
              onChange={(e) => setLocalName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSetName()}
              autoFocus
              className="flex-1"
            />
            <HudButton variant="success" onClick={handleSetName} disabled={!localName.trim()}>
              Join
            </HudButton>
          </div>
        </PreGameCard>
      </PreGameShell>
    );
  }

  if (isCareerGame && (!connected || !state)) {
    return (
      <PreGameShell>
        <PreGameLoader message="Connecting to career game…" />
        {lastError && (
          <p className="mt-4 text-center text-error text-sm font-ui">{lastError}</p>
        )}
      </PreGameShell>
    );
  }

  if (gameStarted && state) {
    return (
      <>
        <MultiplayerTable
          corner={
            <>
              <Chat collapsed />
              {!isSpectator && <EmotePanel />}
            </>
          }
        />
      </>
    );
  }

  if (showSpectatorOption && !roomId) {
    return (
      <PreGameShell>
        <PreGameCard
          title="Cannot Join as Player"
          subtitle="This room is full or the game is already in progress. Watch as a spectator?"
        >
          {lastError && !RECOVERABLE_JOIN_CODES.has(joinErrorCode || "") && (
            <LobbyAlert variant="error">{lastError}</LobbyAlert>
          )}
          <div className="flex flex-col gap-3">
            <HudButton variant="kouppi" size="lg" fullWidth onClick={() => handleJoinAsSpectator()} disabled={joining}>
              Watch as Spectator
            </HudButton>
            <HudButton variant="ghost" fullWidth onClick={() => router.push(postRoomExitPath(decodedRoomId))}>
              {isTournamentRoomId(decodedRoomId) ? "Back to the tournament" : isCareerGame ? "Back to Career" : "Back to Lobby"}
            </HudButton>
          </div>
        </PreGameCard>
        {showPasswordModal && (
          <RoomPasswordModal
            roomId={decodedRoomId}
            password={passwordInput}
            error={passwordError}
            loading={joining}
            onPasswordChange={(v) => {
              setPasswordInput(v);
              setPasswordError(null);
            }}
            onSubmit={handlePasswordSubmit}
            onCancel={() => {
              setShowPasswordModal(false);
              setPasswordInput("");
              setPasswordError(null);
            }}
            title="Private Room"
            subtitle={
              passwordModalMode === "spectator"
                ? "Enter the password to watch this private room."
                : undefined
            }
          />
        )}
      </PreGameShell>
    );
  }

  return (
    <LobbyShell>
      <ConnectionStatusBanner />
      <WaitingRoom
        roomCode={roomCode || decodedRoomId}
        hostId={hostId}
        connected={connected}
        isHost={isHost}
        players={playersInRoom}
        spectators={spectatorsInRoom}
        playerId={playerId}
        playerAvatar={playerAvatar}
        starting={starting}
        lastError={lastError}
        onAvatarChange={handleAvatarChange}
        onStartGame={handleStartGame}
        onLeave={handleLeave}
        onCopyLink={handleCopyLink}
        onSetReady={handleSetReady}
        onKickPlayer={handleKickPlayer}
        onTransferHost={handleTransferHost}
        onCloseRoom={handleCloseRoom}
        onClearError={clearError}
        onReportPlayer={handleReportPlayer}
        onBanPlayer={handleBanPlayer}
        onMutePlayerChat={handleMutePlayerChat}
        onToggleRoomChatMuted={handleToggleRoomChatMuted}
        chatMutedAll={chatMutedAll}
        chatMutedPlayerIds={chatMutedPlayerIds}
        tableRulesSummary={
          roomConfig
            ? `Decks: ${roomConfig.deckCount ?? 1} · ${
                roomConfig.shufflePolicy === "CONTINUOUS_SHOE"
                  ? "cards stay out until few are left"
                  : "fresh deck every round"
              } · Ante ${roomConfig.ante}${
                roomConfig.anteProgression
                  ? ` · ${
                      roomConfig.anteProgression.enabled
                        ? roomConfig.anteProgression.strategy === "ADD"
                          ? `+${roomConfig.anteProgression.incrementAmount ?? 0} / ${roomConfig.anteProgression.intervalRounds} rounds`
                          : `×${roomConfig.anteProgression.multiplier} / ${roomConfig.anteProgression.intervalRounds} rounds`
                        : "fixed"
                    }`
                  : ""
              }`
            : null
        }
      />
      <Chat collapsed />

      {showPasswordModal && (
        <RoomPasswordModal
          roomId={decodedRoomId}
          password={passwordInput}
          error={passwordError}
          loading={joining}
          onPasswordChange={(v) => {
            setPasswordInput(v);
            setPasswordError(null);
          }}
          onSubmit={handlePasswordSubmit}
          onCancel={() => {
            setShowPasswordModal(false);
            setPasswordInput("");
            setPasswordError(null);
          }}
        />
      )}
    </LobbyShell>
  );
}
