"use client";

import { useState } from "react";
import { HudButton } from "@/components/game/HudButton";

/** Shows new recovery codes, once. */
export default function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);

  const copy = () =>
    navigator.clipboard.writeText(`KOUPPI recovery codes\n${codes.join("\n")}`).then(
      () => setCopied(true),
      () => setCopied(false)
    );

  return (
    <div className="space-y-4 font-ui">
      <p className="text-sm text-gray-300">
        If you forget your password, one of these codes lets you choose a new one. Each code works once. Save them now:
        they are not shown again, and KOUPPI has no other way to let you back in.
      </p>
      <ul className="grid grid-cols-2 gap-2" aria-label="Recovery codes">
        {codes.map((code) => (
          <li key={code} className="rounded-lg border border-white/10 bg-black/40 px-1 py-2 text-center font-mono text-[11px] sm:text-sm whitespace-nowrap text-gold-light select-all">
            <span translate="no">{code}</span>
          </li>
        ))}
      </ul>
      <p role="status" className="text-sm text-gray-400 empty:hidden">
        {copied === true ? "Copied. Paste them somewhere safe." : copied === false ? "Copying did not work. Please write them down." : ""}
      </p>
      <div className="flex flex-col sm:flex-row gap-3">
        <HudButton variant="ghost" fullWidth onClick={copy}>
          Copy the codes
        </HudButton>
        <HudButton variant="kouppi" fullWidth onClick={onDone}>
          I have saved them
        </HudButton>
      </div>
    </div>
  );
}
