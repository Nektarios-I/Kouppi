/**
 * @kouppi/database - Career Mode Database Package
 * 
 * Provides SQLite-based persistence for:
 * - User accounts and authentication
 * - Match history
 * - Rating and trophy calculations
 */

// Database client
export { getDatabase, closeDatabase, getRawDb, isDatabaseReady } from "./client.js";
export { connectCloud, startCloudDatabase, type CloudDatabase, type CloudDatabaseOptions, type LostReason } from "./cloud.js";

// Schema and arenas
export { ARENAS, getArenaForTrophies, getTrophyFloor, type Arena } from "./schema.js";

// Users
export {
  createUser,
  validateCredentials,
  getUserById,
  getUserByUsername,
  getProfileById,
  getProfileByUsername,
  updateBankroll,
  creditBankroll,
  updateRatingAndTrophies,
  updateMatchStats,
  updateAvatar,
  getLeaderboard,
  getUserRank,
  deleteUser,
  isNameTaken,
  setBlocked,
  listBlocked,
  getPublicProfileById,
  getPublicProfileByUsername,
  type User,
  type PublicProfile,
  type UserProfile,
} from "./users.js";

// Reward system
export {
  getRewardPublicState,
  claimDaily,
  claimMission,
  rerollMission,
  claimTrack,
  spinRewardWheel,
  onCareerMatchFinished,
  onMatchFinished,
  onGameplayRewardEvent,
  equipRewardCosmetic,
  previewDailyClaim,
  RewardActionError,
  REWARD_FEATURE_FLAGS,
  getActiveSeason,
  FIRST_WIN_REWARD_CHIPS,
  FIRST_WIN_BONUS_XP,
  DAILY_STREAK_REWARDS,
  getEquippedCosmetics,
  ensureEquippedRow,
  getPublicPlayerCosmetics,
  type RewardPublicState,
  type CareerMatchRewardEvent,
  type MatchRewardEvent,
  type GameplayRewardEvent,
  type MissionSlotView,
  type AchievementView,
  type TrackLevelView,
  type EquippedCosmetics,
  type CosmeticSlot,
  type PublicPlayerCosmetics,
} from "./rewards/public.js";

// Sessions
export {
  createSession,
  getSession,
  validateSession,
  deleteSession,
  deleteUserSessions,
  cleanupExpiredSessions,
  extendSession,
  type Session,
} from "./sessions.js";

// Matches
export {
  createMatch,
  countPairMatches,
  completeMatch,
  getMatchById,
  getPlayerMatches,
  getRecentMatches,
  deleteMatch,
  getHeadToHead,
  type MatchRecord,
  type MatchWithPlayers,
} from "./matches.js";

// Friends multiplayer session history
export {
  recordCasualFriendsSession,
  getCasualStatsForUser,
  type CasualSessionInput,
  type CasualUserStats,
  type CasualSessionSummary,
} from "./casualSessions.js";

// Friend graph
export {
  sendFriendRequest,
  acceptFriendRequest,
  declineFriendRequest,
  cancelFriendRequest,
  removeFriend,
  listFriends,
  listPendingRequests,
  searchUsersByUsername,
  getFriendRequestById,
  isFriend,
  getFriendProfile,
  type FriendRequest,
  type FriendRequestStatus,
  type FriendProfile,
  type FriendRequestWithProfiles,
} from "./friends.js";

// Rating calculations
export {
  calculateExpectedScore,
  getKFactor,
  calculateRatingChange,
  calculateTrophyChange,
  calculateMatchResults,
  getMatchmakingRange,
  isMatchmakingCompatible,
  calculateNewRating,
  MAX_RANKED_GAP,
  rankedShare,
  type MatchResult,
} from "./rating.js";
export {
  tableChanges, saveTableMatch,
  seasonOf, previousSeason, recordSeasonResult, getSeasonRanking, seasonWinners, getSeasonMedals, MATCHES_FOR_MEDAL,
  saveTournamentResult, countTournamentWins,
  savePushDevice, getPushDevices, removePushDevice,
  type SeasonRow, type PushDevice,
} from "./later.js";
export { nameKey } from "./names.js";
export { createRecoveryCodes, countRecoveryCodes, resetPasswordWithCode } from "./recovery.js";
export { saveReport, saveCrash, countOpenReports, listReports, setReportDone, removeOldReports, type NewReport, type Report } from "./reports.js";
export { backupCloud, checkBackup, restoreBackup } from "./backup.js";
