/**
 * GET /api/features: which switched features are on.
 * GET /api/seasons: this month's ranking, last month's first three and your own medals.
 */
import { Router } from "express";
import { getSeasonMedals, getSeasonRanking, MATCHES_FOR_MEDAL, previousSeason, seasonOf, seasonWinners } from "@kouppi/database";
import { optionalAuth, type AuthenticatedRequest } from "./auth/middleware.js";
import { FEATURES, isOn } from "./config/features.js";
import { pushKey } from "./notifications/push.js";

export const laterRouter = Router();

laterRouter.get("/features", (_req, res) => {
  const key = pushKey();
  res.json({
    success: true,
    ...Object.fromEntries(FEATURES.map((f) => [f, isOn(f)])),
    notifications: key !== null,
    ...(key ? { pushKey: key } : {}),
  });
});

laterRouter.get("/seasons", optionalAuth, (req: AuthenticatedRequest, res) => {
  if (!isOn("seasons")) {
    res.status(404).json({ success: false, error: "Not found", code: "not_found" });
    return;
  }
  const season = seasonOf(Date.now());
  const last = previousSeason(season);
  res.json({
    success: true,
    season,
    players: getSeasonRanking(season),
    matchesForMedal: MATCHES_FOR_MEDAL,
    last: { season: last, winners: seasonWinners(last) },
    medals: req.user ? getSeasonMedals(req.user.userId) : [],
  });
});
