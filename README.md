<p align="center">
  <img src="dashboard/logo.png" alt="Last Music Bot logo" width="140" />
</p>

<h1 align="center">Last Music Bot</h1>

<p align="center">
  A self-hosted Discord music bot with a polished local dashboard, Discord-native control panels,
  persistent libraries, and Docker-first deployment.
</p>

<p align="center">
  Built for servers that want modern playback controls, strong persistence, and full ownership over the experience.
</p>

<p align="center">
  <img alt="Platform: Self-Hosted" src="https://img.shields.io/badge/PLATFORM-SELF--HOSTED-2f81f7?style=for-the-badge&labelColor=3a3f47" />
  <img alt="Runtime: Docker Compose" src="https://img.shields.io/badge/RUNTIME-DOCKER_COMPOSE-2496ED?style=for-the-badge&labelColor=3a3f47&logo=docker&logoColor=white" />
  <img alt="Language: TypeScript" src="https://img.shields.io/badge/LANGUAGE-TYPESCRIPT-3178C6?style=for-the-badge&labelColor=3a3f47&logo=typescript&logoColor=white" />
  <img alt="Playback: Lavalink v4" src="https://img.shields.io/badge/PLAYBACK-LAVALINK_V4-ff6b35?style=for-the-badge&labelColor=3a3f47" />
  <img alt="Data: SQLite" src="https://img.shields.io/badge/DATA-SQLITE-0f766e?style=for-the-badge&labelColor=3a3f47&logo=sqlite&logoColor=white" />
  <img alt="UI: Web + Discord Panels" src="https://img.shields.io/badge/UI-WEB_%2B_DISCORD_PANELS-7c3aed?style=for-the-badge&labelColor=3a3f47" />
  <img alt="Autoplay: Spotify Ready" src="https://img.shields.io/badge/AUTOPLAY-SPOTIFY_READY-1DB954?style=for-the-badge&labelColor=3a3f47&logo=spotify&logoColor=white" />
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick Start</strong></a>
  ·
  <a href="#feature-set"><strong>Features</strong></a>
  ·
  <a href="#control-surfaces"><strong>Control Surfaces</strong></a>
  ·
  <a href="#configuration"><strong>Configuration</strong></a>
  ·
  <a href="#development"><strong>Development</strong></a>
</p>

> [!NOTE]
> The bundled Docker Compose setup exposes the dashboard on `127.0.0.1` by default, so the web UI is local-only unless you intentionally change the binding.

## Why Last Music Bot

Last Music Bot combines the familiarity of a Discord music bot with the convenience of a dedicated local dashboard and the polish of Discord-native control panels. Playback is scoped per guild, library data is stored per user, and state persists across restarts so the bot feels consistent instead of disposable.

It is designed for personal servers and small communities that want:

- A web dashboard without relying on a hosted third-party service
- Rich queue and library management beyond basic slash commands
- Private, native Discord controls for day-to-day playback
- Persistent settings, history, playlists, and restore behavior

## Feature Set

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>Guild-Aware Playback</h3>
      <p>Queue actions, transport controls, connection state, and server settings stay scoped to the selected guild so one server does not interfere with another.</p>
    </td>
    <td width="33%" valign="top">
      <h3>Local Web Dashboard</h3>
      <p>Use Discord OAuth to sign in to a responsive dashboard with search, queue management, server switching, playlists, liked music, history, and settings.</p>
    </td>
    <td width="33%" valign="top">
      <h3>Discord-Native Control</h3>
      <p>Control playback without leaving Discord through an invoker-only <code>/control</code> panel and a dedicated <code>/admin</code> panel for server configuration.</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <h3>Persistent Libraries</h3>
      <p>Store liked tracks, listening history, playlists, and user settings in SQLite with user-level isolation and persistent access across sessions.</p>
    </td>
    <td width="33%" valign="top">
      <h3>Restore and Defaults</h3>
      <p>Resume from saved snapshots, honor saved guild defaults, remember preferred voice channels, and keep runtime playback state durable across restarts.</p>
    </td>
    <td width="33%" valign="top">
      <h3>Spotify-Backed Autoplay</h3>
      <p>Optionally refill the queue with related tracks using Spotify metadata while preserving requester ownership and avoiding repeat loops in the active session.</p>
    </td>
  </tr>
</table>

## Control Surfaces

| Surface | Best For | What It Covers |
| --- | --- | --- |
| Web dashboard | Full-session management | Search, queue editing, transport controls, liked tracks, history, playlists, per-user settings, guild settings |
| `/control` | Rich in-Discord control | Playback, queue browsing, search, liked/history access, playlists, save actions, volume |
| `/admin` | Server configuration | Command channel lock, preferred voice channel, announcements, autoplay, guild-level settings |
| Slash commands | Fast direct actions | Play, connect, pause/resume, skip, disconnect |

## Architecture

```mermaid
flowchart LR
    U["Discord Users"] --> D["Slash Commands / Discord Panels"]
    B["Browser Dashboard"] --> API["Express API"]
    D --> BOT["Last Music Bot"]
    API --> BOT
    BOT --> LAV["Lavalink v4"]
    BOT --> DB["SQLite Stores"]
    BOT -. optional .-> SP["Spotify Catalog"]
```

Project layout:

- `apps/bot` - bot runtime, REST API, player orchestration, stores, Discord commands, and panel controllers
- `dashboard` - static frontend served by the bot
- `lavalink` - Lavalink configuration used by Docker Compose
- `data` - mounted persistence directory for SQLite databases

Core technologies:

- `discord.js`
- `express`
- `lavalink-client`
- Lavalink v4
- SQLite
- Docker Compose
- TypeScript

## Quick Start

### 1. Prepare the environment

Copy `.env.example` to `.env`.

Fill in the required values:

- `DISCORD_TOKEN`
- `LAVALINK_PASSWORD`
- `JWT_SECRET`
- `DISCORD_CLIENT_SECRET` if you want dashboard login

Optional but recommended:

- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_CLIENT_SECRET`

### 2. Configure Discord OAuth

In the Discord Developer Portal, add this redirect URI:

```text
http://127.0.0.1:3000/api/auth/callback
```

If you change `WEB_URL`, your redirect URI must match it exactly:

```text
${WEB_URL}/api/auth/callback
```

### 3. Start the stack

```bash
docker compose up --build
```

### 4. Open the dashboard

```text
http://127.0.0.1:3000
```

Sign in with Discord, choose a server, and start playback from the dashboard or from Discord commands.

## Configuration

The bot reads configuration from `.env`. The table below covers the primary runtime options.

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Discord bot token |
| `DISCORD_CLIENT_SECRET` | Yes for dashboard login | Used for Discord OAuth on the web dashboard |
| `DISCORD_CLIENT_ID` | No | Bot client ID; auto-detected if left blank |
| `DISCORD_GUILD_ID` | No | Preferred startup guild; auto-detected if left blank |
| `DISCORD_ALLOWED_VOICE_CHANNEL_IDS` | No | Comma-separated voice-channel allowlist |
| `LAVALINK_HOST` | Yes | Lavalink host, defaults to `lavalink` in Docker |
| `LAVALINK_PORT` | Yes | Lavalink port, defaults to `2333` |
| `LAVALINK_PASSWORD` | Yes | Shared Lavalink password |
| `SPOTIFY_CLIENT_ID` | No | Enables Spotify-backed autoplay behavior |
| `SPOTIFY_CLIENT_SECRET` | No | Enables Spotify-backed autoplay behavior |
| `WEB_HOST` | No | Dashboard bind host |
| `WEB_PORT` | No | Dashboard port |
| `WEB_URL` | Yes for OAuth correctness | Public dashboard URL used for callbacks and cookies |
| `SQLITE_PATH` | No | Player snapshot database path |
| `LIBRARY_SQLITE_PATH` | No | Library and settings database path |
| `JWT_SECRET` | Yes | Session signing secret for dashboard authentication |

### Configuration Notes

- `WEB_URL` must match the exact browser URL used for dashboard access.
- If `DISCORD_CLIENT_ID` is blank, the bot resolves it automatically from the logged-in bot user.
- If `DISCORD_GUILD_ID` is blank, the bot auto-selects a startup guild from the servers it has joined.
- If no voice allowlist is configured, the bot discovers available voice channels automatically.
- In production, `JWT_SECRET` should never be left at a sample value.

## Discord Commands

| Command | Description |
| --- | --- |
| `/play` | Search for a song or URL and add it to the queue |
| `/connect` | Join the voice channel the user is currently in |
| `/pause` | Toggle pause and resume for the current track |
| `/skip` | Skip the current track |
| `/disconnect` | Stop playback, leave voice, and clear the active session |
| `/control` | Open the private music control panel |
| `/admin` | Open the server admin panel |

## Dashboard and API

The dashboard is served directly by the bot and communicates with the local REST API.

Main API groups:

- Auth: `/api/auth/login`, `/api/auth/callback`, `/api/auth/me`, `/api/auth/logout`
- Playback: `/api/state`, `/api/connect`, `/api/disconnect`, `/api/queue`, `/api/play`, `/api/pause`, `/api/resume`, `/api/skip`, `/api/stop`
- Queue editing: `/api/queue/:index`, `/api/queue/:index/move-up`, `/api/queue/:index/move-down`
- Library: `/api/liked`, `/api/history`, `/api/playlists`
- Settings: `/api/settings`

Guild-scoped playback routes accept an optional `guildId` query parameter so the dashboard can explicitly target the selected server.

## Autoplay

Autoplay is a guild-level toggle that keeps playback moving after the manual queue runs out.

Current behavior:

- Uses Spotify metadata when Spotify credentials are configured
- Preserves the effective requester on autoplayed tracks
- Applies per-session no-repeat safeguards
- Avoids retry loops when discovery fails
- Stops cleanly when no fresh candidate is available

Autoplay is intentionally conservative when discovery is incomplete, favoring a clean stop over unstable fallback behavior.

## Persistence

The Docker setup mounts the `data` directory so state survives container rebuilds.

Stored data includes:

- `player.db` - player snapshots and playback restore state
- `library.db` - liked tracks, history, playlists, user settings, and guild settings

The bot restores saved session state on startup and prefers Lavalink session resume when available.

## Development

If you want to work on the bot outside Docker, install the bot app dependencies first:

```bash
cd apps/bot
npm install
```

Useful commands:

```bash
npm run dev
npm test
npm run build
```

If you run locally without Docker, make sure Lavalink is already reachable at the configured host, port, and password.

## Testing

The bot includes automated coverage for:

- Guild-aware API routing
- Discord command behavior
- Admin panel and control panel interactions
- Player persistence and restore logic
- Spotify catalog integration
- Autoplay and no-repeat behavior

Run the suite from `apps/bot`:

```bash
npm test
```

## Project Structure

```text
.
├─ apps/
│  └─ bot/
├─ dashboard/
├─ lavalink/
├─ data/
├─ docker-compose.yml
└─ .env.example
```

## Operational Notes

- The bundled Compose setup binds the dashboard to `127.0.0.1` by default.
- Global slash-command registration can take a short time to propagate after startup.
- The bot must be invited to at least one server before auto-detection can succeed.
- Spotify credentials are optional, but recommended if you want related-track autoplay.

## Summary

Last Music Bot is a self-hosted, full-stack Discord music bot project that blends traditional slash-command playback with a dedicated local dashboard and polished Discord-native control panels. It is built for people who want a bot they can actually own, customize, and keep running with persistent state rather than starting from scratch every session.
