"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import AuthModal from "@/components/AuthModal";
import NotificationSettings from "@/components/NotificationSettings";
import RecoveryCodes from "@/components/RecoveryCodes";
import { HudButton } from "@/components/game/HudButton";
import { LobbyAlert, LobbyCard, LobbyEmpty, LobbyField, LobbyHeader, LobbyInput, LobbyShell } from "@/components/game/LobbyUI";
import { accountApi } from "@/lib/accountApi";
import { useAuthStore, useSignedIn } from "@/store/authStore";

type Step = "codes" | "delete" | null;

export default function AccountPage() {
  const signedIn = useSignedIn();
  const user = useAuthStore((s) => s.user);
  const forgetSession = useAuthStore((s) => s.forgetSession);
  const [showSignIn, setShowSignIn] = useState(false);
  const [codesLeft, setCodesLeft] = useState<number | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [step, setStep] = useState<Step>(null);
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleted, setDeleted] = useState(false);

  useEffect(() => {
    if (!signedIn) return;
    void accountApi<{ codesLeft: number }>("auth/recovery-codes").then((r) => r.ok && setCodesLeft(r.data.codesLeft));
    void accountApi<{ isOwner: boolean }>("auth/me").then((r) => r.ok && setIsOwner(r.data.isOwner));
  }, [signedIn]);

  const open = (next: Step) => {
    setStep(next);
    setPassword("");
    setError("");
  };

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    if (step === "codes") {
      const reply = await accountApi<{ codes: string[] }>("auth/recovery-codes", { password });
      if (reply.ok) {
        setCodes(reply.data.codes);
        setCodesLeft(reply.data.codes.length);
        open(null);
      } else setError(reply.error);
    } else {
      const reply = await accountApi("auth/delete", { password });
      if (reply.ok) {
        setDeleted(true);
        open(null);
        forgetSession();
      } else setError(reply.error);
    }
    setBusy(false);
  };

  const askPassword = (
    <form onSubmit={confirm} className="space-y-3">
      {error && <LobbyAlert variant="error">{error}</LobbyAlert>}
      <LobbyField label="Your password">
        <LobbyInput type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </LobbyField>
      <div className="flex gap-3">
        <HudButton type="button" variant="ghost" fullWidth onClick={() => open(null)}>
          Cancel
        </HudButton>
        <HudButton type="submit" variant={step === "delete" ? "danger" : "kouppi"} fullWidth disabled={busy}>
          {step === "delete" ? "Delete for good" : "Create codes"}
        </HudButton>
      </div>
    </form>
  );

  return (
    <LobbyShell>
      <LobbyHeader title="Account" subtitle="Password help and your data" />
      <div className="max-w-xl mx-auto space-y-5">
        {deleted ? (
          <LobbyAlert variant="info">Your account and its data have been deleted. Copies in backups disappear within 90 days.</LobbyAlert>
        ) : null}
        {!signedIn || !user ? (
          <LobbyCard title="Account">
            <LobbyEmpty title="You are not signed in" />
            <HudButton variant="kouppi" fullWidth onClick={() => setShowSignIn(true)}>
              Sign In
            </HudButton>
          </LobbyCard>
        ) : (
          <>
            <LobbyCard title={<span translate="no">{user.username}</span>}>
              <div className="flex flex-wrap gap-3">
                <Link href="/career" className="no-underline">
                  <HudButton variant="ghost">Career</HudButton>
                </Link>
                {isOwner && (
                  <Link href="/owner" className="no-underline">
                    <HudButton variant="kouppi">Reports and blocked players</HudButton>
                  </Link>
                )}
              </div>
            </LobbyCard>

            <LobbyCard title="Recovery codes">
              {codes ? (
                <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
              ) : (
                <div className="space-y-4 font-ui text-sm text-gray-300">
                  <p>With a recovery code you can choose a new password if you forget it. KOUPPI has no email to help you otherwise.</p>
                  {codesLeft !== null && (
                    <p className={codesLeft === 0 ? "text-warning" : undefined}>
                      {codesLeft === 0 ? "You have no codes yet." : `Unused codes: ${codesLeft}`}
                    </p>
                  )}
                  {step === "codes" ? (
                    askPassword
                  ) : (
                    <HudButton variant="kouppi" fullWidth onClick={() => open("codes")}>
                      {codesLeft ? "Replace my codes" : "Create recovery codes"}
                    </HudButton>
                  )}
                </div>
              )}
            </LobbyCard>

            <NotificationSettings />

            <LobbyCard title="Delete account">
              <div className="space-y-4 font-ui text-sm text-gray-300">
                <p>
                  This removes your username, chips, trophies, matches, friends and rewards. It cannot be undone. Copies in
                  backups disappear within 90 days.
                </p>
                {step === "delete" ? (
                  askPassword
                ) : (
                  <HudButton variant="danger" fullWidth onClick={() => open("delete")}>
                    Delete my account
                  </HudButton>
                )}
              </div>
            </LobbyCard>
          </>
        )}
      </div>
      <AuthModal isOpen={showSignIn} onClose={() => setShowSignIn(false)} />
    </LobbyShell>
  );
}
