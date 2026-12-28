"use client";

import { useServerFeatures } from "@/lib/features";

/** Part of the privacy page while notifications are switched on. */
export default function NotificationsPrivacy() {
  if (!useServerFeatures().notifications) return null;
  return (
    <section className="space-y-2">
      <h2 className="font-display text-xl text-gold-light">Notifications</h2>
      <p>
        Only if you turn them on: we keep the address your browser gives us for this device, its two keys and your language.
        The messages are encrypted and pass through the service of your browser: Google, Apple, Mozilla or Microsoft. Turning
        notifications off, signing out or deleting your account ends this.
      </p>
    </section>
  );
}
