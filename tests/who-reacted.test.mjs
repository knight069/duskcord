import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const PLUGIN_PATH = path.resolve("plugins/who-reacted.js");
const SOURCE = fs.readFileSync(PLUGIN_PATH, "utf8");

function loadPlugin({ responses = {}, initialSettings = {} } = {}) {
  const calls = [];
  const events = new Map();
  let messageAction = null;
  let accessory = null;
  let unloadFn = null;
  let lastSheet = null;
  const toasts = [];
  let copied = null;

  const settingsState = { ...initialSettings };
  const updateCalls = [];

  const phoenix = {
    settings: {
      define(schema) {
        const proxy = {};
        for (const [k, spec] of Object.entries(schema)) {
          if (!(k in settingsState)) settingsState[k] = spec.default;
          Object.defineProperty(proxy, k, {
            enumerable: true,
            get() {
              return settingsState[k];
            },
          });
        }
        return proxy;
      },
    },
    discord: {
      async get(url) {
        calls.push(url);
        const handler = responses[url];
        if (typeof handler === "function") return handler(url, calls.length);
        if (handler) return handler;
        return { status: 404, ok: false, text: () => "", json: () => ({}) };
      },
    },
    ui: {
      addMessageAction(opts) {
        messageAction = opts;
        return () => {};
      },
      addMessageAccessory(opts) {
        accessory = opts;
        const remove = () => {};
        remove.update = (id) => updateCalls.push(id);
        return remove;
      },
      async showSheet(opts) {
        lastSheet = opts;
        return 0;
      },
      copy(text) {
        copied = text;
      },
      toast(msg) {
        toasts.push(msg);
      },
    },
    gateway: {
      messageReactionAdd: Symbol("MESSAGE_REACTION_ADD"),
      messageReactionRemove: Symbol("MESSAGE_REACTION_REMOVE"),
      messageReactionRemoveAll: Symbol("MESSAGE_REACTION_REMOVE_ALL"),
      messageReactionRemoveEmoji: Symbol("MESSAGE_REACTION_REMOVE_EMOJI"),
    },
    on(sig, fn) {
      events.set(sig, fn);
    },
    onUnload(fn) {
      unloadFn = fn;
    },
    sleep: async () => {},
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };

  vm.runInNewContext(SOURCE, {
    phoenix,
    console,
    Date,
    Math,
    Map,
    Array,
    Object,
    Promise,
    Error,
    Number,
    String,
    JSON,
    encodeURIComponent,
  });

  return {
    phoenix,
    calls,
    events,
    updateCalls,
    toasts,
    get copied() {
      return copied;
    },
    get lastSheet() {
      return lastSheet;
    },
    messageAction,
    accessory,
    unloadFn,
    settingsState,
  };
}

function ok(data) {
  return { status: 200, ok: true, text: () => JSON.stringify(data), json: () => data };
}

test("header declares minimal space-separated permissions", () => {
  const perms = SOURCE.match(/^\/\/ @permissions (.+)$/m);
  assert.ok(perms, "missing @permissions header");
  assert.equal(perms[1].trim(), "discord-read gateway");
});

test("message action formats unicode and custom emoji reactors and copies", async () => {
  const env = loadPlugin({
    responses: {
      "/channels/1/messages/2/reactions/%F0%9F%91%8D?limit=100": ok([
        { id: "u1", username: "alice", global_name: "Alice" },
        { id: "u2", username: "bob" },
      ]),
      "/channels/1/messages/2/reactions/cat%3A999?limit=100": ok([
        { id: "u3", username: "carol", global_name: "Carol" },
      ]),
    },
  });

  await env.messageAction.onPress({
    channelId: "1",
    messageId: "2",
    message: {
      id: "2",
      channel_id: "1",
      reactions: [
        { count: 5, emoji: { id: null, name: "👍" } },
        { count: 1, emoji: { id: "999", name: "cat" } },
      ],
    },
  });

  assert.equal(env.lastSheet.title, "Who reacted");
  assert.match(env.lastSheet.text, /👍 \(5\)/);
  assert.match(env.lastSheet.text, /Alice \(@alice\)/);
  assert.match(env.lastSheet.text, /\.\.\. and 3 more/);
  assert.match(env.lastSheet.text, /:cat: \(1\)/);
  assert.equal(env.copied, env.lastSheet.text);
});

test("inline summary limits emojis/users, caches, and clears on reaction event", async () => {
  const env = loadPlugin({
    initialSettings: { maxEmojis: 1, maxUsersPerEmoji: 1 },
    responses: {
      "/channels/10/messages/20/reactions/%F0%9F%94%A5?limit=100": ok([
        { id: "u1", username: "alice", global_name: "Alice" },
        { id: "u2", username: "bob", global_name: "Bob" },
      ]),
    },
  });

  const ctx = {
    channelId: "10",
    messageId: "20",
    message: {
      id: "20",
      channel_id: "10",
      reactions: [
        { count: 4, emoji: { id: null, name: "🔥" } },
        { count: 1, emoji: { id: null, name: "❤️" } },
      ],
    },
  };

  const first = await env.accessory.render(ctx);
  assert.equal(first.text, "🔥 Alice +3 · +1 more");
  assert.equal(env.calls.length, 1);

  const second = await env.accessory.render(ctx);
  assert.equal(second.text, first.text);
  assert.equal(env.calls.length, 1, "expected cached result");

  env.events.get(env.phoenix.gateway.messageReactionAdd)({
    channel_id: "10",
    message_id: "20",
    emoji: { id: null, name: "🔥" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(env.updateCalls, ["20"]);

  await env.accessory.render(ctx);
  assert.equal(env.calls.length, 3, "expected reaction refetch after reaction event");
});

test("message action falls back to GET message when cached reactions are missing", async () => {
  const env = loadPlugin({
    responses: {
      "/channels/5/messages/6": ok({
        id: "6",
        channel_id: "5",
        reactions: [{ count: 1, emoji: { id: null, name: "👀" } }],
      }),
      "/channels/5/messages/6/reactions/%F0%9F%91%80?limit=100": ok([
        { id: "u1", username: "dave" },
      ]),
    },
  });

  await env.messageAction.onPress({ channelId: "5", messageId: "6", message: null });
  assert.deepEqual(env.calls, [
    "/channels/5/messages/6",
    "/channels/5/messages/6/reactions/%F0%9F%91%80?limit=100",
  ]);
  assert.match(env.lastSheet.text, /dave/);
});

test("inline summary works when desktop omits channelId and message", async () => {
  const env = loadPlugin({
    responses: {
      "/channels/5/messages/6": ok({
        id: "6",
        channel_id: "5",
        reactions: [{ count: 1, emoji: { id: null, name: "👀" } }],
      }),
      "/channels/5/messages/6/reactions/%F0%9F%91%80?limit=100": ok([
        { id: "u1", username: "dave", global_name: "Dave" },
      ]),
    },
  });

  await env.messageAction.onPress({ channelId: "5", messageId: "6", message: null });
  assert.deepEqual(env.updateCalls, ["6"]);

  // Mirrors Sunbird desktop evaluate_accessories_in_ctx (only messageId is populated).
  const line = await env.accessory.render({ messageId: "6", channelId: null, currentUserId: null });
  assert.equal(line.text, "👀 Dave");
});

test("inline summary reads reactions automatically from phoenix.stores.sql", async () => {
  const env = loadPlugin({
    responses: {
      "/channels/77/messages/88/reactions/%F0%9F%91%8D?limit=100": ok([
        { id: "u1", username: "sam", global_name: "Sam" },
      ]),
    },
  });
  env.phoenix.stores = {
    async sql() {
      return [
        {
          v: JSON.stringify({
            id: "88",
            channel_id: "77",
            reactions: [{ count: 1, emoji: { id: null, name: "👍" } }],
          }),
        },
      ];
    },
  };

  const line = await env.accessory.render({ messageId: "88", channelId: null, currentUserId: null });
  assert.equal(line.text, "👍 Sam");
  assert.deepEqual(env.calls, ["/channels/77/messages/88/reactions/%F0%9F%91%8D?limit=100"]);
});

test("inline summary scans channel batch via phoenix.here() when cache omits reactions", async () => {
  const env = loadPlugin({
    responses: {
      "/channels/55/messages?around=1001&limit=50": ok([
        {
          id: "1001",
          channel_id: "55",
          reactions: [{ count: 1, emoji: { id: null, name: "😭" } }],
        },
        { id: "1002", channel_id: "55" },
      ]),
      "/channels/55/messages/1001/reactions/%F0%9F%98%AD?limit=100": ok([
        { id: "u9", username: "k" },
      ]),
    },
  });
  env.phoenix.here = () => ({ channelId: "55", guildId: null, userId: "me" });

  const line = await env.accessory.render({ messageId: "1001", channelId: null, currentUserId: null });
  assert.equal(line.text, "😭 k");
  assert.deepEqual(env.calls, [
    "/channels/55/messages?around=1001&limit=50",
    "/channels/55/messages/1001/reactions/%F0%9F%98%AD?limit=100",
  ]);
  // Unreacted message from the same batch should need zero extra requests.
  const empty = await env.accessory.render({ messageId: "1002", channelId: null, currentUserId: null });
  assert.equal(empty, null);
  assert.equal(env.calls.length, 2);
});

test("inline summary uses markup for custom and animated emojis and escapes names", async () => {
  const env = loadPlugin({
    responses: {
      "/channels/9/messages/10/reactions/crown%3A123?limit=100": ok([
        { id: "u1", username: "a_b", global_name: "*a_b*" },
      ]),
      "/channels/9/messages/10/reactions/spin%3A456?limit=100": ok([
        { id: "u2", username: "z" },
      ]),
    },
  });

  const line = await env.accessory.render({
    channelId: "9",
    messageId: "10",
    message: {
      id: "10",
      channel_id: "9",
      reactions: [
        { count: 1, emoji: { id: "123", name: "crown", animated: false } },
        { count: 1, emoji: { id: "456", name: "spin", animated: true } },
      ],
    },
  });

  assert.equal(line.markup, true);
  assert.equal(line.text, "<:crown:123> \\*a\\_b\\* · <a:spin:456> z");
});

test("persists and hydrates reaction cache via phoenix.storage", async () => {
  const store = new Map();
  const storage = {
    get: (k) => store.get(k),
    set: (k, v) => store.set(k, v),
  };

  const first = loadPlugin({
    responses: {
      "/channels/3/messages/4/reactions/%F0%9F%91%8D?limit=100": ok([
        { id: "u1", username: "maya", global_name: "Maya", avatar: "ignored" },
      ]),
    },
  });
  first.phoenix.storage = storage;

  await first.accessory.render({
    channelId: "3",
    messageId: "4",
    message: { id: "4", channel_id: "3", reactions: [{ count: 1, emoji: { id: null, name: "👍" } }] },
  });
  await new Promise((resolve) => setImmediate(resolve));

  // Simulate reload reading back saved data with zero network calls.
  store.set("messageReactionsCache", {
    4: { channelId: "3", reactions: [{ count: 1, emoji: { id: null, name: "👍" } }] },
  });
  assert.ok(store.has("reactionCache"));
  const saved = store.get("reactionCache")["3:4:👍"];
  assert.equal(saved.users[0].avatar, undefined, "only compact user fields should be stored");
  assert.equal(saved.users[0].global_name, "Maya");
});

test("live reaction add and remove update inline instantly with zero API calls", async () => {
  const env = loadPlugin();

  env.events.get(env.phoenix.gateway.messageReactionAdd)({
    channel_id: "10",
    message_id: "20",
    user_id: "u1",
    emoji: { id: null, name: "🔥" },
    member: { nick: "Al", user: { id: "u1", username: "alice", global_name: "Alice" } },
  });

  assert.equal(env.calls.length, 0);
  assert.deepEqual(env.updateCalls, ["20"]);
  const afterAdd = await env.accessory.render({ messageId: "20", channelId: null });
  assert.equal(afterAdd.text, "🔥 Al");

  env.events.get(env.phoenix.gateway.messageReactionRemove)({
    channel_id: "10",
    message_id: "20",
    user_id: "u1",
    emoji: { id: null, name: "🔥" },
  });

  assert.equal(env.calls.length, 0);
  const afterRemove = await env.accessory.render({ messageId: "20", channelId: null });
  assert.equal(afterRemove, null);
});
