"use client";
import { useEffect, useState, type ReactNode } from "react";
import TableThemeSelector from "@/components/game/TableThemeSelector";
import Link from "next/link";
import { HudButton } from "@/components/game/HudButton";
import InfoTooltip from "@/components/game/InfoTooltip";
import {
  AnteProgressionControls,
  buildAnteProgressionForm,
} from "@/components/game/AnteProgressionControls";

export type TableSettings = {
  numberBots: number;
  botMode: "deterministic" | "stochastic";
  botDifficulty: "easy" | "normal" | "hard";
  startingBankroll: number;
  ante: number;
  shistri: boolean;
  deckCount: 1 | 3 | 5 | 7 | 9;
  shufflePolicy: "RESET_EACH_ROUND" | "CONTINUOUS_SHOE";
  anteProgression?: import("@kouppi/game-core").AnteProgressionConfig;
};

const SAVED_KEY = "kouppi_single_settings";

/** The settings of the last game, so one tap starts the same kind of table again. */
function loadSaved(): Partial<TableSettings> {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY) || "{}");
    const out: Partial<TableSettings> = {};
    const whole = (v: unknown, min: number, max: number) =>
      Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
    if (whole(saved.numberBots, 1, 7)) out.numberBots = saved.numberBots;
    if (["deterministic", "stochastic"].includes(saved.botMode)) out.botMode = saved.botMode;
    if (["easy", "normal", "hard"].includes(saved.botDifficulty)) out.botDifficulty = saved.botDifficulty;
    if (whole(saved.startingBankroll, 1, 1_000_000)) out.startingBankroll = saved.startingBankroll;
    if (whole(saved.ante, 1, 1_000_000)) out.ante = saved.ante;
    if (typeof saved.shistri === "boolean") out.shistri = saved.shistri;
    if ([1, 3, 5, 7, 9].includes(saved.deckCount)) out.deckCount = saved.deckCount;
    if (["RESET_EACH_ROUND", "CONTINUOUS_SHOE"].includes(saved.shufflePolicy)) out.shufflePolicy = saved.shufflePolicy;
    const p = saved.anteProgression;
    if (p && typeof p.enabled === "boolean" && ["MULTIPLY", "ADD"].includes(p.strategy) && whole(p.intervalRounds, 1, 1000))
      out.anteProgression = buildAnteProgressionForm(out.ante ?? 10, p);
    return out;
  } catch {
    return {};
  }
}

const inputClass =
  "game-action-bet-input w-full text-gray-100 !bg-black/40 border-white/15 py-2";

function fieldLabel(title: string, help: ReactNode) {
  return (
    <>
      <span>{title}</span>
      <InfoTooltip label={`What ${title} means`}>{help}</InfoTooltip>
    </>
  );
}

function Choices<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label}>
      <p className="text-sm text-gray-300 mb-2">{label}</p>
      <div className="choice-row">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className="choice"
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function SettingsDialog({
  open,
  initial,
  onStart,
}: {
  open: boolean;
  initial?: Partial<TableSettings>;
  onStart: (s: TableSettings) => void;
}) {
  const [settings, setSettings] = useState<TableSettings>({
    numberBots: initial?.numberBots ?? 1,
    botMode: initial?.botMode ?? "deterministic",
    botDifficulty: initial?.botDifficulty ?? "normal",
    startingBankroll: initial?.startingBankroll ?? 100,
    ante: initial?.ante ?? 10,
    shistri: initial?.shistri ?? true,
    deckCount: initial?.deckCount ?? 1,
    shufflePolicy: initial?.shufflePolicy ?? "RESET_EACH_ROUND",
    anteProgression:
      initial?.anteProgression ?? buildAnteProgressionForm(initial?.ante ?? 10),
  });

  useEffect(() => {
    if (open) setSettings((s) => ({ ...s, ...loadSaved() }));
  }, [open]);

  if (!open) return null;

  const start = () => {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(settings));
    } catch {
      // Private browsing: just play.
    }
    onStart(settings);
  };

  return (
    <div className="modal-overlay z-50">
      <div
        className="game-modal-panel w-full max-w-xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="single-title"
      >
        <div className="game-modal-header !mb-4 !pb-3">
          <h2 id="single-title" className="font-display text-2xl font-bold text-gold-light tracking-wide">
            Play against bots
          </h2>
        </div>

        <div className="space-y-5 font-ui">
          <Choices
            label="How many bots"
            options={[1, 2, 3, 4, 5, 6, 7].map((n) => ({ value: n, label: String(n) }))}
            value={settings.numberBots}
            onChange={(numberBots) => setSettings((s) => ({ ...s, numberBots }))}
          />
          <Choices
            label="How good they are"
            options={[
              { value: "easy", label: "Easy" },
              { value: "normal", label: "Normal" },
              { value: "hard", label: "Hard" },
            ]}
            value={settings.botDifficulty}
            onChange={(botDifficulty) => setSettings((s) => ({ ...s, botDifficulty }))}
          />
        </div>

        <details className="settings-advanced font-ui">
          <summary>Advanced</summary>
        <div className="grid md:grid-cols-2 gap-4 pt-3">
          <div className="md:col-span-2">
            <Choices
              label="Bot style"
              options={[
                { value: "deterministic", label: "Steady" },
                { value: "stochastic", label: "Unpredictable" },
              ]}
              value={settings.botMode}
              onChange={(botMode) => setSettings((s) => ({ ...s, botMode }))}
            />
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-2 text-xs text-gray-400 uppercase tracking-wide">
              {fieldLabel(
                "Starting chips",
                "This is how many chips each player starts with at the table."
              )}
            </span>
            <input
              type="number"
              inputMode="numeric"
              className={inputClass}
              min={1}
              value={settings.startingBankroll}
              onChange={(e) =>
                setSettings((s) => ({
                  ...s,
                  startingBankroll: Math.max(1, Number(e.target.value || 1)),
                }))
              }
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-2 text-xs text-gray-400 uppercase tracking-wide">
              {fieldLabel(
                "Ante",
                "The ante is the starting amount each player puts into the pot at the start of a round."
              )}
            </span>
            <input
              type="number"
              inputMode="numeric"
              className={inputClass}
              min={1}
              value={settings.ante}
              onChange={(e) => {
                const ante = Math.max(1, Number(e.target.value || 1));
                setSettings((s) => ({
                  ...s,
                  ante,
                  anteProgression: {
                    ...(s.anteProgression ?? buildAnteProgressionForm(ante)),
                    startingAnte: ante,
                  },
                }));
              }}
            />
          </label>

          <div className="md:col-span-2">
            <span className="flex items-center gap-2 text-xs text-gray-400 uppercase tracking-wide">
              {fieldLabel(
                "Ante progression",
                "This controls whether the ante stays the same or increases as the game goes on."
              )}
            </span>
            <div className="mt-2">
              <AnteProgressionControls
                startingAnte={settings.ante}
                value={settings.anteProgression ?? buildAnteProgressionForm(settings.ante)}
                onChange={(anteProgression) => setSettings((s) => ({ ...s, anteProgression }))}
              />
            </div>
          </div>

          <label className="flex items-center gap-2 mt-2 md:mt-6 text-sm text-gray-300">
            <input
              type="checkbox"
              className="accent-gold"
              checked={settings.shistri}
              onChange={(e) => setSettings((s) => ({ ...s, shistri: e.target.checked }))}
            />
            Enable SHISTRI
            <InfoTooltip label="What SHISTRI means">
              A special side bet that is only available in certain card situations.
            </InfoTooltip>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-2 text-xs text-gray-400 uppercase tracking-wide">
              {fieldLabel(
                "Number of decks",
                "Choose how many full decks are mixed together. More decks means a larger card pool."
              )}
            </span>
            <select
              className={inputClass}
              value={settings.deckCount}
              onChange={(e) =>
                setSettings((s) => ({
                  ...s,
                  deckCount: Number(e.target.value) as TableSettings["deckCount"],
                }))
              }
            >
              {[1, 3, 5, 7, 9].map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
            <span className="text-xs text-gray-400">Choose how many full decks are mixed together.</span>
          </label>

          <div className="flex flex-col gap-2">
            <span className="flex items-center gap-2 text-xs text-gray-400 uppercase tracking-wide">
              {fieldLabel(
                "Shuffling",
                "Choose whether cards come back every round or stay out until few are left."
              )}
            </span>
            <label className="flex items-start gap-2 text-sm text-gray-300">
              <input
                type="radio"
                name="sp-shuffle-policy"
                className="mt-1 accent-gold"
                checked={settings.shufflePolicy === "RESET_EACH_ROUND"}
                onChange={() => setSettings((s) => ({ ...s, shufflePolicy: "RESET_EACH_ROUND" }))}
              />
              <span>
                <span className="flex items-center gap-2">
                  <span className="block">Fresh deck every round</span>
                  <InfoTooltip label="About Fresh deck every round">
                    All cards go back and are shuffled before each round.
                  </InfoTooltip>
                </span>
                <span className="text-xs text-gray-400">
                  All cards go back and are shuffled before each round.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-gray-300">
              <input
                type="radio"
                name="sp-shuffle-policy"
                className="mt-1 accent-gold"
                checked={settings.shufflePolicy === "CONTINUOUS_SHOE"}
                onChange={() => setSettings((s) => ({ ...s, shufflePolicy: "CONTINUOUS_SHOE" }))}
              />
              <span>
                <span className="flex items-center gap-2">
                  <span className="block">Keep going until cards run low</span>
                  <InfoTooltip label="About Keep going until cards run low">
                    Played cards stay out until few cards are left.
                  </InfoTooltip>
                </span>
                <span className="text-xs text-gray-400">
                  Played cards stay out until few cards are left.
                </span>
              </span>
            </label>
          </div>

          <TableThemeSelector id="settings-table-theme" />
        </div>
        </details>

        <p className="mt-4 text-center text-sm font-ui">
          <Link href="/learn" className="inline-block py-2 text-gold hover:text-gold-light underline">
            New here? Learn KOUPPI in one minute
          </Link>
        </p>
        <div className="game-modal-footer">
          <HudButton variant="primary" size="lg" fullWidth onClick={start}>
            Start Game
          </HudButton>
        </div>
      </div>
    </div>
  );
}
