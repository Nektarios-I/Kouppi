"use client";

import React, { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { HudButton } from "./HudButton";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const DISMISS_KEY = "kouppi_pwa_install_dismissed";
/** Only where nobody is in the middle of something. */
const PAGES = ["/", "/lobby"];

type Phone = "iphone" | "android" | null;

function whichPhone(): Phone {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iphone";
  return /Android/.test(ua) ? "android" : null;
}

export default function PwaInstallPrompt() {
  const path = usePathname() ?? "/";
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [phone, setPhone] = useState<Phone>(null);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    const installed =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as { standalone?: boolean }).standalone === true;
    if (installed || localStorage.getItem(DISMISS_KEY) === "1") return;
    setPhone(whichPhone());
    setHidden(false);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setHidden(true);
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (hidden || !PAGES.includes(path) || (!phone && !deferred)) return null;

  return (
    <aside
      aria-label="Install KOUPPI"
      className="relative z-10 mx-4 mb-[max(1rem,env(safe-area-inset-bottom))] max-w-md sm:mx-auto rounded-xl border border-gold/30 bg-bg-casino-mid p-4"
    >
      <p className="font-display text-gold-light mb-1">KOUPPI on your home screen</p>
      <p className="text-sm text-gray-300 font-ui mb-3">
        {deferred
          ? "Open it like an app, without the browser bars."
          : phone === "iphone"
            ? "In Safari, tap Share (the square with the arrow), then “Add to Home Screen”."
            : "Open the browser menu (⋮), then tap “Add to Home screen”."}
      </p>
      <div className="flex gap-2">
        {deferred && (
          <HudButton
            variant="success"
            size="sm"
            onClick={async () => {
              await deferred.prompt();
              if ((await deferred.userChoice).outcome === "accepted") setHidden(true);
              setDeferred(null);
            }}
          >
            Install
          </HudButton>
        )}
        <HudButton
          variant="ghost"
          size="sm"
          onClick={() => {
            localStorage.setItem(DISMISS_KEY, "1");
            setHidden(true);
          }}
        >
          {deferred ? "Not now" : "OK"}
        </HudButton>
      </div>
    </aside>
  );
}
