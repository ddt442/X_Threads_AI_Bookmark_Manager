(function (root, factory) {
  const utils = factory();
  root.XTBookmarkCleanupUtils = utils;
  if (typeof module !== "undefined" && module.exports) module.exports = utils;
})(globalThis, function () {
  "use strict";

  const DAY_MS = 24 * 60 * 60 * 1000;
  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
    aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10,
    october: 10, nov: 11, november: 11, dec: 12, december: 12
  };

  function makeDate(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day) return null;
    return date;
  }

  function parseExplicitTextDate(text) {
    const source = String(text || "");
    const patterns = [
      /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g,
      /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g,
      /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})\b/gi
    ];
    const matches = [];
    for (let patternIndex = 0; patternIndex < patterns.length; patternIndex++) {
      for (const match of source.matchAll(patterns[patternIndex])) {
        const parts = patternIndex === 2
          ? [Number(match[3]), MONTHS[match[1].toLowerCase().replace(/\.$/, "")], Number(match[2])]
          : [Number(match[1]), Number(match[2]), Number(match[3])];
        const date = makeDate(...parts);
        if (date) matches.push({ index: match.index, date });
      }
    }
    matches.sort((a, b) => a.index - b.index);
    return matches[0]?.date || null;
  }

  function getBookmarkDate(item) {
    if (!item || typeof item !== "object") return null;
    if (item.postDate) {
      const postDate = new Date(item.postDate);
      if (Number.isFinite(postDate.getTime())) return postDate;
    }
    const textDate = parseExplicitTextDate(item.text);
    if (textDate) return textDate;
    for (const value of [item.savedAt, item.createdAt]) {
      if (!value) continue;
      const date = new Date(value);
      if (Number.isFinite(date.getTime())) return date;
    }
    return null;
  }

  function isStaleBookmark(item, thresholdDays, now = Date.now()) {
    const date = getBookmarkDate(item);
    return !!date && date.getTime() < now - Number(thresholdDays) * DAY_MS;
  }

  function staleBookmarks(items, thresholdDays, now = Date.now()) {
    return (Array.isArray(items) ? items : []).filter((item) =>
      isStaleBookmark(item, thresholdDays, now));
  }

  function createInstagramSavedBuffer(maxItems = 100) {
    const items = new Map();
    let wasOnSavedPage = false;
    return {
      add(item, onSavedPage) {
        this.updateRoute(onSavedPage);
        if (!onSavedPage || !item || typeof item !== "object") return false;
        const key = String(item.id || item.postId || item.url || "");
        if (!key || items.has(key) || items.size >= maxItems) return false;
        items.set(key, item);
        return true;
      },
      updateRoute(onSavedPage) {
        if (!onSavedPage) items.clear();
        wasOnSavedPage = !!onSavedPage;
      },
      flush(onSavedPage) {
        this.updateRoute(onSavedPage);
        if (!onSavedPage) return [];
        const buffered = [...items.values()];
        items.clear();
        return buffered;
      },
      get size() { return items.size; },
      get wasOnSavedPage() { return wasOnSavedPage; }
    };
  }

  function capUnsaveQueue(items, limit = 20) {
    const list = Array.isArray(items) ? items : [];
    const safeLimit = Math.max(0, Math.min(20, Math.floor(Number(limit) || 20)));
    return { items: list.slice(0, safeLimit), capped: list.length > safeLimit };
  }

  return {
    DAY_MS,
    getBookmarkDate,
    isStaleBookmark,
    staleBookmarks,
    createInstagramSavedBuffer,
    capUnsaveQueue
  };
});
