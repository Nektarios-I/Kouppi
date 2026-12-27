# Sprint progress

Started 27 December 2026. This file says where the work stands, so it can be picked up again after an interruption.
It is public: no secrets, and no details of security problems that are not fixed yet.

## How the work is organised

- One branch and one pull request per stage, each branch built on the one before.
- Nothing is pushed to `main`: every change there goes live. The owner merges after Stage 1 and at the end.
- Unit tests: `pnpm test`. Browser tests: build the site, then in `apps/web` run
  `PLAYWRIGHT_PROD=1 pnpm exec playwright test e2e/phone.spec.ts`.

## Stages

| Stage | Branch | State |
| --- | --- | --- |
| 1 Urgent | `fix/stage-1-urgent` | Ready to merge |
| 2 Phone experience | | Next |
| 3 Game and ranking | | |
| 4 Accounts, safety, privacy | | |
| 5 Upgrade, cleanup, reliability | | |
| 6 Experience | | |
| 7 Later features (switched off) | | |

## Stage 1

- Every window fits the screen, scrolls inside, and keeps its main button visible.
- The action area grows instead of hiding Pass and Bet when a pair is dealt.
- Socket.IO, engine.io, ws, Express parts, Zod 4, bcrypt 6 and others updated. Next.js follows in Stage 5.
- Browser tests at eight sizes, 320x568 to 1280x720.

## Needs the owner

- Contact address for the privacy page (Stage 4).
