/**
 * Features that stay off until the owner turns them on with FEATURES, for example
 * FEATURES=tables,seasons. Rule choices: docs/LATER_FEATURES.md.
 */
export const FEATURES = ["tables", "seasons", "tournaments", "notifications"] as const;
export type Feature = (typeof FEATURES)[number];

export function isOn(feature: Feature): boolean {
  return (process.env.FEATURES ?? "").toLowerCase().split(",").some((word) => word.trim() === feature);
}
