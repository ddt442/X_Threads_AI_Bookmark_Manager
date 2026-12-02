const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

function setup(mode) {
  const dom = new JSDOM(`<!doctype html><body>
    <article data-testid="tweet">
      <a href="/example/status/123"><time></time></a>
      <button data-testid="bookmark"><span>Bookmark</span></button>
      <button data-testid="removeBookmark">Remove Bookmark</button>
    </article>
    <button id="outside">Outside</button>
  </body>`, { url: "https://x.com/home", runScripts: "outside-only" });
  const { window } = dom;
  const messages = [];
  const observers = [];
  const intersections = [];
  const storageListeners = [];
  const storage = { scrollDismissMode: mode };
  let postTop = 100;
  const post = window.document.querySelector("article");
  const bookmark = post.querySelector('[data-testid="bookmark"]');
  post.getBoundingClientRect = () => ({
    top: postTop, bottom: postTop + 300, left: 20, right: 520, width: 500, height: 300
  });
  bookmark.getBoundingClientRect = () => ({
    top: postTop + 100, bottom: postTop + 120, left: 100, right: 140, width: 40, height: 20
  });
  window.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; this.disconnected = false; intersections.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.disconnected = true; }
    notify(isIntersecting) { this.callback([{ target: this.target, isIntersecting }]); }
  };
  const MutationObserver = window.MutationObserver;
  window.MutationObserver = class extends MutationObserver {
    constructor(callback) {
      super(callback);
      observers.push(this);
    }
  };
  window.chrome = {
    storage: {
      local: { get: async () => ({ ...storage }), set: async (values) => Object.assign(storage, values) },
      onChanged: { addListener(listener) { storageListeners.push(listener); } }
    },
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        messages.push(message);
        return message.type === "GET_STATE" ? { categories: ["Test"] } : { ok: true };
      }
    }
  };
  for (const file of ["backfill_utils.js", "bookmark_cleanup_utils.js", "repair_utils.js",
    "selector_healer.js", "capsule_utils.js", "content.js"]) {
    window.eval(fs.readFileSync(path.join(__dirname, "..", file), "utf8"));
  }
  return {
    window, document: window.document, messages, intersections,
    setPostTop(value) { postTop = value; },
    setMode(value) {
      storage.scrollDismissMode = value;
      storageListeners.forEach((listener) => listener({ scrollDismissMode: { newValue: value } }, "local"));
    },
    close() {
      observers.forEach((observer) => observer.disconnect());
      dom.window.close();
    }
  };
}

async function openPicker(ctx) {
  ctx.document.querySelector('[data-testid="bookmark"] span').click();
  await new Promise((resolve) => setImmediate(resolve));
  const pop = ctx.document.querySelector(".xt-bm-popover");
  assert.ok(pop);
  return pop;
}

function pointerDown(ctx, target) {
  target.dispatchEvent(new ctx.window.MouseEvent("pointerdown", { bubbles: true }));
}

test("outside pointer dismisses without consuming clicks or changing scroll; trigger is exempt", async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const pop = await openPicker(ctx);
  const trigger = ctx.document.querySelector('[data-testid="bookmark"]');
  pointerDown(ctx, trigger.firstElementChild);
  assert.equal(pop.isConnected, true);
  pointerDown(ctx, pop.querySelector(".xt-bm-trigger"));
  assert.equal(pop.isConnected, true);
  const outside = ctx.document.querySelector("#outside");
  let clicked = false;
  outside.addEventListener("click", () => { clicked = true; });
  Object.defineProperty(ctx.window, "scrollY", { value: 250, configurable: true });
  const scroll = [ctx.window.scrollX, ctx.window.scrollY];
  pointerDown(ctx, outside);
  outside.click();
  assert.equal(pop.isConnected, false);
  assert.equal(clicked, true);
  assert.deepEqual([ctx.window.scrollX, ctx.window.scrollY], scroll);
});

test("focused input and select lock outside dismissal, including after pointer-induced blur", async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const pop = await openPicker(ctx);
  const select = ctx.document.createElement("select");
  pop.appendChild(select);
  const outside = ctx.document.querySelector("#outside");
  for (const control of [pop.querySelector("input"), select]) {
    control.focus();
    pointerDown(ctx, outside);
    outside.focus();
    outside.click();
    assert.equal(pop.isConnected, true);
  }
  outside.click();
  assert.equal(pop.isConnected, false);
});

for (const method of ["Escape", "close button"]) {
  test(`${method} dismisses a focus-locked picker and clears drawer timers`, async (t) => {
    const ctx = setup();
    t.after(() => ctx.close());
    const pop = await openPicker(ctx);
    const cleared = [];
    const clearTimeout = ctx.window.clearTimeout.bind(ctx.window);
    ctx.window.clearTimeout = (timer) => {
      cleared.push(timer);
      clearTimeout(timer);
    };
    let timer;
    if (method === "Escape") {
      pop.dispatchEvent(new ctx.window.Event("pointerenter"));
      timer = pop.openTimer;
    } else {
      pop.querySelector(".xt-bm-trigger").click();
      pop.dispatchEvent(new ctx.window.Event("pointerleave"));
      timer = pop.closeTimer;
    }
    assert.ok(timer);
    pop.querySelector("input").focus();
    if (method === "Escape") {
      pop.querySelector("input").dispatchEvent(new ctx.window.KeyboardEvent("keydown", {
        key: "Escape", bubbles: true
      }));
    } else {
      pop.querySelector(".xt-bm-close").click();
    }
    assert.equal(pop.isConnected, false);
    assert.ok(cleared.includes(timer));
    await new Promise((resolve) => setTimeout(resolve, 320));
    assert.equal(pop.classList.contains("xt-bm-expanded"), method === "close button");
  });
}

test("native unsave remains a pass-through while dismissing the picker", async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const pop = await openPicker(ctx);
  const unsave = ctx.document.querySelector('[data-testid="removeBookmark"]');
  let received = false;
  unsave.addEventListener("click", () => { received = true; });
  pointerDown(ctx, unsave);
  unsave.click();
  assert.equal(pop.isConnected, false);
  assert.equal(received, true);
  assert.ok(ctx.messages.some((message) => message.type === "NATIVE_UNSAVE_LOCAL"));
});

test("follow_post tracks its post and dismisses when it leaves the viewport", async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const pop = await openPicker(ctx);
  const initialTop = parseFloat(pop.style.top);
  ctx.setPostTop(50);
  ctx.window.dispatchEvent(new ctx.window.Event("scroll"));
  assert.equal(pop.isConnected, true);
  assert.equal(parseFloat(pop.style.top), initialTop - 50);
  ctx.setPostTop(-300);
  ctx.window.dispatchEvent(new ctx.window.Event("scroll"));
  assert.equal(pop.isConnected, false);
  assert.equal(ctx.intersections[0].disconnected, true);
});

test("follow_post uses intersection visibility and protects a focused input", async (t) => {
  const ctx = setup("follow_post");
  t.after(() => ctx.close());
  const pop = await openPicker(ctx);
  pop.querySelector("input").focus();
  ctx.intersections[0].notify(false);
  assert.equal(pop.isConnected, true);
  ctx.document.querySelector("#outside").focus();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pop.isConnected, false);
});

test("on_scroll ignores drawer scrolling and respects focus lock, but dismisses page scrolling", async (t) => {
  const ctx = setup("on_scroll");
  t.after(() => ctx.close());
  const pop = await openPicker(ctx);
  const drawer = pop.querySelector(".xt-bm-drawer-inner");
  drawer.dispatchEvent(new ctx.window.WheelEvent("wheel", { bubbles: true }));
  drawer.dispatchEvent(new ctx.window.Event("scroll", { bubbles: false }));
  assert.equal(pop.isConnected, true);
  const input = pop.querySelector("input");
  input.focus();
  ctx.window.dispatchEvent(new ctx.window.Event("scroll"));
  assert.equal(pop.isConnected, true);
  input.blur();
  ctx.document.body.dispatchEvent(new ctx.window.WheelEvent("wheel", { bubbles: true }));
  assert.equal(pop.isConnected, false);
  assert.equal(ctx.intersections[0].disconnected, true);
});

test("changing stored mode takes effect for an open picker and subsequent pickers", async (t) => {
  const ctx = setup("follow_post");
  t.after(() => ctx.close());
  let pop = await openPicker(ctx);
  ctx.setMode("on_scroll");
  ctx.window.dispatchEvent(new ctx.window.Event("scroll"));
  assert.equal(pop.isConnected, false);
  pop = await openPicker(ctx);
  ctx.window.dispatchEvent(new ctx.window.Event("scroll"));
  assert.equal(pop.isConnected, false);
  ctx.setMode("follow_post");
  pop = await openPicker(ctx);
  ctx.setPostTop(50);
  ctx.window.dispatchEvent(new ctx.window.Event("scroll"));
  assert.equal(pop.isConnected, true);
});
