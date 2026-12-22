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
