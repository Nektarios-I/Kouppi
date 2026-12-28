/**
 * Authentication HTTP Routes
 * 
 * Provides REST API endpoints for:
 * - POST /api/auth/register - Create new account
 * - POST /api/auth/login - Login and get token
 * - POST /api/auth/logout - Invalidate token
 * - GET /api/auth/me - Get current user
 * - GET, POST /api/auth/recovery-codes - Count or renew the one-time codes for a lost password
 * - POST /api/auth/reset - Set a new password with a recovery code
 * - POST /api/auth/delete - Delete the account
 */

import { Router, type Request, type Response } from "express";
import type { Server } from "socket.io";
import { z } from "zod";
import { 
  countRecoveryCodes,
  createRecoveryCodes,
  deleteUser,
  resetPasswordWithCode,

  createUser, 
  validateCredentials, 
  getProfileById,
  createSession,
  deleteSession,
  validateSession,
} from "@kouppi/database";
import { generateToken } from "./jwt.js";
import { requireAuth, AuthenticatedRequest } from "./middleware.js";
import { getCareerRoomByUserId } from "../career/careerRoomManager.js";
import { leaveQueue } from "../career/queue.js";
import { isOwner } from "../security/owner.js";
import { isAllowedName } from "../security/sanitize.js";
import { disconnectAccount } from "../security/userSockets.js";
import { clientAddress, refundAttempt, sendTooManyAttempts, takeAttempt, type Limit } from "../security/attemptLimit.js";

const MINUTE = 60_000;

const router = Router();

// Request validation schemas
const RegisterSchema = z.object({
  username: z.string().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/),
  password: z.string().min(6).max(100),
  avatar: z.object({
    id: z.string().optional(),
    emoji: z.string().optional(),
    color: z.string().optional(),
    border: z.string().optional(),
  }).optional(),
});

const LoginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(100),
});

/**
 * Limits for guessing a password or a recovery code. Counted before the slow password check
 * so that parallel guesses are counted too. The limit across all addresses is high, so that
 * others cannot easily lock a player out.
 */
function passwordLimits(req: Request, name: string): Limit[] {
  const address = clientAddress(req);
  const username = name.toLowerCase();
  return [
    { key: `login:${address}:${username}`, max: 10, windowMs: 15 * MINUTE },
    { key: `login-address:${address}`, max: 60, windowMs: 15 * MINUTE },
    { key: `login-user:${username}`, max: 100, windowMs: 60 * MINUTE },
  ];
}

const BLOCKED = { success: false, error: "This account has been blocked by the owner of the game.", code: "account_blocked" };

/** Ask for the password again before something important. Answers the request when it is wrong. */
async function confirmPassword(req: AuthenticatedRequest, res: Response): Promise<boolean> {
  const { username } = req.user!;
  const limits = passwordLimits(req, username);
  const wait = takeAttempt(limits);
  if (wait !== null) {
    sendTooManyAttempts(res, wait);
    return false;
  }
  const password = req.body?.password;
  if (typeof password !== "string" || password.length > 100 || !(await validateCredentials(username, password))) {
    res.status(403).json({ success: false, error: "That password is not correct", code: "wrong_password" });
    return false;
  }
  refundAttempt(limits);
  return true;
}

/** Log an unexpected error, without what the player sent, and answer. */
function serverError(res: Response, event: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown";
  console.error(JSON.stringify({ ts: new Date().toISOString(), event, code: "server_error", errorMessage: message }));
  res.status(500).json({ success: false, error: "Something went wrong. Please try again.", code: "server_error" });
}

/**
 * POST /api/auth/register
 * Create a new user account
 */
router.post("/register", async (req, res) => {
  try {
    const data = RegisterSchema.parse(req.body);

    if (req.body.ageConfirmed !== true) {
      res.status(400).json({ success: false, error: "You must be 13 or older to create an account", code: "age_required" });
      return;
    }
    if (!isAllowedName(data.username)) {
      res.status(400).json({ success: false, error: "Please choose another username", code: "inappropriate_name" });
      return;
    }

    const wait = takeAttempt([{ key: `register:${clientAddress(req)}`, max: 10, windowMs: 60 * MINUTE }]);
    if (wait !== null) {
      sendTooManyAttempts(res, wait);
      return;
    }

    const profile = await createUser(data.username, data.password, data.avatar);
    const session = createSession(profile.id);
    const token = generateToken(profile.id, profile.username, session.token);
    
    res.status(201).json({
      success: true,
      token,
      user: profile,
      recoveryCodes: createRecoveryCodes(profile.id),
    });
  } catch (error: any) {
    // Handle validation errors
    if (error.name === "ZodError") {
      res.status(400).json({
        success: false,
        error: "Invalid input",
        details: error.issues,
        code: "validation_error",
      });
      return;
    }
    
    // Handle known errors
    if (error.message === "Username already taken") {
      res.status(409).json({
        success: false,
        error: error.message,
        code: "username_taken",
      });
      return;
    }
    
    if (error.message.includes("must be")) {
      res.status(400).json({
        success: false,
        error: error.message,
        code: "validation_error",
      });
      return;
    }
    
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: "auth_register_failed",
        code: "server_error",
        errorName: error?.name ?? "Error",
        errorMessage: typeof error?.message === "string" ? error.message : "unknown",
      })
    );
    res.status(500).json({
      success: false,
      error: "Failed to create account",
      code: "server_error",
    });
  }
});

/**
 * POST /api/auth/login
 * Login with username and password
 */
router.post("/login", async (req, res) => {
  try {
    const data = LoginSchema.parse(req.body);

    const limits = passwordLimits(req, data.username);
    const wait = takeAttempt(limits);
    if (wait !== null) {
      sendTooManyAttempts(res, wait);
      return;
    }

    const user = await validateCredentials(data.username, data.password);
    if (user) refundAttempt(limits);
    
    if (!user) {
      res.status(401).json({
        success: false,
        error: "Invalid username or password",
        code: "invalid_credentials",
      });
      return;
    }
    
    if (user.blockedAt) {
      res.status(403).json(BLOCKED);
      return;
    }

    const token = generateToken(user.id, user.username, createSession(user.id).token);
    const profile = getProfileById(user.id);
    
    res.json({
      success: true,
      token,
      user: profile,
    });
  } catch (error: any) {
    if (error.name === "ZodError") {
      res.status(400).json({
        success: false,
        error: "Invalid input",
        code: "validation_error",
      });
      return;
    }
    
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: "auth_login_failed",
        code: "server_error",
        errorName: error?.name ?? "Error",
        errorMessage: typeof error?.message === "string" ? error.message : "unknown",
      })
    );
    res.status(500).json({
      success: false,
      error: "Login failed",
      code: "server_error",
    });
  }
});

/**
 * POST /api/auth/logout
 * Invalidate the current session
 */
router.post("/logout", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    if (req.user?.sid) {
      deleteSession(req.user.sid);
    }

    res.json({
      success: true,
      message: "Logged out successfully",
    });
  } catch (error) {
    console.error("[Auth] Logout error:", error);
    res.status(500).json({
      success: false,
      error: "Logout failed",
      code: "server_error",
    });
  }
});

/**
 * GET /api/auth/me
 * Get current authenticated user
 */
router.get("/me", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: "Not authenticated",
        code: "not_authenticated",
      });
      return;
    }
    
    const profile = getProfileById(req.user.userId);
    
    if (!profile) {
      res.status(404).json({
        success: false,
        error: "User not found",
        code: "user_not_found",
      });
      return;
    }
    
    res.json({
      success: true,
      user: profile,
      isOwner: isOwner(profile.id),
    });
  } catch (error) {
    console.error("[Auth] Get user error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to get user",
      code: "server_error",
    });
  }
});

/**
 * POST /api/auth/refresh
 * Refresh the JWT token (extends expiration)
 */
router.post("/refresh", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const wait = takeAttempt([{ key: `refresh:${clientAddress(req)}`, max: 60, windowMs: 15 * MINUTE }]);
    if (wait !== null) {
      sendTooManyAttempts(res, wait);
      return;
    }
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: "Not authenticated",
        code: "not_authenticated",
      });
      return;
    }
    
    const profile = getProfileById(req.user.userId);
    
    if (!profile) {
      res.status(404).json({
        success: false,
        error: "User not found",
        code: "user_not_found",
      });
      return;
    }
    
    // Rotate session: revoke old, issue new bound JWT
    if (req.user.sid) {
      deleteSession(req.user.sid);
    }
    const session = createSession(req.user.userId);
    const token = generateToken(req.user.userId, req.user.username, session.token);
    
    res.json({
      success: true,
      token,
      user: profile,
    });
  } catch (error) {
    console.error("[Auth] Refresh error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to refresh token",
      code: "server_error",
    });
  }
});

router.get("/recovery-codes", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ success: true, codesLeft: countRecoveryCodes(req.user!.userId) });
});

router.post("/recovery-codes", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (!(await confirmPassword(req, res))) return;
    res.json({ success: true, codes: createRecoveryCodes(req.user!.userId) });
  } catch (error) {
    serverError(res, "recovery_codes_failed", error);
  }
});

const ResetSchema = z.object({
  username: z.string().min(1).max(64),
  code: z.string().min(1).max(64),
  password: z.string().min(6).max(100),
});

router.post("/reset", async (req, res) => {
  try {
    const parsed = ResetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: "The new password needs 6 to 100 characters", code: "validation_error" });
      return;
    }
    const { username, code, password } = parsed.data;
    const limits = passwordLimits(req, username);
    const wait = takeAttempt(limits);
    if (wait !== null) {
      sendTooManyAttempts(res, wait);
      return;
    }
    const user = await resetPasswordWithCode(username.trim(), code, password);
    if (!user) {
      res.status(401).json({ success: false, error: "That username and code do not match", code: "wrong_code" });
      return;
    }
    refundAttempt(limits);
    if (user.blockedAt) {
      res.status(403).json(BLOCKED);
      return;
    }
    res.json({
      success: true,
      token: generateToken(user.id, user.username, createSession(user.id).token),
      user: getProfileById(user.id),
      codesLeft: countRecoveryCodes(user.id),
    });
  } catch (error) {
    serverError(res, "reset_failed", error);
  }
});

router.post("/delete", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { userId } = req.user!;
    if (!(await confirmPassword(req, res))) return;
    if (isOwner(userId)) {
      res.status(400).json({
        success: false,
        error: "This account runs the game. Remove it from the server settings first.",
        code: "owner_account",
      });
      return;
    }
    const table = getCareerRoomByUserId(userId);
    if (table && table.status !== "finished") {
      res.status(409).json({ success: false, error: "Please finish or leave your Career match first", code: "in_match" });
      return;
    }
    leaveQueue(userId);
    deleteUser(userId);
    disconnectAccount(req.app.get("io") as Server | undefined, userId);
    res.json({ success: true });
  } catch (error) {
    serverError(res, "delete_failed", error);
  }
});

export default router;
