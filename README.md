# duskcord

Plugins for [Discord Phoenix](https://discord.com/) running on [Sunbird](https://github.com/sunbird-tools/sunbird).

> **Warning:** Client mods break Discord's Terms of Service. Use them at your own risk, ideally on an account you can afford to lose.

## Plugins

### `who-reacted.js`

Shows who reacted to a message, both as a compact line under messages and in a scrollable **Who reacted** message action sheet. Clean-room implementation against Sunbird's documented `phoenix` API (no code copied from Vencord or Sunbird).

- **Permissions:** `discord-read`, `gateway`
- **What it reads:** cached `reactions` on messages, reaction gateway events (`MESSAGE_REACTION_*`), and read-only `GET /channels/:id/messages/:id/reactions/:emoji?limit=100` (plus `GET /channels/:id/messages/:id` only when opening the sheet on an uncached message).
- **What it sends:** nothing off Discord and no write requests.
- **Settings:** inline summary toggle, max emojis inline (1-10), max names per emoji (1-20), show `@username` in sheet.

| Feature | Status |
| --- | --- |
| "Who reacted" message action + Copy | Mock-tested (`node --test`); **not yet tested on real Phoenix** |
| Inline reactor names under messages | Mock-tested; **not yet tested on real Phoenix** |
| Live refresh on reaction add/remove | Mock-tested; **not yet tested on real Phoenix** |
| Inline avatars on reaction pills | Not supported on JS API yet (awaits [sunbird#874](https://github.com/sunbird-tools/sunbird/pull/874)) |
| >100 reactors per emoji | Shows first 100 plus `+N more` (no pagination loop) |

## Install

1. Open Discord Phoenix via Sunbird.
2. Go to **Settings -> Sunbird -> Plugins**.
3. Click **+ URL** and paste:
   ```
   https://raw.githubusercontent.com/knight069/duskcord/main/plugins/who-reacted.js
   ```
   Or click **+ File** and pick `plugins/who-reacted.js` from this repo.

## Tested versions

Not tested on a real client yet. Unit tests run against a mocked `phoenix` object (`node --test tests/who-reacted.test.mjs`) and do not verify Discord/Sunbird behavior.

## Note

Built with AI assistance.
