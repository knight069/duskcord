import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const SOURCE = fs.readFileSync(path.resolve("plugins/mutual-group-dms.js"), "utf8");

function loadPlugin({ responses = {}, desktop = true } = {}) {
  const calls = [];
  const toasts = [];
  const openedUrls = [];
  let menuAction = null;
  let profileTab = null;
  let lastPage = null;
  let copied = null;

  const phoenix = {
    discord: {
      async get(url) {
        calls.push(url);
        return responses[url] || { status: 404, ok: false, json: () => ({}) };
      },
    },
    ui: {
      openPage(opts) {
        lastPage = opts;
        return { close() {} };
      },
      copy(text) {
        copied = text;
      },
      toast(msg) {
        toasts.push(msg);
      },
      openUrl(url) {
        openedUrls.push(url);
      },
      ...(desktop
        ? {
            addMenuAction(opts) {
              menuAction = opts;
              return () => {};
            },
          }
        : {
            addProfileTab(opts) {
              profileTab = opts;
              return () => {};
            },
          }),
    },
    onUnload() {},
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };

  vm.runInNewContext(SOURCE, { phoenix, Date, Array, Boolean, Error });

  return {
    calls,
    toasts,
    openedUrls,
    menuAction,
    profileTab,
    get lastPage() {
      return lastPage;
    },
    get copied() {
      return copied;
    },
  };
}

function ok(data) {
  return { status: 200, ok: true, json: () => data };
}

test("header declares minimal discord-read permission", () => {
  const perms = SOURCE.match(/^\/\/ @permissions (.+)$/m);
  assert.ok(perms);
  assert.equal(perms[1].trim(), "discord-read");
});

test("desktop menu action filters shared group DMs and opens group link", async () => {
  const env = loadPlugin({
    desktop: true,
    responses: {
      "/users/@me/channels": ok([
        { id: "dm1", type: 1, recipients: [{ id: "u1", username: "alice" }] },
        {
          id: "g1",
          type: 3,
          name: "Weekend Squad",
          recipients: [
            { id: "u1", username: "alice" },
            { id: "u2", username: "bob" },
          ],
        },
        {
          id: "g2",
          type: 3,
          name: null,
          recipients: [
            { id: "u1", global_name: "Alice", username: "alice" },
            { id: "u3", username: "carol" },
          ],
        },
        {
          id: "g3",
          type: 3,
          name: "Other Group",
          recipients: [{ id: "u9", username: "dave" }],
        },
      ]),
    },
  });

  assert.equal(env.menuAction.visible({ userId: "me", currentUserId: "me" }), false);
  assert.equal(env.menuAction.visible({ userId: "u1", currentUserId: "me" }), true);

  env.menuAction.onPress({ userId: "u1" });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(env.lastPage.title, "Mutual Groups (2)");
  assert.equal(env.lastPage.sections[0].title, "Weekend Squad (3 members)");
  assert.equal(env.lastPage.sections[1].title, "Alice, carol (3 members)");

  env.lastPage.sections[0].buttons[0].onPress();
  assert.deepEqual(env.openedUrls, ["discord://-/channels/@me/g1"]);

  env.lastPage.sections[0].buttons[1].onPress();
  assert.equal(env.copied, "https://discord.com/channels/@me/g1");

  env.lastPage.sections[0].buttons[2].onPress();
  assert.equal(env.copied, "g1");
  assert.equal(env.calls.length, 1);
});

test("mobile fallback registers profile tab", async () => {
  const env = loadPlugin({
    desktop: false,
    responses: {
      "/users/@me/channels": ok([
        { id: "g1", type: 3, name: "Chill", recipients: [{ id: "u1", username: "alice" }] },
      ]),
    },
  });

  const blocks = await env.profileTab.render({ userId: "u1" });
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].title, "Chill");
  assert.equal(blocks[0].subtitle, "2 members");
});
