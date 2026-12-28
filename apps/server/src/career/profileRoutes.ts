/**
 * Profile HTTP Routes
 * 
 * Provides REST API endpoints for:
 * - GET /api/profile - Get current user's profile
 * - GET /api/profile/:id - Get any user's profile by ID
 * - GET /api/profile/username/:username - Get user's profile by username
 * - PATCH /api/profile - Update current user's settings
 * - GET /api/leaderboard - Get top players
 * - GET /api/matches - Get current user's match history
 * - GET /api/matches/:userId - Get any user's match history
 */

import { Router } from "express";
import { z } from "zod";
import { 
  getProfileById,
  getPublicProfileById,
  getPublicProfileByUsername,
  updateAvatar,
  getLeaderboard,
  getUserRank,
  getPlayerMatches,
  getRecentMatches,
  ARENAS,
  type MatchWithPlayers,
} from "@kouppi/database";
import { requireAuth, optionalAuth, AuthenticatedRequest } from "../auth/middleware.js";

const router = Router();

// Update profile schema
const UpdateProfileSchema = z.object({
  avatar: z.object({
    id: z.string().optional(),
    emoji: z.string().optional(),
    color: z.string().optional(),
    border: z.string().optional(),
  }).optional(),
});

/**
 * GET /api/profile
 * Get current authenticated user's profile
 */
router.get("/", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: "Not authenticated" });
      return;
    }
    
    const profile = getProfileById(req.user.userId);
    if (!profile) {
      res.status(404).json({ success: false, error: "Profile not found" });
      return;
    }
    
    const rank = getUserRank(req.user.userId);
    
    res.json({
      success: true,
      profile,
      rank,
    });
  } catch (error) {
    console.error("[Profile] Error getting profile:", error);
    res.status(500).json({ success: false, error: "Failed to get profile" });
  }
});

/**
 * GET /api/profile/:id
 * Get any user's profile by ID
 */
router.get("/:id", optionalAuth, (req: AuthenticatedRequest, res) => {
  try {
    const profile = getPublicProfileById(req.params.id);
    if (!profile) {
      res.status(404).json({ success: false, error: "Profile not found" });
      return;
    }
    
    const rank = getUserRank(req.params.id);
    
    res.json({
      success: true,
      profile,
      rank,
      isOwnProfile: req.user?.userId === req.params.id,
    });
  } catch (error) {
    console.error("[Profile] Error getting profile:", error);
    res.status(500).json({ success: false, error: "Failed to get profile" });
  }
});

/**
 * GET /api/profile/username/:username
 * Get user's profile by username
 */
router.get("/username/:username", optionalAuth, (req: AuthenticatedRequest, res) => {
  try {
    const profile = getPublicProfileByUsername(req.params.username);
    if (!profile) {
      res.status(404).json({ success: false, error: "Profile not found" });
      return;
    }
    
    const rank = getUserRank(profile.id);
    
    res.json({
      success: true,
      profile,
      rank,
      isOwnProfile: req.user?.userId === profile.id,
    });
  } catch (error) {
    console.error("[Profile] Error getting profile:", error);
    res.status(500).json({ success: false, error: "Failed to get profile" });
  }
});

/**
 * PATCH /api/profile
 * Update current user's profile settings
 */
router.patch("/", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: "Not authenticated" });
      return;
    }
    
    const data = UpdateProfileSchema.parse(req.body);
    
    if (data.avatar) {
      updateAvatar(req.user.userId, data.avatar);
    }
    
    const profile = getProfileById(req.user.userId);
    
    res.json({
      success: true,
      profile,
    });
  } catch (error: any) {
    if (error.name === "ZodError") {
      res.status(400).json({ success: false, error: "Invalid input" });
      return;
    }
    console.error("[Profile] Error updating profile:", error);
    res.status(500).json({ success: false, error: "Failed to update profile" });
  }
});

/**
 * GET /api/leaderboard
 * Get top players sorted by trophies
 */
router.get("/", (req, res) => {
  // This won't be reached due to route ordering, use a dedicated router below
});

/** Chip balances are private: other players' matches are shown without them. */
function withoutChips({ player1FinalBankroll: _one, player2FinalBankroll: _two, ...match }: MatchWithPlayers) {
  return match;
}

export const leaderboardRouter = Router();

/** Read a paging value, kept within bounds: SQLite treats a negative LIMIT as "everything". */
function pageNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = parseInt(String(value), 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
}

leaderboardRouter.get("/", (req, res) => {
  try {
    const limit = pageNumber(req.query.limit, 50, 1, 100);
    const offset = pageNumber(req.query.offset, 0, 0, 1_000_000);
    
    const arena = pageNumber(req.query.arena, 0, 0, ARENAS.length) || null;
    const players = getLeaderboard(limit + 1, offset, arena);
    
    res.json({
      success: true,
      players: players.slice(0, limit),
      hasMore: players.length > limit,
      arenas: ARENAS,
    });
  } catch (error) {
    console.error("[Leaderboard] Error:", error);
    res.status(500).json({ success: false, error: "Failed to get leaderboard" });
  }
});

/**
 * Matches router
 */
export const matchesRouter = Router();

// GET /api/matches - Get current user's match history
matchesRouter.get("/", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: "Not authenticated" });
      return;
    }
    
    const limit = pageNumber(req.query.limit, 20, 1, 50);
    const offset = pageNumber(req.query.offset, 0, 0, 1_000_000);
    
    const matches = getPlayerMatches(req.user.userId, limit, offset);
    
    res.json({
      success: true,
      matches: matches.map(withoutChips),
    });
  } catch (error) {
    console.error("[Matches] Error:", error);
    res.status(500).json({ success: false, error: "Failed to get matches" });
  }
});

// GET /api/matches/recent - Get recent global matches
matchesRouter.get("/recent", (req, res) => {
  try {
    const limit = pageNumber(req.query.limit, 20, 1, 50);
    const matches = getRecentMatches(limit);
    
    res.json({
      success: true,
      matches: matches.map(withoutChips),
    });
  } catch (error) {
    console.error("[Matches] Error:", error);
    res.status(500).json({ success: false, error: "Failed to get matches" });
  }
});

// GET /api/matches/:userId - Get any user's match history
matchesRouter.get("/:userId", optionalAuth, (req: AuthenticatedRequest, res) => {
  try {
    const limit = pageNumber(req.query.limit, 20, 1, 50);
    const offset = pageNumber(req.query.offset, 0, 0, 1_000_000);
    
    const matches = getPlayerMatches(req.params.userId, limit, offset);
    
    res.json({
      success: true,
      matches: matches.map(withoutChips),
      isOwnMatches: req.user?.userId === req.params.userId,
    });
  } catch (error) {
    console.error("[Matches] Error:", error);
    res.status(500).json({ success: false, error: "Failed to get matches" });
  }
});

export default router;
