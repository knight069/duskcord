// @description Uploads multiple copies of an emoji to a server and reacts with them via right-click
// @version 0.1.0
// @author knight069
// @permissions discord

const PACKS_KEY = "packs";
const MAX_EMOJI_BYTES = 256 * 1024;
const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const settings = phoenix.settings.define({
  delayMs: {
    type: "number",
    title: "Delay between reactions (ms)",
    description: "Pause between each reaction so you don't hit rate limits",
    min: 300,
    max: 5000,
    default: 400,
  },
});

let unloaded = false;

function loadPacks() {
  try {
    const saved = phoenix.storage.get(PACKS_KEY);
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function savePacks(packs) {
  phoenix.storage.set(PACKS_KEY, packs);
}

// Pure JS base64 since QuickJS doesn't guarantee btoa.
function bytesToBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triplet >> 18) & 63];
    out += B64_CHARS[(triplet >> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(triplet >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64_CHARS[triplet & 63] : "=";
  }
  return out;
}

function sanitizePrefix(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
}

async function waitRetryAfter(res) {
  let waitMs = 1500;
  try {
    const body = res.json();
    if (body && typeof body.retry_after === "number" && Number.isFinite(body.retry_after)) {
      waitMs = Math.max(500, Math.ceil(body.retry_after * 1000));
    }
  } catch {}
  await phoenix.sleep(waitMs);
}

async function uploadEmojiWithRetry(guildId, name, imageUri) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await phoenix.discord.post(`/guilds/${guildId}/emojis`, {
      name,
      image: imageUri,
    });
    if (res.status === 429 && attempt === 0) {
      await waitRetryAfter(res);
      continue;
    }
    return res;
  }
}

async function addReactionWithRetry(channelId, messageId, emoji) {
  const param = encodeURIComponent(`${emoji.name}:${emoji.id}`);
  const path = `/channels/${channelId}/messages/${messageId}/reactions/${param}/@me`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await phoenix.discord.put(path, "");
    if (res.status === 429 && attempt === 0) {
      await waitRetryAfter(res);
      continue;
    }
    return res;
  }
}

function inferContentType(file) {
  if (file.contentType && ALLOWED_TYPES.has(file.contentType.toLowerCase())) {
    return file.contentType.toLowerCase();
  }
  const lower = String(file.filename || "").toLowerCase();
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".png")) return "image/png";
  return "";
}

phoenix.commands.register({
  name: "clone-emoji",
  description: "Upload multiple copies of an image as numbered server emojis and save them as a pack",
  options: [
    { name: "prefix", description: "Base name (e.g. cope -> cope_1, cope_2)", type: "text", required: true },
    { name: "count", description: "How many copies to upload (1-10)", type: "integer", minValue: 1, maxValue: 10, required: true },
    { name: "file", description: "PNG, JPG, GIF, or WebP under 256 KB", type: "attachment", required: true },
  ],
  async execute(_args, ctx) {
    const guildId = phoenix.here?.()?.guildId;
    if (!guildId) {
      ctx.reply("Run /clone-emoji inside a server where you have Manage Expressions.");
      return;
    }
    const prefix = sanitizePrefix(ctx.options?.prefix);
    if (prefix.length < 2) {
      ctx.reply("Prefix must have at least 2 letters, numbers, or underscores.");
      return;
    }
    const count = Math.max(1, Math.min(10, Math.round(Number(ctx.options?.count) || 1)));
    const file = ctx.options?.file;
    if (!file || !file.data) {
      ctx.reply("Pick an image file to upload.");
      return;
    }
    const contentType = inferContentType(file);
    if (!contentType) {
      ctx.reply("Unsupported image type. Use PNG, JPG, GIF, or WebP.");
      return;
    }
    if (file.data.length > MAX_EMOJI_BYTES) {
      ctx.reply("Image is over Discord's 256 KB emoji limit.");
      return;
    }

    const imageUri = `data:${contentType};base64,${bytesToBase64(file.data)}`;
    const created = [];
    const errors = [];

    for (let i = 1; i <= count; i++) {
      if (unloaded) break;
      const name = `${prefix}_${i}`;
      try {
        const res = await uploadEmojiWithRetry(guildId, name, imageUri);
        if (res && res.ok) {
          const emoji = res.json();
          if (emoji?.id && emoji?.name) {
            created.push({ id: emoji.id, name: emoji.name, animated: Boolean(emoji.animated) });
          }
        } else {
          errors.push(`${name}: HTTP ${res?.status ?? "?"}`);
        }
      } catch (err) {
        errors.push(`${name}: ${err?.message || err}`);
      }
      if (i < count) await phoenix.sleep(400);
    }

    if (created.length > 0) {
      const packs = loadPacks();
      packs[prefix] = created;
      savePacks(packs);
    }

    const summary = `Uploaded ${created.length}/${count} emojis into pack "${prefix}".`;
    const errLine = errors.length > 0 ? `\nFailed: ${errors.join(", ")}` : "";
    ctx.reply(summary + errLine);
  },
});

phoenix.commands.register({
  name: "list-packs",
  description: "Show saved reaction packs",
  async execute(_args, ctx) {
    const packs = loadPacks();
    const names = Object.keys(packs);
    if (names.length === 0) {
      ctx.reply("No reaction packs saved yet. Use /clone-emoji inside a server first.");
      return;
    }
    const text = names
      .map((name) => {
        const list = packs[name] || [];
        return `${name} (${list.length})\n${list.map((e) => `  - :${e.name}:`).join("\n")}`;
      })
      .join("\n\n");
    await phoenix.ui.showSheet({ title: "Reaction packs", text, options: ["Close"] });
  },
});

phoenix.commands.register({
  name: "delete-pack",
  description: "Remove a saved reaction pack locally (keeps the emojis on Discord)",
  options: [
    { name: "name", description: "Pack name to remove", type: "text", required: true },
  ],
  execute(_args, ctx) {
    const name = sanitizePrefix(ctx.options?.name);
    const packs = loadPacks();
    if (!packs[name]) {
      ctx.reply(`No pack named "${name}".`);
      return;
    }
    delete packs[name];
    savePacks(packs);
    ctx.reply(`Removed local pack "${name}".`);
  },
});

phoenix.ui.addMessageAction({
  label: "React with pack",
  visible() {
    return Object.keys(loadPacks()).length > 0;
  },
  async onPress(ctx) {
    const channelId = ctx.channelId || ctx.message?.channel_id || phoenix.here?.()?.channelId;
    if (!channelId || !ctx.messageId) {
      phoenix.ui.toast("Missing message info");
      return;
    }
    const packs = loadPacks();
    const names = Object.keys(packs);
    if (names.length === 0) {
      phoenix.ui.toast("No saved packs yet");
      return;
    }
    const options = names.map((n) => `${n} (${packs[n].length})`);
    const picked = await phoenix.ui.choose({ title: "React with pack", options });
    if (picked < 0 || picked >= names.length) return;

    const packName = names[picked];
    const emojis = packs[packName] || [];
    const delay = Math.max(300, Math.round(settings.delayMs || 400));
    let done = 0;

    for (let i = 0; i < emojis.length; i++) {
      if (unloaded) break;
      try {
        const res = await addReactionWithRetry(channelId, ctx.messageId, emojis[i]);
        if (res && (res.ok || res.status === 204)) done++;
      } catch (err) {
        phoenix.log.warn("reaction-packs react failed:", err?.message || err);
      }
      if (i + 1 < emojis.length) await phoenix.sleep(delay);
    }

    phoenix.ui.toast(`Reacted ${done}/${emojis.length} from "${packName}"`);
  },
});

phoenix.onUnload(() => {
  unloaded = true;
});
