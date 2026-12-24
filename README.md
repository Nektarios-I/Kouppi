<div align="center">

# KOUPPI

**A Cypriot card game, playable in the browser with friends or against bots.**

<a href="https://github.com/Nektarios-I/Kouppi/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Nektarios-I/Kouppi/actions/workflows/ci.yml/badge.svg?branch=main"></a>
<img alt="TypeScript: monorepo" src="https://img.shields.io/badge/TypeScript-monorepo-3178C6?style=flat-square&logo=typescript&logoColor=white">
<img alt="Socket.IO: real time" src="https://img.shields.io/badge/Socket.IO-real%20time-010101?style=flat-square&logo=socketdotio&logoColor=white">
<img alt="license: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-1a7f37?style=flat-square">

**[Play now](https://kouppi-web.vercel.app)** · [Rules](#the-game) · [How it works](#how-it-works) · [Run it locally](#run-it-locally)

</div>

[![A round against three bots](photo/gameplay.gif)](https://kouppi-web.vercel.app)

## The game

You get two cards. Will the third fall strictly between them? Bet if you think so, or pass.

- **Kouppi:** bet the whole pot. Win it all, or pay it all.
- **Shistri:** a small, cheap bet on the whole pot when only one rank can win.
- The round ends when the pot is empty.

Play alone against bots, open a room for friends, or climb in career mode. Rooms have chat, emotes, turn timers and spectators. Chips have no money value.

| Home | Multiplayer lobby |
|---|---|
| ![Home screen](photo/home.webp) | ![Lobby with room creation and join by code](photo/lobby.webp) |

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="photo/architecture-dark.svg">
  <img alt="Browsers exchange intents and state with an authoritative game server that uses shared rules, SQLite and optional Redis." src="photo/architecture-light.svg" width="100%">
</picture>

- **The server decides.** Browsers send only what a player wants to do. The server checks it, applies the rules and sends back the new state.
- **One rulebook.** The rules are a pure reducer in `game-core`, shared by the server and single-player mode, with invariant tests.
- **Fast and permanent.** The server plays from an in-memory database and copies each change to Turso in the background, so hosting it needs no disk.
- **Typed messages.** Client and server share the same validated message types from `protocol`.

| Folder | Contents |
|---|---|
| [`apps/web`](apps/web) | Next.js 14 client |
| [`apps/server`](apps/server) | Express and Socket.IO game server |
| [`packages/game-core`](packages/game-core) | Rules, deck and bots |
| [`packages/protocol`](packages/protocol) | Message types |
| [`packages/database`](packages/database) | SQLite storage, with a permanent copy in Turso |

## Run it locally

Needs **Node.js 20 to 22** and pnpm 10.

```bash
git clone https://github.com/Nektarios-I/Kouppi.git
cd Kouppi
pnpm install --frozen-lockfile
pnpm build
pnpm dev          # web on :3000, server on :4000
pnpm test
```

Settings are listed in [`.env.example`](.env.example). To host the server, see the [hosting guide](docs/HOSTING.md). The public server runs on a free plan, so if it is asleep the first connection can take a minute.

## License

[Apache 2.0](LICENSE). Built by [Nektarios Ioannou](https://github.com/Nektarios-I) with AI coding agents.
