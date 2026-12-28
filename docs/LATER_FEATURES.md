# Later features: designs and rule choices

Four features are built but **switched off**. Nothing changes for players until the owner approves
them and turns them on. Rooms, games and tournaments stay in the server's memory, as before.

## The switch

On the game server, the setting `FEATURES` lists what is on, separated by commas:

| Word | Feature |
|---|---|
| `tables` | Ranked tables for 3 to 6 players |
| `seasons` | Monthly season ranking |
| `tournaments` | Knockout tournaments |
| `notifications` | Notifications on the phone (also needs three keys, see below) |

Without the setting all four are off. The website asks the server (`GET /api/features`) and shows only
what is on, so one setting is enough. Turning one off again hides it; what was saved stays saved.

To turn on for example the first two: Render → `kouppi-server` → **Environment** → **Add Environment
Variable** → key `FEATURES`, value `tables,seasons` → **Save, rebuild, and deploy**.

## 1. Ranked tables for 3 to 6 players

- Opened under Career → Advanced: the player who opens a table chooses 2, 3, 4, 5 or 6 seats.
  "Play" keeps finding one opponent and never puts anyone at a bigger table.
- Everyone brings the same buy-in as at a two-player table. The game rules are the same.
- The match starts when **at least 3 players are seated and everyone seated is Ready**. It does not wait
  for empty seats, because with few players a table of 6 might never fill.
- It ends when one player is left at the table. Leaving early keeps the chips you had at that moment.
- **Chips:** the results of all players always add up to zero. Nothing is created or lost.
- **Trophies and rating:** you are compared with each other player as in a two-player match (more chips =
  win, equal chips = draw), and the changes are averaged. So one match counts as one match, whatever
  the number of players. The limits against very unequal players and repeated pairs apply to each pair.
- A player who is out can watch, or play casual games. They cannot sit at another **Career** table until
  the match ends, because the result is paid only then.
- Known weak point: two friends at one table can help each other. Lower rewards for repeated pairs
  reduce the gain, but do not prevent it.

## 2. Seasons

- One season is one calendar month, Cyprus time. It starts and ends by itself.
- Everyone starts each season with 0 season points. A ranked match adds or removes as many points as it
  does trophies, and points never go below 0.
- **Permanent trophies, rating, arena and chips are never reset.**
- The first three of a finished season with at least 5 matches get a gold, silver or bronze medal, kept
  for good. No chips are given, so seasons do not change the value of chips.
- Equal points: more wins first, then fewer matches.
- The existing reward track ("Season 1" under Rewards) is separate and unchanged.

## 3. Tournaments

- Knockout for 4 or 8 players. Any signed-in player can open one; it starts when it is full.
- Entry is 100, 200 or 500 chips. As at Career tables, the entry may be at most a quarter of your chips;
  the 100 entry is open to everyone who has 100.
- Pairs are drawn at random. Each match is a two-player table where both start with equal chips; you win
  when the other player has no chips left or leaves.
- Time limit: after 15 minutes, the player with more chips at the end of the round wins. If they are
  equal, one more round is played.
- Both players must be on the tournament page to start a match. Someone who is not there after 2 minutes
  loses that match.
- **Prizes:** all entries go to the players: 75% to the winner, 25% to the other finalist.
- **Entries are paid only at the end, together with the prizes.** If the server restarts, the tournament
  is cancelled and nobody loses anything.
- Tournaments do not change trophies, rating, seasons or missions. Wins are counted on the tournament page.
- If both players lose all their chips to the pot, nobody can play on: chance (the draw order) decides.
- One at a time: while in a tournament you cannot sit at a Career table. This lasts until the tournament
  ends, also for players who are already out, because entries are paid at the end.

## 4. Notifications

- Free Web Push: no paid service. It works on Android and computers, and on iPhone (iOS 16.4 or newer)
  only after "Add to Home Screen".
- Off until the player turns it on, per device, on the Account page. Signing out turns it off on that device.
- Only three kinds: a friend invites you to a table, someone sends you a friend request, your
  tournament match is waiting. No advertising and no reminders to play.
- Sent only when KOUPPI is not open. At most one invitation from the same friend every 5 minutes and 20
  notifications a day in total.
- At most 5 devices per account. A device that no longer accepts notifications is forgotten.
- The message passes through the phone maker's service (Google, Apple, Mozilla or Microsoft), encrypted.
  The server only sends to those four.
- What is stored: the address of the device's mailbox, its two keys and the language. It is deleted
  with the account.
- Needs three settings on the server: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a
  contact address starting with `mailto:`, which the phone makers can see). Make the two keys with
  `pnpm --filter @kouppi/server push-keys`. Keep the private one secret and never put it in the repository.
