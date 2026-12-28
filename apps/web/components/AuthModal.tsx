"use client";

import ModalOverlay from "@/components/game/ModalOverlay";
import { useState } from "react";
import Link from "next/link";
import { useAuthStore } from "@/store/authStore";
import RecoveryCodes from "@/components/RecoveryCodes";
import { HudButton } from "@/components/game/HudButton";
import { LobbyInput, LobbyField, LobbyAlert } from "@/components/game/LobbyUI";

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: "login" | "register";
}

type Mode = "login" | "register" | "reset";

const TEXT: Record<Mode, { title: string; intro: string; button: string; busy: string }> = {
  login: { title: "Welcome Back", intro: "Sign in to continue your career", button: "Sign In", busy: "Signing in…" },
  register: { title: "Create Account", intro: "Start your competitive journey", button: "Create Account", busy: "Creating account…" },
  reset: { title: "New Password", intro: "Use one of the recovery codes you saved", button: "Set new password", busy: "Checking…" },
};

export default function AuthModal({ isOpen, onClose, initialMode = "login" }: AuthModalProps) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [code, setCode] = useState("");
  const [oldEnough, setOldEnough] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [localError, setLocalError] = useState("");

  const { login, register, resetPassword, isLoading, error, clearError } = useAuthStore();

  const switchTo = (next: Mode) => {
    setMode(next);
    setLocalError("");
    clearError();
    setShowPassword(false);
    setShowConfirmPassword(false);
  };
  const close = () => {
    // The window stays in the page: the next person on this phone must not find these.
    setUsername("");
    setPassword("");
    setConfirmPassword("");
    setCode("");
    setOldEnough(false);
    setNewCodes(null);
    switchTo(initialMode);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError("");
    clearError();

    if (mode !== "login") {
      if (password !== confirmPassword) {
        setLocalError("Passwords do not match");
        return;
      }
      if (password.length < 6) {
        setLocalError("Password must be at least 6 characters");
        return;
      }
    }
    if (mode === "reset") {
      if (await resetPassword(username, code, password)) close();
      return;
    }
    if (mode === "register") {
      if (username.length < 3) {
        setLocalError("Username must be at least 3 characters");
        return;
      }
      if (!/^[a-zA-Z0-9_]+$/.test(username)) {
        setLocalError("Username can only contain letters, numbers, and underscores");
        return;
      }
      if (username.length > 20) {
        setLocalError("Username must be at most 20 characters");
        return;
      }

      const codes = await register(username, password, oldEnough);
      if (codes?.length) setNewCodes(codes);
      else if (codes) close();
    } else {
      const success = await login(username, password);
      if (success) close();
    }
  };

  const displayError = localError || error;

  if (!isOpen) return null;

  return (
    <ModalOverlay label={newCodes ? "Save Your Codes" : TEXT[mode].title} onClose={newCodes ? () => {} : close}>
      <div className="game-modal-panel w-full max-w-md relative">
        <button
          type="button"
          onClick={close}
          className="absolute top-2 right-2 h-11 w-11 text-gray-400 hover:text-white transition-colors"
          aria-label="Close"
        >
          ✕
        </button>

        <div className="game-modal-header !mb-4">
          <h2 className="font-display text-xl sm:text-2xl font-bold text-gold-light tracking-wide">
            {newCodes ? "Save Your Codes" : TEXT[mode].title}
          </h2>
          <p className="text-gray-400 text-sm font-ui mt-1">
            {newCodes ? "Your account is ready" : TEXT[mode].intro}
          </p>
        </div>

        {newCodes ? (
          <RecoveryCodes codes={newCodes} onDone={close} />
        ) : (
        <>
        <form onSubmit={handleSubmit} className="space-y-4">
          {displayError && (
            <LobbyAlert variant="error" onDismiss={() => { setLocalError(""); clearError(); }}>
              {displayError}
            </LobbyAlert>
          )}

          <LobbyField label="Username">
            <LobbyInput
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter username"
              autoComplete="username"
              required
            />
          </LobbyField>

          {mode === "reset" && (
            <LobbyField label="Recovery code">
              <LobbyInput
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-XXXX"
                autoComplete="off"
                autoCapitalize="characters"
                required
              />
            </LobbyField>
          )}

          <LobbyField label={mode === "reset" ? "New password" : "Password"}>
            <div className="relative">
              <LobbyInput
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                className="pr-12"
                required
              />
              <button
                type="button"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200 text-sm font-ui"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </LobbyField>

          {mode !== "login" && (
            <LobbyField label="Confirm password">
              <div className="relative">
                <LobbyInput
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm password"
                  autoComplete="new-password"
                  className="pr-12"
                  required
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200 text-sm font-ui"
                  onClick={() => setShowConfirmPassword((v) => !v)}
                  aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                  aria-pressed={showConfirmPassword}
                >
                  {showConfirmPassword ? "Hide" : "Show"}
                </button>
              </div>
            </LobbyField>
          )}

          {mode === "register" && (
            <label className="flex items-start gap-3 min-h-11 text-sm text-gray-300 font-ui">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0"
                checked={oldEnough}
                onChange={(e) => setOldEnough(e.target.checked)}
                required
              />
              <span>
                I am 13 or older, and I have read the{" "}
                <Link href="/privacy" target="_blank" className="text-gold underline">
                  privacy page
                </Link>
                .
              </span>
            </label>
          )}

          <div className="game-modal-footer game-modal-footer--inline">
          <HudButton type="submit" variant="kouppi" size="lg" fullWidth disabled={isLoading}>
            {isLoading ? TEXT[mode].busy : TEXT[mode].button}
          </HudButton>
          </div>
        </form>

        {mode === "login" && (
          <p className="text-center mt-4">
            <button type="button" onClick={() => switchTo("reset")} className="min-h-11 text-sm text-gray-300 underline font-ui">
              Forgot your password?
            </button>
          </p>
        )}
        <p className="text-gray-400 text-sm text-center mt-2 font-ui">
          {mode === "login" ? "Don't have an account?" : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() => switchTo(mode === "login" ? "register" : "login")}
            className="min-h-11 text-gold hover:text-gold-light font-medium"
          >
            {mode === "login" ? "Sign up" : "Sign in"}
          </button>
        </p>
        </>
        )}
      </div>
    </ModalOverlay>
  );
}
