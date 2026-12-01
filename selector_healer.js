(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.XTSelectorHealer = api;
})(globalThis, function () {
  const DEFAULT_SELECTORS = Object.freeze({
    x: Object.freeze({
      postContainer: 'article[data-testid="tweet"], article',
      permalinkSelector: 'a[href*="/status/"]',
      saveButtonSelector: 'button, [role="button"]',
      saveButtonAriaRegex: "bookmark|書籤",
      unsaveButtonAriaRegex: "remove bookmark|移除書籤|取消書籤",
      mediaSelector: "img, video"
    }),
    threads: Object.freeze({
      postContainer: 'article, [role="article"], [data-pressable-container="true"]',
      permalinkSelector: 'a[href*="/post/"], a[href^="/t/"]',
      saveButtonSelector: 'button, [role="button"]',
      saveButtonAriaRegex: "save|bookmark|儲存|珍藏",
      unsaveButtonAriaRegex: "unsave|remove|saved|取消儲存|移除",
      mediaSelector: "img, video"
    }),
    instagram: Object.freeze({
      postContainer: 'article, [role="dialog"]',
      permalinkSelector: 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]',
      saveButtonSelector: 'button, [role="button"]',
      saveButtonAriaRegex: "save|bookmark|儲存|珍藏",
      unsaveButtonAriaRegex: "unsave|remove|saved|取消儲存|移除",
      mediaSelector: "img, video"
    })
  });
  const keys = Object.keys(DEFAULT_SELECTORS.x);
  const regexKeys = new Set(["saveButtonAriaRegex", "unsaveButtonAriaRegex"]);

  function normalizeRegex(value) {
    let normalized = value.trim();
    const outerGroup = normalized.match(/^\(([^()]*)\)$/);
    if (outerGroup) normalized = outerGroup[1].trim();
    if (!normalized || !/^[\p{L}\p{N}\s_|\\.^$-]+$/u.test(normalized) ||
        /\\(?![bsw.\\])/i.test(normalized)) {
      throw new Error("Unsafe regular expression");
    }
    new RegExp(normalized, "i");
    return normalized;
  }

  function normalizeCandidate(candidate) {
    const normalized = { ...candidate };
    for (const key of regexKeys) {
      if (Object.hasOwn(normalized, key)) normalized[key] = normalizeRegex(normalized[key]);
    }
    return normalized;
  }

  function validateSelectorOverride(platform, candidate, doc = globalThis.document) {
    if (!Object.hasOwn(DEFAULT_SELECTORS, platform)) throw new Error("Unsupported platform");
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate) ||
        Object.getPrototypeOf(candidate) !== Object.prototype || !Object.keys(candidate).length) {
      throw new Error("Expected a non-empty selector object");
    }
    for (const [key, value] of Object.entries(candidate)) {
      if (!keys.includes(key) || typeof value !== "string" || !value.trim() || value.length > (regexKeys.has(key) ? 160 : 500)) {
        throw new Error("Invalid selector key or value");
      }
      if (regexKeys.has(key)) {
        normalizeRegex(value);
      } else {
        if (!doc?.querySelectorAll) throw new Error("CSS validation requires a document");
        doc.querySelectorAll(value);
      }
    }
    return true;
  }

  function mergeSelectors(platform, overrides, doc = globalThis.document) {
    if (!Object.hasOwn(DEFAULT_SELECTORS, platform)) throw new Error("Unsupported platform");
    if (overrides && Object.keys(overrides).length) validateSelectorOverride(platform, overrides, doc);
    return { ...DEFAULT_SELECTORS[platform], ...(overrides ? normalizeCandidate(overrides) : {}) };
  }

  function normalizedHref(element, platform) {
    let path;
    try {
      const url = new URL(element.getAttribute("href"), "https://example.invalid");
      const hosts = {
        x: ["x.com", "twitter.com"],
        threads: ["threads.com", "threads.net", "www.threads.com", "www.threads.net"],
        instagram: ["instagram.com", "www.instagram.com"]
      };
      if (url.protocol !== "https:" || (url.hostname !== "example.invalid" && !hosts[platform].includes(url.hostname))) return "";
      path = url.pathname;
    } catch { return ""; }
    if (platform === "x" && /^\/[^/]+\/status\/\d+\/?$/.test(path)) return "/<user>/status/<id>";
    if (platform === "threads" && /^\/@?[^/]+\/post\/[^/]+\/?$/.test(path)) return "/<user>/post/<id>";
    if (platform === "threads" && /^\/t\/[^/]+\/?$/.test(path)) return "/t/<id>";
    const ig = path.match(/^\/(p|reel|reels)\/[^/]+\/?$/);
    return platform === "instagram" && ig ? `/${ig[1]}/<id>` : "";
  }

  function buildPrivacyScrubbedDomSkeleton(doc, platform) {
    if (!Object.hasOwn(DEFAULT_SELECTORS, platform)) throw new Error("Unsupported platform");
    const safeTestIds = new Set(["tweet", "bookmark", "removeBookmark"]);
    const safeLabels = new Set(["save", "unsave", "saved", "bookmark", "remove bookmark", "remove", "more", "儲存", "取消儲存", "書籤", "加入書籤", "移除書籤", "取消書籤", "珍藏", "更多"]);
    const safeTags = new Set(["a", "article", "button", "div", "section", "span", "svg", "path", "main"]);
    const describe = (el) => {
      const tag = el.tagName.toLowerCase();
      const out = { tag: safeTags.has(tag) ? tag : "other" };
      const role = el.getAttribute("role");
      if (["button", "article", "link", "dialog"].includes(role)) out.role = role;
      const id = el.getAttribute("data-testid");
      if (safeTestIds.has(id)) out["data-testid"] = id;
      if (el.getAttribute("data-pressable-container") === "true") out["data-pressable-container"] = "true";
      const labels = [(el.getAttribute("aria-label") || "").trim()];
      if (el.tagName === "BUTTON" || role === "button") {
        labels.push(el.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "");
        labels.push(el.querySelector("title")?.textContent || "");
      }
      const label = labels.map(value => value.trim()).find(value => safeLabels.has(value.toLowerCase()));
      if (label) out["aria-label"] = label;
      const href = normalizedHref(el, platform);
      if (href) out.href = href;
      return out;
    };
    const entries = [];
    const seen = new Set();
    const links = [...doc.querySelectorAll("a[href]")].filter(el => normalizedHref(el, platform));
    const candidates = new Set();
    for (const link of links.slice(0, 40)) {
      candidates.add(link);
      let scope = link;
      for (let depth = 0; depth < 6 && scope.parentElement; depth++) {
        scope = scope.parentElement;
        if (scope.matches('article, [role="article"], [role="dialog"], [data-pressable-container="true"]')) break;
      }
      for (const button of scope.querySelectorAll('button, [role="button"], svg[aria-label]')) candidates.add(button);
    }
    if (!links.length) {
      for (const button of doc.querySelectorAll('button, [role="button"], svg[aria-label]')) candidates.add(button);
    }
    for (const el of candidates) {
      const href = normalizedHref(el, platform);
      const info = describe(el);
      if (!href && !info["aria-label"] && !info["data-testid"] &&
          el.tagName !== "BUTTON" && el.getAttribute("role") !== "button") continue;
      const parents = [];
      let parent = el.parentElement;
      for (let i = 0; parent && i < 6; i++, parent = parent.parentElement) {
        parents.push(describe(parent));
        if (parent.matches('article, [role="article"], [role="dialog"], [data-pressable-container="true"]')) break;
      }
      const entry = { element: info, parents };
      const key = JSON.stringify(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      if (new TextEncoder().encode(JSON.stringify({ platform, entries: [...entries, entry] })).length > 4000) break;
      entries.push(entry);
    }
    return { platform, entries };
  }

  function verifySelectors(doc, platform, candidate) {
    validateSelectorOverride(platform, candidate, doc);
    const rules = mergeSelectors(platform, candidate, doc);
    const posts = [...doc.querySelectorAll(rules.postContainer)].filter(post =>
      [...post.querySelectorAll(rules.permalinkSelector)].some(link => normalizedHref(link, platform)));
    const save = new RegExp(rules.saveButtonAriaRegex, "i");
    const unsave = new RegExp(rules.unsaveButtonAriaRegex, "i");
    let buttonsFound = 0;
    for (const button of doc.querySelectorAll(rules.saveButtonSelector)) {
      if (!posts.some(post => post.contains(button))) continue;
      const labels = [button.getAttribute("aria-label") || "", ...[...button.querySelectorAll("[aria-label]")].map(el => el.getAttribute("aria-label") || "")];
      if (labels.some(label => (save.test(label.slice(0, 256)) || unsave.test(label.slice(0, 256)))) ||
          ["bookmark", "removeBookmark"].includes(button.getAttribute("data-testid"))) buttonsFound++;
    }
    return { postsFound: posts.length, buttonsFound, passed: posts.length >= 1 };
  }
  function formatStep3Failure(reason, postsFound, buttonsFound) {
    const safeReasons = new Set(["selector verification returned no matching posts", "selector verification request failed"]);
    const safeReason = safeReasons.has(reason) ? reason : "selector verification request failed";
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    return `Step 3 failed (${safeReason}; postsFound=${count(postsFound)}, buttonsFound=${count(buttonsFound)}); selectors were not applied.`;
  }

  return {
    DEFAULT_SELECTORS, validateSelectorOverride, mergeSelectors, buildPrivacyScrubbedDomSkeleton,
    verifySelectors, formatStep3Failure
  };
});
