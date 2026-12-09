(function (root, factory) {
  const utils = factory();
  root.XTBackfillUtils = utils;
  if (typeof module !== "undefined" && module.exports) module.exports = utils;
})(globalThis, function () {
  "use strict";

  const RESERVED_IG_NAMES = new Set([
    "explore", "reels", "direct", "accounts", "saved", "p", "reel",
    "stories", "notifications", "emails", "about", "developer"
  ]);

  function platformForHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    if (host === "x.com" || host === "twitter.com") return "x";
    if (host === "threads.com" || host === "www.threads.com" ||
        host === "threads.net" || host === "www.threads.net") return "threads";
    if (host === "www.instagram.com") return "instagram";
    return "";
  }

  function isInstagramUsername(value) {
    const username = String(value || "").replace(/^@/, "");
    return /^[A-Za-z0-9._]{1,30}$/.test(username) &&
      !RESERVED_IG_NAMES.has(username.toLowerCase());
  }

  function isSavedPath(platform, value) {
    let url;
    try {
      url = new URL(value, "https://placeholder.invalid");
    } catch {
      return false;
    }
    if (url.origin !== "https://placeholder.invalid" &&
        platformForHost(url.hostname) !== platform) return false;
    const pathname = url.pathname;
    if (platform === "x") return /^\/i\/(?:history|bookmarks)\/?$/.test(pathname);
    if (platform === "threads") {
      return pathname === "/saved" || pathname === "/saved/" ||
        /^\/saved\/folder\/[^/]+\/?$/.test(pathname);
    }
    if (platform === "instagram") {
      const username = pathname.split("/")[1];
      return isInstagramUsername(username) && /^\/[^/]+\/saved(?:\/|$)/.test(pathname);
    }
    return false;
  }

  function normalizeThreadsFolderName(value) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
  }

  function extractThreadsFolderPath(value, baseUrl = "https://www.threads.com/saved") {
    try {
      const url = new URL(value, baseUrl);
      if (platformForHost(url.hostname) !== "threads" ||
          !/^\/saved\/folder\/[^/]+\/?$/.test(url.pathname)) return "";
      return url.pathname.replace(/\/$/, "");
    } catch {
      return "";
    }
  }

  function detectThreadsSavedFolders(root, currentUrl = "https://www.threads.com/saved") {
    const links = root?.querySelectorAll?.('nav a[href], aside a[href], [role="navigation"] a[href], a[href]') || [];
    const folders = new Map();
    for (const link of links) {
      const rawHref = link.getAttribute?.("href") || link.href || "";
      const path = extractThreadsFolderPath(rawHref, currentUrl);
      if (!path) continue;
      const aria = link.getAttribute?.("aria-label") || link.getAttribute?.("title") || "";
      const rawName = link.innerText || link.textContent || aria;
      const name = normalizeThreadsFolderName(rawName);
      if (!name || /^(?:已儲存|Saved|All)$/i.test(name)) continue;
      const url = new URL(path, currentUrl);
      folders.set(path, { id: path.split("/").pop(), name, path, url: url.href });
    }
    return [...folders.values()];
  }

  function getThreadsFolderForUrl(root, currentUrl = "https://www.threads.com/saved") {
    const path = extractThreadsFolderPath(currentUrl);
    if (!path) return null;
    return detectThreadsSavedFolders(root, currentUrl).find((folder) => folder.path === path) ||
      { id: path.split("/").pop(), path, name: "", url: currentUrl };
  }

  function canonicalSavedUrl(platform, username = "", hostname = "") {
    if (platform === "x") return "https://x.com/i/history";
    if (platform === "threads") return "https://www.threads.com/saved";
    if (platform === "instagram" && isInstagramUsername(username)) {
      return `https://www.instagram.com/${encodeURIComponent(username.replace(/^@/, ""))}/saved/all-posts/`;
    }
    if (!platform && hostname) {
      const detectedPlatform = platformForHost(hostname);
      return canonicalSavedUrl(detectedPlatform, username);
    }
    return "";
  }

  function extractXPostIdentity(article, detailUrl = "", permalinkSelector = 'a[href*="/status/"]') {
    if (!article) return { error: "tweet article" };
    const timeLink = article.querySelector?.("time")?.closest?.('a[href*="/status/"]');
    const links = [...(detailUrl ? [{ href: detailUrl }] : []), ...(timeLink ? [timeLink] : []),
      ...(article.querySelectorAll?.(permalinkSelector) || [])];
    let post = null;
    for (const link of links) {
      const owner = link.closest?.("article");
      if (owner && owner !== article) continue;
      try {
        const url = new URL(link.href || link.getAttribute?.("href"), "https://x.com");
        if (/\/status\/\d+\/(?:analytics|likes|retweets|reposts|quotes)(?:\/|$)/.test(url.pathname)) continue;
        const match = url.pathname.match(/^\/([^/]+)\/status\/(\d+)(?:\/|$)/);
        if (platformForHost(url.hostname) !== "x" || !match) continue;
        post = { postId: match[2], url: `https://x.com/${match[1]}/status/${match[2]}`,
          author: match[1].toLowerCase() === "i" ? "" : `@${match[1]}` };
        break;
      } catch {
        continue;
      }
    }
    if (!post) return { error: "status permalink" };
    if (!post.author) {
      const username = article.querySelector?.('[data-testid="User-Name"]');
      const text = username?.innerText || username?.textContent || "";
      const handle = text.match(/(?:^|\s)@([A-Za-z0-9_]{1,15})(?![A-Za-z0-9_])/);
      if (handle) post.author = `@${handle[1]}`;
      if (!post.author) {
        for (const link of username?.querySelectorAll?.('a[href^="/"]') || []) {
          const match = (link.getAttribute("href") || "").match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
          if (match) { post.author = `@${match[1]}`; break; }
        }
      }
    }
    if (!post.author) return { ...post, error: "author" };
    return post;
  }

  function resolveXDetailIdentity(article, detailUrl = "", fallbackAllowed = false, permalinkSelector = 'a[href*="/status/"]') {
    const identity = extractXPostIdentity(article, "", permalinkSelector);
    let detail;
    try {
      detail = new URL(detailUrl);
    } catch {
      return identity;
    }
    if (platformForHost(detail.hostname) !== "x") return identity;
    const match = detail.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)\/?$/);
    if (!match || identity.postId && identity.postId !== match[2]) return identity;
    if (!fallbackAllowed && identity.error) return identity;
    return extractXPostIdentity(article, detail.href, permalinkSelector);
  }

  function createEmptyScanBrake() {
    let emptyCycles = 0;
    return {
      record(parsedCount, afterScroll) {
        if (parsedCount > 0) emptyCycles = 0;
        else if (afterScroll) emptyCycles++;
        return emptyCycles >= 3;
      }
    };
  }

  // Service workers have no DOM, so the self-check builds a tiny tree with the same query API.
  function buildDiagnosticTree(spec, parent = null) {
    const node = {
      tag: spec.tag.toUpperCase(), tagName: spec.tag.toUpperCase(), attrs: spec.attrs || {}, parent,
      text: spec.text || "", children: [],
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
      get href() { return this.attrs.href || ""; },
      get src() { return this.attrs.src || ""; },
      get poster() { return this.attrs.poster || ""; },
      get innerText() { return this.text || this.children.map(child => child.innerText).join(" "); },
      get textContent() { return this.innerText; },
      matches(selector) {
        return selector.split(",").some(part => {
          const chain = part.trim().split(/\s+/);
          const last = chain.pop();
          if (!compoundMatches(this, last)) return false;
          let ancestor = this.parent;
          while (chain.length && ancestor) {
            if (compoundMatches(ancestor, chain[chain.length - 1])) chain.pop();
            ancestor = ancestor.parent;
          }
          return !chain.length;
        });
      },
      closest(selector) {
        for (let cur = this; cur; cur = cur.parent) if (cur.matches(selector)) return cur;
        return null;
      },
      querySelectorAll(selector) {
        const found = [];
        const walk = (n) => n.children.forEach(child => { if (child.matches(selector)) found.push(child); walk(child); });
        walk(this);
        return found;
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    };
    node.children = (spec.children || []).map(child => buildDiagnosticTree(child, node));
    return node;
  }

  function compoundMatches(node, compound) {
    const tag = compound.match(/^[a-z]+/i)?.[0];
    if (tag && node.tag !== tag.toUpperCase()) return false;
    for (const [, name, op, value] of compound.matchAll(/\[([\w-]+)(?:([*^]?=)"([^"]*)")?\]/g)) {
      const actual = node.getAttribute(name);
      if (actual === null) return false;
      if (op === "=" && actual !== value) return false;
      if (op === "*=" && !actual.includes(value)) return false;
      if (op === "^=" && !actual.startsWith(value)) return false;
    }
    return true;
  }

  function checkXPlainArticleExtraction() {
    const el = (tag, attrs, children, text) => ({ tag, attrs, children, text });
    const article = buildDiagnosticTree(el("li", {}, [el("ul", {}, [el("article", {}, [
      el("div", {}, [
        el("img", { src: "https://pbs.twimg.com/profile_images/1/a.jpg" }),
        el("a", { href: "/plain_user" }, [], "Plain User")
      ]),
      el("div", { dir: "auto" }, [], "Plain tweet body"),
      el("img", { src: "https://pbs.twimg.com/media/abc?format=jpg&name=small" }),
      el("video", { poster: "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg", src: "blob:https://x.com/1" }),
      el("a", { href: "/plain_user/status/987/analytics", "aria-label": "1K views. View post analytics" }, [], "1K"),
      el("a", { href: "/plain_user/status/987" }, [], "Nov 25"),
      el("div", {}, [
        el("button", { "aria-label": "12 Likes. Like" }),
        el("button", { "aria-label": "Bookmark" })
      ])
    ])])])).querySelector("article");
    const identity = extractXPostIdentity(article);
    const media = extractXMedia(article);
    return identity.postId === "987" && identity.author === "@plain_user" &&
      identity.url === "https://x.com/plain_user/status/987" &&
      extractXText(article) === "Plain tweet body" &&
      media.length === 2 && media[0] === "https://pbs.twimg.com/media/abc?format=jpg&name=orig" &&
      media[1] === "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg" &&
      extractEngagement(article) === 1000;
  }

  function checkXExtractionAndBrake() {
    const article = {
      querySelector(selector) { return selector === "time" ? { closest: () => link } : null; },
      querySelectorAll() { return [link]; }
    };
    const link = { href: "https://x.com/artist/status/123?ref=bookmark", closest: () => article };
    const identity = extractXPostIdentity(article);
    const laggingArticle = buildDiagnosticTree({
      tag: "article",
      children: [{ tag: "a", attrs: { href: "/detail_user" }, text: "Detail User" }]
    });
    const detailIdentity = resolveXDetailIdentity(
      laggingArticle, "https://x.com/detail_user/status/456", true
    );
    const brake = createEmptyScanBrake();
    return identity.postId === "123" && identity.author === "@artist" &&
      identity.url === "https://x.com/artist/status/123" && checkXPlainArticleExtraction() &&
      detailIdentity.postId === "456" && detailIdentity.author === "@detail_user" &&
      !detailIdentity.error &&
      isSavedPath("x", "https://x.com/i/history") && !isSavedPath("x", "https://x.com/home") &&
      !brake.record(0, false) && !brake.record(0, true) && !brake.record(0, true) &&
      brake.record(0, true) && !brake.record(1, true);
  }

  function checkCanonicalSavedRoutes(igUsername = "") {
    const username = isInstagramUsername(igUsername)
      ? String(igUsername).replace(/^@/, "")
      : "diag_user";
    const urls = {
      x: canonicalSavedUrl("x"),
      threads: canonicalSavedUrl("threads"),
      instagram: canonicalSavedUrl("instagram", username)
    };
    let instagramCanonicalMatches = false;
    try {
      const instagramUrl = new URL(urls.instagram);
      instagramCanonicalMatches = instagramUrl.origin === "https://www.instagram.com" &&
        instagramUrl.pathname === `/${encodeURIComponent(username)}/saved/all-posts/`;
    } catch {}

    const checks = [
      ["X canonical URL", urls.x === "https://x.com/i/history"],
      ["Threads canonical URL", urls.threads === "https://www.threads.com/saved"],
      ["Instagram canonical route matches configured username", instagramCanonicalMatches],
      ["X history accepted", isSavedPath("x", "/i/history")],
      ["X bookmarks accepted", isSavedPath("x", "/i/bookmarks")],
      ["Threads saved route accepted", isSavedPath("threads", "/saved")],
      ["Threads folder route accepted", isSavedPath("threads", "/saved/folder/123")],
      ["Threads post route rejected", !isSavedPath("threads", "/saved/folder/123/post/456")],
      ["Instagram saved route accepted", isSavedPath("instagram", urls.instagram)],
      ["X home rejected", !isSavedPath("x", "/home")],
      ["Threads home rejected", !isSavedPath("threads", "/")],
      ["Instagram home rejected", !isSavedPath("instagram", "/")],
      ["Instagram username-less saved route rejected", !isSavedPath("instagram", "/saved/")],
      ["Instagram explore rejected", !isSavedPath("instagram", "/explore/")]
    ];
    const failed = checks.filter(([, passed]) => !passed).map(([name]) => name);
    return { passed: failed.length === 0, failed };
  }

  function getXBookmarkControl(el) {
    return el?.closest?.('button, [role="button"]') ||
      el?.closest?.('[data-testid="bookmark"], [data-testid="removeBookmark"]') || null;
  }

  function xControlTestId(el, control) {
    const ownId = control?.getAttribute?.("data-testid") || "";
    if (ownId === "bookmark" || ownId === "removeBookmark") return ownId;
    const marked = el?.closest?.('[data-testid="bookmark"], [data-testid="removeBookmark"]');
    return marked && control?.contains?.(marked) ? marked.getAttribute?.("data-testid") || "" : "";
  }

  function xControlLabel(el, control) {
    const labeled = el?.closest?.("[aria-label]");
    const label = control?.getAttribute?.("aria-label") || "";
    if (label) return label.trim();
    return labeled && control?.contains?.(labeled) ? (labeled.getAttribute?.("aria-label") || "").trim() : "";
  }

  function isUnsaveButton(el, platform) {
    if (!el) return false;
    if (platform === "x") {
      const control = getXBookmarkControl(el);
      if (!control) return false;
      return xControlTestId(el, control) === "removeBookmark" ||
        /remove\s+bookmark|移除書籤|取消書籤/i.test(xControlLabel(el, control));
    }
    if (platform !== "threads") return false;
    const control = el.closest?.('button, [role="button"]') || el;
    const labels = [];
    for (const node of [el, control]) {
      if (!node) continue;
      labels.push(node.getAttribute?.("aria-label") || "", node.getAttribute?.("title") || "",
        node.innerText || "", node.textContent || "");
      for (const child of node.querySelectorAll?.('[aria-label], title, [title]') || []) {
        labels.push(child.getAttribute?.("aria-label") || "", child.getAttribute?.("title") || "",
          child.innerText || "", child.textContent || "");
      }
    }
    return /取消儲存|移除|unsave|remove/i.test(labels.join(" "));
  }

  function isSaveButton(el, platform) {
    if (!el || isUnsaveButton(el, platform)) return false;
    if (platform === "x") {
      const control = getXBookmarkControl(el);
      if (!control) return false;
      return xControlTestId(el, control) === "bookmark" ||
        /(?:^|[。.\s])(bookmark|加入書籤|書籤)$/i.test(xControlLabel(el, control));
    }
    if (platform !== "threads") return false;
    const control = el.closest?.('button, [role="button"]') || el;
    const labels = [
      control.getAttribute?.("aria-label") || "",
      control.innerText || "",
      control.textContent || ""
    ];
    for (const child of control.querySelectorAll?.('[aria-label], title, [title]') || []) {
      labels.push(child.getAttribute?.("aria-label") || "", child.getAttribute?.("title") || "",
        child.innerText || "", child.textContent || "");
    }
    const label = labels.join(" ");
    return !/\bsaved\b|remove|unsave|取消儲存|移除/i.test(label) &&
      /\bsave\b|\bbookmark\b|儲存|珍藏/i.test(label);
  }

  function normalizeSocialPostUrl(platform, value) {
    try {
      const url = new URL(value);
      if (platformForHost(url.hostname) !== platform) return "";
      const path = url.pathname.replace(/\/+$/, "");
      if (platform === "x" &&
          !/^\/(?:[^/]+\/status\/\d+|i\/status\/\d+)$/.test(path)) return "";
      if (platform === "threads" &&
          !/^\/(?:@?[A-Za-z0-9._]+\/post\/[A-Za-z0-9_-]+|t\/[A-Za-z0-9_-]+)$/.test(path)) return "";
      if (platform !== "x" && platform !== "threads") return "";
      const host = platform === "x" ? "https://x.com" : "https://www.threads.net";
      return `${host}${path}`;
    } catch {
      return "";
    }
  }

  const TRACKING_PARAMS = /^(?:igsh|igshid|s|t|ref|ref_src|ref_url|src|fbclid|gclid|mc_cid|mc_eid|si|xmt|slof|utm_\w+)$/i;

  // Canonical form used for duplicate detection: tracking params stripped, legacy hosts unified.
  function canonicalizePostUrl(value) {
    let url;
    try { url = new URL(String(value || "").trim()); } catch { return ""; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    let host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "twitter.com" || host === "mobile.twitter.com") host = "x.com";
    else if (host === "threads.net") host = "threads.com";
    else if (host === "mobile.x.com") host = "x.com";
    let path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
    if (host === "instagram.com") path = path.replace(/^\/reel\//, "/reels/");
    if (host === "x.com" || host === "threads.com") path = path.replace(/\/(?:photo|video)\/\d+$/, "");
    const kept = [...url.searchParams.entries()].filter(([key]) => !TRACKING_PARAMS.test(key));
    const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
    if (host === "instagram.com") host = "www.instagram.com";
    return `https://${host}${path}${query}`;
  }

  function bookmarkTextKey(item) {
    const author = String(item?.author || "").replace(/^@/, "").trim().toLowerCase();
    const body = String(item?.text || "").replace(/\s+/g, "").slice(0, 50).toLowerCase();
    return author && body.length >= 10 ? `${author}\u0000${body}` : "";
  }

  function bookmarkDedupKeys(item) {
    const keys = [];
    const canonical = canonicalizePostUrl(item?.canonicalUrl || item?.url);
    if (canonical) keys.push(`u:${canonical}`);
    const text = bookmarkTextKey(item);
    if (text) keys.push(`t:${text}`);
    return keys;
  }

  function bookmarkTime(item) {
    for (const value of [item?.savedAt, item?.updatedAt, item?.postDate]) {
      const time = Date.parse(value || "");
      if (Number.isFinite(time)) return time;
    }
    return 0;
  }

  function bookmarkQuality(item) {
    return (Array.isArray(item?.media) && item.media.length || item?.imageUrl || item?.thumbData ? 2 : 0) +
      (item?.category && item.category !== "待分類" ? 1 : 0);
  }

  // Groups duplicates by canonical URL or (author + first 50 non-space chars); the winner is first in each group.
  function findDuplicateBookmarks(bookmarks) {
    const list = Array.isArray(bookmarks) ? bookmarks : [];
    const parent = list.map((_, index) => index);
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const seen = new Map();
    list.forEach((item, index) => {
      for (const key of bookmarkDedupKeys(item)) {
        if (seen.has(key)) parent[find(index)] = find(seen.get(key));
        else seen.set(key, index);
      }
    });
    const groups = new Map();
    list.forEach((item, index) => {
      const root = find(index);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(item);
    });
    return [...groups.values()].filter((group) => group.length > 1).map((group) =>
      [...group].sort((a, b) => bookmarkQuality(b) - bookmarkQuality(a) || bookmarkTime(b) - bookmarkTime(a)));
  }

  const THREADS_HEADER_SELECTOR = 'time, a[href^="/@"], a[href*="/topic/"], a[href*="/search"], a[href^="/t/"], [role="button"], button, h1, h2, h3, svg';

  function cleanThreadsText(text, author = "") {
    const handle = String(author || "").replace(/^@/, "").trim().toLowerCase();
    const lines = String(text || "").split(/\r?\n/);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length >= 3 && /^\d+$/.test(lines[lines.length - 3].trim()) &&
        lines[lines.length - 2].trim() === "/" && /^\d+$/.test(lines[lines.length - 1].trim())) {
      lines.splice(-3);
    }
    return lines.filter((line) => {
      const value = line.trim();
      const clean = value.replace(/^@/, "").toLowerCase();
      return value && !(handle && clean === handle) &&
        !/^(?:回覆\s*@?[A-Za-z0-9._]+|Reply to\s+@?[A-Za-z0-9._]+)\s*(?:\.{2,}|\u2026)*$/i.test(value) &&
        !/^(?:\d+\s*(?:秒|分|分鐘|小時|天|週|周|個月|年|[smhdwy])|\d+\s*\/\s*\d+|[\d.,]+\s*(?:萬|万|[kKmM])?\s*(?:次瀏覽|views?)|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|串文|thread|\/|剛剛|昨天|just now|yesterday)$/i.test(value);
    }).join("\n").trim();
  }

  // Extracts a Threads post body, skipping the header (avatar, handle, topic link, timestamp, menu).
  function extractThreadsText(container, author = "") {
    if (!container?.querySelectorAll) return "";
    const inHeader = (el) => {
      const hit = el.closest?.(THREADS_HEADER_SELECTOR);
      return !!hit && container.contains(hit) && hit !== container;
    };
    const candidates = [...container.querySelectorAll('[dir="auto"]')]
      .filter((el) => {
        const timeLink = el.closest?.("a");
        const time = timeLink?.querySelector?.("time");
        const linkContainsOnlyTime = time && timeLink.textContent.trim() === time.textContent.trim();
        return !inHeader(el) && !el.closest?.("time") && !linkContainsOnlyTime &&
          !el.parentElement?.closest?.('[dir="auto"]');
      })
      .map((el) => {
        if (!el.querySelector?.("time")) return String(el.innerText || el.textContent || "").trim();
        const copy = el.cloneNode(true);
        copy.querySelectorAll("time").forEach((time) => time.remove());
        return String(copy.textContent || "").trim();
      })
      .filter(Boolean);
    const parts = [];
    for (const raw of candidates) {
      const text = cleanThreadsText(raw, author);
      if (!text) continue;
      if (parts.some((prev) => prev === text || prev.includes(text))) continue;
      parts.push(text);
    }
    return cleanThreadsText(parts.join("\n"), author);
  }

  function createNativeUnsaveDiagnosticNode({ testId = "", ariaLabel = "", title = "", text = "", children = [] }) {
    const node = {
      getAttribute(name) {
        if (name === "data-testid") return testId || null;
        if (name === "aria-label") return ariaLabel || null;
        if (name === "title") return title || null;
        return null;
      },
      closest(selector) {
        if (selector === '[data-testid="removeBookmark"]' && testId === "removeBookmark") return node;
        if (selector === '[data-testid="bookmark"]' && testId === "bookmark") return node;
        if (selector === 'button, [role="button"]') return node;
        if (selector === "[aria-label]" && ariaLabel) return node;
        return null;
      },
      querySelectorAll() { return children; },
      contains(other) { return other === node || children.includes(other); },
      innerText: text,
      textContent: text
    };
    return node;
  }

  function parseMetricValue(value) {
    const match = String(value).match(/([\d,]+(?:\.\d+)?)\s*(萬|万|[kKmM])?/);
    if (!match) return null;
    const base = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(base)) return null;
    const suffix = (match[2] || "").toLowerCase();
    const multiplier = suffix === "萬" || suffix === "万" ? 10000 : suffix === "k" ? 1000 : suffix === "m" ? 1000000 : 1;
    return base * multiplier;
  }

  function extractEngagement(container, isVisible = () => true) {
    const metricLabels = "(?:likes?|reposts?|repl(?:y|ies)|comments?|shares?|views?|bookmarks?|讚數?|喜歡|轉發|回覆|留言|瀏覽|觀看|分享|收藏)";
    const metricNumber = "([\\d,]+(?:\\.\\d+)?\\s*(?:萬|万|[kKmM])?)";
    const metricContext = new RegExp(`${metricNumber}\\s*${metricLabels}|${metricLabels}\\s*${metricNumber}`, "gi");
    let highest = null;
    container.querySelectorAll('button, [role="button"], [aria-label]').forEach((el) => {
      if (!isVisible(el)) return;
      const childLabels = [...(el.querySelectorAll?.('[aria-label], title') || [])]
        .map((c) => c.getAttribute?.("aria-label") || c.textContent || "").join(" ");
      const label = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""} ${childLabels} ${el.innerText || ""}`;
      for (const match of label.matchAll(metricContext)) {
        const score = parseMetricValue(match[1] || match[2]);
        if (score !== null && (highest === null || score > highest)) highest = score;
      }
    });
    return highest;
  }

  function extractXText(article) {
    const textEl = article.querySelector?.('[data-testid="tweetText"]');
    const direct = (textEl?.innerText || textEl?.textContent || "").trim();
    if (direct) return direct;
    const skip = '[data-testid="User-Name"], [role="group"], button, [role="button"], time, a[href*="/status/"]';
    const candidateText = (el) => {
      if (el.closest?.(skip) || el.querySelector?.(skip)) return "";
      const text = (el.innerText || el.textContent || "").trim();
      const link = el.closest?.("a[href]");
      if (!text || /^@\w+$/.test(text) || (link && (link.textContent || "").trim() === text)) return "";
      return text;
    };
    const pick = (selector, leafOnly) => {
      let best = "";
      for (const el of article.querySelectorAll?.(selector) || []) {
        if (leafOnly && el.children?.length) continue;
        const text = candidateText(el);
        if (text.length > best.length) best = text;
      }
      return best;
    };
    return pick('[lang], [dir="auto"], p', false) || pick("div, span", true);
  }

  function extractXMedia(article) {
    const media = [];
    const selector = '[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media/"], img[src*="pbs.twimg.com/ext_tw_video_thumb/"], img[src*="pbs.twimg.com/amplify_video_thumb/"], video[poster]';
    for (const el of article.querySelectorAll?.(selector) || []) {
      const isVideo = String(el.tagName || "").toUpperCase() === "VIDEO";
      const src = isVideo ? (el.getAttribute?.("poster") || el.poster || "") : (el.getAttribute?.("src") || el.src || "");
      if (!src || src.includes("profile_images") || src.includes("emoji")) continue;
      const orig = src.includes("pbs.twimg.com/media/") ? src.replace(/name=[^&]+/, "name=orig") : src;
      if (!media.includes(orig)) media.push(orig);
    }
    return media;
  }

  function checkNativeUnsaveMatchers() {
    const xSaves = [{ testId: "bookmark" }, { ariaLabel: "Bookmark" }, { ariaLabel: "書籤" },
      { ariaLabel: "加入書籤" }, { ariaLabel: "0 書籤。加入書籤" }, { ariaLabel: "12 書籤。加入書籤" },
      { ariaLabel: "0 Bookmarks. Bookmark" }, { ariaLabel: "15 Bookmarks. Bookmark" }].map(createNativeUnsaveDiagnosticNode);
    const xUnsaves = [{ testId: "removeBookmark" }, { ariaLabel: "Remove Bookmark" },
      { ariaLabel: "移除書籤" }, { ariaLabel: "取消書籤" }, { ariaLabel: "1 書籤。移除書籤" },
      { ariaLabel: "1 書籤。取消書籤" }, { ariaLabel: "5 Bookmarks. Remove Bookmark" }].map(createNativeUnsaveDiagnosticNode);
    const threadsChineseUnsave = createNativeUnsaveDiagnosticNode({
      children: [createNativeUnsaveDiagnosticNode({ ariaLabel: "取消儲存" })]
    });
    const threadsTitleUnsave = createNativeUnsaveDiagnosticNode({
      children: [createNativeUnsaveDiagnosticNode({ title: "Remove" })]
    });
    const threadsEnglishUnsave = createNativeUnsaveDiagnosticNode({
      ariaLabel: "Unsave"
    });
    const threadsChineseSave = createNativeUnsaveDiagnosticNode({
      ariaLabel: "儲存"
    });
    const threadsEnglishSave = createNativeUnsaveDiagnosticNode({
      ariaLabel: "Save"
    });
    return xUnsaves.every(node => isUnsaveButton(node, "x") && !isSaveButton(node, "x")) &&
      xSaves.every(node => !isUnsaveButton(node, "x") && isSaveButton(node, "x")) &&
      isUnsaveButton(threadsChineseUnsave, "threads") && !isSaveButton(threadsChineseUnsave, "threads") &&
      isUnsaveButton(threadsTitleUnsave, "threads") && isUnsaveButton(threadsEnglishUnsave, "threads") &&
      !isUnsaveButton(threadsChineseSave, "threads") && isSaveButton(threadsChineseSave, "threads") &&
      !isUnsaveButton(threadsEnglishSave, "threads") && isSaveButton(threadsEnglishSave, "threads");
  }

  return {
    platformForHost,
    isInstagramUsername,
    isSavedPath,
    canonicalSavedUrl,
    normalizeThreadsFolderName,
    extractThreadsFolderPath,
    detectThreadsSavedFolders,
    getThreadsFolderForUrl,
    checkCanonicalSavedRoutes,
    isUnsaveButton,
    isSaveButton,
    getXBookmarkControl,
    normalizeSocialPostUrl,
    canonicalizePostUrl,
    findDuplicateBookmarks,
    extractThreadsText,
    cleanThreadsText,
    extractXPostIdentity,
    resolveXDetailIdentity,
    extractXText,
    extractXMedia,
    parseMetricValue,
    extractEngagement,
    createEmptyScanBrake,
    checkXExtractionAndBrake,
    checkNativeUnsaveMatchers
  };
});
