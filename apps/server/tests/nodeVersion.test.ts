import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Render reads .nvmrc, Vercel reads engines, GitHub reads the workflows: they must agree. */
const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

describe("Node version", () => {
  it("is a supported LTS release (24) everywhere", () => {
    expect(read(".nvmrc").trim()).toBe("24");
    expect(JSON.parse(read("package.json")).engines.node).toBe("24.x");
    expect(JSON.parse(read("apps/web/package.json")).engines.node).toBe("24.x");
    for (const workflow of ["ci", "backup", "reports"]) {
      const versions = [...read(`.github/workflows/${workflow}.yml`).matchAll(/node-version: (\S+)/g)].map((m) => m[1]);
      expect(versions.length).toBeGreaterThan(0);
      expect(new Set(versions)).toEqual(new Set(["24"]));
    }
  });
});
