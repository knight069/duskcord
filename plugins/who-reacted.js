// @description Shows who reacted to a message, inline and in a sheet
// @version 0.1.0
// @author knight069
// @permissions discord-read gateway

const settings = phoenix.settings.define({
  inlineSummary: {
    type: "switch",
    title: "Inline reactor summary",
    description: "Show reactor names under messages with reactions (fetches lazily with rate-limit backoff)",
    default: true,
  },
  maxEmojis: {
    type: "number",
    title: "Max emojis inline",
    description: "Limit how many distinct reactions to fetch inline per message",
    min: 1,
    max: 10,
    default: 4,
  },
  maxUsersPerEmoji: {
    type: "number",
    title: "Max names per emoji",
    description: "Limit how many names appear inline before showing +N more",
    min: 1,
    max: 20,
    default: 5,
  },
  showUsernames: {
    type: "switch",
    title: "Show @usernames in sheet",
    description: "Include @username next to display names in the Who reacted viewer",
    default: true,
  },
});

const CACHE_TTL_MS = 2 * 60 * 1000;
const reactionCache = new Map();

function emojiKey(emoji) {
  if (!emoji) return "";
  return emoji.id ? `${emoji.name || "emoji"}:${emoji.id}` : (emoji.name || "");
}

// Discord expects `name:id` for custom emojis and raw unicode for standard ones.
function emojiParam(emoji) {
  return encodeURIComponent(emojiKey(emoji));
}

function emojiLabel(emoji) {
  if (!emoji) return "?";
  return emoji.id ? `:${emoji.name || "emoji"}:` : (emoji.name || "?");
}

function formatUser(user, withUsername) {
  if (!user) return "Unknown";
  const display = user.global_name || user.username || "Unknown";
  if (withUsername && user.username && user.username !== display) {
    return `${display} (@${user.username})`;
  }
  return display;
}

function cacheKey(channelId, messageId, emoji) {
  return `${channelId}:${messageId}:${emojiKey(emoji)}`;
}

function getCached(key) {
  const entry = reactionCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    reactionCache.delete(key);
    return null;
  }
  return entry.users;
}

function setCached(key, users) {
  reactionCache.set(key, { users, at: Date.now() });
}

function clearMessageCache(channelId, messageId, emoji) {
  const prefix = `${channelId}:${messageId}:`;
  if (emoji) {
    reactionCache.delete(prefix + emojiKey(emoji));
    return;
  }
  for (const key of reactionCache.keys()) {
    if (key.startsWith(prefix)) reactionCache.delete(key);
  }
}

let rateLimitUntil = 0;

function noteRateLimit(res) {
  let waitMs = 2000;
  try {
    const data = res.json();
    if (data && typeof data.retry_after === "number" && Number.isFinite(data.retry_after)) {
      waitMs = Math.max(500, Math.ceil(data.retry_after * 1000));
    }
  } catch {}
  rateLimitUntil = Math.max(rateLimitUntil, Date.now() + waitMs);
  return waitMs;
}

async function waitForRateLimit() {
  const remaining = rateLimitUntil - Date.now();
  if (remaining > 0) await phoenix.sleep(remaining);
}

async function fetchReactionsList(channelId, messageId, cachedMessage) {
  if (cachedMessage && Array.isArray(cachedMessage.reactions)) {
    return cachedMessage.reactions;
  }
  await waitForRateLimit();
  const res = await phoenix.discord.get(`/channels/${channelId}/messages/${messageId}`);
  if (res.status === 429) {
    noteRateLimit(res);
    throw new Error("rate limited by Discord, try again in a second");
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const msg = res.json();
  return Array.isArray(msg?.reactions) ? msg.reactions : [];
}

async function fetchReactors(channelId, messageId, emoji) {
  const key = cacheKey(channelId, messageId, emoji);
  const cached = getCached(key);
  if (cached) return cached;

  await waitForRateLimit();
  const param = emojiParam(emoji);
  const res = await phoenix.discord.get(
    `/channels/${channelId}/messages/${messageId}/reactions/${param}?limit=100`,
  );
  if (res.status === 429) {
    noteRateLimit(res);
    throw new Error("rate limited");
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const users = res.json();
  if (!Array.isArray(users)) return [];
  setCached(key, users);
  return users;
}

async function buildSheetText(channelId, messageId, reactions) {
  const sections = [];
  for (const reaction of reactions) {
    const label = emojiLabel(reaction.emoji);
    const total = reaction.count || 0;
    try {
      const users = await fetchReactors(channelId, messageId, reaction.emoji);
      const lines = users.map((u) => `  - ${formatUser(u, settings.showUsernames)}`);
      if (total > users.length) {
        lines.push(`  - ... and ${total - users.length} more`);
      }
      sections.push(`${label} (${total})\n${lines.join("\n") || "  (none)"}`);
    } catch (err) {
      sections.push(`${label} (${total})\n  failed to load (${err?.message || err})`);
    }
  }
  return sections.join("\n\n");
}

phoenix.ui.addMessageAction({
  label: "Who reacted",
  visible(ctx) {
    if (!ctx.message || !Array.isArray(ctx.message.reactions)) return true;
    return ctx.message.reactions.length > 0;
  },
  async onPress(ctx) {
    const channelId = ctx.channelId || ctx.message?.channel_id;
    if (!channelId || !ctx.messageId) {
      phoenix.ui.toast("Missing message info");
      return;
    }
    try {
      const reactions = await fetchReactionsList(channelId, ctx.messageId, ctx.message);
      if (reactions.length === 0) {
        phoenix.ui.toast("No reactions on this message");
        return;
      }
      const text = await buildSheetText(channelId, ctx.messageId, reactions);
      const choice = await phoenix.ui.showSheet({
        title: "Who reacted",
        text,
        options: ["Copy", "Close"],
      });
      if (choice === 0) {
        phoenix.ui.copy(text);
        phoenix.ui.toast("Copied reactor list");
      }
    } catch (err) {
      phoenix.log.warn("who-reacted sheet failed:", err?.message || err);
      phoenix.ui.toast(`Couldn't load reactions: ${err?.message || err}`);
    }
  },
});

