import { randomInt } from "node:crypto";

const RANGE = 2 ** 48 - 1;

/**
 * Random number in [0, 1) from the operating system's secure source.
 * Used to shuffle online games: unlike a seeded generator, seeing some cards
 * gives no way to work out the rest.
 */
export function secureRandom(): number {
  return randomInt(RANGE) / RANGE;
}
