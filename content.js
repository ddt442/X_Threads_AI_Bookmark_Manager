(() => {
  if (window.__X_THREADS_BM_V27__) return;
  window.__X_THREADS_BM_V27__ = true;

  const isX = location.hostname.includes("x.com") || location.hostname.includes("twitter.com");
  const isThreads = location.hostname.includes("threads.com") || location.hostname.includes("threads.net");
  const isInstagram = location.hostname === "www.instagram.com";
  const platform = XTBackfillUtils.platformForHost(location.hostname);
  let selectorOverrides = {};
  let currentSelectors = { ...XTSelectorHealer.DEFAULT_SELECTORS[platform] };
  let overridesChanged = false;
  function applySelectorOverrides(all) {
    try {
      const next = all?.[platform] || {};
      currentSelectors = XTSelectorHealer.mergeSelectors(platform, next, document);
      selectorOverrides = next;
    } catch (error) {
      selectorOverrides = {};
      currentSelectors = { ...XTSelectorHealer.DEFAULT_SELECTORS[platform] };
      console.error("[HEAL] Invalid local selector overrides:", error.message);
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.selectorOverrides) {
      overridesChanged = true;
      applySelectorOverrides(changes.selectorOverrides.newValue);
    }
  });
  chrome.storage.local.get("selectorOverrides").then((stored) => {
    if (!overridesChanged) applySelectorOverrides(stored.selectorOverrides);
  }).catch((error) => console.error("[HEAL] Could not load selector overrides:", error.message));
  function activeSelectors() {
    return currentSelectors;
  }
  const instagramSavedBuffer = isInstagram
    ? XTBookmarkCleanupUtils.createInstagramSavedBuffer(100) : null;
  const bypassSet = new WeakSet();
  let activePopover = null;
  let activePopoverTrigger = null;
  let focusLockedPointerTarget = null;
  let scrollDismissMode = "follow_post";
  let scrollDismissRevision = 0;
  let popoverRequest = 0;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.scrollDismissMode) return;
    scrollDismissRevision++;
    scrollDismissMode = changes.scrollDismissMode.newValue === "on_scroll" ? "on_scroll" : "follow_post";
    activePopover?.updateScrollMode();
  });
  let syncPanel = null;
  let syncRunning = false;
  let syncPaused = false;
  let backfillActive = false;
  let igPromptShown = false;

  const STYLE_ID = "xt-bm-v27-style";
  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      :root {
        --xt-bg: #ffffff; --xt-surface: #f4f4f5; --xt-border: #e4e4e7;
        --xt-text: #18181b; --xt-muted: #71717a; --xt-accent: #0284c7; --xt-accent-text: #ffffff;
        --xt-log-bg: #18181b; --xt-log-text: #e4e4e7; --xt-shadow: 0 12px 32px rgba(0,0,0,0.14);
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --xt-bg: #18181b; --xt-surface: #27272a; --xt-border: #3f3f46;
          --xt-text: #f4f4f5; --xt-muted: #a1a1aa; --xt-accent: #38bdf8; --xt-accent-text: #09090b;
          --xt-log-bg: #09090b; --xt-log-text: #d4d4d8; --xt-shadow: 0 14px 36px rgba(0,0,0,0.55);
        }
      }
      .xt-bm-popover {
        position: fixed; z-index: 2147483647; width: max-content; max-width: calc(100vw - 24px);
        box-sizing: border-box; color: var(--xt-text); border: 1px solid transparent;
        border-radius: 15px; padding: 6px; overflow: hidden;
        background: linear-gradient(var(--xt-glass), var(--xt-glass)) padding-box,
          linear-gradient(135deg, #38bdf8, #818cf8) border-box;
        box-shadow: 0 0 16px rgba(56,189,248,.38), 0 0 24px rgba(129,140,248,.24), var(--xt-shadow);
        -webkit-backdrop-filter: blur(16px) saturate(1.25); backdrop-filter: blur(16px) saturate(1.25);
        display: flex; flex-direction: column;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px;
      }
      :root { --xt-glass: rgba(255,255,255,.92); }
      @media (prefers-color-scheme: dark) { :root { --xt-glass: rgba(24,24,27,.92); } }
      .xt-bm-popover.xt-bm-flip-up { flex-direction: column-reverse; }
      .xt-bm-measuring { visibility: hidden; }
      .xt-bm-row { display: flex; align-items: center; gap: 4px; min-height: 34px; white-space: nowrap; }
      .xt-bm-popover button { font-family: inherit; }
      .xt-bm-quick, .xt-bm-trigger, .xt-bm-close {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        box-sizing: border-box; min-height: 32px; border-radius: 10px; cursor: pointer;
      }
      .xt-bm-quick { padding: 0 10px; white-space: nowrap; }
      .xt-bm-trigger {
        padding: 0 9px; background: var(--xt-surface); color: var(--xt-text);
        border: 1px solid var(--xt-border); font-size: 12px; font-weight: 600;
      }
      .xt-bm-trigger svg { display: block; flex: 0 0 14px; }
      .xt-bm-close { width: 30px; padding: 0; background: transparent; border: 0; color: var(--xt-muted); font-size: 15px; }
      .xt-bm-drawer-grid { display: grid; grid-template-rows: 0fr; min-height: 0; transition: grid-template-rows 180ms ease; }
      .xt-bm-popover.xt-bm-expanded .xt-bm-drawer-grid { grid-template-rows: 1fr; }
      .xt-bm-drawer { min-height: 0; overflow: hidden; opacity: 0; transition: opacity 140ms ease; }
      .xt-bm-popover.xt-bm-expanded .xt-bm-drawer { opacity: 1; padding: 8px 4px 4px; }
      .xt-bm-drawer-inner { max-height: var(--xt-bm-drawer-max, 220px); overflow-y: auto; }
      .xt-bm-cats { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 9px; max-height: 140px; overflow-y: auto; }
      .xt-bm-cat-btn {
        background: var(--xt-surface); color: var(--xt-text); border: 1px solid var(--xt-border);
        border-radius: 999px; padding: 4px 10px; font-size: 12px; cursor: pointer;
      }
      .xt-bm-cat-btn:hover { border-color: var(--xt-accent); color: var(--xt-accent); }
      .xt-bm-new-row { display: flex; gap: 6px; }
      .xt-bm-input {
        flex: 1; background: var(--xt-surface); color: var(--xt-text); border: 1px solid var(--xt-border);
        border-radius: 8px; padding: 6px 8px; font-size: 12px; outline: none;
      }
      .xt-bm-primary {
        background: var(--xt-accent); color: var(--xt-accent-text); border: none; border-radius: 8px;
        padding: 7px 12px; font-size: 12px; font-weight: 600; cursor: pointer;
      }
      .xt-sync-fab {
        position: fixed; top: 84px; right: 18px; z-index: 2147483646;
        background: var(--xt-bg); color: var(--xt-text); border: 1px solid var(--xt-border);
        box-sizing: border-box; width: 38px; height: 38px; padding: 0;
        border-radius: 999px; display: flex; align-items: center; justify-content: flex-start; gap: 8px;
        font-size: 13px; font-weight: 600; white-space: nowrap;
        box-shadow: var(--xt-shadow); cursor: grab; touch-action: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        transition: width 0.2s ease, padding 0.2s ease;
      }
      .xt-sync-fab:hover:not(.xt-sync-fab-dragging) { width: min(200px, calc(100vw - 24px)); padding: 0 12px; }
      .xt-sync-fab-dragging { cursor: grabbing; }
      .xt-sync-icon { flex: 0 0 36px; text-align: center; }
      .xt-sync-label { max-width: 0; opacity: 0; overflow: hidden; transition: max-width 0.2s ease, opacity 0.16s ease; }
      .xt-sync-fab:hover:not(.xt-sync-fab-dragging) .xt-sync-label { max-width: 152px; opacity: 1; }
      .xt-sync-panel {
        position: fixed; top: 84px; right: 18px; z-index: 2147483647; width: 320px;
        background: var(--xt-bg); color: var(--xt-text); border: 1px solid var(--xt-border);
        border-radius: 14px; box-shadow: var(--xt-shadow); padding: 14px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px;
      }
      .xt-sync-head { display: flex; justify-content: space-between; align-items: center; font-weight: 700; margin-bottom: 8px; }
      .xt-sync-log {
        background: var(--xt-log-bg); color: var(--xt-log-text); border: 1px solid var(--xt-border);
        border-radius: 8px; padding: 8px; height: 76px; overflow-y: auto; font-family: monospace;
        font-size: 11px; line-height: 1.45; margin-bottom: 10px; white-space: pre-wrap;
      }
      .xt-sync-bar-wrap { background: var(--xt-surface); border-radius: 999px; height: 6px; overflow: hidden; margin: 4px 0 10px; }
      .xt-sync-bar { background: var(--xt-accent); height: 100%; width: 0%; transition: width 0.25s; }
      .xt-sync-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 6px; }
      .xt-sync-sec {
        background: transparent; color: var(--xt-text); border: 1px solid var(--xt-border);
        border-radius: 8px; padding: 7px 10px; font-size: 12px; cursor: pointer;
      }
    `;
    document.head.appendChild(style);
  }

  function extractPostIdsInEl(el) {
    const ids = new Set();
    const sel = activeSelectors().permalinkSelector;
    el.querySelectorAll(sel).forEach((a) => {
      const m = a.href.match(isX ? /\/status\/(\d+)/ : isInstagram
        ? /\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/ : /\/post\/([A-Za-z0-9_-]+)/);
      if (m) ids.add(m[1]);
    });
    return ids;
  }

  function findSinglePostContainer(startEl) {
    if (selectorOverrides.postContainer && !isThreads) {
      const selected = startEl?.closest?.(activeSelectors().postContainer);
      if (selected) return selected;
    }
    if (isX) {
      const article = startEl?.closest?.('article[data-testid="tweet"], article');
      if (article) return article;
    }
    let cur = startEl;
    let best = startEl;
    for (let i = 0; i < 16 && cur && cur !== document.body; i++) {
      if (isThreads) {
        const header = [...cur.querySelectorAll('[dir="auto"], h1, h2, header, span')].some((el) =>
          !el.contains(startEl) && /^(?:串文|thread|[\d.,]+\s*(?:萬|万|[kKmM])?\s*(?:次瀏覽|views?))$/i.test(el.textContent.trim()));
        if (header) break;
      }
      const ids = extractPostIdsInEl(cur);
      if (ids.size === 1) best = cur;
      else if (ids.size > 1) break;
      if (isThreads && ids.size === 1 && cur.matches('div[data-pressable-container="true"]') &&
          cur.querySelector('button, [role="button"]')) return cur;
      cur = cur.parentElement;
    }
    return best;
  }

  function isElementVisible(el) {
    if (!el.getClientRects().length) return false;
    const style = window.getComputedStyle(el);
    return !(style.display === "none" || style.visibility === "hidden" || style.opacity === "0");
  }

  function extractVisibleEngagement(container) {
    return XTBackfillUtils.extractEngagement(container, isElementVisible);
  }

  function extractXIdentity(container) {
    const identity = XTBackfillUtils.extractXPostIdentity(container, "", activeSelectors().permalinkSelector);
    const detail = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)\/?$/i);
    if (!detail || !container || (identity.postId && !identity.error) || identity.postId && identity.postId !== detail[2]) {
      return identity;
    }
    const articles = [...document.querySelectorAll(activeSelectors().postContainer)]
      .filter((article) => !article.parentElement?.closest("article"));
    const authorOf = (article) => {
      for (const link of article.querySelectorAll('a[href^="/"]')) {
        const handle = link.getAttribute("href")?.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
        if (handle) return handle[1].toLowerCase();
      }
      return "";
    };
    const author = authorOf(container);
    const unresolvedMainCandidates = articles.filter((article) => {
      const candidate = XTBackfillUtils.extractXPostIdentity(article, "", activeSelectors().permalinkSelector);
      const candidateAuthor = authorOf(article);
      return (!candidate.postId || candidate.postId === detail[2]) &&
        (candidateAuthor === detail[1].toLowerCase() || !candidateAuthor);
    });
    const isMain = articles.includes(container) &&
      (!author || author === detail[1].toLowerCase()) &&
      (unresolvedMainCandidates.length === 1 && unresolvedMainCandidates[0] === container ||
       articles.length === 1 && unresolvedMainCandidates.includes(container));
    return XTBackfillUtils.resolveXDetailIdentity(
      container, location.href, isMain, activeSelectors().permalinkSelector
    );
  }

  function seekVideoFrame(video) {
    return new Promise((resolve) => {
      const done = () => resolve();
      const timer = setTimeout(done, 2500);
      const ready = () => {
        if (video.duration > 0.5) {
          video.addEventListener("seeked", () => { clearTimeout(timer); done(); }, { once: true });
          try { video.currentTime = 0.5; } catch { clearTimeout(timer); done(); }
        } else { clearTimeout(timer); done(); }
      };
      if (video.readyState >= 2) ready();
      else {
        video.addEventListener("loadeddata", ready, { once: true });
        try { video.load?.(); } catch {}
      }
    });
  }

  async function prepareVideoFrames(container) {
    const videos = [...(container?.querySelectorAll?.("video") || [])].filter((v) => {
      const poster = v.getAttribute("poster") ? v.poster : "";
      return !/^https?:\/\//i.test(poster) || XTRepairUtils.isAvatarUrl(poster);
    });
    for (const video of videos) await seekVideoFrame(video);
  }

  function collectVideoInfo(container, wantFrame) {
    const videos = [...(container?.querySelectorAll?.("video") || [])];
    const info = { hasVideo: videos.length > 0, poster: "", thumbData: "" };
    if (!info.hasVideo) return info;
    for (const video of videos) {
      const rawPoster = video.getAttribute?.("poster") || "";
      const poster = rawPoster ? (video.poster || rawPoster) : "";
      if (/^https?:\/\//i.test(poster) && !XTRepairUtils.isAvatarUrl(poster) && !info.poster) info.poster = poster;
    }
    if (!info.poster) {
      const cover = [...container.querySelectorAll("img")].find(XTRepairUtils.isRealPostImage);
      if (cover) info.poster = cover.currentSrc || cover.src;
    }
    if (info.poster || !wantFrame) return info;
    for (const video of videos) {
      try {
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) continue;
        const scale = Math.min(1, 480 / video.videoWidth);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL("image/jpeg", 0.7);
        if (data.length > 1200) { info.thumbData = data; break; }
      } catch {
        // Tainted canvas (CORS) or detached frame: fall through to the background og:image tier.
      }
    }
    return info;
  }

  function parsePostSnapshot(container) {
    if (isInstagram) return parseInstagramSnapshot(container);
    const platform = isX ? "x" : "threads";
    if (!container) return null;
    const identity = isX ? extractXIdentity(container) : null;
    if (identity?.error) return null;
    const linkEl = isX ? null : container.querySelector(activeSelectors().permalinkSelector);
    const url = identity?.url || (linkEl ? linkEl.href.split("?")[0] : location.href);
    const idMatch = isX ? null : url.match(/\/post\/([A-Za-z0-9_-]+)/);
    const postId = identity?.postId || (idMatch ? idMatch[1] : "");

    let author = identity?.author || "";
    const userMatch = isX ? null : url.match(/https?:\/\/[^/]+\/@([^/]+)\/post\//);
    if (userMatch) author = "@" + userMatch[1];

    const avatarImg = container.querySelector('img[alt*="profile" i], img[src*="profile_images"], img[alt*="大頭貼"]');
    const avatar = avatarImg ? avatarImg.src : "";
    let rawText;
    if (isX) rawText = XTBackfillUtils.extractXText(container);
    else {
      rawText = XTBackfillUtils.extractThreadsText(container, author);
      if (!rawText) {
        rawText = XTBackfillUtils.cleanThreadsText(container.innerText || "", author);
      }
    }
    const text = String(rawText || "").trim().slice(0, 500);

    const media = [];
    const video = collectVideoInfo(container, true);
    if (video.poster) media.push(video.poster);
    if (selectorOverrides.mediaSelector) {
      container.querySelectorAll(activeSelectors().mediaSelector).forEach((el) => {
        const src = el.currentSrc || el.src;
        if (el.tagName === "IMG" && XTRepairUtils.isRealPostImage(el) && !media.includes(src)) media.push(src);
      });
    } else if (isX) {
      container.querySelectorAll("img").forEach((img) => {
        if (!XTRepairUtils.isRealPostImage(img)) return;
        const src = (img.currentSrc || img.src).replace(/(pbs\.twimg\.com\/media\/[^?]+\?[^#]*name=)[^&]+/i, "$1orig");
        if (!media.includes(src)) media.push(src);
      });
    } else {
      container.querySelectorAll("img").forEach((img) => {
        if (!XTRepairUtils.isRealPostImage(img)) return;
        const src = img.currentSrc || img.src;
        if (!media.includes(src)) media.push(src);
      });
    }
    const snapshot = { id: `${platform}_${postId || Date.now()}`, platform, postId, url, author, avatar, text, media };
    if (video.hasVideo) snapshot.hasVideo = true;
    if (!media.length && video.thumbData) snapshot.thumbData = video.thumbData;
    const pageViews = isThreads && /^\/@?[^/]+\/post\//.test(location.pathname) ? extractThreadsPageViews() : null;
    const domEng = extractVisibleEngagement(container);
    const engagement = [domEng, pageViews]
      .filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0)
      .reduce((max, v) => (max === null || v > max ? v : max), null);
    if (engagement !== null) snapshot.engagement = engagement;
    return snapshot;
  }

  function isInstagramCaptureVisible(element) {
    if (!element?.getClientRects().length) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function getInstagramAuthor(container) {
    for (const link of container.querySelectorAll('a[href^="/"], a[href*="instagram.com/"]')) {
      try {
        const path = new URL(link.href, location.origin).pathname;
        const match = path.match(/^\/@?([A-Za-z0-9._]+)\/?$/);
        if (match && XTBackfillUtils.isInstagramUsername(match[1])) return `@${match[1]}`;
      } catch {}
    }
    return "";
  }

  function getInstagramCaption(container, author) {
    const selectors = ['[data-testid*="caption"]', "[data-caption]", "h1", '[dir="auto"]'];
    for (const selector of selectors) {
      for (const element of container.querySelectorAll(selector)) {
        if (!isInstagramCaptureVisible(element)) continue;
        const text = String(element.innerText || element.textContent || "").trim();
        if (!text || text === author || /^(like|reply|comment|share|save|follow)$/i.test(text)) continue;
        return text.slice(0, 500);
      }
    }
    return "";
  }

  function isInstagramThumbnailImage(image) {
    return XTRepairUtils.isRealPostImage(image);
  }

  function getInstagramThumbnail(container) {
    const elements = selectorOverrides.mediaSelector ? [...container.querySelectorAll(activeSelectors().mediaSelector)] : null;
    const video = (elements || [...container.querySelectorAll("video")]).find(el => el.tagName === "VIDEO" && isInstagramCaptureVisible(el));
    const candidates = [video?.poster, ...(elements || [...container.querySelectorAll("img")]).filter(el => el.tagName === "IMG")
      .filter(isInstagramThumbnailImage).map((image) => image.src)];
    for (const candidate of candidates) {
      if (!candidate || XTRepairUtils.isAvatarUrl(candidate)) continue;
      try {
        const url = new URL(candidate, location.origin);
        if (url.protocol === "https:" &&
            (url.hostname.endsWith(".cdninstagram.com") || url.hostname.endsWith(".fbcdn.net"))) {
          return url.href;
        }
      } catch {}
    }
    return "";
  }

  function findInstagramPostContainer(startEl) {
    if (selectorOverrides.postContainer) {
      const selected = startEl?.closest?.(activeSelectors().postContainer);
      if (selected && isInstagramCaptureVisible(selected)) return selected;
    }
    const dialog = startEl?.closest('[role="dialog"]');
    if (dialog && isInstagramCaptureVisible(dialog)) return dialog;
    const article = startEl?.closest("article");
    if (article && isInstagramCaptureVisible(article)) return article;
    if (!/^\/(?:p|reel|reels)\/[^/]+/.test(location.pathname)) {
      return findSinglePostContainer(startEl);
    }

    let current = startEl;
    let best = null;
    for (let depth = 0; depth < 16 && current && current !== document.body; depth++) {
      if (isInstagramCaptureVisible(current)) {
        const hasVideo = [...current.querySelectorAll("video")].some(isInstagramCaptureVisible);
        const hasImage = [...current.querySelectorAll("img")].some(isInstagramThumbnailImage);
        if (hasVideo || hasImage) {
          best = current;
          if (getInstagramAuthor(current) || getInstagramCaption(current, "")) return current;
        }
      }
      if (current.matches("main, [role='main']")) break;
      current = current.parentElement;
    }
    return best || findSinglePostContainer(startEl) || document.body;
  }

  function findNativeInstagramSaveButton(original, container) {
    if (original?.isConnected && isBookmarkTrigger(original)) return original;
    const scope = container?.isConnected ? container : document;
    const candidates = [...scope.querySelectorAll(selectorOverrides.saveButtonSelector || 'button, [role="button"]')]
      .filter((candidate) => isBookmarkTrigger(candidate));
    return candidates.length === 1 ? candidates[0] : null;
  }

  function parseInstagramSnapshot(container) {
    const root = container || document;
    const linkEl = root.querySelector(activeSelectors().permalinkSelector);
    const detailUrl = /^\/(?:p|reel|reels)\/[^/]+/.test(location.pathname) ? location.href : "";
    const url = XTInstagramNormalizer.normalizePostUrl(detailUrl || linkEl?.href || "", detailUrl);
    if (!url) return null;
    const match = url.match(/\/(?:p|reel|reels)\/([^/]+)\//);
    if (!match) return null;
    const author = getInstagramAuthor(root);
    const caption = getInstagramCaption(root, author);
    const text = caption || String(root.innerText || "").trim().slice(0, 500);
    const video = collectVideoInfo(root, true);
    const imageUrl = video.poster || getInstagramThumbnail(root);
    const dateEl = root.querySelector("time[datetime]");
    const engagement = extractVisibleEngagement(root);
    return {
      id: `instagram_${match[1]}`,
      postId: match[1],
      platform: "instagram",
      url,
      author,
      text,
      captionExtracted: !!caption,
      imageUrl,
      media: imageUrl ? [imageUrl] : [],
      ...(video.hasVideo || /\/reels?\//.test(url) ? { hasVideo: true } : {}),
      ...(!imageUrl && video.thumbData ? { thumbData: video.thumbData } : {}),
      ...(engagement !== null ? { engagement } : {}),
      ...(dateEl?.dateTime && Number.isFinite(Date.parse(dateEl.dateTime))
        ? { postDate: new Date(dateEl.dateTime).toISOString() } : {})
    };
  }

  function isBookmarkTrigger(target) {
    if (!target || !(target instanceof Element)) return null;
    if (selectorOverrides.saveButtonSelector || selectorOverrides.saveButtonAriaRegex || selectorOverrides.unsaveButtonAriaRegex) {
      const rules = activeSelectors();
      const btn = target.closest(rules.saveButtonSelector);
      if (!btn) return null;
      const labels = [btn.getAttribute("aria-label") || "", ...[...btn.querySelectorAll("[aria-label]")].map(el => el.getAttribute("aria-label") || "")];
      if (labels.some(label => new RegExp(rules.unsaveButtonAriaRegex, "i").test(label.slice(0, 256)))) return null;
      if (labels.some(label => new RegExp(rules.saveButtonAriaRegex, "i").test(label.slice(0, 256)))) return btn;
    }
    if (isX || isThreads) return XTBackfillUtils.isSaveButton(target, platform)
      ? (isX ? XTBackfillUtils.getXBookmarkControl(target) : target.closest('button, [role="button"]'))
      : null;
    if (isInstagram) {
      const btn = target.closest('[role="button"], button');
      if (!btn) return null;
      const label = (btn.getAttribute("aria-label") || btn.innerText || "").toLowerCase();
      if ((/\bsave\b|\bbookmark\b|儲存|珍藏/.test(label)) && !/saved|remove/.test(label)) return btn;
      const svgLabel = btn.querySelector('svg[aria-label]');
      if (svgLabel) {
        const sl = (svgLabel.getAttribute("aria-label") || "").toLowerCase();
        if ((/\bsave\b|\bbookmark\b|儲存|珍藏/.test(sl)) && !/saved|remove/.test(sl)) return btn;
      }
    }
    return null;
  }

  function isUnsaveButton(el, targetPlatform) {
    if (selectorOverrides.unsaveButtonAriaRegex || selectorOverrides.saveButtonSelector) {
      const rules = activeSelectors();
      const control = el?.closest?.(rules.saveButtonSelector);
      if (control) {
        const labels = [control.getAttribute("aria-label") || "", ...[...control.querySelectorAll("[aria-label]")].map(node => node.getAttribute("aria-label") || "")];
        if (labels.some(label => new RegExp(rules.unsaveButtonAriaRegex, "i").test(label.slice(0, 256)))) return true;
      }
    }
    return XTBackfillUtils.isUnsaveButton(el, targetPlatform);
  }

  function findThreadsNativeFolderOption(category) {
    const wanted = String(category || "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
    if (!wanted) return null;
    const candidates = [...document.querySelectorAll(
      'button, [role="button"], [role="menuitem"], [role="option"], [role="menu"] a, [role="dialog"] a'
    )];
    for (const candidate of candidates) {
      if (!candidate.isConnected || candidate.disabled || candidate.getAttribute("aria-disabled") === "true" ||
          candidate.getAttribute("aria-checked") === "true") continue;
      const label = [
        candidate.getAttribute("aria-label"),
        candidate.getAttribute("title"),
        candidate.innerText,
        candidate.textContent
      ].filter(Boolean).map((text) => String(text).replace(/\s+/g, " ").trim().toLocaleLowerCase());
      if (label.some((text) => text === wanted)) return candidate;
    }
    return null;
  }

  function watchAndSyncThreadsNativeFolder(category) {
    if (!isThreads || !category) return;
    const clickMatch = () => {
      const option = findThreadsNativeFolderOption(category);
      if (!option) return false;
      option.click();
      return true;
    };
    if (clickMatch()) return;
    const observer = new MutationObserver(() => {
      if (clickMatch()) finish();
    });
    const timer = setTimeout(finish, 2200);
    function finish() {
      clearTimeout(timer);
      observer.disconnect();
    }
    observer.observe(document.documentElement || document, { childList: true, subtree: true, attributes: true });
  }

  function syncNativeUnsave(target) {
    const container = findSinglePostContainer(target);
    const urlValue = isX ? extractXIdentity(container).url
      : parsePostSnapshot(container)?.url;
    const url = XTBackfillUtils.normalizeSocialPostUrl(platform, urlValue || "");
    if (!url) return;
    chrome.runtime.sendMessage({ type: "NATIVE_UNSAVE_LOCAL", platform, url }).catch(() => {});
  }

  function closePopover() {
    popoverRequest++;
    focusLockedPointerTarget = null;
    if (activePopover) {
      const pop = activePopover;
      activePopover = null;
      activePopoverTrigger = null;
      clearTimeout(pop.openTimer);
      clearTimeout(pop.closeTimer);
      clearTimeout(pop.visibilityTimer);
      pop.cleanupTracking?.();
      pop.remove();
    }
  }

  async function openCategoryPopover(btn, rect) {
    closePopover();
    const request = popoverRequest;
    injectStyles();
    const container = isInstagram ? findInstagramPostContainer(btn) : findSinglePostContainer(btn);
    if (!container) {
      if (isX) logPlatform("Bookmark click skipped: no safe post container was found.", "WARN");
      return;
    }
    const initialPostRect = container.getBoundingClientRect();
    const snapshot = parsePostSnapshot(container);
    if (isX && !snapshot) {
      const reason = extractXIdentity(container).error || "tweet metadata";
      logPlatform(`Bookmark click skipped: ${reason} unavailable in the active post container.`, "WARN");
    } else if (isX && (!snapshot.author || !snapshot.url || (!snapshot.text && !snapshot.media?.length && !snapshot.hasVideo))) {
      const missing = [
        !snapshot.author && "author",
        !snapshot.url && "permalink",
        !snapshot.text && !snapshot.media?.length && !snapshot.hasVideo && "content"
      ].filter(Boolean);
      logPlatform(`Bookmark snapshot incomplete: ${missing.join(", ")} unavailable.`, "WARN");
    }
    if (isInstagram) {
      if (!snapshot) {
        logPlatform("Post metadata extraction failed: no supported /p/, /reel/, or /reels/ post URL was found.", "WARN");
      } else {
        const missing = [];
        if (!snapshot.author) missing.push("author");
        if (!snapshot.captionExtracted) missing.push("caption");
        if (snapshot.engagement === undefined) missing.push("engagement count");
        if (!snapshot.imageUrl) missing.push("thumbnail");
        if (missing.length) {
          logPlatform(`Post metadata incomplete: ${missing.join(", ")} unavailable in the active post container.`, "WARN");
        }
      }
    }
    const revision = scrollDismissRevision;
    const [resp, stored] = await Promise.all([
      chrome.runtime.sendMessage({ type: "GET_STATE" }),
      chrome.storage.local.get("scrollDismissMode")
    ]);
    if (request !== popoverRequest) return;
    if (revision === scrollDismissRevision) {
      scrollDismissMode = stored.scrollDismissMode === "on_scroll" ? "on_scroll" : "follow_post";
    }
    const categories = resp?.categories || ["技術工具", "靈感設計", "待讀清單"];

    const pop = document.createElement("div");
    pop.className = "xt-bm-popover";
    pop.innerHTML = `
      <div class="xt-bm-row">
        <button class="xt-bm-primary xt-bm-quick" type="button">⚡ 快速儲存</button>
        <button class="xt-bm-trigger" type="button" aria-expanded="false">${XTBookmarkCapsuleUtils.FOLDER_ICON_SVG}<span>選分類 ▾</span></button>
        <button class="xt-bm-close" type="button" aria-label="關閉">✕</button>
      </div>
      <div class="xt-bm-drawer-grid"><div class="xt-bm-drawer"><div class="xt-bm-drawer-inner">
        <div class="xt-bm-cats"></div>
        <div class="xt-bm-new-row">
          <input class="xt-bm-input" type="text" placeholder="新增分類..." />
          <button class="xt-bm-primary xt-bm-create" type="button">建立並存</button>
        </div>
      </div></div></div>
    `;

    const catsWrap = pop.querySelector(".xt-bm-cats");
    const chooseAndSave = async (catName) => {
      try {
        const item = isInstagram ? sanitizeInstagramItem(snapshot) : snapshot;
        if (!item) {
          if (isX) {
            logPlatform("Bookmark save failed: no valid post data was extracted.", "ERROR");
            return;
          }
          if (isInstagram && snapshot) {
            logPlatform("Bookmark save failed: extracted URL is not a valid Instagram post permalink.", "WARN");
          }
        } else {
          const result = await chrome.runtime.sendMessage({
            type: "SAVE_BOOKMARK",
            item: { ...item, category: catName }
          });
          if (!result?.ok && isX) {
            logPlatform(`Bookmark save failed: ${String(result?.error || "background rejected the request").slice(0, 100)}.`, "ERROR");
            return;
          }
          if (!result?.ok && isInstagram) {
            logPlatform(`Bookmark save failed: ${String(result?.error || "background rejected the request").slice(0, 100)}.`, "WARN");
          }
        }
      } catch (error) {
        if (isX) {
          logPlatform(`Bookmark save failed: ${String(error?.message || "extension save request failed").replace(/[\r\n]+/g, " ").slice(0, 100)}.`, "ERROR");
          return;
        }
        if (isInstagram) {
          const reason = String(error?.message || "extension save request failed").replace(/[\r\n]+/g, " ").slice(0, 100);
          logPlatform(`Bookmark save failed: ${reason}.`, "WARN");
        }
      }
      closePopover();
      if (isInstagram) await sleep(0);
      const nativeButton = isInstagram ? findNativeInstagramSaveButton(btn, container) : btn;
      if (!nativeButton?.isConnected || nativeButton.disabled ||
          nativeButton.getAttribute("aria-disabled") === "true") {
        if (isInstagram) logPlatform("Native Save button re-trigger failed: no unique enabled post button remained.", "WARN");
        return;
      }
      bypassSet.add(nativeButton);
      nativeButton.click();
      if (isThreads && catName) watchAndSyncThreadsNativeFolder(catName);
    };

    categories.forEach((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "xt-bm-cat-btn";
      b.textContent = c;
      b.onclick = () => chooseAndSave(c);
      catsWrap.appendChild(b);
    });

    const input = pop.querySelector(".xt-bm-input");
    pop.querySelector(".xt-bm-create").onclick = () => { if (input.value.trim()) chooseAndSave(input.value.trim()); };
    const quickButton = pop.querySelector(".xt-bm-quick");
    if (quickButton) quickButton.onclick = () => chooseAndSave("");
    pop.querySelector(".xt-bm-close").onclick = closePopover;

    let drawerOpen = false;
    let postIntersecting = true;
    const hasFocusedControl = () => pop.contains(document.activeElement) &&
      document.activeElement.matches("input, select");
    const trigger = pop.querySelector(".xt-bm-trigger");
    const drawer = pop.querySelector(".xt-bm-drawer-inner");
    const setDrawer = (open) => {
      drawerOpen = open;
      pop.classList.toggle("xt-bm-expanded", open);
      trigger.setAttribute("aria-expanded", String(open));
    };
    const scheduleDrawer = (open, delay) => {
      if (activePopover !== pop) return;
      clearTimeout(pop.openTimer);
      clearTimeout(pop.closeTimer);
      const timerKey = open ? "openTimer" : "closeTimer";
      pop[timerKey] = setTimeout(() => {
        if (open || !hasFocusedControl()) setDrawer(open);
      }, delay);
    };
    pop.addEventListener("pointerenter", () => scheduleDrawer(true, 140));
    pop.addEventListener("pointerleave", () => {
      if (!hasFocusedControl()) scheduleDrawer(false, 280);
    });
    trigger.addEventListener("click", () => {
      clearTimeout(pop.openTimer);
      clearTimeout(pop.closeTimer);
      setDrawer(!drawerOpen);
    });
    pop.addEventListener("focusout", (event) => {
      if (event.target.matches("input, select") &&
          !(pop.contains(event.relatedTarget) && event.relatedTarget?.matches?.("input, select")) &&
          !pop.matches(":hover")) {
        scheduleDrawer(false, 280);
      }
      clearTimeout(pop.visibilityTimer);
      pop.visibilityTimer = setTimeout(() => {
        if (activePopover !== pop || scrollDismissMode !== "follow_post" || hasFocusedControl()) return;
        if (!postIntersecting) closePopover();
        else updatePosition();
      }, 0);
    });

    pop.style.left = "0px";
    pop.style.top = "0px";
    pop.classList.add("xt-bm-measuring", "xt-bm-expanded");
    document.body.appendChild(pop);
    activePopover = pop;
    activePopoverTrigger = btn;
    const expandedRect = pop.getBoundingClientRect();
    const collapsedHeight = pop.querySelector(".xt-bm-row").getBoundingClientRect().height + 14;
    pop.classList.remove("xt-bm-expanded");
    const place = (anchor) => {
      const placement = XTBookmarkCapsuleUtils.computeCapsulePlacement(
        anchor, window.innerWidth, window.innerHeight, expandedRect.width,
        collapsedHeight, expandedRect.height, 12, 8
      );
      pop.classList.toggle("xt-bm-flip-up", placement.flipUp);
      pop.style.left = `${placement.left}px`;
      pop.style.maxHeight = `${placement.maxHeight}px`;
      drawer.style.setProperty("--xt-bm-drawer-max", `${placement.drawerMaxHeight}px`);
      pop.style.top = placement.flipUp ? "auto" : `${placement.top}px`;
      pop.style.bottom = placement.flipUp ? `${placement.bottom}px` : "auto";
    };
    const updatePosition = () => {
      if (activePopover !== pop) return;
      const postRect = container.getBoundingClientRect();
      const style = getComputedStyle(container);
      if (!container.isConnected || style.display === "none" || style.visibility === "hidden" ||
          postRect.bottom <= 0 || postRect.top >= window.innerHeight ||
          postRect.right <= 0 || postRect.left >= window.innerWidth) {
        if (!hasFocusedControl()) closePopover();
        return;
      }
      const anchor = btn.isConnected ? btn.getBoundingClientRect() : {
        left: rect.left + postRect.left - initialPostRect.left,
        width: rect.width,
        top: rect.top + postRect.top - initialPostRect.top,
        bottom: rect.bottom + postRect.top - initialPostRect.top
      };
      place(anchor);
    };
    const onScroll = (event) => {
      if (event.target instanceof Node && pop.contains(event.target)) return;
      if (scrollDismissMode === "on_scroll") {
        if (!hasFocusedControl()) closePopover();
      } else {
        updatePosition();
      }
    };
    const onResize = () => {
      if (scrollDismissMode === "follow_post") updatePosition();
    };
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
      if (activePopover !== pop) return;
      for (const entry of entries) {
        if (entry.target !== container) continue;
        postIntersecting = entry.isIntersecting;
        if (!postIntersecting && scrollDismissMode === "follow_post" && !hasFocusedControl()) closePopover();
      }
    }) : null;
    pop.updateScrollMode = () => {
      if (scrollDismissMode !== "follow_post") return;
      if (!postIntersecting && !hasFocusedControl()) closePopover();
      else updatePosition();
    };
    pop.cleanupTracking = () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("wheel", onScroll, true);
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("wheel", onScroll, true);
    window.addEventListener("resize", onResize);
    observer?.observe(container);
    place(btn.isConnected ? btn.getBoundingClientRect() : rect);
    pop.classList.remove("xt-bm-measuring");
    if (isX) logPlatform("Opened category picker for bookmark");
  }

  document.addEventListener("pointerdown", (e) => {
    focusLockedPointerTarget = null;
    if (!activePopover || activePopover.contains(e.target) || activePopoverTrigger?.contains(e.target)) return;
    if (activePopover.contains(document.activeElement) && document.activeElement.matches("input, select")) {
      focusLockedPointerTarget = e.target;
      return;
    }
    closePopover();
  }, true);

  document.addEventListener("click", (e) => {
    const lockedPointer = focusLockedPointerTarget === e.target;
    focusLockedPointerTarget = null;
    if (!activePopover || lockedPointer || activePopover.contains(e.target) ||
        activePopoverTrigger?.contains(e.target) ||
        (activePopover.contains(document.activeElement) && document.activeElement.matches("input, select"))) return;
    closePopover();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopover();
  }, true);

  ["pointerdown", "mousedown", "click"].forEach((evtName) => {
    document.addEventListener(evtName, (e) => {
      if ((isX || isThreads) && isUnsaveButton(e.target, platform)) {
        if (evtName === "click") syncNativeUnsave(e.target);
        return;
      }
      const btn = isBookmarkTrigger(e.target);
      if (!btn) return;
      if (bypassSet.has(btn)) {
        if (evtName === "click") bypassSet.delete(btn);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (evtName === "click") {
        openCategoryPopover(btn, btn.getBoundingClientRect()).catch(() => {
          console.error("[BOOKMARK] Could not open category picker.");
        });
      }
    }, true);
  });

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function isSavedPage() {
    return XTBackfillUtils.isSavedPath(platform, location.href);
  }

  function syncInstagramSavedBufferRoute() {
    if (!isInstagram) return;
    const savedPage = isSavedPage();
    const wasSavedPage = instagramSavedBuffer.wasOnSavedPage;
    instagramSavedBuffer.updateRoute(savedPage);
    if (wasSavedPage && !savedPage && backfillActive) {
      syncPaused = true;
      backfillActive = false;
      logPlatform("Backfill stopped after leaving the saved page.", "WARN");
    }
  }

  function logPlatform(message, level = "INFO") {
    const scope = platform === "x" ? "X" : platform === "threads" ? "THREADS" : "IG";
    const line = `[${new Date().toTimeString().slice(0, 8)}] [${level}] [${scope}] ${message}`;
    const logBox = syncPanel?.querySelector("#xt-sync-log");
    if (logBox) logBox.textContent = `${line}\n${logBox.textContent}`;
    chrome.runtime.sendMessage({ type: "LOG_EVENT", scope, level, message }).catch(() => {});
  }

  function setPendingBackfill() {
    try { sessionStorage.setItem("xt_pendingBackfillModal", String(Date.now() + 30000)); } catch {}
  }

  function hasPendingBackfill() {
    const now = Date.now();
    const until = Number(new URLSearchParams(location.search).get("xt_bm_backfill_until"));
    let sessionUntil = 0;
    try { sessionUntil = Number(sessionStorage.getItem("xt_pendingBackfillModal") || 0); } catch {}
    return (Number.isFinite(until) && until >= now && until <= now + 30000) ||
      (Number.isFinite(sessionUntil) && sessionUntil >= now && sessionUntil <= now + 30000);
  }

  function consumePendingBackfill() {
    const until = Number(new URLSearchParams(location.search).get("xt_bm_backfill_until"));
    let sessionUntil = 0;
    try {
      sessionUntil = Number(sessionStorage.getItem("xt_pendingBackfillModal") || 0);
      sessionStorage.removeItem("xt_pendingBackfillModal");
    } catch {}
    if (Number.isFinite(until) && until >= Date.now() && until <= Date.now() + 30000) {
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete("xt_bm_backfill_until");
      history.replaceState(history.state, "", cleanUrl.href);
      return true;
    }
    return Number.isFinite(sessionUntil) && sessionUntil >= Date.now() && sessionUntil <= Date.now() + 30000;
  }

  async function getSavedPageUrl() {
    if (platform !== "instagram") return XTBackfillUtils.canonicalSavedUrl(platform);
    const stored = await chrome.storage.local.get(["igUsername", "settings"]);
    let username = stored.igUsername || stored.settings?.igUsername || detectInstagramUsername();
    if (!XTBackfillUtils.isInstagramUsername(username)) {
      if (igPromptShown) return "";
      igPromptShown = true;
      username = window.prompt("IG 帳號名稱（不含 @）:");
    }
    if (!XTBackfillUtils.isInstagramUsername(username)) return "";
    await persistInstagramUsername(username);
    return XTBackfillUtils.canonicalSavedUrl("instagram", username);
  }

  async function navigateToSavedPage() {
    if (isSavedPage()) {
      openBackfillModal();
      return;
    }
    const url = await getSavedPageUrl();
    if (!url) {
      logPlatform("Saved-page navigation cancelled; a valid IG username is required.", "WARN");
      return;
    }
    setPendingBackfill();
    const target = new URL(url);
    target.searchParams.set("xt_bm_backfill_until", String(Date.now() + 30000));
    location.assign(target.href);
  }

  function openBackfillModal() {
    if (!isSavedPage()) {
      logPlatform("Backfill modal blocked outside a saved page.", "WARN");
      return;
    }
    if (isInstagram) openInstagramBackfillPanel();
    else openSyncPanel();
  }

  const syncFabPositionKey = `xt_sync_fab_pos_${location.hostname}`;
  const syncFabExpandedWidth = 200;
  let syncFabCustomPosition = false;

  function clampSyncFabPosition(left, top, fab) {
    const maxWidth = Math.min(window.innerWidth, syncFabExpandedWidth);
    return {
      left: Math.max(0, Math.min(window.innerWidth - maxWidth, left)),
      top: Math.max(0, Math.min(window.innerHeight - fab.offsetHeight, top))
    };
  }

  function setSyncFabPosition(fab, left, top) {
    const position = clampSyncFabPosition(left, top, fab);
    fab.style.left = `${position.left}px`;
    fab.style.top = `${position.top}px`;
    fab.style.right = "auto";
    syncFabCustomPosition = true;
    return position;
  }

  function positionSyncPanel(panel) {
    const fab = document.getElementById("xt-sync-fab-btn");
    if (!fab || !syncFabCustomPosition) return;
    const fabRect = fab.getBoundingClientRect();
    const maxLeft = Math.max(12, window.innerWidth - panel.offsetWidth - 12);
    const maxTop = Math.max(12, window.innerHeight - panel.offsetHeight - 12);
    panel.style.left = `${Math.max(12, Math.min(maxLeft, fabRect.right - panel.offsetWidth))}px`;
    panel.style.top = `${Math.max(12, Math.min(maxTop, fabRect.top))}px`;
    panel.style.right = "auto";
  }

  function bindSyncFabDrag(fab) {
    let pointerStart = null;
    let dragging = false;
    let suppressClick = false;

    fab.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      pointerStart = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: fab.getBoundingClientRect().left,
        top: fab.getBoundingClientRect().top
      };
      dragging = false;
      fab.setPointerCapture(event.pointerId);
    });

    fab.addEventListener("pointermove", (event) => {
      if (!pointerStart || event.pointerId !== pointerStart.id) return;
      const dx = event.clientX - pointerStart.x;
      const dy = event.clientY - pointerStart.y;
      if (!dragging && Math.hypot(dx, dy) > 5) {
        dragging = true;
        fab.classList.add("xt-sync-fab-dragging");
      }
      if (!dragging) return;
      event.preventDefault();
      const position = setSyncFabPosition(fab, pointerStart.left + dx, pointerStart.top + dy);
      if (syncPanel) positionSyncPanel(syncPanel);
      fab.dataset.xtLeft = String(position.left);
      fab.dataset.xtTop = String(position.top);
    });

    const finishPointer = (event) => {
      if (!pointerStart || event.pointerId !== pointerStart.id) return;
      if (dragging) {
        try {
          localStorage.setItem(syncFabPositionKey, JSON.stringify({
            left: Number(fab.dataset.xtLeft),
            top: Number(fab.dataset.xtTop)
          }));
        } catch (error) {
          console.warn("Unable to save bookmark sync button position:", error);
        }
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
      pointerStart = null;
      fab.classList.remove("xt-sync-fab-dragging");
      dragging = false;
    };
    fab.addEventListener("pointerup", finishPointer);
    fab.addEventListener("pointercancel", finishPointer);
    fab.addEventListener("click", (event) => {
      if (suppressClick) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      navigateToSavedPage();
    });
  }

  function mountSavedSyncFab() {
    const existing = document.getElementById("xt-sync-fab-btn");
    if (!platform) return;
    if (existing) return;
    injectStyles();
    const fab = document.createElement("button");
    fab.id = "xt-sync-fab-btn";
    fab.className = "xt-sync-fab";
    fab.type = "button";
    fab.setAttribute("aria-label", "⚡ 補抓帳號舊書籤");
    fab.innerHTML = '<span class="xt-sync-icon" aria-hidden="true">⚡</span><span class="xt-sync-label">補抓帳號舊書籤</span>';
    document.body.appendChild(fab);
    if (isInstagram) logPlatform("Mounted floating bubble on instagram.com.");
    else logPlatform(`Mounted floating bubble on ${location.hostname}.`);
    try {
      const saved = JSON.parse(localStorage.getItem(syncFabPositionKey) || "null");
      if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) {
        const position = setSyncFabPosition(fab, saved.left, saved.top);
        fab.dataset.xtLeft = String(position.left);
        fab.dataset.xtTop = String(position.top);
      }
    } catch (error) {
      console.warn("Unable to restore saved bookmark sync button position:", error);
    }
    bindSyncFabDrag(fab);
  }

  function detectInstagramUsername() {
    if (!isInstagram) return "";
    const reserved = new Set([
      "explore", "reels", "direct", "accounts", "saved", "p", "reel",
      "stories", "notifications", "emails", "about", "developer"
    ]);
    const candidates = [];
    const navLinks = document.querySelectorAll('nav a[href^="/"], header a[href^="/"]');
    navLinks.forEach((link) => {
      const match = link.getAttribute("href")?.match(/^\/([A-Za-z0-9._]+)\/?$/);
      if (!match) return;
      const username = match[1];
      if (!reserved.has(username.toLowerCase())) candidates.push(username);
    });
    if (!candidates.length) {
      document.querySelectorAll('a[href^="/"][aria-label*="profile" i], a[href^="/"][title*="profile" i]').forEach((link) => {
        const match = link.getAttribute("href")?.match(/^\/([A-Za-z0-9._]+)\/?$/);
        if (match && !reserved.has(match[1].toLowerCase())) candidates.push(match[1]);
      });
    }
    return candidates[0] || "";
  }

  async function persistInstagramUsername(username) {
    const safe = String(username || "").replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, "").slice(0, 30);
    if (!safe) return "";
    const stored = await chrome.storage.local.get(["igUsername", "settings"]);
    const settings = { ...(stored.settings || {}) };
    await chrome.storage.local.set({
      igUsername: safe,
      settings: { ...settings, igUsername: safe }
    });
    return safe;
  }

  async function ensureInstagramSavedRoute() {
    if (!isInstagram) return;
    if (!hasPendingBackfill()) return;
    if (isSavedPage()) {
      consumePendingBackfill();
      setTimeout(openBackfillModal, 400);
      return;
    }
    const stored = await chrome.storage.local.get(["igUsername", "settings"]);
    let username = stored.igUsername || stored.settings?.igUsername || "";
    if (!username) username = detectInstagramUsername();
    if (!username && !igPromptShown) {
      igPromptShown = true;
      const answer = window.prompt("IG 帳號名稱（不含 @）:");
      username = answer || "";
    }
    if (XTBackfillUtils.isInstagramUsername(username)) {
      setPendingBackfill();
      await persistInstagramUsername(username);
      const savedUrl = XTBackfillUtils.canonicalSavedUrl("instagram", username);
      location.replace(savedUrl);
    } else {
      logPlatform("Saved-page navigation cancelled; a valid IG username is required.", "WARN");
    }
  }

  window.addEventListener("resize", () => {
    const fab = document.getElementById("xt-sync-fab-btn");
    if (!syncFabCustomPosition || !fab) return;
    const rect = fab.getBoundingClientRect();
    const position = setSyncFabPosition(fab, rect.left, rect.top);
    fab.dataset.xtLeft = String(position.left);
    fab.dataset.xtTop = String(position.top);
    if (syncPanel) positionSyncPanel(syncPanel);
  });

  async function openSyncPanel() {
    if (syncPanel) return;
    injectStyles();
    const st = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    const cfg = st?.settings || {};
    const threadsFolders = isThreads
      ? XTBackfillUtils.detectThreadsSavedFolders(document, location.href)
      : [];
    const currentThreadsFolder = isThreads
      ? XTBackfillUtils.getThreadsFolderForUrl(document, location.href)
      : null;
    const threadsFolderControls = isThreads && threadsFolders.length ? `
      <div class="xt-sync-row"><span>掃描範圍</span>
        <select class="xt-bm-input" id="xt-sync-scope" style="max-width:150px;">
          <option value="current">目前頁面</option>
          <option value="all">全部 ${threadsFolders.length} 個資料夾</option>
        </select>
      </div>
      <label class="xt-sync-row" title="使用 Threads 原生資料夾名稱，並跳過 AI 與關鍵字分類">
        <span>繼承 Threads 資料夾分類</span>
        <input id="xt-sync-inherit-folder" type="checkbox" checked />
      </label>
    ` : "";

    const panel = document.createElement("div");
    panel.className = "xt-sync-panel";
    panel.innerHTML = `
      <div class="xt-sync-head">
        <span>${isX ? "X" : "Threads"} 舊書籤補抓</span>
        <button class="xt-bm-close" id="xt-sync-close">✕</button>
      </div>
      <div class="xt-sync-log" id="xt-sync-log"></div>
      <div style="font-size:12px; color:var(--xt-muted);" id="xt-sync-s1-label">1. 掃描進度：尚未開始</div>
      <div class="xt-sync-bar-wrap"><div class="xt-sync-bar" id="xt-sync-s1-bar"></div></div>
      <div style="font-size:12px; color:var(--xt-muted);" id="xt-sync-s2-label">2. AI 分類歸檔：等待中</div>
      <div class="xt-sync-bar-wrap"><div class="xt-sync-bar" id="xt-sync-s2-bar"></div></div>
      <details style="margin-bottom:10px;font-size:12px;color:var(--xt-muted);">
        <summary style="cursor:pointer;">進階選項（預設上限 100 則）</summary>
        <div class="xt-sync-row"><span>掃描上限</span><input class="xt-bm-input" id="xt-sync-max" type="number" min="10" max="500" style="max-width:80px;" /></div>
        <div class="xt-sync-row"><span>遇連續 10 則重複自動停</span><input id="xt-sync-autostop" type="checkbox" /></div>
        ${threadsFolderControls}
      </details>
      <div style="display:flex;flex-direction:column;gap:6px;">
        <button class="xt-bm-primary" id="xt-sync-start">開始一鍵補抓並分類</button>
        <button class="xt-sync-sec" id="xt-sync-pause">暫停並保留已擷取</button>
      </div>
    `;
    document.body.appendChild(panel);
    syncPanel = panel;
    positionSyncPanel(panel);

    panel.querySelector("#xt-sync-max").value = cfg.maxScan || 100;
    panel.querySelector("#xt-sync-autostop").checked = cfg.autoStopDupes !== false;

    const pushLog = (txt, level = "INFO") => logPlatform(txt, level);
    pushLog("Ready. Keep this tab in the foreground and start the scan.", "INFO", "INIT");

    panel.querySelector("#xt-sync-close").onclick = () => {
      syncPaused = true;
      backfillActive = false;
      panel.remove();
      syncPanel = null;
    };
    panel.querySelector("#xt-sync-pause").onclick = () => {
      if (syncRunning) {
        syncPaused = true;
        backfillActive = false;
        pushLog("Pause requested; saved posts will be kept for classification.", "WARN", "SYNC");
      }
    };

    panel.querySelector("#xt-sync-start").onclick = async () => {
      if (syncRunning) return;
      if (!isSavedPage()) {
        pushLog("Backfill blocked outside a saved page.", "WARN");
        return;
      }
      syncRunning = true;
      backfillActive = true;
      syncPaused = false;
      try {
      const maxScan = Math.max(1, parseInt(panel.querySelector("#xt-sync-max").value, 10) || 100);
      const autoStop = panel.querySelector("#xt-sync-autostop").checked;
      const scanAllFolders = isThreads &&
        panel.querySelector("#xt-sync-scope")?.value === "all";
      const inheritFolderCategory = isThreads &&
        panel.querySelector("#xt-sync-inherit-folder")?.checked === true;
      const scanTargets = scanAllFolders ? threadsFolders : [{
        path: new URL(location.href).pathname.replace(/\/$/, ""),
        name: currentThreadsFolder?.name || "",
        url: location.href
      }];
      await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { maxScan, autoStopDupes: autoStop } });

      const curState = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const existingKeys = new Set(curState?.deletedKeys || []);
      (curState?.bookmarks || []).forEach((b) => {
        if (b.postId) existingKeys.add(b.postId);
        if (b.url) existingKeys.add(b.url);
      });

      const capturedMap = new Map();
      let consecDupes = 0;
      let dupeStop = false;
      let warnedSkippedXSnapshot = false;
      let warnedIncompleteXSnapshot = false;
      pushLog(`[${isX ? "X" : "THREADS"}] Scanning ${scanAllFolders ? `${scanTargets.length} folders` : "current view"} (limit: ${maxScan})...`, "INFO");

      for (const target of scanTargets) {
        if (syncPaused || !backfillActive || capturedMap.size >= maxScan || dupeStop) break;
        const targetPath = XTBackfillUtils.extractThreadsFolderPath(target.url || "", location.href) ||
          new URL(location.href).pathname.replace(/\/$/, "");
        if (isThreads && scanAllFolders && new URL(location.href).pathname.replace(/\/$/, "") !== targetPath) {
          const nextLink = [...document.querySelectorAll("a[href]")].find((link) =>
            XTBackfillUtils.extractThreadsFolderPath(link.getAttribute("href") || "", location.href) === targetPath);
          if (!nextLink) {
            pushLog(`[THREADS] Folder "${target.name || targetPath}" is no longer available; skipped.`, "WARN");
            continue;
          }
          nextLink.click();
          let waited = 0;
          while (waited < 5000 && new URL(location.href).pathname.replace(/\/$/, "") !== targetPath) {
            await sleep(250);
            waited += 250;
          }
          if (new URL(location.href).pathname.replace(/\/$/, "") !== targetPath) {
            pushLog(`[THREADS] Folder navigation timed out for "${target.name || targetPath}"; skipped.`, "WARN");
            continue;
          }
          await sleep(900);
        }
        const activeFolder = isThreads && inheritFolderCategory
          ? target.name || XTBackfillUtils.getThreadsFolderForUrl(document, location.href)?.name || ""
          : "";
        if (inheritFolderCategory && targetPath.includes("/saved/folder/") && !activeFolder) {
          pushLog(`[THREADS] Folder name unavailable for "${targetPath}"; AI classification will be used.`, "WARN");
        }
        let stagnant = 0;
        let lastHeight = 0;
        const emptyScanBrake = XTBackfillUtils.createEmptyScanBrake();
        let afterScroll = false;
        while (!syncPaused && isSavedPage() && backfillActive && capturedMap.size < maxScan && stagnant < 4) {
        const nodes = isX ? document.querySelectorAll(activeSelectors().postContainer) : document.querySelectorAll(activeSelectors().permalinkSelector);
        let foundNewInPass = false;
        let parsedInPass = 0;
        let sampleReason = nodes.length ? "post permalink" : (isX ? "no tweet articles" : "no post links");
        for (const node of nodes) {
          if (syncPaused || dupeStop || capturedMap.size >= maxScan) break;
          const container = isX ? node : findSinglePostContainer(node);
          const snap = parsePostSnapshot(container);
          if (!snap?.postId) {
            if (isX) {
              sampleReason = extractXIdentity(container).error || "post ID";
              if (!warnedSkippedXSnapshot) {
                warnedSkippedXSnapshot = true;
                pushLog(`Snapshot extraction skipped: ${sampleReason}.`, "WARN");
              }
            }
            continue;
          }
          if (activeFolder) snap.inheritedCategory = activeFolder;
          if (isX && !warnedIncompleteXSnapshot &&
              (!snap.author || !snap.url || (!snap.text && !snap.media?.length && !snap.hasVideo))) {
            warnedIncompleteXSnapshot = true;
            const missing = [
              !snap.author && "author",
              !snap.url && "permalink",
              !snap.text && !snap.media?.length && !snap.hasVideo && "content"
            ].filter(Boolean);
            pushLog(`Snapshot extraction incomplete: ${missing.join(", ")} unavailable.`, "WARN");
          }
          parsedInPass++;

          if (existingKeys.has(snap.postId) || existingKeys.has(snap.url)) {
            consecDupes++;
            if (autoStop && consecDupes >= 10) {
              pushLog("Stopped after finding 10 consecutive saved bookmarks.", "INFO", "SCAN");
              dupeStop = true;
              break;
            }
            continue;
          }
          if (!capturedMap.has(snap.postId)) {
            consecDupes = 0;
            capturedMap.set(snap.postId, snap);
            foundNewInPass = true;
            panel.querySelector("#xt-sync-s1-label").textContent = `1. 掃描進度：${capturedMap.size} / ${maxScan}`;
            panel.querySelector("#xt-sync-s1-bar").style.width = `${Math.min(100, Math.round((capturedMap.size / maxScan) * 100))}%`;
          }
        }
        if (syncPaused || dupeStop || capturedMap.size >= maxScan) break;
        if (emptyScanBrake.record(parsedInPass, afterScroll)) {
          pushLog(`Auto-stopped: 0 ${isX ? "tweets" : "posts"} parsed after 3 scrolls (articlesFound=${nodes.length}, sampleReason=${sampleReason})`, "ERROR");
          break;
        }
        window.scrollBy(0, 780);
        afterScroll = true;
        await sleep(1100);
        const h = document.body.scrollHeight;
        if (parsedInPass && !foundNewInPass && h === lastHeight) stagnant++;
        else stagnant = 0;
        lastHeight = h;
        }
        consecDupes = 0;
      }

      const items = [...capturedMap.values()];
      pushLog(`Scan complete: captured ${items.length} new posts.`, "INFO", "SCAN");
      if (!items.length) return;
      if (!isSavedPage()) pushLog("Left the saved page; saving captured posts anyway.", "WARN");

      const batchSize = 15;
      let processed = 0;
      let savedTotal = 0;
      let ruleTotal = 0;
      let aiTotal = 0;
      let inheritedTotal = 0;
      for (let i = 0; i < items.length; i += batchSize) {
        const chunk = items.slice(i, i + batchSize);
        const res = await chrome.runtime.sendMessage({ type: "AI_CLASSIFY_BATCH", items: chunk });
        if (!res?.ok) { pushLog("Classification failed.", "ERROR", "ERR"); break; }
        savedTotal += res.savedCount ?? chunk.length;
        ruleTotal += res.ruleCount ?? 0;
        aiTotal += res.aiCount ?? 0;
        inheritedTotal += res.inheritedCount ?? 0;
        processed += chunk.length;
        panel.querySelector("#xt-sync-s2-bar").style.width = `${Math.round((processed / items.length) * 100)}%`;
        panel.querySelector("#xt-sync-s2-label").textContent = `2. AI 分類歸檔：${processed} / ${items.length}`;
        pushLog(`Classification progress: ${processed}/${items.length} posts.`, "INFO", "AI");
      }
      if (processed === items.length) {
        pushLog(`[SYNC] Saved ${savedTotal} bookmarks (${inheritedTotal} inherited, ${ruleTotal} rule, ${aiTotal} AI).`, "INFO");
        pushLog("[SYNC] Threads backfill complete.", "INFO");
      }
      } catch {
        pushLog("Backfill stopped after an unexpected page error.", "ERROR");
      } finally {
        syncRunning = false;
        backfillActive = false;
      }
    };
  }

  const instagramSeen = new Set();
  let instagramParsedEvents = 0;
  function sanitizeInstagramItem(item) {
    if (!item || typeof item !== "object") return null;
    const url = XTInstagramNormalizer.normalizePostUrl(item.url);
    if (!url) return null;
    const postId = url.match(/\/(?:p|reel|reels)\/([^/]+)\//)?.[1];
    if (!postId) return null;
    let imageUrl = "";
    try {
      const image = new URL(item.imageUrl || item.media?.[0] || "");
      if (image.protocol === "https:" &&
          (image.hostname.endsWith(".cdninstagram.com") || image.hostname.endsWith(".fbcdn.net"))) {
        imageUrl = image.href;
      }
    } catch {}
    const engagement = typeof item.engagement === "number" && Number.isFinite(item.engagement) &&
      item.engagement >= 0 ? item.engagement : undefined;
    const parsedDate = Date.parse(item.postDate || "");
    return {
      id: `instagram_${postId}`,
      postId,
      platform: "instagram",
      url,
      author: typeof item.author === "string" ? item.author.replace(/[^\w.@-]/g, "").slice(0, 82) : "",
      text: typeof item.text === "string" ? item.text.slice(0, 500) : "",
      imageUrl,
      media: imageUrl ? [imageUrl] : [],
      ...(item.hasVideo === true ? { hasVideo: true } : {}),
      ...(typeof item.thumbData === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(item.thumbData) &&
        item.thumbData.length < 400000 ? { thumbData: item.thumbData } : {}),
      ...(engagement !== undefined ? { engagement } : {}),
      ...(Number.isFinite(parsedDate) ? { postDate: new Date(parsedDate).toISOString() } : {})
    };
  }

  function logInstagram(message, level = "INFO") { logPlatform(message, level); }

  async function saveInstagramItem(rawItem, category, explicitlyRequested = false) {
    if (!explicitlyRequested && (!isSavedPage() || !backfillActive)) return false;
    const item = sanitizeInstagramItem(rawItem);
    if (!item || instagramSeen.has(item.id)) return false;
    instagramSeen.add(item.id);
    if (category) item.category = category;
    const result = await chrome.runtime.sendMessage({ type: "SAVE_BOOKMARK", item });
    if (!result?.ok) {
      instagramSeen.delete(item.id);
      logInstagram("A bookmark could not be saved.", "ERROR");
      return false;
    }
    return true;
  }

  function collectInstagramDomItems() {
    const items = new Map();
    const anchors = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]')];
    const currentPost = /^\/(?:p|reel|reels)\/[A-Za-z0-9_-]+\/?$/.test(location.pathname);
    if (currentPost) anchors.unshift(document.body);
    for (const anchor of anchors) {
      const container = anchor === document.body ? document.body :
        anchor.closest("article, [role='dialog']") || findSinglePostContainer(anchor);
      const item = sanitizeInstagramItem(parseInstagramSnapshot(container));
      if (item) items.set(item.id, item);
    }
    return [...items.values()];
  }

  function isInstagramLoginOrChallenge() {
    return /\/(?:accounts\/login|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
      !!document.querySelector('form[action*="login"], input[name="username"], [data-testid*="challenge"]');
  }

  async function runInstagramBackfill() {
    if (syncRunning) return;
    if (!isSavedPage()) {
      logInstagram("Open the Instagram saved posts page to start backfill.", "WARN");
      return;
    }
    syncRunning = true;
    backfillActive = true;
    syncPaused = false;
    let stagnant = 0;
    let previousHeight = 0;
    let previousSavedCount = instagramSeen.size;
    let previousParsedEvents = instagramParsedEvents;
    const emptyScanBrake = XTBackfillUtils.createEmptyScanBrake();
    let afterScroll = false;
    let autoStopped = false;
    logInstagram("Backfill started; scrolling at a rate-limited pace.");
    try {
      const bufferedItems = instagramSavedBuffer.flush(isSavedPage());
      if (bufferedItems.length) {
        logInstagram(`Flushing ${bufferedItems.length} buffered saved posts.`);
        for (const item of bufferedItems) {
          if (!isSavedPage() || !backfillActive) break;
          await saveInstagramItem(item, "待讀清單");
        }
      }
      while (!syncPaused && stagnant < 3) {
        if (!isSavedPage() || !backfillActive) break;
        if (isInstagramLoginOrChallenge()) {
          logInstagram("Backfill stopped because Instagram requires login or verification.", "WARN");
          break;
        }
        const items = collectInstagramDomItems();
        const observedNetworkItems = instagramParsedEvents > previousParsedEvents;
        previousParsedEvents = instagramParsedEvents;
        for (const item of items) await saveInstagramItem(item, "待讀清單");
        if (emptyScanBrake.record(items.length + Number(observedNetworkItems), afterScroll)) {
          const articlesFound = document.querySelectorAll("article").length;
          logInstagram(`Auto-stopped: 0 posts parsed after 3 scrolls (articlesFound=${articlesFound}, sampleReason=no supported post permalink)`, "ERROR");
          autoStopped = true;
          break;
        }
        const height = document.documentElement.scrollHeight;
        const savedCount = instagramSeen.size;
        if (items.length && height === previousHeight && savedCount === previousSavedCount) stagnant++;
        else stagnant = 0;
        previousHeight = height;
        previousSavedCount = savedCount;
        if (stagnant >= 3) break;
        window.scrollBy({ top: Math.max(400, Math.floor(window.innerHeight * 0.7)), behavior: "smooth" });
        afterScroll = true;
        await sleep(1800 + Math.floor(Math.random() * 701));
      }
      if (syncPaused) logInstagram("Backfill paused; captured bookmarks were kept.", "WARN");
      else if (!isSavedPage() || !backfillActive) logInstagram("Backfill stopped after leaving the saved page.", "WARN");
      else if (!autoStopped && !isInstagramLoginOrChallenge()) logInstagram(`Backfill finished; ${instagramSeen.size} items observed.`);
    } catch {
      logInstagram("Backfill stopped after an unexpected page error.", "ERROR");
    } finally {
      syncRunning = false;
      backfillActive = false;
    }
  }

  function openInstagramBackfillPanel() {
    if (syncPanel || !isSavedPage()) return;
    injectStyles();
    const panel = document.createElement("div");
    panel.className = "xt-sync-panel";
    panel.innerHTML = `
      <div class="xt-sync-head"><span>IG bookmark backfill</span><button class="xt-bm-close" type="button">✕</button></div>
      <div class="xt-sync-log" id="xt-sync-log"></div>
      <div style="display:flex;gap:6px;">
        <button class="xt-bm-primary" id="xt-ig-start" type="button">補抓 IG 書籤</button>
        <button class="xt-sync-sec" id="xt-ig-pause" type="button">Pause</button>
      </div>
    `;
    document.body.appendChild(panel);
    syncPanel = panel;
    positionSyncPanel(panel);
    panel.querySelector(".xt-bm-close").onclick = () => {
      syncPaused = true;
      backfillActive = false;
      panel.remove();
      syncPanel = null;
    };
    panel.querySelector("#xt-ig-start").onclick = runInstagramBackfill;
    panel.querySelector("#xt-ig-pause").onclick = () => { syncPaused = true; backfillActive = false; };
    logInstagram("Ready on the Instagram saved posts page.");
  }

  if (isInstagram) {
    window.addEventListener("message", (event) => {
      const message = event.data;
      if (event.source !== window || event.origin !== location.origin ||
          message?.source !== "xt-instagram-bookmark-capture" ||
          message?.type !== "SAVED_ITEMS" || !Array.isArray(message.items)) return;
      syncInstagramSavedBufferRoute();
      if (!isSavedPage()) return;
      for (const rawItem of message.items.slice(0, 100)) {
        const item = sanitizeInstagramItem(rawItem);
        if (!item) continue;
        if (backfillActive) {
          instagramParsedEvents++;
          saveInstagramItem(item).catch(() => logInstagram("A captured bookmark could not be saved.", "ERROR"));
        } else {
          instagramSavedBuffer.add(item, true);
        }
      }
    });
  }

  async function handleUnsavePost(message) {
    if (!platform || message.platform !== platform) return { status: "unavailable" };
    if (isInstagramLoginOrChallenge() ||
        /\/(?:i\/flow\/login|login|accounts\/login|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
        !!document.querySelector('input[name="username"], input[name="password"], form[action*="login"]')) {
      return { status: "login" };
    }
    let targetUrl;
    try {
      const parsed = new URL(message.targetUrl);
      if (parsed.protocol !== "https:" || parsed.origin !== location.origin ||
          parsed.pathname !== location.pathname) return { status: "unavailable" };
      targetUrl = parsed;
    } catch {
      return { status: "unavailable" };
    }
    const targetPlatform = XTBackfillUtils.platformForHost(targetUrl.hostname);
    const validPostPath = targetPlatform === "x"
      ? /^\/(?:[^/]+\/status\/\d+|i\/status\/\d+)\/?$/.test(targetUrl.pathname)
      : targetPlatform === "threads"
        ? /^\/(?:t\/[A-Za-z0-9_-]+|@?[A-Za-z0-9._]+\/post\/[A-Za-z0-9_-]+)\/?$/.test(targetUrl.pathname)
        : targetPlatform === "instagram" && /^\/(?:p|reel|reels)\/[A-Za-z0-9_-]+\/?$/.test(targetUrl.pathname);
    if (!validPostPath) return { status: "unavailable" };
    const pageText = String(document.body?.innerText || "").slice(0, 12000).toLowerCase();
    if (/post (?:isn.t available|unavailable|not found)|page isn.t available|content isn.t available|broken link|404 not found/.test(pageText)) {
      return { status: "unavailable" };
    }
    let candidates = [];
    if (platform === "x") {
      candidates = [...document.querySelectorAll('button[data-testid="removeBookmark"], button[aria-label]')]
        .filter((button) => button.getAttribute("data-testid") === "removeBookmark" ||
          /remove\s+bookmark|移除書籤|取消書籤/i.test(button.getAttribute("aria-label") || ""));
    } else {
      const activeLabel = /(?:remove.*(?:saved|bookmark)|un.?save|(?:saved|bookmarked))/i;
      candidates = [...document.querySelectorAll("button")].filter((button) => {
        const label = button.getAttribute("aria-label") || "";
        const testId = button.getAttribute("data-testid") || "";
        return activeLabel.test(label) || /(?:unbookmark|removebookmark)/i.test(testId) ||
          (platform === "instagram" && [...button.querySelectorAll("svg[aria-label]")].some((svg) =>
            /^remove$/i.test(svg.getAttribute("aria-label") || "")));
      });
    }
    candidates = candidates.filter((button) => !button.disabled && button.isConnected);
    if (candidates.length !== 1) return { status: "not-saved" };
    candidates[0].click();
    return { status: "removed" };
  }

  function pageRepairState() {
    return XTRepairUtils.classifyPage({
      pathname: location.pathname,
      text: String(document.body?.innerText || "").slice(0, 4000),
      hasLoginForm: !!document.querySelector('input[name="username"], input[name="password"], form[action*="login"]') ||
        isInstagramLoginOrChallenge()
    });
  }

  function extractThreadsPageViews() {
    if (!isThreads) return null;
    const headerNodes = document.querySelectorAll('header, [role="banner"], h1, h2, [dir="auto"], span');
    let best = null;
    let checked = 0;
    for (const el of headerNodes) {
      if (checked++ > 60) break;
      const txt = String(el.textContent || "").trim();
      if (!txt || txt.length > 40) continue;
      const m = txt.match(/^([\d.,]+\s*(?:萬|万|[kKmM])?)\s*(?:次瀏覽|views?)$/i);
      if (m) {
        const val = XTBackfillUtils.parseMetricValue(m[1]);
        if (val !== null && (best === null || val > best)) best = val;
      }
    }
    return best;
  }

  function hasThreadsPageHeader(el, startEl) {
    return [...el.querySelectorAll('[dir="auto"], h1, h2, header, span')].some((node) =>
      !node.contains(startEl) &&
      /^(?:串文|thread|[\d.,]+\s*(?:萬|万|[kKmM])?\s*(?:次瀏覽|views?))$/i.test(node.textContent.trim()));
  }

  function findRepairContainer(postId) {
    if (isInstagram) {
      const start = document.querySelector("article video, article img, main video, main img") ||
        document.querySelector("article, main");
      return start ? findInstagramPostContainer(start) : null;
    }
    const containers = [...document.querySelectorAll(activeSelectors().postContainer)];
    if (isThreads && postId) {
      const link = [...document.querySelectorAll('a[href*="/post/"]')]
        .find((el) => el.getAttribute("href")?.match(/\/post\/([A-Za-z0-9_-]+)/)?.[1] === postId);
      if (link) {
        const single = findSinglePostContainer(link);
        const singleHasBody = single && XTRepairUtils.validBodyText(XTBackfillUtils.extractThreadsText(single, ""), "");
        const singleHasMedia = single && (!!single.querySelector("video") || [...single.querySelectorAll("img")].some(XTRepairUtils.isRealPostImage));
        if (single && (singleHasBody || singleHasMedia)) return single;
        // Multi-part thread (e.g. 1/3 + 2/3): climb past header-only row without entering the top page header.
        let cur = link.parentElement;
        for (let depth = 0; depth < 14 && cur && cur !== document.body; depth++) {
          if (hasThreadsPageHeader(cur, link)) break;
          const hasAction = !!cur.querySelector('button, [role="button"]');
          const hasBody = XTRepairUtils.validBodyText(XTBackfillUtils.extractThreadsText(cur, ""), "");
          const hasMedia = !!cur.querySelector("video") || [...cur.querySelectorAll("img")].some(XTRepairUtils.isRealPostImage);
          if (hasAction && (hasBody || hasMedia)) return cur;
          cur = cur.parentElement;
        }
        return single;
      }
    }
    return containers.find((el) => postId && extractPostIdsInEl(el).has(postId)) ||
      containers.find((el) => isX && postId && el.querySelector(`a[href*="/status/${postId}"]`)) ||
      (isX ? containers[0] : null) || null;
  }

  async function handleRepairExtract(message) {
    if (!platform || message.platform !== platform) return { status: "error" };
    try {
      const target = new URL(message.targetUrl);
      const sameThreads = platform === "threads" &&
        XTBackfillUtils.platformForHost(target.hostname) === "threads" &&
        XTBackfillUtils.platformForHost(location.hostname) === "threads";
      if (target.protocol !== "https:" || (target.origin !== location.origin && !sameThreads)) return { status: "error" };
    } catch {
      return { status: "error" };
    }
    const postId = String(message.postId || new URL(message.targetUrl).pathname.match(/\/(?:post|t|status)\/([A-Za-z0-9_-]+)/)?.[1] || "");
    const detailFallback = () => {
      const detailId = location.pathname.match(/^\/@[^/]+\/post\/([A-Za-z0-9_-]+)\/?$/)?.[1];
      if (!isThreads || !postId || detailId !== postId) return null;
      const main = document.querySelector('main, [role="main"]') || document.body;
      const links = [...main.querySelectorAll('a[href*="/post/"]')];
      const postLink = links.find((link) => link.getAttribute("href")?.match(/\/post\/([A-Za-z0-9_-]+)/)?.[1] === postId);
      if (!postLink) return null;
      const nextLink = links.find((link) => (postLink.compareDocumentPosition(link) & 4) &&
        link.getAttribute("href")?.match(/\/post\/([A-Za-z0-9_-]+)/)?.[1] !== postId);
      const inRegion = (el) => (postLink.compareDocumentPosition(el) & 4) &&
        !postLink.contains(el) && (!nextLink || (el.compareDocumentPosition(nextLink) & 4) && !el.contains(nextLink));
      const author = location.pathname.match(/^\/@([^/]+)/)?.[1] || "";
      const parts = [...main.querySelectorAll('[dir="auto"]')]
        .filter((el) => inRegion(el) && !el.closest('header, [role="banner"], h1, h2, h3, time, a, button, [role="button"]') &&
          !el.parentElement?.closest('[dir="auto"]') && !el.querySelector('a[href*="/post/"]'))
        .map((el) => XTBackfillUtils.cleanThreadsText(el.innerText || el.textContent, author))
        .filter((text) => XTRepairUtils.validBodyText(text, author));
      const images = [...main.querySelectorAll("img")].filter((img) => inRegion(img) && XTRepairUtils.isRealPostImage(img));
      const videos = [...main.querySelectorAll("video")].filter(inRegion);
      return { text: [...new Set(parts)].join("\n").slice(0, 500), images, videos };
    };
    let repairVideoContainer = null;
    const polled = await XTRepairUtils.pollRepairPage(async (elapsed) => {
      const state = pageRepairState();
      const container = findRepairContainer(postId);
      let snapshot = container ? parsePostSnapshot(container) : null;
      let images = [...(container?.querySelectorAll("img") || [])].filter(XTRepairUtils.isRealPostImage);
      let hasVideo = !!container?.querySelector("video");
      let videoContainer = container;
      if (isThreads && (!XTRepairUtils.validBodyText(snapshot?.text, snapshot?.author) || (!images.length && !hasVideo))) {
        const fallback = detailFallback();
        if (fallback) {
          snapshot ||= { text: "", media: [], author: "" };
          if (!XTRepairUtils.validBodyText(snapshot.text, snapshot.author)) snapshot.text = fallback.text;
          if (!images.length && !hasVideo) {
            images = fallback.images;
            hasVideo = fallback.videos.length > 0;
            if (!snapshot.media?.length && images.length) snapshot.media = [images[0].currentSrc || images[0].src];
            if (hasVideo) videoContainer = {
              querySelectorAll: (selector) => selector === "video" ? fallback.videos : selector === "img" ? fallback.images : []
            };
          }
        }
      }
      const text = snapshot?.text || "";
      const validText = XTRepairUtils.validBodyText(text, snapshot?.author);
      const waitingForThreadsVideo = isThreads && hasVideo && elapsed < 3000 &&
        (!validText || !images.some((img) => img.complete && img.naturalWidth >= 180));
      const hasContent = !!snapshot && !waitingForThreadsVideo && (validText || hasVideo || images.length > 0);
      if (snapshot && !validText) snapshot.text = "";
      if (snapshot && hasVideo) snapshot.hasVideo = true;
      repairVideoContainer = videoContainer;
      return { state, pageText: String(document.body?.innerText || "").slice(0, 12000), hasContent, snapshot };
    }, { sleep });
    if (polled.status !== "ok") return polled;
    const snapshot = polled.snapshot;
    if (snapshot.hasVideo && !snapshot.media?.length && !snapshot.thumbData) {
      const container = repairVideoContainer;
      if (container) {
        await prepareVideoFrames(container);
        const video = collectVideoInfo(container, true);
        if (video.poster && !XTRepairUtils.isAvatarUrl(video.poster)) snapshot.media = [video.poster];
        else if (video.thumbData) snapshot.thumbData = video.thumbData;
      }
    }
    const media = (snapshot.media || []).filter((src) => /^https:\/\//i.test(src) && !XTRepairUtils.isAvatarUrl(src));
    const pageViews = isThreads ? extractThreadsPageViews() : null;
    const engagement = [snapshot.engagement, pageViews]
      .filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0)
      .reduce((max, v) => (max === null || v > max ? v : max), null);
    return {
      status: "ok",
      text: snapshot.text || "",
      media,
      hasVideo: snapshot.hasVideo === true,
      thumbData: typeof snapshot.thumbData === "string" ? snapshot.thumbData : "",
      author: snapshot.author || "",
      ...(engagement !== null ? { engagement } : {})
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action === "xt_repair_extract") {
      handleRepairExtract(message).then(sendResponse).catch(() => sendResponse({ status: "error" }));
      return true;
    }
    if (message?.action === "xt_heal_self_check") {
      try {
        const fixture = document.createElement("div");
        fixture.innerHTML = '<article data-testid="tweet"><a href="/private_user/status/123?token=secret">private post text</a><button aria-label="Bookmark" data-testid="bookmark"></button><button aria-label="secret-token"></button></article>';
        const skeleton = JSON.stringify(XTSelectorHealer.buildPrivacyScrubbedDomSkeleton(fixture, "x"));
        const threadsFixture = document.createElement("div");
        threadsFixture.innerHTML = '<div data-pressable-container="true"><a href="/@private_user/post/123">post text</a><a href="/@private_user/post/123">duplicate post</a><button><svg aria-label="More"></svg></button></div>';
        const threadsSkeleton = XTSelectorHealer.buildPrivacyScrubbedDomSkeleton(threadsFixture, "threads");
        const threadsEntry = threadsSkeleton.entries.find(entry => entry.element.href);
        const threadsVerify = XTSelectorHealer.verifySelectors(threadsFixture, "threads", {
          postContainer: XTSelectorHealer.DEFAULT_SELECTORS.threads.postContainer
        });
        let rejected = 0;
        for (const candidate of [{ evil: "x" }, { postContainer: "[" }, { saveButtonAriaRegex: "(a+)+" }]) {
          try { XTSelectorHealer.validateSelectorOverride("x", candidate, document); } catch { rejected++; }
        }
        const merged = XTSelectorHealer.mergeSelectors("x", { postContainer: "section" }, document);
        const reset = XTSelectorHealer.mergeSelectors("x", {}, document);
        const uniqueEntries = new Set(threadsSkeleton.entries.map(entry => JSON.stringify(entry)));
        const threadsOk = !!threadsEntry?.parents.some(parent => parent["data-pressable-container"] === "true") &&
          threadsSkeleton.entries.some(entry => entry.element["aria-label"] === "More") &&
          uniqueEntries.size === threadsSkeleton.entries.length && threadsVerify.passed && threadsVerify.postsFound === 1;
        sendResponse({ ok: !/private_user|private post text|secret|123/.test(skeleton) && rejected === 3 &&
          threadsOk &&
          merged.postContainer === "section" && reset.postContainer === XTSelectorHealer.DEFAULT_SELECTORS.x.postContainer });
      } catch {
        sendResponse({ ok: false });
      }
      return true;
    }
    if (message?.action === "xt_heal_skeleton" || message?.action === "xt_heal_verify") {
      try {
        if (message.platform !== platform) throw new Error("Platform mismatch");
        sendResponse(message.action === "xt_heal_skeleton"
          ? { ok: true, skeleton: XTSelectorHealer.buildPrivacyScrubbedDomSkeleton(document, platform) }
          : { ok: true, ...XTSelectorHealer.verifySelectors(document, platform, message.candidate) });
      } catch (error) {
        sendResponse({ ok: false, error: error.message });
      }
      return true;
    }
    if (message?.action === "xt_unsave_post") {
      handleUnsavePost(message).then(sendResponse).catch(() => sendResponse({ status: "error" }));
      return true;
    }
    if (message?.action === "xt_ig_backfill" && isInstagram) {
      openBackfillModal();
      sendResponse({ ok: true, bubbleMounted: !!document.getElementById("xt-sync-fab-btn") });
      return true;
    }
    if (message?.action === "xt_ping" && platform) {
      sendResponse({
        ok: true,
        platform: platform === "x" ? "X" : platform === "threads" ? "THREADS" : "IG",
        bubbleMounted: !!document.getElementById("xt-sync-fab-btn")
      });
      return true;
    }
    if (message?.action === "xt_open_backfill_modal" && isSavedPage()) {
      openBackfillModal();
      sendResponse({ ok: true, platform, bubbleMounted: !!document.getElementById("xt-sync-fab-btn") });
      return true;
    }
    return false;
  });

  const hookHistory = (fn) => function (...args) {
    const out = fn.apply(this, args);
    syncInstagramSavedBufferRoute();
    setTimeout(() => {
      mountSavedSyncFab();
      if (isInstagram) { syncInstagramSavedBufferRoute(); ensureInstagramSavedRoute(); }
      else if (isSavedPage() && hasPendingBackfill() && consumePendingBackfill()) setTimeout(openBackfillModal, 250);
    }, 250);
    closePopover();
    return out;
  };
  history.pushState = hookHistory(history.pushState);
  history.replaceState = hookHistory(history.replaceState);
  window.addEventListener("popstate", () => {
    syncInstagramSavedBufferRoute();
    setTimeout(() => {
      mountSavedSyncFab();
      if (isInstagram) { syncInstagramSavedBufferRoute(); ensureInstagramSavedRoute(); }
      else if (isSavedPage() && hasPendingBackfill() && consumePendingBackfill()) setTimeout(openBackfillModal, 250);
    }, 250);
    closePopover();
  });
  mountSavedSyncFab();
  if (isInstagram) {
    syncInstagramSavedBufferRoute();
    ensureInstagramSavedRoute();
    setTimeout(() => {
      const username = detectInstagramUsername();
      if (username) chrome.storage.local.get(["igUsername"]).then((stored) => {
        if (!stored.igUsername) persistInstagramUsername(username);
      }).catch(() => {});
    }, 1200);
  }
  const mountObserver = new MutationObserver(() => {
    syncInstagramSavedBufferRoute();
    if (!document.getElementById("xt-sync-fab-btn")) mountSavedSyncFab();
  });
  mountObserver.observe(document.documentElement || document, { childList: true, subtree: true });
  if (!isInstagram && isSavedPage() && hasPendingBackfill() && consumePendingBackfill()) {
    setTimeout(openBackfillModal, 350);
  }
})();
