<p align="center">
  <img src="dashboard/logo.png" alt="Last Music Bot logo" width="120" />
</p>

<h1 align="center">Last Music Bot</h1>

<p align="center">
  A self-hosted Discord music bot with a web dashboard, Discord control panels and saved libraries. Runs with Docker.
</p>

> [!IMPORTANT]
> **A note before you start**
>
> Last Music Bot is built for self-hosting: run it for yourself, your friends or your own community. It's also a good project to learn from if you're curious how a Discord music bot, Lavalink and a web dashboard fit together.
>
> Please don't use it to sell or charge for access to copyrighted music. Streaming music you don't have the rights to, for profit, is illegal in most countries, and that is not what this project is for.
>
> This is a very early build. Development of the bot moved to a private project about a year ago, so this repository will only get occasional updates, such as Lavalink and plugin updates to keep playback working. Expect rough edges.
>
> It's yours to build on: feel free to fork it, change anything you like, or open a pull request.

<p align="center">
  <img alt="Docker Compose" src="https://img.shields.io/badge/RUNTIME-DOCKER_COMPOSE-2496ED?style=for-the-badge&labelColor=3a3f47&logo=docker&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/LANGUAGE-TYPESCRIPT-3178C6?style=for-the-badge&labelColor=3a3f47&logo=typescript&logoColor=white" />
  <img alt="Lavalink v4" src="https://img.shields.io/badge/PLAYBACK-LAVALINK_V4-ff6b35?style=for-the-badge&labelColor=3a3f47" />
  <img alt="SQLite" src="https://img.shields.io/badge/DATA-SQLITE-0f766e?style=for-the-badge&labelColor=3a3f47&logo=sqlite&logoColor=white" />
</p>

## Features

- **Web dashboard** (sign in with Discord): search, queue, synced lyrics, daily mixes, charts, liked songs, history, playlists and settings. Works on phones, with a full-screen player.
- **Discord controls**: slash commands, a private `/control` panel and an `/admin` panel for server settings.
- **Per server**: each server has its own queue, voice channel and settings.
- **Saved and restored**: libraries and playback survive restarts, with automatic backups.
- **Imports**: YouTube and Spotify playlists.
- **Autoplay**: keeps playing similar songs when the queue runs out.

## Quick start

**1. Create `.env`**

```bash
cp .env.example .env
```

Fill in:

| Setting | What to put |
| --- | --- |
| `DISCORD_TOKEN` | Your bot token |
| `DISCORD_CLIENT_SECRET` | Your app's OAuth secret (needed for dashboard sign-in) |
| `SESSION_SIGNING_KEY`, `DATA_ENCRYPTION_KEY` | Two **different** random secrets |
| `LAVALINK_PASSWORD`, `YT_CIPHER_TOKEN` | Your own values instead of the samples |

Make each secret with:

```bash
openssl rand -hex 32
```

The bot will not start while the two keys are empty or sample values, and it warns about secrets shorter than 32 characters.

**2. Add the sign-in redirect** in the Discord Developer Portal (OAuth2 → Redirects):

```text
http://127.0.0.1:3000/api/auth/callback
```

If you set `WEB_URL`, use `${WEB_URL}/api/auth/callback` instead; it must match exactly.

**3. Start it**

```bash
docker compose up -d --build
```

**4. Open** `http://127.0.0.1:3000`, sign in and pick a server. The bot must already be in that server.

## Discord commands

| Command | What it does |
| --- | --- |
| `/play <query>` | Play a song or URL (YouTube, Spotify, SoundCloud) |
| `/connect` | Join your voice channel |
| `/pause` · `/resume` | Pause or resume |
| `/skip` | Skip the current song |
| `/disconnect` | Stop and leave the voice channel |
| `/control` | Open a private control panel |
| `/admin` | Open the server admin panel |

## Good to know

**YouTube on servers.** YouTube blocks many requests from cloud and VPS IP addresses, so on those hosts some songs are skipped ("A song couldn't be played, so it was skipped."). Home connections are affected far less. To improve it, set `YOUTUBE_PO_TOKEN` and `YOUTUBE_VISITOR_DATA` (see the Lavalink YouTube plugin docs), use a home connection, or update the pinned images (below). After five failures in a row the bot stops and keeps your queue.

**Spotify.** Public playlists import without any Spotify setup. That works by reading Spotify's public web pages, so it is best effort and can break when Spotify changes its site. To import private playlists and use Spotify-based autoplay, add `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`, and this redirect in the Spotify Developer Dashboard:

```text
${WEB_URL}/api/spotify/callback
```

Re-importing a playlist adds new songs; it does not remove or reorder existing ones.

**Security.** The dashboard only listens on `127.0.0.1` by default. Put it behind HTTPS (for example a Cloudflare Tunnel, with `PROXY_MODE=cloudflare_tunnel`) before exposing it.

## Backups

Backups run every hour into `./backups` (48 hourly and 14 daily kept). They hold your libraries and player state, not `.env`.

```bash
# Back up now
docker compose run --rm backup node dist/scripts/backupData.js manual

# Restore one
docker compose stop bot
docker compose run --rm backup node dist/scripts/restoreData.js <backup-id>
docker compose up -d bot
```

Restoring checks the backup first and makes a safety snapshot of the current data.

## Updating

**The bot:** pull the latest code, then `docker compose up -d --build`.

**Lavalink and yt-cipher** are pinned to tested builds in `docker-compose.yml`, so they never change on their own. When playback starts failing, update them:

1. Lavalink: change its tag (for example `4.2.2-alpine`) to the new release and update or remove the `@sha256:` part.
2. yt-cipher only publishes `master`. Pull it and copy the new digest into its `image:` line:

   ```bash
   docker pull ghcr.io/kikkia/yt-cipher:master
   docker image inspect ghcr.io/kikkia/yt-cipher:master --format '{{index .RepoDigests 0}}'
   ```

3. Plugin versions (YouTube, LavaSrc) are in `lavalink/application.yml`.
4. Run `docker compose up -d lavalink yt-cipher` and test playback.

**Rotating secrets:** move each current key into its `*_PREVIOUS` setting, set new keys, restart (everyone signs in again once), then clear the `*_PREVIOUS` values. `npm run secrets:generate` (after `npm run build` in `apps/bot`) prints fresh values.

## All settings

<details>
<summary>Every <code>.env</code> option</summary>

| Variable | Default | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | required | Bot token |
| `DISCORD_CLIENT_SECRET` | | OAuth secret, needed for dashboard sign-in |
| `DISCORD_CLIENT_ID` | auto | Bot client ID |
| `DISCORD_GUILD_ID` | auto | Server the bot starts with |
| `DISCORD_ALLOWED_VOICE_CHANNEL_IDS` | all | Comma-separated voice channels the bot may join |
| `SESSION_SIGNING_KEY` | required | Signs dashboard sign-ins; 32+ random characters |
| `DATA_ENCRYPTION_KEY` | required | Encrypts stored Spotify tokens; 32+ random characters, different from the signing key |
| `SESSION_SIGNING_KEY_PREVIOUS`, `DATA_ENCRYPTION_KEY_PREVIOUS` | | Old keys, only while rotating |
| `JWT_SECRET` | | Deprecated; leave empty unless migrating an old install |
| `LAVALINK_HOST`, `LAVALINK_PORT` | `lavalink`, `2333` | Lavalink address |
| `LAVALINK_PASSWORD` | required | Password between the bot and Lavalink |
| `YT_CIPHER_TOKEN` | required | Password between Lavalink and yt-cipher |
| `YOUTUBE_PO_TOKEN`, `YOUTUBE_VISITOR_DATA` | | Optional YouTube tokens; help on server IPs |
| `YOUTUBE_MUSIC_CHARTS` | `global,auto` | Charts on Home: `auto` (where the bot runs), `global`, `india`, `us`, `japan`, `indonesia` |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | | Spotify sign-in and Spotify-based autoplay |
| `SPOTIFY_MARKET` | `US` | Two-letter Spotify market |
| `WEB_URL` | `http://127.0.0.1:3000` | The exact address you open the dashboard at |
| `WEB_HOST`, `WEB_PORT` | `0.0.0.0`, `3000` | Where the dashboard listens inside the container |
| `PROXY_MODE` | `direct` | `cloudflare_tunnel` when behind a Cloudflare Tunnel |
| `SQLITE_PATH`, `LIBRARY_SQLITE_PATH` | `/app/data/…` | Database files |
| `BACKUP_ROOT` | `/app/backups` | Where backups are written |
| `BACKUP_INTERVAL_MINUTES` | `60` | Time between backups |
| `BACKUP_HOURLY_RETENTION`, `BACKUP_DAILY_RETENTION` | `48`, `14` | Backups kept |
| `AUDIT_LOG_RETENTION_DAYS` | `30` | Days of audit logs kept (`./data/audit/`) |

</details>

## Development

```bash
cd apps/bot
npm install
npm run dev        # needs a running Lavalink
npm test
npm run build
npm run test:e2e   # browser tests (Playwright)
```

| Folder | Contents |
| --- | --- |
| `apps/bot` | Bot, API, player, storage, Discord commands and panels |
| `dashboard` | The web dashboard (served by the bot) |
| `lavalink` | Lavalink configuration |
| `data`, `backups` | Your data (created on first run) |

## License

See [LICENSE](LICENSE).
