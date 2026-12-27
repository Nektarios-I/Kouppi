import bcrypt from "bcrypt";
import { describe, expect, it } from "vitest";

// Passwords saved before a library update must keep working.
describe("password hashes", () => {
  it("accepts hashes made by other bcrypt versions", async () => {
    // Published jBCrypt test vector
    const old = "$2a$06$m0CrhHm10qJ3lXRY.5zDGO3rS2KdeeWLuGmsfGlMfOxih58VYVfxe";
    expect(await bcrypt.compare("a", old)).toBe(true);
    expect(await bcrypt.compare("b", old)).toBe(false);
  });
});
