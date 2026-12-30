# duskcord

Plugins for [Discord Phoenix](https://discord.com/) running on [Sunbird](https://github.com/sunbird-tools/sunbird).

> **Warning:** Client mods break Discord's Terms of Service. Use them at your own risk, ideally on an account you can afford to lose.

## Plugins

### `who-reacted.js`

Shows who reacted to a message, both automatically underneath messages (with real custom/animated emoji icons) and in a scrollable **Who reacted** message action sheet. Clean-room implementation against Sunbird's documented `phoenix` API (no code copied from Vencord or Sunbird).

- **Permissions:** `discord-read gateway`
- **What it reads:** local message cache (`phoenix.stores.sql`), reaction gateway events (`MESSAGE_REACTION_*`), and read-only `GET /channels/:id/messages/:id/reactions/:emoji?limit=100` (plus one `GET /channels/:id/messages?around=:id&limit=50` per unseen chunk on desktop, because desktop `addMessageAccessory` only supplies `ctx.messageId`).
- **What it stores locally:** compact `{ id, username, global_name }` reaction cache in `phoenix.storage` (5 min TTL, capped) for faster reloads. No message text or credentials.
- **What it sends:** nothing off Discord and no write requests.
- **Settings:** inline summary toggle, max emojis inline (1-10), max names per emoji (1-20), show `@username` in sheet.

| Feature | Status |
| --- | --- |
| Auto inline reactor names (unicode + custom emojis) | Works on Discord Phoenix `2.0.101652` / Sunbird `v0.8.7` (Windows x86-64) |
| Live reaction add/remove updates | Works on Discord Phoenix `2.0.101652` / Sunbird `v0.8.7` (Windows x86-64) |
| "Who reacted" message action sheet + Copy | Works on Discord Phoenix `2.0.101652` / Sunbird `v0.8.7` (Windows x86-64) |
| Persistent cache for faster reloads | Mock-tested (`node --test`); needs quick cold-restart check |
| Inline avatars on reaction pills | Not supported on JS API yet (awaits [sunbird#874](https://github.com/sunbird-tools/sunbird/pull/874)) |
| >100 reactors per emoji | Shows first 100 plus `+N more` (no pagination loop) |

### `mutual-group-dms.js`

Shows group DMs you share with someone. Right-click any user on desktop -> **Mutual Groups** (opens a page with **Open**, **Copy Link**, and **Copy ID** buttons); falls back to a native profile tab on mobile where `addMenuAction` isn't available.

- **Permissions:** `discord-read`
- **What it reads:** `GET /users/@me/channels` on each click (filtered to type `3` group DMs, so renamed groups update immediately).
- **What it sends:** nothing off Discord and no write requests.

| Feature | Status |
| --- | --- |
| Desktop user menu -> Mutual Groups page (fresh names) | Works on Discord Phoenix `2.0.101652` / Sunbird `v0.8.7` (Windows x86-64) |
| Copy Link / Copy ID buttons | Works on Discord Phoenix `2.0.101652` / Sunbird `v0.8.7` (Windows x86-64) |
| Open button (`discord://`) | Calls OS protocol handler; if another Discord install owns `discord://` on Windows, it routes there instead |
| Mobile profile tab | Mock-tested; **not yet tested on mobile** |

### `reaction-packs.js`

Clones any emoji straight from Discord's emoji picker (normal unicode via Twemoji CDN, or custom/animated server emojis via Discord CDN) into a private server as numbered copies (`/clone-emoji`), then adds a right-click **React with pack** message action so you can use them in any server (cross-server custom emoji reactions require Nitro).

- **Permissions:** `discord http` (`discord-read`, `discord-write`, and `http` to fetch Twemoji PNGs for normal unicode emojis)
- **What it reads / writes:** fetches emoji image bytes from `cdn.discordapp.com` or `cdn.jsdelivr.net` (requires Sunbird `v0.8.9+` for `response.bytes()`; older Sunbird builds can still attach a file), uploads copies via `POST /guilds/:id/emojis`, and adds reactions via `PUT /channels/:id/messages/:id/reactions/:emoji/@me`.
- **What it stores locally:** pack names, `{ id, name, animated }` lists, and optional default private server ID in `phoenix.storage`.
- **Commands:** `/clone-emoji` (`prefix`, `count`, `emoji` from picker / `:name:` in current server / `<:name:id>`), `/clone-image` (`prefix`, `count`, `file`), `/save-pack` (group existing emojis), `/list-packs`, `/delete-pack` (removes locally only).
- **Note:** uploading requires **Manage Expressions** in your private server and images under 256 KB. Reaction-spamming servers you don't own can get you muted or banned.

| Feature | Status |
| --- | --- |
| `/clone-emoji`, `/clone-image`, `/save-pack`, `/list-packs`, `/delete-pack` | Mock-tested (`node --test`); **not yet tested on real Phoenix** |
| Right-click "React with pack" + `429` retry | Mock-tested; **not yet tested on real Phoenix** |

## Install

1. Open Discord Phoenix via Sunbird.
2. Go to **Settings -> Sunbird -> Plugins**.
3. Click **+ URL** and paste any plugin's raw URL:
   ```
   https://raw.githubusercontent.com/knight069/duskcord/main/plugins/who-reacted.js
   https://raw.githubusercontent.com/knight069/duskcord/main/plugins/mutual-group-dms.js
   https://raw.githubusercontent.com/knight069/duskcord/main/plugins/reaction-packs.js
   ```
   Or click **+ File** and pick a `.js` file from `plugins/`.

## Tested versions

- **Tested:** Discord Phoenix `2.0.101652` (build date `2026-12-11`), Sunbird `v0.8.7` (`2026.12.21.2130-8e0c24c29`), Windows x86-64.
- **Not tested:** Discord PTB `2.0.102075` (40+ Sunbird `v0.8.7` locators fail there), Stable `2.0.101989`, macOS, Linux, Android, iOS.
- Local unit tests run against a mocked `phoenix` object (`node --test tests/who-reacted.test.mjs`).

## Note

Built with AI assistance.
