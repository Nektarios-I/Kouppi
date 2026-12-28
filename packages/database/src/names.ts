/**
 * Names that look the same count as the same name, so nobody can pose as an account by
 * changing capitals, adding spaces or using letters of another alphabet.
 */

/** Greek and Cyrillic letters that look like a Latin one. Capitals differ from small letters. */
const LOOK_ALIKES: Record<string, string> = {
  Α: "a", Β: "b", Ε: "e", Ζ: "z", Η: "h", Ι: "i", Κ: "k", Μ: "m", Ν: "n", Ο: "o", Ρ: "p", Τ: "t", Υ: "y", Χ: "x",
  α: "a", β: "b", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x",
  А: "a", В: "b", Е: "e", К: "k", М: "m", Н: "h", О: "o", Р: "p", С: "c", Т: "t", У: "y", Х: "x", І: "i", Ј: "j", Ѕ: "s",
  а: "a", в: "b", е: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", і: "i", ј: "j", ѕ: "s",
};

/** What a name looks like, without capitals, accents, spaces and signs. Empty for a name of emoji only. */
export function nameKey(name: string): string {
  return [...name.normalize("NFKD")]
    .filter((c) => /[\p{L}\p{N}]/u.test(c))
    .map((c) => LOOK_ALIKES[c] ?? c.toLowerCase())
    .join("")
    .replace(/ς/g, "σ");
}
