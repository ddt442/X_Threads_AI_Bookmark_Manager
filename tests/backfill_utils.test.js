const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const {
  detectThreadsSavedFolders,
  extractThreadsFolderPath,
  getThreadsFolderForUrl,
  isSavedPath,
  resolveXDetailIdentity
} = require("../backfill_utils");

test("Threads folder helpers accept saved folder routes and ignore the all-items view", () => {
  const dom = new JSDOM(`
    <nav>
      <a href="/saved">已儲存</a>
      <a href="/saved/folder/all">Saved</a>
      <a href="/saved/folder/42">設計靈感</a>
      <a href="https://www.threads.com/saved/folder/84/">旅行研究</a>
      <a href="/@author/post/abc">not a folder</a>
    </nav>
  `, { url: "https://www.threads.com/saved" });

  const folders = detectThreadsSavedFolders(dom.window.document, dom.window.location.href);
  assert.deepEqual(folders.map(({ id, name, path }) => ({ id, name, path })), [
    { id: "42", name: "設計靈感", path: "/saved/folder/42" },
    { id: "84", name: "旅行研究", path: "/saved/folder/84" }
  ]);
  assert.equal(isSavedPath("threads", "/saved/folder/42"), true);
  assert.equal(isSavedPath("threads", "/saved/folder/42/post/99"), false);
  assert.equal(extractThreadsFolderPath("/saved/folder/42/"), "/saved/folder/42");
  assert.equal(getThreadsFolderForUrl(dom.window.document, "https://www.threads.com/saved/folder/42").name, "設計靈感");
});

test("X detail fallback waits for explicit main-post permission and preserves mismatched identities", () => {
  const lagging = new JSDOM(`
    <article data-testid="tweet">
      <a href="/detail_user">Detail User</a>
      <div>Post body rendered before its permalink link</div>
    </article>
  `).window.document.querySelector("article");

  assert.match(
    resolveXDetailIdentity(lagging, "https://x.com/detail_user/status/456", false).error,
    /permalink/
  );
  assert.deepEqual(
    resolveXDetailIdentity(lagging, "https://x.com/detail_user/status/456", true),
    {
      postId: "456",
      url: "https://x.com/detail_user/status/456",
      author: "@detail_user"
    }
  );

  const quote = new JSDOM(`
    <article><a href="/quoted_user/status/999">Quote</a></article>
  `).window.document.querySelector("article");
  assert.equal(
    resolveXDetailIdentity(quote, "https://x.com/detail_user/status/456", true).postId,
    "999"
  );
});
