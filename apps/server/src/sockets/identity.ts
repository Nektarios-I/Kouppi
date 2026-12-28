import type { AvatarConfig, PlayerCosmetics } from "../types.js";
import { getPublicPlayerCosmetics, getUserById, isNameTaken } from "@kouppi/database";
import { verifyActiveAuthToken } from "../auth/verifyActiveAuth.js";
import { logServerEvent } from "../security/log.js";

export function loadPublicCosmetics(userId: string, skipCareerDatabase: boolean): PlayerCosmetics | undefined {
  if (skipCareerDatabase) return undefined;
  try {
    return getPublicPlayerCosmetics(userId);
  } catch {
    return undefined;
  }
}

export function identityError(code: string): { code: string; message: string } {
  return {
    code,
    message:
      code === "auth_required"
        ? "That player ID belongs to an account. Please sign in again."
        : code === "name_taken"
          ? "That name belongs to another player. Please choose another one."
          : code === "account_blocked"
            ? "This account has been blocked by the owner of the game."
            : "Invalid player",
  };
}

export function isRegisteredId(id: string): boolean {
  try {
    return !!getUserById(id);
  } catch {
    // No database: accounts cannot be used at all, but casual play still works.
    return false;
  }
}

function isBlockedId(id: string): boolean {
  try {
    return !!getUserById(id)?.blockedAt;
  } catch {
    return false;
  }
}

function belongsToAnother(name: string, userId?: string): boolean {
  try {
    return isNameTaken(name, userId);
  } catch {
    return false;
  }
}

type JoinIdentity =
  | { identity: { id: string; name: string; avatar?: AvatarConfig; cosmetics?: PlayerCosmetics } }
  | { error: string };

/** Who sits down, and under which name. Nobody may use the name of someone else's account. */
export function resolveJoinIdentity(
  wanted: { id: string; name: string; avatar?: AvatarConfig },
  authToken: string | undefined,
  skipCareerDatabase: boolean,
  /** The seat the client already has here, proved with its own secret. */
  seat?: { name: string }
): JoinIdentity {
  if (!skipCareerDatabase && isBlockedId(wanted.id)) return { error: "account_blocked" };
  const result = findIdentity(wanted, authToken, skipCareerDatabase, !!seat);
  if ("error" in result || skipCareerDatabase) return result;
  const { identity } = result;
  if (!belongsToAnother(identity.name, identity.id)) return result;
  return seat ? { identity: { ...identity, name: seat.name } } : { error: "name_taken" };
}

function findIdentity(
  identity: { id: string; name: string; avatar?: AvatarConfig },
  authToken: string | undefined,
  skipCareerDatabase: boolean,
  /** The client proved with the seat's own secret that this ID is already theirs here. */
  ownsSeat: boolean
): JoinIdentity {
  // Chat uses this ID for messages from the server itself.
  if (identity.id === "system") return { error: "bad_request" };
  const guest =
    !skipCareerDatabase && !ownsSeat && isRegisteredId(identity.id)
      ? { error: "auth_required" }
      : { identity: { id: identity.id, name: identity.name, avatar: identity.avatar } };
  if (!authToken) {
    return guest;
  }
  const payload = verifyActiveAuthToken(authToken);
  if (!payload) {
    // Stale browser JWT after a database reset: the account is gone, so its old ID
    // may play as a guest. If the account still exists, a new login is needed.
    logServerEvent("auth_token_stale_guest_fallback", {
      playerId: identity.id,
      skipCareerDatabase,
    });
    return guest;
  }
  if (!skipCareerDatabase) {
    const user = getUserById(payload.userId);
    if (!user) {
      logServerEvent("auth_token_user_missing_guest_fallback", {
        playerId: identity.id,
        userId: payload.userId,
      });
      return guest;
    }
    return {
      identity: {
        id: user.id,
        name: identity.name || user.username,
        avatar: identity.avatar ?? { id: user.avatarId },
        cosmetics: loadPublicCosmetics(user.id, skipCareerDatabase),
      },
    };
  }
  return {
    identity: {
      id: payload.userId,
      name: identity.name || payload.username,
      avatar: identity.avatar,
      cosmetics: loadPublicCosmetics(payload.userId, skipCareerDatabase),
    },
  };
}
