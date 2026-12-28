"use client";

import { ToastProvider } from "@/components/game/Toast";
import ServerStatusBanner from "@/components/ServerStatusBanner";
import CrashReporter from "@/components/CrashReporter";
import Translator from "@/components/Translator";
import ViewportHeight from "@/components/ViewportHeight";
import ConductGate from "@/components/game/ConductGate";
import PwaInstallPrompt from "@/components/game/PwaInstallPrompt";
import { CosmeticsApplicator } from "@/components/rewards/CosmeticsApplicator";
import { RewardsHydrator } from "@/components/rewards/RewardsHydrator";
import { useEffect } from "react";
import { forgetDevice } from "@/lib/notifications";
import { useAuthStore } from "@/store/authStore";

export default function Providers({ children }: { children: React.ReactNode }) {
  useEffect(
    () => useAuthStore.subscribe((now, before) => {
      if (before.token && !now.token) void forgetDevice(before.token);
    }),
    []
  );
  return (
    <ToastProvider>
      <CrashReporter />
      <Translator />
      <ViewportHeight />
      <ServerStatusBanner />
      <ConductGate>
        <RewardsHydrator />
        <CosmeticsApplicator />
        {children}
        <PwaInstallPrompt />
      </ConductGate>
    </ToastProvider>
  );
}
