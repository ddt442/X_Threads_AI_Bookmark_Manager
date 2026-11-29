(function (root, factory) {
  const utils = factory();
  root.XTRepairUtils = utils;
  if (typeof module !== "undefined" && module.exports) module.exports = utils;
})(globalThis, function () {
  "use strict";

  const REPAIR_BATCH_LIMIT = 20;
  const REPAIR_CHUNK_SIZE = 20;
  const REPAIR_COOLDOWN_MS = 45 * 1000;
  const REPAIR_RETRY_MS = 24 * 60 * 60 * 1000;
  const EMPTY_PLACEHOLDER = "(無文字內容)";
  const TIMESTAMP_OR_NOISE = /^(?:\d+\s*(?:秒|分|分鐘|小時|天|週|周|個月|年|[smhdwy])|\d+\s*\/\s*\d+|[\d.,]+\s*(?:萬|万|[kKmM])?\s*(?:次瀏覽|views?)|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|串文|thread|\/|剛剛|昨天|just now|yesterday)$/i;

  const normHandle = (value) => String(value || "").trim().replace(/^@/, "").toLowerCase();

  function isTimestampOrNoise(text) {
    return TIMESTAMP_OR_NOISE.test(String(text ?? "").trim());
  }

  const ENTITY_RAW = /&#x[0-9a-fA-F]{2,6};|&#\d{2,7};|&#x?$/i;
  const AVATAR_RE = /t51\.2885-19|s(?:150|240|320)x(?:150|240|320)|profile_pic|avatar|rsrc\.php|static\.cdninstagram\.com|twimg\.com\/profile_images|profile_images/i;

  function isAvatarUrl(url) {
    return AVATAR_RE.test(String(url || ""));
  }

  function isRealPostImage(img) {
    const src = img?.currentSrc || img?.src || "";
    if (typeof img?.getAttribute === "function" && !img.getAttribute("src")) return false;
    if (!/^https?:\/\//i.test(src) || isAvatarUrl(src) || /大頭貼|profile picture|avatar/i.test(img.alt || "")) return false;
    const rect = img.getBoundingClientRect();
    return rect.width >= 100 && rect.height >= 100 && !(img.naturalWidth > 0 && img.naturalWidth < 180);
  }

  function fromCodePoint(code) {
    return Number.isInteger(code) && code > 0 && code <= 0x10FFFF && !(code >= 0xD800 && code <= 0xDFFF)
      ? String.fromCodePoint(code) : "";
  }

  // Drops a truncated trailing entity fragment first, so length-truncated text never ends in "&#x".
  function decodeHtmlEntities(text) {
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    return String(text ?? "")
      .replace(/&#x?[0-9a-fA-F]*$/, "")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => fromCodePoint(parseInt(h, 16)))
      .replace(/&#([0-9]+);/g, (_, d) => fromCodePoint(parseInt(d, 10)))
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, n) => named[n]);
  }

  function hasEntityCorruption(bookmark) {
    return ENTITY_RAW.test(String(bookmark?.text || ""));
  }

  const SPLIT_COUNTER_TAIL = /(?:\r?\n)+\d+\s*(?:\r?\n)+\/\s*(?:\r?\n)+\d+\s*$/;
  const THREADS_REPLY_PLACEHOLDER = /^(?:回覆\s*@?[A-Za-z0-9._]+|Reply to\s+@?[A-Za-z0-9._]+)\s*(?:\.{2,}|\u2026)*$/i;

  function cleanBookmarkEntities(bookmark) {
    const raw = String(bookmark?.text || "");
    let nextText = hasEntityCorruption(bookmark) ? decodeHtmlEntities(raw) : raw;
    if (bookmark?.platform === "threads") {
      const lines = nextText.split(/\r?\n/);
      if (lines.some((line) => THREADS_REPLY_PLACEHOLDER.test(line.trim()))) {
        nextText = lines.filter((line) => !THREADS_REPLY_PLACEHOLDER.test(line.trim())).join("\n").trim();
      }
      if (SPLIT_COUNTER_TAIL.test(nextText)) nextText = nextText.replace(SPLIT_COUNTER_TAIL, "").trim();
    }
    if (nextText === raw) return bookmark;
    return {
      ...bookmark,
      text: nextText,
      ...(/&#x?[0-9a-fA-F]*$/i.test(raw) ? { repairTextTruncated: true } : {})
    };
  }

  function hasTruncatedText(bookmark) {
    return bookmark?.repairTextTruncated === true;
  }

  function hasAvatarThumbnail(bookmark) {
    return Array.isArray(bookmark?.media) && bookmark.media.some((m) => isAvatarUrl(m));
  }

  function hasThumbnail(bookmark) {
    return Array.isArray(bookmark?.media) && !!bookmark.media[0] || bookmark?.thumbCached === true;
  }

  function isVideoLike(bookmark) {
    return bookmark?.hasVideo === true || bookmark?.platform === "instagram" ||
      /instagram\.com\/reels?\//i.test(bookmark?.url || "");
  }

  function isBodyAbnormal(bookmark) {
    const text = String(bookmark?.text || "").trim();
    if (!hasThumbnail(bookmark) && (!text || text === EMPTY_PLACEHOLDER)) return true;
    if (isTimestampOrNoise(text)) return true;
    const handle = normHandle(bookmark?.author);
    return !!text && !!handle && normHandle(text) === handle;
  }

  function detectAbnormal(bookmark, { imageFailed = false } = {}) {
    const reasons = [];
    if (!bookmark || typeof bookmark !== "object") return reasons;
    if (imageFailed) reasons.push("broken-image");
    else if (isVideoLike(bookmark) && !hasThumbnail(bookmark)) reasons.push("missing-thumbnail");
    if (isBodyAbnormal(bookmark)) reasons.push("bad-body");
    if (hasEntityCorruption(bookmark)) reasons.push("bad-entities");
    if (hasTruncatedText(bookmark)) reasons.push("truncated-text");
    if (hasAvatarThumbnail(bookmark)) reasons.push("avatar-thumbnail");
    return reasons;
  }

  function isAbnormalBookmark(bookmark, opts) {
    return detectAbnormal(bookmark, opts).length > 0;
  }

  function isRepairCandidate(bookmark, { imageFailed = false, now = Date.now() } = {}) {
    if (!bookmark || bookmark.dead) return false;
    const tried = Date.parse(bookmark.repairTriedAt || "");
    const corrupted = imageFailed || hasEntityCorruption(bookmark) || hasTruncatedText(bookmark) ||
      isTimestampOrNoise(bookmark.text) ||
      hasAvatarThumbnail(bookmark) || (isVideoLike(bookmark) && !hasThumbnail(bookmark));
    if (!corrupted && Number.isFinite(tried) && now - tried < REPAIR_RETRY_MS) return false;
    return detectAbnormal(bookmark, { imageFailed }).length > 0;
  }

  function selectRepairBatch(bookmarks, { failedImageIds = [], ids, mode, limit = REPAIR_BATCH_LIMIT, now = Date.now() } = {}) {
    const failed = new Set(failedImageIds.map(String));
    const selected = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    const safeLimit = Math.max(0, Math.min(REPAIR_BATCH_LIMIT, Math.floor(Number(limit) || REPAIR_BATCH_LIMIT)));
    const batchLimit = mode === "all" ? Infinity : String(mode) === "50" ? 50 : mode === undefined ? safeLimit : REPAIR_BATCH_LIMIT;
    const all = (Array.isArray(bookmarks) ? bookmarks : [])
      .filter((b) => (!selected || selected.has(String(b?.id))) &&
        isRepairCandidate(b, { imageFailed: failed.has(String(b?.id)), now }));
    return { items: all.slice(0, batchLimit), total: all.length, capped: all.length > batchLimit };
  }

  function shouldRepairCooldown(processed, total) {
    return processed > 0 && processed < total && processed % REPAIR_CHUNK_SIZE === 0;
  }

  function repairCooldownRemaining(deadline, now = Date.now()) {
    return Math.max(0, Math.ceil((deadline - now) / 1000));
  }

  function validBodyText(text, author) {
    const value = String(text || "").trim();
    if (!value || value === EMPTY_PLACEHOLDER || isTimestampOrNoise(value)) return false;
    const handle = normHandle(author);
    return !(handle && normHandle(value) === handle);
  }

  function metaContent(html, property) {
    const tags = String(html || "").match(/<meta\b[^>]*>/gi) || [];
    for (const tag of tags) {
      const key = tag.match(/(?:property|name)=["']([^"']+)["']/i);
      if (!key || key[1].toLowerCase() !== property) continue;
      const content = tag.match(/content=(["'])([\s\S]*?)\1/i);
      if (content) {
        return content[2].trim();
      }
    }
    return "";
  }

  // Avatars are never accepted as a post thumbnail.
  function parseOgMeta(html, author) {
    const image = decodeHtmlEntities(metaContent(html, "og:image"));
    const rawDescription = metaContent(html, "og:description");
    const description = decodeHtmlEntities(rawDescription).trim();
    const avatarRejected = !!image && isAvatarUrl(image);
    const media = /^https:\/\//i.test(image) && !avatarRejected ? image : "";
    const truncated = !!description && (description.length > 500 || /&#x?[0-9a-fA-F]*$/i.test(rawDescription) || /(?:\u2026|\.{3})$/.test(description));
    const text = validBodyText(description, author) &&
      !/^(?:log in|login|sign in|登入|登录)\b/i.test(description) ? description.slice(0, 500) : "";
    return { media, text, truncated, avatarRejected };
  }
  function evaluateFastPath(meta, bookmark) {
    const needsThumb = isVideoLike(bookmark) && !hasThumbnail(bookmark);
    const needsBody = isBodyAbnormal(bookmark) || hasTruncatedText(bookmark);
    const bodyOk = !needsBody || !!meta.text;
    const thumbOk = !needsThumb || !!meta.media;
    const brokenThumb = hasThumbnail(bookmark) && !needsThumb && !needsBody;
    const escalate = !meta.media || meta.avatarRejected === true || meta.truncated === true;
    return { complete: bodyOk && thumbOk && !brokenThumb && !escalate, needsThumb, needsBody };
  }

  const LOGIN_PATH = /\/(?:i\/flow\/login|login|accounts\/login|challenge|checkpoint)(?:\/|$)/;
  const RATE_LIMIT_TEXT = /rate limit|too many requests|try again later|unusual activity|temporarily blocked|請稍後再試|異常活動|暫時.*限制/i;
  const GONE_TEXT = /post (?:isn.t available|unavailable|not found)|page isn.t available|content isn.t available|broken link|this post (?:is|was) deleted|this account doesn.t exist|404 not found|貼文不存在|無法使用此內容/i;

  function classifyPage({ pathname = "", text = "", hasLoginForm = false } = {}) {
    if (LOGIN_PATH.test(pathname) || hasLoginForm) return "login";
    if (RATE_LIMIT_TEXT.test(text)) return "ratelimit";
    if (GONE_TEXT.test(text)) return "gone";
    return "ok";
  }

  function classifyHttpStatus(status) {
    return status === 200 ? "ok" : "incomplete";
  }

  const UNAVAILABLE_NOTICE = /sorry,\s*this page isn['’]t available|此頁面無法使用|找不到此頁面|hmm(?:\.{3}|\u2026)\s*this page doesn['’]t exist|這則貼文已被刪除/i;

  async function pollRepairPage(read, { sleep, now = Date.now, timeoutMs = 6000, intervalMs = 400 } = {}) {
    const started = now();
    let unavailableSince = null;
    while (true) {
      const sample = await read(now() - started);
      const elapsed = now() - started;
      if (sample.hasContent) return { status: "ok", snapshot: sample.snapshot };
      if (sample.state === "login" || sample.state === "ratelimit") return { status: sample.state };
      if (UNAVAILABLE_NOTICE.test(sample.pageText || "")) {
        if (unavailableSince === null) unavailableSince = now();
        if (now() - unavailableSince >= 2000) return { status: "gone", reason: "persistent unavailable notice" };
      } else {
        unavailableSince = null;
      }
      if (elapsed >= timeoutMs) return { status: "incomplete" };
      await sleep(Math.min(intervalMs, timeoutMs - elapsed));
    }
  }

  function repairDelayMs(random = Math.random) {
    return 4000 + Math.floor(random() * 2001);
  }

  function repairStatusLabel(status) {
    return status?.running ? `修復中 ${status.processed || 0}/${status.total || 0}` : "🔧 修復異常";
  }

  // Patches only the target card's nodes; never touches the grid, innerHTML of the card, or scroll position.
  function patchCardInPlace(card, bookmark, { imageUrl = "", dead = false } = {}) {
    if (!card || !bookmark) return false;
    const doc = card.ownerDocument;
    const strong = card.querySelector(".card-top strong");
    if (strong && bookmark.author) strong.textContent = bookmark.author;
    const textEl = card.querySelector(".card-text");
    if (textEl) textEl.textContent = bookmark.text || EMPTY_PLACEHOLDER;
    const wrap = card.querySelector(".media-wrap");
    const img = card.querySelector(".card-media");
    const placeholder = card.querySelector(".video-ph");
    const src = imageUrl || bookmark.media?.[0] || "";
    if (wrap && img) {
      if (src) {
        img.src = src;
        img.style.display = "block";
        wrap.style.display = "block";
        if (placeholder) placeholder.style.display = "none";
      } else if (isVideoLike(bookmark) && placeholder) {
        img.removeAttribute("src");
        img.style.display = "none";
        placeholder.style.display = "block";
        wrap.style.display = "block";
      } else {
        img.removeAttribute("src");
        img.style.display = "none";
        if (placeholder) placeholder.style.display = "none";
        wrap.style.display = "none";
      }
      const badgeEl = wrap.querySelector(".play-badge");
      if (bookmark.hasVideo !== true && badgeEl) badgeEl.remove();
      if (bookmark.hasVideo === true && !badgeEl) {
        const badge = doc.createElement("span");
        badge.className = "play-badge";
        badge.setAttribute("aria-hidden", "true");
        badge.textContent = "▶";
        wrap.appendChild(badge);
      }
    }
    const right = card.querySelector(".footer-right");
    if (right) {
      const isVideo = bookmark.hasVideo === true;
      const wantClass = isVideo ? "btn-video" : (src ? "btn-dl" : "");
      if (!wantClass) {
        right.textContent = "";
      } else {
        right.textContent = "";
        const btn = doc.createElement("button");
        btn.className = wantClass;
        btn.type = "button";
        btn.style.cssText = "padding:3px 8px;font-size:11px;";
        const win = doc.defaultView || globalThis;
        btn.onclick = (event) => {
          event.stopPropagation();
          if (isVideo) win.open(bookmark.url, "_blank", "noopener");
          else win.chrome?.runtime?.sendMessage({ type: "DOWNLOAD_MEDIA", url: bookmark.media?.[0] || src });
        };
        right.appendChild(btn);
      }
      const cur = right.querySelector("button");
      if (cur) cur.textContent = isVideo ? "開啟影片" : "下載原圖";
    }
    let flag = card.querySelector(".dead-flag");
    if (dead || bookmark.dead) {
      if (!flag) {
        flag = doc.createElement("span");
        flag.className = "pill dead-flag";
        flag.textContent = "原貼文已失效";
        const cat = card.querySelector(".card-category");
        if (cat?.parentNode) cat.parentNode.insertBefore(flag, cat);
        else card.querySelector(".card-top")?.appendChild(flag);
      }
    } else if (flag) {
      flag.remove();
    }
    return true;
  }

  return {
    REPAIR_BATCH_LIMIT,
    REPAIR_CHUNK_SIZE,
    REPAIR_COOLDOWN_MS,
    REPAIR_RETRY_MS,
    isTimestampOrNoise,
    decodeHtmlEntities,
    cleanBookmarkEntities,
    isAvatarUrl,
    isRealPostImage,
    isAbnormalBookmark,
    hasEntityCorruption,
    hasAvatarThumbnail,
    detectAbnormal,
    isRepairCandidate,
    selectRepairBatch,
    shouldRepairCooldown,
    repairCooldownRemaining,
    validBodyText,
    parseOgMeta,
    evaluateFastPath,
    classifyPage,
    classifyHttpStatus,
    pollRepairPage,
    repairDelayMs,
    repairStatusLabel,
    patchCardInPlace
  };
});
