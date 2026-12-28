# Sprint progress

Started 27 December 2026. This file says where the work stands, so it can be picked up again after an interruption.
It is public: no secrets, and no details of security problems that are not fixed yet.

## How the work is organised

- One branch and one pull request per stage, each branch built on the one before.
- Nothing is pushed to `main`: every change there goes live. The owner merges after Stage 1 and at the end.
- Unit tests: `pnpm test`. Browser tests: build the site, then in `apps/web` run
  `PLAYWRIGHT_PROD=1 pnpm exec playwright test`. The tests with accounts and friends need `node e2e/game-server.mjs` running.

## Stages

| Stage | Branch | State |
| --- | --- | --- |
| 1 Urgent | `fix/stage-1-urgent` | Merged and live, 28 December |
| 2 Phone experience | `feat/stage-2-phone` | Merged and live, 28 December |
| 3 Game and ranking | `fix/stage-3-ranking` | Merged and live, 28 December |
| 4 Accounts, safety, privacy | `feat/stage-4-accounts` | Merged and live, 28 December |
| 5 Upgrade, cleanup, reliability | `chore/stage-5-reliability` | Merged and live, 28 December |
| 6 Experience | `feat/stage-6-experience` | Merged and live, 28 December |
| 7 Later features (switched off) | `feat/stage-7-later` | Merged and live, 28 December, switched off |

## Stage 1

- Every window fits the screen, scrolls inside, and keeps its main button visible.
- The action area grows instead of hiding Pass and Bet when a pair is dealt.
- Socket.IO, engine.io, ws, Express parts, Zod 4, bcrypt 6 and others updated. Next.js follows in Stage 5.
- Browser tests at eight sizes, 320x568 to 1280x720.

## Stage 2

- New table layout for phones, upright and sideways, with 2 to 8 players. On computers the pot no longer sits under the cards.
- The four actions share one row of large buttons. KOUPPI and SHISTRI ask before they play. New buttons ignore taps for a moment.
- Chat no longer covers the buttons, in the waiting room or at the table.
- Coming back to the page checks the connection and reconnects at once. A seat is kept for two minutes. A password is not asked again.
- Fixed: the site could open two connections and join a room twice.
- Share button at the top of the waiting room. Invite links join directly when the name is known.
- New app icon and home screen hint. Start window with two choices; the rest is under Advanced.
- Published images went from 20 MB to 0.5 MB. The original avatar sheets are in `assets-source/`.
- Tests run in Chrome, WebKit (iPhone) and as an Android phone. Checklist for real phones: `docs/PHONE_CHECKLIST.md`.

## Stage 3

- The loser of a Career match loses trophies, the winner gains them. Ratings move faster for the first 30 matches.
- A league gap over 400 rating points gives no ranking. The third match of a pair on one day counts half, then a quarter, then nothing.
- One Play button searches every stake the player can afford (at most about a quarter of their chips) and uses the lower one.
  After 20 seconds: open a table and wait, or play bots without ranking. The exact table is under Advanced.
- The turn time chosen for a room works. Casual rooms count for at most three mission games a day, of ten hands or more.
- Signed-in pages load without page errors. After a server restart, players leave the lost table instead of being stuck.
- Browser tests: a full Career match with a lost connection, and a server restart during a match.

## Stage 4

- Eight one-time recovery codes at sign-up, and on the new Account page. They set a new password.
- Account deletion. Usernames are protected, also against look-alikes. Chip balances are private.
- A filter for offensive names and chat in English, Greek and Greek in Latin letters.
- "Report a problem" and "Report a player". The owner reads reports and blocks accounts at `/owner`.
- Safety headers on the site and the server. `next.config.cjs` was never read by Next.js; it is now `next.config.mjs`.
- Privacy page, marked as a draft. Accounts need an age of 13 or more.
- Sounds are made in the browser. Seven of the twelve linked sound files no longer existed.
- The leaderboard page was always empty; it works now.
- New tables `recovery_codes` and `reports`, new columns `users.username_key` and `users.blocked_at`. Nothing is removed or renamed.

## Stage 5

- Next.js 15.5.31 and React 19.1.10. `pnpm audit` finds no known problems.
- `serverFactory.ts` went from 2,301 to 330 lines. The code moved word for word into `apps/server/src/sockets`.
- Errors in the website and the server are saved for the owner. A daily check makes GitHub send an email while something is unread.
- GitHub runs the browser tests on every pull request: computer, Android, iPhone and server restart. New: a casual game until the deck runs out.
- Load test in `apps/server/load-test`; results in `docs/HOSTING.md`. About 30 tables work well, 60 still do, 120 are too slow.
- Removed: `nixpacks.toml`, the 3D preview, the Node files in the repository. `scripts/use-node20.ps1` downloads Node when needed.

## Stage 7

- Designs with the rule choices: `docs/LATER_FEATURES.md`. Everything is off until the owner sets `FEATURES` on the server.
- Ranked tables for 3 to 6 players, monthly seasons with medals, knockout tournaments for 4 or 8, and notifications.
- Tests turn the switches on in a local server: `apps/web/e2e/restart.spec.ts`. All other browser tests run with them off.
- Fixed on the way: the last player at a table sees that the match is over, instead of waiting for themselves,
  and is no longer removed after 30 seconds. The last round is counted.

## Needs the owner

- Render: Build Filters, so that only server changes restart the server (`docs/HOSTING.md`).

- Render: the setting `OWNER_USERNAME`, with the owner's username.
- Contact address for the privacy page: the Vercel setting `NEXT_PUBLIC_CONTACT_EMAIL`. Until then the page offers the report form.
- Read the privacy page.
- Run `docs/PHONE_CHECKLIST.md` on real phones.

## Stage 6

- `/learn`: five hands at the real table that explain betting, passing, KOUPPI and SHISTRI. A test plays them with the real rules.
- Greek and English, with a switch on the home page and in the game settings. A Greek phone starts in Greek.
  The texts are in `apps/web/lib/greek.ts`, and `docs/GREEK_TEXTS.md` lists them for checking.
  A unit test fails when a new text has no Greek, and browser tests look for English left on Greek pages.
- Every window keeps the keyboard focus inside, closes with Escape and gives the focus back. Grey text is lighter.
  An automatic accessibility check runs on every main page (WCAG 2.1 A and AA).

## After the sprint

Branch `chore/node-lts-rooms-season`, one pull request, merged only with the owner's approval: Node 24 (with `better-sqlite3` 12), a 10-second Career countdown, rooms of at most 8, the settings tab "Leave", and reward Season 2 (1 January to 28 February 2027, it starts by itself).
