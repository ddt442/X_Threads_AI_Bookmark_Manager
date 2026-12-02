const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

async function setup(initialMode) {
  const dom = new JSDOM(read("dashboard.html"), { runScripts: "outside-only", url: "https://example.com" });
  const { window } = dom;
  const storage = {};
  if (initialMode !== undefined) storage.scrollDismissMode = initialMode;
  const listeners = [];
  window.chrome = {
    storage: {
      local: {
        get: async () => ({ ...storage }),
        set: async (values) => {
          Object.assign(storage, values);
          listeners.forEach((listener) => listener({ scrollDismissMode: { newValue: values.scrollDismissMode } }, "local"));
        }
      },
      onChanged: { addListener: (listener) => listeners.push(listener) }
    }
  };
  const addEventListener = window.document.addEventListener.bind(window.document);
  window.document.addEventListener = (name, listener, options) => {
    if (name !== "DOMContentLoaded") addEventListener(name, listener, options);
  };
  window.eval(read("dashboard.js"));
  await window.setupScrollDismissSettings();
  return { dom, window, storage, listeners, select: window.document.getElementById("cfg-scroll-dismiss-mode") };
}

test("scroll dismiss setting defaults to follow_post, persists both modes and reloads", async (t) => {
  const ctx = await setup();
  t.after(() => ctx.dom.window.close());
  assert.equal(ctx.select.value, "follow_post");
  ctx.select.value = "on_scroll";
  ctx.select.dispatchEvent(new ctx.window.Event("change"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ctx.storage.scrollDismissMode, "on_scroll");
  const reopened = await setup(ctx.storage.scrollDismissMode);
  t.after(() => reopened.dom.window.close());
  assert.equal(reopened.select.value, "on_scroll");
  reopened.select.value = "follow_post";
  reopened.select.dispatchEvent(new reopened.window.Event("change"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reopened.storage.scrollDismissMode, "follow_post");
});

test("scroll dismiss setting reflects external changes and reports storage errors", async (t) => {
  const ctx = await setup("follow_post");
  t.after(() => ctx.dom.window.close());
  ctx.listeners.forEach((listener) => listener({ scrollDismissMode: { newValue: "on_scroll" } }, "local"));
  assert.equal(ctx.select.value, "on_scroll");
  let message = "";
  ctx.window.alert = (text) => { message = text; };
  ctx.window.chrome.storage.local.set = async () => { throw new Error("storage failed"); };
  ctx.select.value = "follow_post";
  ctx.select.dispatchEvent(new ctx.window.Event("change"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ctx.select.value, "on_scroll");
  assert.match(message, /儲存失敗/);
});
