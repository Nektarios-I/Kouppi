# Free hosting with permanent data

| Part | Service | Free limits (checked 24 December 2026) |
|---|---|---|
| Web app | Vercel | unchanged |
| Game server | Render Free | 750 hours a month (one server all month uses at most 744), sleeps after 15 minutes without traffic, about a minute to wake, no disk |
| Player data | Turso Free | 5 GB, 500 million rows read and 10 million written a month, one day of point-in-time restore |
| Keeping it awake | UptimeRobot Free | one check every 5 minutes |
| Backups | GitHub Actions | free for public repositories; files kept 90 days |

Sources: [Render](https://render.com/docs/free), [Turso](https://turso.tech/pricing), [UptimeRobot](https://uptimerobot.com/pricing/).

## How data is kept

The server plays from a fast in-memory SQLite database. It loads everything from Turso when it starts and copies each committed change back in the background, normally within a fraction of a second.

`libsql` can also write to Turso directly, and that was tested first, against a real libsql server with a simulated 26 ms round trip:

| | Direct | Embedded replica | In-memory copy (used) |
|---|---|---|---|
| Transaction with 15 writes | 1.2 s, all tables frozen | 1.8 s, all tables frozen | about 4 ms, sent in the background |
| Nested transactions | fail | fail | work |
| Balance read right after saving | correct | old value | correct |

What to expect:

- **Restart, redeploy, sleep:** nothing is lost. The server saves and signs off when Render stops it.
- **Sudden crash:** changes from the last fraction of a second can be lost. During a Turso outage, up to about 10 seconds: after that, logins and Career pause until Turso answers. Casual games continue.
- **Deploy:** Render runs the old and new server together for about a minute. Only one may write (table `kouppi_server`). The new one asks, the old one sends its last changes and stops Career matches without changing chips.
- **Limits:** keep the database small enough for the server's 512 MB of memory. Tens of thousands of matches fit easily.

## Settings on the game server

| Name | Value |
|---|---|
| `TURSO_DATABASE_URL` | `libsql://…` from the Turso dashboard. Without it, the server uses a local file. |
| `TURSO_AUTH_TOKEN` | the database token (read and write) |
| `JWT_SECRET` | long random text; changing it signs everyone out |
| `CORS_ORIGIN` | the web address, `https://kouppi-web.vercel.app` |
| `OWNER_USERNAME` | the username that may open `/owner` on the website |
| `FEATURES` | optional: switches on later features, see `LATER_FEATURES.md`. Without it all are off |

`GET /health/ready` shows `"storage":"cloud"` and `"database":true` when permanent data is active.

## Node version

The server, the website and the GitHub checks all run **Node 24** (LTS). Render reads it from `.nvmrc`; do not add a `NODE_VERSION` setting, it would override that. Vercel reads `engines` in `apps/web/package.json`.

## First setup

1. **Turso:** sign up at turso.tech, create a database named `kouppi` in **AWS EU Central (Frankfurt)**, then create a token with read and write access.
2. **Render:** open the game server, then **Environment**, and add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Save; Render restarts the server.
3. **UptimeRobot:** add an HTTP monitor for `https://<server address>/health`, every 5 minutes.
4. **GitHub:** in **Settings → Secrets and variables → Actions**, add `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` and `BACKUP_PASSPHRASE` (at least 16 characters). Keep the passphrase somewhere safe: without it the backups cannot be opened.

Accounts made before this setup are not moved: they were in temporary storage.

## Moving the server to another region

The live server and database are both in Frankfurt since December 2026. To move again:

Render cannot change the region of an existing service, so a move means a new service with a new address:

1. In Render, create a new **Web Service** from the same repository, the new region, plan **Free**, with the commands from `render.free.yaml` and the same settings.
2. When `https://<new address>/health/ready` shows `"database":true`, change `NEXT_PUBLIC_SERVER_URL` in Vercel to the new address and redeploy the web app.
3. Point UptimeRobot to the new address.
4. **Suspend the old service.** Two running servers use up the 750 free hours and would compete for the data.

## Which changes restart the server

Every restart ends the games being played, so Render should only build when the server's own code changes. In Render: **kouppi-server → Settings → Build & Deploy → Build Filters → Included Paths**, one line each:

```
apps/server/src/**
apps/server/package.json
packages/*/src/**
packages/*/package.json
package.json
pnpm-lock.yaml
pnpm-workspace.yaml
.nvmrc
```

`render.free.yaml` holds the same list for a new server.

## Trying a change before release

- **On your computer:** `pnpm dev` starts the website on http://localhost:3000 and a game server on port 4000 with a local database file. For a phone in the same Wi-Fi, use the browser's device view instead: the local server only accepts this computer.
- **Vercel preview:** every pull request gets its own web address in the pull request page. Single player works there. Online play does not, because the live server only accepts the live website. That is on purpose: a preview must not touch real accounts.
- **Automatic checks:** each pull request runs all unit tests, and browser tests on a computer, an Android phone and an iPhone size, with a real game server.

There is no second server on Render: two would use up the free hours.

## Hearing about errors

- Errors in the website and the server are saved without names. Read them at `/owner`, together with reports from players.
- `.github/workflows/reports.yml` looks once a day. While something is unread it fails on purpose, and GitHub sends an email. Press **Finished** on `/owner` to stop it.
- UptimeRobot sends an email when the server does not answer.

## How many tables

Measured on 28 December 2026 with `apps/server/load-test`, on a copy limited to 0.1 CPU and 512 MB, four players a table:

| Tables | Players | Usual wait for a move | Slowest 5% |
|---|---|---|---|
| 5 to 30 | 20 to 120 | about 5 ms | under 0.1 s |
| 60 | 240 | about 5 ms | 0.3 s |
| 120 | 480 | 0.8 s | 2.5 s |

This is an estimate: Render's computers differ, and the internet adds its own delay. Expect about 30 tables without a noticeable wait. Memory stayed under 70 MB. The slow part is passwords: creating an account took 2.5 s, and 7 s with 60 tables open.

## Backups

`.github/workflows/backup.yml` makes an encrypted copy every night and proves it by restoring it into a temporary database. The files are under **Actions → Backup → (a run) → Artifacts**. GitHub can switch off scheduled runs after 60 days without activity in the repository; press **Enable workflow** there if so.

To restore:

1. In Turso, create a new, empty database and a token.
2. Download and unzip the backup, then set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (of the new database) and `BACKUP_PASSPHRASE`, and run `node packages/database/dist/backupCli.js restore kouppi-backup.enc` after `pnpm install` and `pnpm build`.
3. Put the new address and token in Render.

The restore refuses a database that already contains data.
