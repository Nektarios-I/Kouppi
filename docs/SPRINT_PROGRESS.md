# Sprint progress

Started 27 December 2026. This file says where the work stands, so it can be picked up again after an interruption.
It is public: no secrets, and no details of security problems that are not fixed yet.

## How the work is organised

- One branch and one pull request per stage, each branch built on the one before.
- Nothing is pushed to `main`: every change there goes live. The owner merges after Stage 1 and at the end.
- Unit tests: `pnpm test`. Browser tests: build the site, then in `apps/web` run
  `PLAYWRIGHT_PROD=1 pnpm exec playwright test`. `friends.spec.ts` also needs the game server on port 4000.

## Stages

| Stage | Branch | State |
| --- | --- | --- |
| 1 Urgent | `fix/stage-1-urgent` | Ready to merge |
| 2 Phone experience | `feat/stage-2-phone` | Done, pull request open |
| 3 Game and ranking | `fix/stage-3-ranking` | Next |
| 4 Accounts, safety, privacy | | |
| 5 Upgrade, cleanup, reliability | | |
| 6 Experience | | |
| 7 Later features (switched off) | | |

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

## Needs the owner

- Contact address for the privacy page (Stage 4).
- Run `docs/PHONE_CHECKLIST.md` on real phones.
