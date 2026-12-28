import { describe, expect, it } from "vitest";
import { containsProfanity, filterProfanity } from "../src/security/profanity";

describe("offensive words", () => {
  it.each(["what the FUCK", "fuuuuck", "sh1t", "$hit", "fucking hell", "b1tches", "μαλάκα", "ΜΑΛΑΚΑΣ", "ρε μαλακα!", "gamoto", "πουτάνα", "f.u.c.k off"])(
    "hides %s", (text) => {
      expect(containsProfanity(text)).toBe(true);
      expect(filterProfanity(text)).toContain("**");
    }
  );
  it.each(["Scunthorpe", "shiitake", "Dickens", "class", "assassin", "cocktail", "grape", "Μαλαισία", "μαλακό", "good hand!", "10 to 5", "analysis", "Kapiras", "pass", "ok 455"])(
    "leaves %s alone", (text) => {
      expect(containsProfanity(text)).toBe(false);
      expect(filterProfanity(text)).toBe(text);
    }
  );
  it("changes only the word", () => expect(filterProfanity("Oh shit, nice hand")).toBe("Oh ****, nice hand"));
});
