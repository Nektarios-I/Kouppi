# Phase 1: server safety and game bugs

## Rules decided in this phase

- **Deck runs out:** the used cards are shuffled back in and the same round continues with the pot. Face-up cards stay out.
- **Career stakes:** both players sit down with the table's buy-in. Accounts change once, when the match ends, by the chips won or lost. If the server stops mid-match, both accounts are unchanged.
- **Career ends** when fewer than two players remain. The last player seated takes the pot. If both players are out of chips, nobody can win the pot, so it is split equally: a draw, with no trophies and a draw score for rating.
- **Career has no host controls:** no kick, ban, restart, close or host transfer.

## Findings and fixes

| # | Finding | Where it is fixed | Tests |
|---|---|---|---|
| 1 | Malformed messages stop the server | `security/socketGuard.ts`, `security/socketPayloads.ts`, `server.ts` | `crash.process`, `tableSafety` |
| 2 | Table freezes when the deck runs out | `game-core/reducer.ts` | `reshuffle`, `tableSafety` |
| 3 | Hidden cards sent to browsers | `game-core/publicState.ts`, `buildStatePayload`, `security/secureRandom.ts` | `publicState`, `tableSafety` |
| 4 | Rejected moves cancel timers | `intent` handler | `tableSafety` |
| 5 | Host can restart a running game | `startRoom` | `tableSafety` |
| 6 | Disconnects missed in unlisted rooms | `disconnect` handler | `tableSafety`, `careerChips` |
| 7 | Career chips | `career/careerResults.ts`, `handleCareerGameEnd` | `careerResults`, `careerChips` |
| 8 | Career seats can be taken over | `subscribeCareerRoom` | `careerChips` |
| 9 | Guests can use an account's ID | `resolveJoinIdentity` | `accountSafety` |
| 10 | No login limits | `security/attemptLimit.ts`, `auth/routes.ts` | `accountSafety` |
| 11 | Stay/Leave prompt lost on reconnect | `replayTableStatus` | `tableSafety` |

## Login limits

| Action | Limit |
|---|---|
| Failed logins, one username from one address | 10 per 15 minutes |
| Failed logins, one address | 60 per 15 minutes |
| Failed logins, one username from any address | 100 per hour |
| New accounts, one address | 10 per hour |
| Token refresh, one address | 60 per 15 minutes |

Counters are in memory and reset when the server restarts. On Render the visitor's address comes from a proxy header (`clientAddress`). Which headers Render sets was not confirmed on the live service.

## Other places that trusted the client

Fixed:

- A new room could take another room's code, or a Career-style ID.
- Room stakes, IDs and passwords had no upper size.
- Stay/Leave accepted any value.
- A round could be started with one player.
- Anyone could send other players fake friend notifications; invites had no limit.
- A negative `limit` returned the whole leaderboard or match table.
- A banned account could return as a spectator under another ID.
- Removing an away player skipped the next player's turn.
- One account could sit in two Career matches at once.

Checked, no change needed: reward claims use the signed-in account, and each claim can be paid only once.

Open, for a decision:

- Public profiles and the leaderboard show each player's chip balance.
- Any player can use any display name, including another player's username.
- The turn-time option when creating a room has no effect: the server drops it.
- The loser of a two-player Career match gains about 10 to 20 trophies, because second place is always rewarded.
- Missions can be completed in casual rooms with friends, so they can be farmed for chips.
