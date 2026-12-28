import Link from "next/link";
import type { ReactNode } from "react";
import { PreGameShell } from "@/components/game/LobbyUI";
import { HudButton } from "@/components/game/HudButton";
import NotificationsPrivacy from "@/components/NotificationsPrivacy";
import ReportButton from "@/components/ReportButton";

/** Set NEXT_PUBLIC_CONTACT_EMAIL in the website's settings to show an address here. */
const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim();

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="font-display text-xl text-gold-light">{title}</h2>
      {children}
    </section>
  );
}

const list = "list-disc pl-5 space-y-1";

export default function PrivacyPage() {
  return (
    <PreGameShell>
      <main className="max-w-2xl w-full p-6 rounded-2xl border border-white/10 bg-black/40 backdrop-blur text-gray-200 font-ui text-sm sm:text-base space-y-6">
        <h1 className="font-display text-3xl font-bold text-gold-light tracking-wide">Privacy</h1>
        <p className="rounded-lg border border-warning/40 bg-warning/10 p-3">
          Draft of 28 December 2026. The owner of the game still has to review it.
        </p>
        <p>
          KOUPPI is a free card game made for friends and family. It shows no advertisements, sells no data and does not
          follow you on other websites.
        </p>

        <Part title="What is stored if you create an account">
          <ul className={list}>
            <li>Your username, and your password in a scrambled form that cannot be read back.</li>
            <li>Your recovery codes, also only in a scrambled form.</li>
            <li>When you joined and last signed in, and your avatar.</li>
            <li>Your chips, rating, trophies, matches, missions and rewards.</li>
            <li>Your friends and friend requests.</li>
            <li>Casual games you finished with other signed-in players: names, result and time.</li>
          </ul>
          <p>
            Other players can see your username, avatar, trophies, rating and match results. Your chip balance is shown only
            to you. We do not ask for your real name, email or phone number.
          </p>
        </Part>

        <Part title="What is stored if you play as a guest">
          <p>
            Your name, chat messages and cards stay in the memory of the game server while the table is open, and are gone
            when it closes. If you finish a casual game with signed-in players, the name you used stays in their history.
          </p>
        </Part>

        <Part title="Reports">
          <p>
            When you send a report, we keep what you wrote, your username if you are signed in, and for problems also your
            browser, screen size and the page you were on. If a page
            breaks, the error itself and the same device details are sent without your name. Reports are deleted after 90 days.
          </p>
        </Part>

        <NotificationsPrivacy />

        <Part title="On your own phone or computer">
          <p>
            The game keeps your sign-in, name, settings and last seat in your browser. There are no advertising cookies.
            Clearing the data of this website removes all of it.
          </p>
        </Part>

        <Part title="Companies that run the game for us">
          <ul className={list}>
            <li>Vercel delivers the website.</li>
            <li>Render runs the game server, in Frankfurt.</li>
            <li>Turso keeps the accounts, in Frankfurt.</li>
            <li>GitHub keeps the backups, which are encrypted.</li>
            <li>UptimeRobot checks that the server is running. It receives no data about players.</li>
          </ul>
          <p>
            Vercel and Render see your internet address (IP) when you connect, and may keep it in their logs for a short
            time. The game server uses it to limit wrong passwords, and does not store it with your account.
          </p>
        </Part>

        <Part title="Backups and deletion">
          <p>
            A backup is made every night and kept for 90 days. You can delete your account at any time on the{" "}
            <Link href="/account" className="text-gold underline">account page</Link>: choose Delete my account and enter your
            password. The live copy is deleted at once, and the copies in backups disappear within 90 days.
          </p>
        </Part>

        <Part title="Age">
          <p>You must be 13 or older to create an account.</p>
        </Part>

        <Part title="Questions, or a copy of your data">
          <p>
            {CONTACT ? (
              <>
                Write to{" "}
                <a href={`mailto:${CONTACT}`} className="text-gold underline">
                  {CONTACT}
                </a>
                .
              </>
            ) : (
              <>
                Use <ReportButton className="text-gold underline">this form</ReportButton> and say how we can reach you.
              </>
            )}
          </p>
        </Part>

        <div className="flex gap-3 pt-2">
          <Link href="/">
            <HudButton variant="ghost">Home</HudButton>
          </Link>
          <Link href="/terms">
            <HudButton variant="ghost">Terms of Service</HudButton>
          </Link>
        </div>
      </main>
    </PreGameShell>
  );
}
