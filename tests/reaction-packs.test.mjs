import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const SOURCE = fs.readFileSync(path.resolve("plugins/reaction-packs.js"), "utf8");

function loadPlugin({ guildId = "g1", channelId = "c1", getHandler, postHandler, putHandler, fetchHandler, chooseIndex = 0 } = {}) {
  const commands = new Map();
  const calls = [];
  const toasts = [];
  const replies = [];
  const storageMap = new Map();
  let messageAction = null;
  let lastSheet = null;

  const phoenix = {
    settings: {
      define(schema) {
        const out = {};
        for (const [k, s] of Object.entries(schema)) out[k] = s.default;
        return out;
      },
    },
    storage: {
      get: (k) => storageMap.get(k),
      set: (k, v) => storageMap.set(k, v),
    },
    here: () => ({ guildId, channelId, userId: "me" }),
    commands: {
      register(opts) {
        commands.set(opts.name, opts);
        return () => {};
      },
    },
    discord: {
      async get(url) {
        calls.push({ method: "GET", url });
        return getHandler ? getHandler(url) : { status: 404, ok: false, json: () => ({}) };
      },
      async post(url, body) {
        calls.push({ method: "POST", url, body });
        return postHandler ? postHandler(url, body, calls.length) : { status: 201, ok: true, json: () => ({}) };
      },
      async put(url, body) {
        calls.push({ method: "PUT", url, body });
        return putHandler ? putHandler(url, body, calls.length) : { status: 204, ok: true, json: () => ({}) };
      },
    },
    async fetch(url) {
      calls.push({ method: "FETCH", url });
      return fetchHandler ? fetchHandler(url) : { status: 404, ok: false, bytes: () => new Uint8Array() };
    },
    ui: {
      addMessageAction(opts) {
        messageAction = opts;
        return () => {};
      },
      async choose() {
        return chooseIndex;
      },
      async showSheet(opts) {
        lastSheet = opts;
        return 0;
      },
      toast(msg) {
        toasts.push(msg);
      },
    },
    sleep: async () => {},
    onUnload() {},
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };

  vm.runInNewContext(SOURCE, {
    phoenix,
    Set,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    encodeURIComponent,
  });

  return {
    commands,
    calls,
    toasts,
    replies,
    storageMap,
    messageAction,
    get lastSheet() {
      return lastSheet;
    },
  };
}

test("header declares minimal discord http permissions", () => {
  const perms = SOURCE.match(/^\/\/ @permissions (.+)$/m);
  assert.ok(perms);
  assert.equal(perms[1].trim(), "discord http");
});

test("clone-emoji fetches custom and unicode emojis via response.bytes()", async () => {
  let seq = 0;
  const env = loadPlugin({
    fetchHandler: (url) => {
      if (url.includes("cdn.discordapp.com/emojis/123.gif")) {
        return { status: 200, ok: true, bytes: () => new Uint8Array([0x4d, 0x61, 0x6e]) };
      }
      if (url.includes("twemoji") && url.includes("1f62d.png")) {
        return { status: 200, ok: true, bytes: () => new Uint8Array([0x4d, 0x61, 0x6e]) };
      }
      return { status: 404, ok: false, bytes: () => new Uint8Array() };
    },
    postHandler: (_url, body) => {
      seq++;
      return {
        status: 201,
        ok: true,
        json: () => ({ id: `e${seq}`, name: body.name, animated: body.image.startsWith("data:image/gif") }),
      };
    },
  });

  const replies = [];
  await env.commands.get("clone-emoji").execute("", {
    options: { prefix: "spin", count: 1, emoji: "<a:spin:123>" },
    reply: (msg) => replies.push(msg),
  });
  await env.commands.get("clone-emoji").execute("", {
    options: { prefix: "cry", count: 1, emoji: "😭" },
    reply: (msg) => replies.push(msg),
  });

  assert.equal(env.calls[0].method, "FETCH");
  assert.match(env.calls[0].url, /cdn\.discordapp\.com\/emojis\/123\.gif/);
  assert.equal(env.calls[1].body.image, "data:image/gif;base64,TWFu");
  assert.equal(env.calls[2].method, "FETCH");
  assert.match(env.calls[2].url, /twemoji.*1f62d\.png/);
  assert.equal(env.calls[3].body.image, "data:image/png;base64,TWFu");
});

test("clone-emoji has no attachment option and resolves :name: in current server", async () => {
  const opts = loadPlugin().commands.get("clone-emoji").options;
  assert.equal(opts.some((o) => o.type === "attachment"), false);

  const env = loadPlugin({
    getHandler: (url) => {
      if (url === "/guilds/g1/emojis") {
        return { status: 200, ok: true, json: () => [{ id: "777", name: "seen", animated: false }] };
      }
      return { status: 404, ok: false, json: () => ({}) };
    },
    fetchHandler: () => ({ status: 200, ok: true, bytes: () => new Uint8Array([0x4d, 0x61, 0x6e]) }),
    postHandler: (_url, body) => ({
      status: 201,
      ok: true,
      json: () => ({ id: "e1", name: body.name, animated: false }),
    }),
  });

  const replies = [];
  await env.commands.get("clone-emoji").execute("", {
    options: { prefix: "seen", count: 1, emoji: ":seen:" },
    reply: (msg) => replies.push(msg),
  });

  assert.equal(env.calls[0].url, "/guilds/g1/emojis");
  assert.equal(env.calls[1].url, "https://cdn.discordapp.com/emojis/777.png?size=128&quality=lossless");
  assert.equal(env.calls[2].url, "/guilds/g1/emojis");
  assert.match(replies[0], /Uploaded 1\/1/);
});

test("clone-image base64-encodes file, uploads numbered emojis, and saves pack", async () => {
  let seq = 0;
  const env = loadPlugin({
    postHandler: () => {
      seq++;
      return {
        status: 201,
        ok: true,
        json: () => ({ id: `e${seq}`, name: `cope_${seq}`, animated: false }),
      };
    },
  });

  const replies = [];
  await env.commands.get("clone-image").execute("", {
    options: {
      prefix: "Cope!",
      count: 2,
      file: {
        filename: "emote.png",
        contentType: "image/png",
        data: new Uint8Array([0x4d, 0x61, 0x6e]), // "Man" -> "TWFu"
      },
    },
    reply: (msg) => replies.push(msg),
  });

  assert.equal(env.calls.length, 2);
  assert.equal(env.calls[0].url, "/guilds/g1/emojis");
  assert.equal(env.calls[0].body.name, "cope_1");
  assert.equal(env.calls[0].body.image, "data:image/png;base64,TWFu");
  assert.equal(env.calls[1].body.name, "cope_2");
  assert.deepEqual(JSON.parse(JSON.stringify(env.storageMap.get("packs"))), {
    cope: [
      { id: "e1", name: "cope_1", animated: false },
      { id: "e2", name: "cope_2", animated: false },
    ],
  });
  assert.match(replies[0], /Uploaded 2\/2/);
});

test("message action reacts with saved pack and retries once on 429", async () => {
  let attempts = 0;
  const env = loadPlugin({
    putHandler: () => {
      attempts++;
      if (attempts === 1) {
        return { status: 429, ok: false, json: () => ({ retry_after: 0.5 }) };
      }
      return { status: 204, ok: true, json: () => ({}) };
    },
  });

  env.storageMap.set("packs", {
    cope: [
      { id: "11", name: "cope_1", animated: false },
      { id: "22", name: "cope_2", animated: false },
    ],
  });

  assert.equal(env.messageAction.visible(), true);
  await env.messageAction.onPress({ channelId: "c9", messageId: "m9" });

  assert.equal(env.calls.length, 3);
  assert.equal(env.calls[0].url, "/channels/c9/messages/m9/reactions/cope_1%3A11/@me");
  assert.equal(env.calls[2].url, "/channels/c9/messages/m9/reactions/cope_2%3A22/@me");
  assert.equal(env.toasts[0], 'Reacted 2/2 from "cope"');
});

test("save-pack parses mixed unicode and custom picker emojis and reacts with both", async () => {
  const env = loadPlugin();
  const replies = [];
  env.commands.get("save-pack").execute("", {
    options: {
      name: "Mix",
      emojis: "👍 <:crown:123> <a:spin:456> 🔥",
    },
    reply: (msg) => replies.push(msg),
  });

  assert.deepEqual(JSON.parse(JSON.stringify(env.storageMap.get("packs"))), {
    mix: [
      { id: null, name: "👍", animated: false },
      { id: "123", name: "crown", animated: false },
      { id: "456", name: "spin", animated: true },
      { id: null, name: "🔥", animated: false },
    ],
  });
  assert.match(replies[0], /Saved 4 emoji/);

  await env.messageAction.onPress({ channelId: "c1", messageId: "m1" });
  assert.deepEqual(
    env.calls.map((c) => c.url),
    [
      "/channels/c1/messages/m1/reactions/%F0%9F%91%8D/@me",
      "/channels/c1/messages/m1/reactions/crown%3A123/@me",
      "/channels/c1/messages/m1/reactions/spin%3A456/@me",
      "/channels/c1/messages/m1/reactions/%F0%9F%94%A5/@me",
    ],
  );
});

test("delete-pack removes only local pack entry", () => {
  const env = loadPlugin();
  env.storageMap.set("packs", { cope: [{ id: "1", name: "cope_1" }] });
  const replies = [];
  env.commands.get("delete-pack").execute("", {
    options: { name: "cope" },
    reply: (msg) => replies.push(msg),
  });
  assert.deepEqual(env.storageMap.get("packs"), {});
  assert.match(replies[0], /Removed local pack/);
});
