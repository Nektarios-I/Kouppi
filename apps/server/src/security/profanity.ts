/** Offensive words in names and chat: English, Greek and Greek written with Latin letters. */

const WORDS = [
  "(?:mother)?fuck(?:s|er|ers|ed|ing|in|off|you|u|face|head)?",
  "(?:bull)?shit(?:s|ty|ter|head|face)?",
  "bitch(?:es|y|ing)?", "asshole(?:s)?", "bastard(?:s)?", "cunt(?:s)?", "damn", "dick(?:s|head|heads)?",
  "nigg(?:er|ers|a|as)", "fag(?:got|gots|s)?", "piss(?:ed)?", "pussy", "pussies", "slut(?:s|ty)?", "twat(?:s)?", "whore(?:s)?",
  "wank(?:er|ers|ing)?", "rapist(?:s)?", "retard(?:s|ed)?",
  "μαλακ(?:α|ασ|εσ|ια|ιεσ|ισμενοσ|ισμενη|ισμενο|ιζεσαι)", "μαλακασμενοσ", "γαμωτο?", "γαμω", "γαμησου", "γαμιεσαι", "γαμημεν(?:οσ|η|ο|α|ε)",
  "πουταν(?:α|εσ|ασ)", "πουστ(?:η|ησ|ηδεσ|ρα)", "σκατα", "καριολ(?:α|η|ησ|εσ|ηδεσ)", "μουν(?:ι|ια|οπανο)", "πουτσ(?:α|εσ|οσ|ο)",
  "αρχιδ(?:ι|ια)", "βιλλ(?:οσ|ο)",
  "malak(?:a|as|es|ia|ies)", "gamoto", "gamisou", "gamimen(?:os|i|o)", "poutan(?:a|es|as)", "poust(?:i|is|ides|ra)", "skata",
  "kariol(?:a|i|is|es)", "mouni(?:a)?", "pouts(?:a|es|os)", "ar[xc]h?idi(?:a)?",
];
const OFFENSIVE = new RegExp(`^(?:${WORDS.join("|")})$`);
/** Bad enough to look for inside a whole name, where words are often written together. */
const INSIDE_NAMES = /fuck|nigger|nigga|bitch|asshole|motherf|malaka(?!s?i)|poutana|gamimen/;

const SIGNS: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };
const WORD = /[\p{L}\p{M}\p{N}@$]+/gu;
/** One letter at a time, as in "f.u.c.k". */
const SPELLED = /(?<![\p{L}\p{N}@$])(?:[\p{L}\p{N}@$][ ._*-]){2,}[\p{L}\p{N}@$](?![\p{L}\p{N}@$])/gu;

function plain(word: string): string {
  if (!/\p{L}/u.test(word)) return ""; // a number, such as a bet
  return word
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/[013457@$]/g, (c) => SIGNS[c]!);
}

function isOffensive(word: string): boolean {
  const w = plain(word);
  const short = w.replace(/(.)\1+/gu, "$1");
  // "Niger" is a country, so a shortened word only counts when nothing was lost by it.
  return OFFENSIVE.test(w) || OFFENSIVE.test(w.replace(/(.)\1{2,}/gu, "$1$1")) || OFFENSIVE.test(short);
}

const letters = (text: string) => text.replace(/[ ._*-]/g, "");

export function containsProfanity(text: string): boolean {
  if (!text) return false;
  return (text.match(WORD) ?? []).some(isOffensive) || (text.match(SPELLED) ?? []).some((s) => isOffensive(letters(s)));
}

/** A name is stricter: it is one short text that everyone sees all the time. */
export function isOffensiveName(name: string): boolean {
  return containsProfanity(name) || INSIDE_NAMES.test(plain(name.replace(/[^\p{L}\p{M}\p{N}@$]/gu, "")));
}

/** Replace offensive words with stars. */
export function filterProfanity(text: string): string {
  if (!text) return text;
  const stars = (s: string) => "*".repeat(Math.min(s.length, 8));
  return text
    .replace(SPELLED, (s) => (isOffensive(letters(s)) ? stars(s) : s))
    .replace(WORD, (s) => (isOffensive(s) ? stars(s) : s));
}
