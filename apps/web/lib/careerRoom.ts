/** True when this multiplayer room id is a Career ranked game (not casual). */
export function isCareerGameRoomId(roomId: string | null | undefined): boolean {
  return !!roomId && roomId.startsWith("career-game-");
}

/** A Career table that belongs to a tournament. */
export function isTournamentRoomId(roomId: string | null | undefined): boolean {
  return !!roomId && roomId.startsWith("career-game-t-");
}

/** Where to send the player after leaving a room / failed career subscribe. */
export function postRoomExitPath(roomId: string | null | undefined): "/career" | "/tournament" | "/lobby" {
  if (isTournamentRoomId(roomId)) return "/tournament";
  return isCareerGameRoomId(roomId) ? "/career" : "/lobby";
}
