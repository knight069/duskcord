// @description Shows who reacted to a message, inline and in a sheet
// @version 0.1.0
// @author knight069
// @permissions discord-read gateway

let accessory = null;

const settings = phoenix.settings.define({
  inlineSummary: {
    type: "switch",
    title: "Inline reactor summary",
    description: "Show reactor names under messages with reactions (fetches lazily with rate-limit backoff)",
    default: true,
    onChange() {
      accessory?.update?.();
    },
  },
  maxEmojis: {
    type: "number",
    title: "Max emojis inline",
    description: "Limit how many distinct reactions to fetch inline per message",
    min: 1,
    max: 10,
    default: 4,
    onChange() {
      accessory?.update?.();
    },
  },
  maxUsersPerEmoji: {
    type: "number",
    title: "Max names per emoji",
    description: "Limit how many names appear inline before showing +N more",
    min: 1,
    max: 20,
    default: 5,
    onChange() {
      accessory?.update?.();
    },
  },
  showUsernames: {
    type: "switch",
    title: "Show @usernames in sheet",
    description: "Include @username next to display names in the Who reacted viewer",
    default: true,
  },
});

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SAVED_MESSAGES = 200;
const MAX_SAVED_REACTIONS = 300;
const STORAGE_KEY_REACTIONS = "reactionCache";
const STORAGE_KEY_MESSAGES = "messageReactionsCache";

const reactionCache = new Map();
// Keyed by messageId alone because desktop addMessageAccessory passes channelId: null and no message.
const messageReactionsCache = new Map();
// Remembers seen user objects so DM reaction adds (which omit ev.member) can still render instantly.
const userCache = new Map();

function trimMap(map, max) {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function hydrateCache() {
  if (!phoenix.storage?.get) return;
  try {
    const savedReactions = phoenix.storage.get(STORAGE_KEY_REACTIONS);
    if (savedReactions && typeof savedReactions === "object") {
      for (const [k, v] of Object.entries(savedReactions)) {
        if (v && Array.isArray(v.users)) reactionCache.set(k, v);
      }
    }
    const savedMessages = phoenix.storage.get(STORAGE_KEY_MESSAGES);
    if (savedMessages && typeof savedMessages === "object") {
      for (const [k, v] of Object.entries(savedMessages)) {
        if (v && Array.isArray(v.reactions)) messageReactionsCache.set(k, v);
      }
    }
  } catch (err) {
    phoenix.log.warn("who-reacted cache hydrate failed:", err?.message || err);
  }
}

let saveScheduled = false;

function scheduleSave() {
  if (saveScheduled || !phoenix.storage?.set) return;
  saveScheduled = true;
  phoenix.sleep(500).then(() => {
    saveScheduled = false;
    if (unloaded) return;
    try {
      trimMap(reactionCache, MAX_SAVED_REACTIONS);
      trimMap(messageReactionsCache, MAX_SAVED_MESSAGES);
      phoenix.storage.set(STORAGE_KEY_REACTIONS, Object.fromEntries(reactionCache));
      phoenix.storage.set(STORAGE_KEY_MESSAGES, Object.fromEntries(messageReactionsCache));
    } catch (err) {
      phoenix.log.warn("who-reacted cache save failed:", err?.message || err);
    }
  });
}

function compactUser(u) {
  const user = {
    id: u?.id,
    username: u?.username,
    global_name: u?.global_name,
  };
  if (user.id && (user.username || user.global_name)) {
    userCache.set(user.id, user);
  }
  return user;
}

hydrateCache();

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

function emojiMarkup(emoji) {
  if (!emoji) return "?";
  if (!emoji.id) return emoji.name || "?";
  const prefix = emoji.animated ? "a" : "";
  return `<${prefix}:${emoji.name || "emoji"}:${emoji.id}>`;
}

function escapeMarkup(text) {
  return String(text).replace(/[\\*_~`<>|]/g, "\\$&");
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
  reactionCache.set(key, { users: users.map(compactUser), at: Date.now() });
  scheduleSave();
}

function clearMessageCache(channelId, messageId, emoji) {
  const prefix = `${channelId}:${messageId}:`;
  messageReactionsCache.delete(messageId);
  if (emoji) {
    reactionCache.delete(prefix + emojiKey(emoji));
    scheduleSave();
    return;
  }
  for (const key of reactionCache.keys()) {
    if (key.startsWith(prefix)) reactionCache.delete(key);
  }
  scheduleSave();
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
    messageReactionsCache.set(messageId, { channelId, reactions: cachedMessage.reactions });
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
  const list = Array.isArray(msg?.reactions) ? msg.reactions : [];
  messageReactionsCache.set(messageId, { channelId, reactions: list });
  return list;
}

const inFlight = new Map();
const MIN_INLINE_GAP_MS = 100;
let inlineQueue = Promise.resolve();
let lastInlineFetchAt = 0;
let unloaded = false;

async function fetchReactors(channelId, messageId, emoji, throttle) {
  const key = cacheKey(channelId, messageId, emoji);
  const cached = getCached(key);
  if (cached) return cached;
  if (inFlight.has(key)) return inFlight.get(key);

  const run = async () => {
    if (throttle) {
      const gap = MIN_INLINE_GAP_MS - (Date.now() - lastInlineFetchAt);
      if (gap > 0) await phoenix.sleep(gap);
      if (unloaded) throw new Error("unloaded");
    }
    await waitForRateLimit();
    if (unloaded) throw new Error("unloaded");
    if (throttle) lastInlineFetchAt = Date.now();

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
  };

  let task;
  if (throttle) {
    task = inlineQueue.then(run, run);
    inlineQueue = task.catch(() => {});
  } else {
    task = run();
  }

  inFlight.set(key, task);
  try {
    return await task;
  } finally {
    inFlight.delete(key);
  }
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
      accessory?.update?.(ctx.messageId);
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

function formatInlinePart(emoji, users, totalCount, maxUsers) {
  const shown = users.slice(0, maxUsers).map((u) => escapeMarkup(formatUser(u, false)));
  const extra = Math.max(0, totalCount - shown.length);
  const names = shown.join(", ");
  const tail = extra > 0 ? ` +${extra}` : "";
  return `${emojiMarkup(emoji)} ${names}${tail}`;
}

const scannedChannels = new Map();
const channelInFlight = new Map();
const CHANNEL_SCAN_TTL_MS = 2 * 60 * 1000;

// Fetch a batch of messages with reactions around an unseen message so inline works
// on desktop even when Sunbird's accessory context and SQLite cache omit reactions.
async function scanChannelAround(channelId, aroundMessageId) {
  if (!channelId || unloaded) return;
  const now = Date.now();
  const bucket = aroundMessageId ? `${channelId}:${aroundMessageId.slice(0, -3)}` : channelId;
  const last = scannedChannels.get(bucket);
  if (last && now - last < CHANNEL_SCAN_TTL_MS) return;
  if (channelInFlight.has(channelId)) return channelInFlight.get(channelId);

  const run = async () => {
    await waitForRateLimit();
    if (unloaded) return;
    const query = aroundMessageId ? `?around=${aroundMessageId}&limit=50` : "?limit=50";
    const res = await phoenix.discord.get(`/channels/${channelId}/messages${query}`);
    if (res.status === 429) {
      noteRateLimit(res);
      return;
    }
    if (!res.ok) return;
    const messages = res.json();
    if (!Array.isArray(messages)) return;

    scannedChannels.set(bucket, Date.now());
    const toRefresh = [];
    for (const msg of messages) {
      if (!msg?.id) continue;
      const list = Array.isArray(msg.reactions) ? msg.reactions : [];
      messageReactionsCache.set(msg.id, { channelId: msg.channel_id || channelId, reactions: list });
      if (list.length > 0) toRefresh.push(msg.id);
    }
    scheduleSave();
    for (const id of toRefresh) {
      if (unloaded) return;
      accessory?.update?.(id);
    }
  };

  const task = run().catch((err) => {
    phoenix.log.debug("who-reacted channel scan skipped:", err?.message || err);
  });
  channelInFlight.set(channelId, task);
  try {
    await task;
  } finally {
    channelInFlight.delete(channelId);
  }
}

async function loadMessageFromStore(messageId) {
  if (!phoenix.stores?.sql) return null;
  try {
    const padded = messageId.padStart(20, "0");
    const rows = await phoenix.stores.sql(
      "SELECT v FROM messages WHERE k = (SELECT k FROM messages WHERE k GLOB '*:' || ? LIMIT 1)",
      padded,
    );
    const raw = rows?.[0]?.v;
    if (typeof raw !== "string") return null;
    return JSON.parse(raw);
  } catch (err) {
    phoenix.log.warn("who-reacted store lookup failed:", err?.message || err);
    return null;
  }
}

async function resolveMessageReactions(ctx) {
  const cached = messageReactionsCache.get(ctx.messageId);
  if (cached) return cached;

  if (Array.isArray(ctx.message?.reactions)) {
    const channelId = ctx.channelId || ctx.message.channel_id || phoenix.here?.()?.channelId || null;
    const entry = { channelId, reactions: ctx.message.reactions };
    messageReactionsCache.set(ctx.messageId, entry);
    return entry;
  }

  const stored = await loadMessageFromStore(ctx.messageId);
  if (stored && Array.isArray(stored.reactions)) {
    const channelId = ctx.channelId || stored.channel_id || phoenix.here?.()?.channelId || null;
    const entry = { channelId, reactions: stored.reactions };
    messageReactionsCache.set(ctx.messageId, entry);
    return entry;
  }

  const activeChannel = ctx.channelId || stored?.channel_id || phoenix.here?.()?.channelId;
  if (activeChannel) {
    await scanChannelAround(activeChannel, ctx.messageId);
    return messageReactionsCache.get(ctx.messageId) || null;
  }
  return null;
}

accessory = phoenix.ui.addMessageAccessory({
  placement: "content",
  async render(ctx) {
    if (!settings.inlineSummary) return null;
    if (!ctx?.messageId) return null;

    const entry = await resolveMessageReactions(ctx);
    const channelId = entry?.channelId || ctx.channelId || phoenix.here?.()?.channelId;
    const reactions = entry?.reactions;
    if (!channelId || !Array.isArray(reactions) || reactions.length === 0) return null;

    const maxEmojis = Math.max(1, Math.round(settings.maxEmojis));
    const maxUsers = Math.max(1, Math.round(settings.maxUsersPerEmoji));
    const slice = reactions.slice(0, maxEmojis);
    const parts = [];

    for (const reaction of slice) {
      if (unloaded) return null;
      try {
        const users = await fetchReactors(channelId, ctx.messageId, reaction.emoji, true);
        if (users.length > 0) {
          parts.push(formatInlinePart(reaction.emoji, users, reaction.count || users.length, maxUsers));
        }
      } catch (err) {
        if (unloaded) return null;
        phoenix.log.debug("who-reacted inline skipped:", err?.message || err);
      }
    }

    if (parts.length === 0) return null;
    const moreEmojis = reactions.length - slice.length;
    const suffix = moreEmojis > 0 ? ` · +${moreEmojis} more` : "";
    return {
      text: parts.join(" · ") + suffix,
      color: 0xffb5bac1,
      markup: true,
    };
  },
});

function patchReactionAdd(ev) {
  const channelId = ev.channel_id;
  const messageId = ev.message_id;
  const emoji = ev.emoji;
  if (!channelId || !messageId || !emoji) return false;

  const user = ev.member?.user
    ? compactUser({
        id: ev.member.user.id || ev.user_id,
        username: ev.member.user.username,
        global_name: ev.member.nick || ev.member.user.global_name,
      })
    : (ev.user_id ? userCache.get(ev.user_id) : null);

  if (!user) return false;

  const eKey = emojiKey(emoji);
  const msgEntry = messageReactionsCache.get(messageId) || { channelId, reactions: [] };
  const existing = msgEntry.reactions.find((r) => emojiKey(r.emoji) === eKey);
  if (existing) {
    existing.count = (existing.count || 0) + 1;
  } else {
    msgEntry.reactions.push({ count: 1, emoji });
  }
  messageReactionsCache.set(messageId, msgEntry);

  const rKey = cacheKey(channelId, messageId, emoji);
  const cached = reactionCache.get(rKey);
  if (cached && Array.isArray(cached.users)) {
    if (!cached.users.some((u) => u.id === user.id)) {
      cached.users.push(user);
    }
    cached.at = Date.now();
  } else {
    reactionCache.set(rKey, { users: [user], at: Date.now() });
  }
  scheduleSave();
  return true;
}

function patchReactionRemove(ev) {
  const channelId = ev.channel_id;
  const messageId = ev.message_id;
  const emoji = ev.emoji;
  if (!channelId || !messageId || !emoji) return false;

  const msgEntry = messageReactionsCache.get(messageId);
  if (!msgEntry) return false;

  const eKey = emojiKey(emoji);
  const idx = msgEntry.reactions.findIndex((r) => emojiKey(r.emoji) === eKey);
  if (idx !== -1) {
    const next = (msgEntry.reactions[idx].count || 1) - 1;
    if (next <= 0) msgEntry.reactions.splice(idx, 1);
    else msgEntry.reactions[idx].count = next;
  }
  messageReactionsCache.set(messageId, msgEntry);

  const rKey = cacheKey(channelId, messageId, emoji);
  const cached = reactionCache.get(rKey);
  if (cached && Array.isArray(cached.users) && ev.user_id) {
    cached.users = cached.users.filter((u) => u.id !== ev.user_id);
    cached.at = Date.now();
    if (cached.users.length === 0) reactionCache.delete(rKey);
  }
  scheduleSave();
  return true;
}

function onReactionAdd(ev) {
  if (!ev?.channel_id || !ev?.message_id) return;
  if (patchReactionAdd(ev)) {
    accessory?.update?.(ev.message_id);
    return;
  }
  // Fallback when Discord omits member.user (e.g. DMs for an unseen user).
  clearMessageCache(ev.channel_id, ev.message_id, ev.emoji);
  fetchReactionsList(ev.channel_id, ev.message_id, null)
    .then(() => { if (!unloaded) accessory?.update?.(ev.message_id); })
    .catch(() => { if (!unloaded) accessory?.update?.(ev.message_id); });
}

function onReactionRemove(ev) {
  if (!ev?.channel_id || !ev?.message_id) return;
  if (patchReactionRemove(ev)) {
    accessory?.update?.(ev.message_id);
    return;
  }
  clearMessageCache(ev.channel_id, ev.message_id, ev.emoji);
  accessory?.update?.(ev.message_id);
}

function onReactionRemoveAll(ev) {
  if (!ev?.channel_id || !ev?.message_id) return;
  clearMessageCache(ev.channel_id, ev.message_id);
  messageReactionsCache.set(ev.message_id, { channelId: ev.channel_id, reactions: [] });
  scheduleSave();
  accessory?.update?.(ev.message_id);
}

function onReactionRemoveEmoji(ev) {
  if (!ev?.channel_id || !ev?.message_id) return;
  const msgEntry = messageReactionsCache.get(ev.message_id);
  if (msgEntry && ev.emoji) {
    const eKey = emojiKey(ev.emoji);
    msgEntry.reactions = msgEntry.reactions.filter((r) => emojiKey(r.emoji) !== eKey);
    messageReactionsCache.set(ev.message_id, msgEntry);
  }
  reactionCache.delete(cacheKey(ev.channel_id, ev.message_id, ev.emoji));
  scheduleSave();
  accessory?.update?.(ev.message_id);
}

const reactionHandlers = [
  ["messageReactionAdd", onReactionAdd],
  ["messageReactionRemove", onReactionRemove],
  ["messageReactionRemoveAll", onReactionRemoveAll],
  ["messageReactionRemoveEmoji", onReactionRemoveEmoji],
];

for (const [eventName, handler] of reactionHandlers) {
  const sig = phoenix.gateway[eventName];
  if (sig) phoenix.on(sig, handler);
}

phoenix.onUnload(() => {
  unloaded = true;
  reactionCache.clear();
  messageReactionsCache.clear();
  userCache.clear();
  scannedChannels.clear();
  channelInFlight.clear();
  inFlight.clear();
});

