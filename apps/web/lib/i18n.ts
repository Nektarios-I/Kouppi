import { create } from "zustand";
import { GREEK, GREEK_PATTERNS } from "@/lib/greek";

export type Language = "en" | "el";
const KEY = "kouppi_language";

/** The chosen language, or else the language of the phone. */
export function preferredLanguage(): Language {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "el") return saved;
  } catch {
    // Private browsing.
  }
  return typeof navigator !== "undefined" && /^el\b/i.test(navigator.language) ? "el" : "en";
}

export const useLanguageStore = create<{ language: Language; setLanguage: (l: Language) => void }>((set) => ({
  language: "en", // the server's language; Translator sets the real one after the page has loaded
  setLanguage: (language) => {
    try {
      localStorage.setItem(KEY, language);
    } catch {
      // Private browsing: lasts until the page is closed.
    }
    set({ language });
  },
}));

/** The most exact pattern first: "{0} won the pot" before "{0} won {1}". */
const exactness = (english: string) => english.replace(/\{\d\}/g, "").length;
const patterns = Object.entries(GREEK_PATTERNS)
  .sort(([a], [b]) => exactness(b) - exactness(a))
  .map(([english, greek]) => ({
  match: new RegExp(`^${english.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\d\}/g, "(.*?)")}$`),
  order: [...english.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1])),
  greek,
}));

const known = new Map<string, string>();

/** The Greek for an English text. Unknown texts, such as names, stay as they are. */
export function toGreek(text: string): string {
  const key = text.replace(/\s+/g, " ").trim();
  if (!/[A-Za-z]/.test(key)) return text;
  let greek = GREEK[key] ?? known.get(key);
  if (greek === undefined && key.includes("·")) {
    // Lists such as "Decks: 1 · Ante 10".
    greek = key.replace(/[^·]+/g, (part) => (part.trim() ? toGreek(part) : part));
  }
  const sign = greek === undefined && /^([^\p{L}\p{N}“+-]+ )(.+)$/u.exec(key);
  if (sign) greek = sign[1] + toGreek(sign[2]!); // a picture before the words
  const seat = greek === undefined && /^(.+?), (bankroll \d.*)$/.exec(key);
  if (seat) {
    // "Maria, bankroll 90, player, your turn": everything but the name.
    greek = [GREEK[seat[1]!] ?? seat[1]!, ...seat[2]!.split(", ").map(toGreek)].join(", ");
  }
  if (greek === undefined) {
    greek = key;
    for (const p of patterns) {
      const m = p.match.exec(key);
      if (!m) continue;
      const values: string[] = [];
      p.order.forEach((n, i) => (values[n] = GREEK[m[i + 1]!] ?? m[i + 1]!));
      greek = p.greek.replace(/\{(\d)\}/g, (_, n) => values[Number(n)] ?? "");
      break;
    }
    if (known.size > 2000) known.clear();
    known.set(key, greek);
  }
  if (greek === key) return text;
  return /^\s*/.exec(text)![0] + greek + /\s*$/.exec(text)![0];
}

/** For texts that never become part of the page: window.confirm and shared messages. */
export function translate(text: string): string {
  return useLanguageStore.getState().language === "el" ? toGreek(text) : text;
}
