const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

function setup() {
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
  const MutationObserver = window.MutationObserver;
  window.MutationObserver = class extends MutationObserver {
    constructor(callback) {
      super(callback);
      observers.push(this);
    }
  };
  window.chrome = {
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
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
    window, document: window.document, messages,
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
