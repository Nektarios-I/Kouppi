"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import CasinoBackground from "@/components/game/CasinoBackground";
import CenterCards from "@/components/game/CenterCards";
import GameScreen from "@/components/game/GameScreen";
import { HudButton } from "@/components/game/HudButton";
import type { CenterCardsPresentation } from "@/components/game/useCenterCardsPresentation";
import { PokerTable } from "@/components/PokerTable";
import { useTableTheme } from "@/hooks/useTableTheme";
import { LESSONS, type Lesson } from "@/lib/tutorial";

const ACTIONS = [
  { kind: "pass", label: "Pass" },
  { kind: "bet", label: "Bet" },
  { kind: "kouppi", label: "KOUPPI" },
  { kind: "shistri", label: "SHISTRI" },
] as const;

function cards(lesson: Lesson, played: boolean): CenterCardsPresentation {
  const middle = !played
    ? ({ type: "hidden" } as const)
    : lesson.third
      ? ({ type: "flip", card: lesson.third, revealed: true, highlight: true } as const)
      : ({ type: "pass" } as const);
  return { mode: "cards", items: [{ type: "card", card: lesson.a, animate: true }, middle, { type: "card", card: lesson.b, animate: true }] };
}

/** What the table shows after the lesson was played. */
function afterwards({ action, bet = 0, pot, bankroll, a, b, third }: Lesson): { pot: number; bankroll: number } {
  if (!third) return { pot, bankroll };
  const stake = action === "kouppi" ? pot : bet;
  const wins = third.rank > Math.min(a.rank, b.rank) && third.rank < Math.max(a.rank, b.rank);
  if (!wins) return { pot: pot + stake, bankroll: bankroll - stake };
  const prize = action === "shistri" ? pot : stake;
  return { pot: pot - prize, bankroll: bankroll + prize };
}

/** The rules in five hands, on the same table as the game. */
export default function LearnPage() {
  const { theme } = useTableTheme();
  const [step, setStep] = useState(0);
  const [played, setPlayed] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  const lesson = LESSONS[step];

  // Screen readers hear the new text, and the page never keeps the focus on a button that is gone.
  useEffect(() => {
    if (step > 0 || played) text.current?.focus();
  }, [step, played]);

  const shown = lesson ?? LESSONS[LESSONS.length - 1]!;
  const table = played || !lesson ? afterwards(shown) : shown;

  return (
    <CasinoBackground className="text-white" theme={theme} lockViewport>
      <GameScreen
        utility={
          <header className="game-utility-bar">
            <div className="game-utility-brand">
              <span className="font-display game-utility-title" translate="no">KOUPPI</span>
              <span className="game-utility-mode font-ui">Learn to play</span>
            </div>
            <div className="game-utility-cluster font-ui text-sm">
              <span aria-label={`Step ${Math.min(step + 1, LESSONS.length)} of ${LESSONS.length}`}>
                {Math.min(step + 1, LESSONS.length)} / {LESSONS.length}
              </span>
              <Link href="/" className="inline-flex min-h-11 items-center px-3 underline text-gold-light">
                Close
              </Link>
            </div>
          </header>
        }
        table={
          <div className="relative game-table-protected">
            <PokerTable
              pot={table.pot}
              players={[
                { id: "you", name: "You", bankroll: table.bankroll },
                { id: "bot1", name: "Bot 1", bankroll: 90, isBot: true },
              ]}
              currentIndex={0}
              playerId="you"
            >
              <CenterCards presentation={cards(shown, played || !lesson)} />
            </PokerTable>
          </div>
        }
        dock={
          <section className="game-action-shell learn-dock" aria-label="Game actions">
            <div className="learn-text font-ui">
              <h1 className="font-display text-gold-light">{lesson ? lesson.title : "You know KOUPPI!"}</h1>
              <p ref={text} tabIndex={-1} aria-live="polite">
                {!lesson
                  ? "The round ends when the pot is empty. Then everybody chooses: stay for another round, or leave. Good luck!"
                  : played
                    ? lesson.after
                    : lesson.before}
              </p>
            </div>
            {!lesson ? (
              <div className="learn-end">
                <Link href="/play/single" className="hud-btn hud-btn-success hud-btn-lg no-underline text-center">
                  Play against bots
                </Link>
                <Link href="/lobby" className="hud-btn hud-btn-ghost hud-btn-lg no-underline text-center">
                  Play with friends
                </Link>
              </div>
            ) : played ? (
              <HudButton
                variant="success"
                size="lg"
                fullWidth
                onClick={() => {
                  setPlayed(false);
                  setStep(step + 1);
                }}
              >
                Next
              </HudButton>
            ) : (
              <div className="game-action-buttons">
                {ACTIONS.map(({ kind, label }) => (
                  <HudButton
                    key={kind}
                    variant={kind}
                    disabled={kind !== lesson.action}
                    className={kind === lesson.action ? "learn-this" : ""}
                    onClick={() => setPlayed(true)}
                  >
                    <span className="game-action-btn-stack">
                      <span className="game-action-btn-label">{label}</span>{" "}
                      {kind === lesson.action && kind !== "pass" ? (
                        <span className="game-action-btn-amount tabular-nums">{lesson.bet ?? lesson.pot}</span>
                      ) : null}
                    </span>
                  </HudButton>
                ))}
              </div>
            )}
          </section>
        }
      />
    </CasinoBackground>
  );
}
