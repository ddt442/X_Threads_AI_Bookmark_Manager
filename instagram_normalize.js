(function (root, factory) {
  const normalizer = factory();
  root.XTInstagramNormalizer = normalizer;
  if (typeof module !== "undefined" && module.exports) module.exports = normalizer;
})(globalThis, function () {
  "use strict";

  const MAX_ITEMS = 500;
  const MAX_TEXT_LENGTH = 500;

  function finiteNumber(value) {
    if (value === null || value === undefined ||
        (typeof value === "string" && value.trim() === "")) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function isoDate(value) {
    if (value === null || value === undefined || value === "") return "";
    let dateValue = value;
    if (typeof value === "number" || (typeof value === "string" && /^\d{9,13}$/.test(value))) {
      dateValue = Number(value);
      if (dateValue < 1e12) dateValue *= 1000;
    }
    const timestamp = typeof dateValue === "number" ? dateValue : Date.parse(dateValue);
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "";
  }

  function getImageUrl(media) {
    const candidates = [
      media?.image_versions2?.candidates?.[0]?.url,
      media?.image_versions?.candidates?.[0]?.url,
      media?.display_url,
      media?.thumbnail_src,
      media?.image_uri,
      media?.display_resources?.[0]?.src,
      media?.thumbnail_resources?.[0]?.src,
      media?.carousel_media?.[0]?.image_versions2?.candidates?.[0]?.url
    ];
    for (const candidate of candidates) {
      try {
        const url = new URL(candidate);
        if (url.protocol === "https:" &&
            (url.hostname.endsWith(".cdninstagram.com") || url.hostname.endsWith(".fbcdn.net"))) {
          return url.href;
        }
      } catch {}
    }
    return "";
  }

  function normalizePostUrl(value, fallbackUrl = "") {
    for (const candidate of [value, fallbackUrl]) {
      if (!candidate) continue;
      try {
        const parsed = new URL(candidate, "https://www.instagram.com");
        if (parsed.protocol !== "https:" ||
            !(parsed.hostname === "instagram.com" || parsed.hostname.endsWith(".instagram.com")) ||
            !/^\/(?:p|reel|reels)\/[A-Za-z0-9_-]+\/?$/.test(parsed.pathname)) continue;
        return `https://www.instagram.com${parsed.pathname.replace(/\/?$/, "/")}`;
      } catch {}
    }
    return "";
  }

  function normalizeMedia(media) {
    const shortcode = String(media?.code || media?.shortcode || media?.shortCode || "").trim();
    const rawUrl = media?.permalink || media?.url || "";
    let url = normalizePostUrl(rawUrl);
    if (!url && shortcode) {
      const type = String(media?.product_type || media?.media_type || "").toLowerCase();
      const path = type.includes("reel") || type.includes("clip") ? "reel" : "p";
      url = `https://www.instagram.com/${path}/${encodeURIComponent(shortcode)}/`;
    }
    const postMatch = url.match(/\/(?:p|reel|reels)\/([^/]+)\//);
    if (!postMatch) return null;

    const username = media?.user?.username || media?.owner?.username ||
      media?.owner?.user?.username || media?.author?.username || "";
    const captionValue = media?.caption;
    const text = typeof captionValue === "string" ? captionValue :
      (captionValue?.text || media?.edge_media_to_caption?.edges?.[0]?.node?.text ||
        media?.accessibility_caption || "");
    const likes = finiteNumber(media?.like_count ?? media?.edge_media_preview_like?.count ??
      media?.edge_liked_by?.count);
    const views = finiteNumber(media?.view_count ?? media?.video_view_count ??
      media?.play_count ?? media?.video_play_count);
    const engagement = likes ?? views;
    const imageUrl = getImageUrl(media);
    const postDate = isoDate(media?.taken_at ?? media?.taken_at_timestamp ??
      media?.created_at ?? media?.timestamp);
    const id = `instagram_${postMatch[1]}`;
    return {
      id,
      postId: postMatch[1],
      platform: "instagram",
      url,
      author: username ? `@${String(username).replace(/^@/, "").slice(0, 80)}` : "",
      text: String(text || "").slice(0, MAX_TEXT_LENGTH),
      imageUrl,
      media: imageUrl ? [imageUrl] : [],
      ...(engagement !== null ? { engagement } : {}),
      ...(postDate ? { postDate } : {})
    };
  }

  function normalizeSavedPayload(payload) {
    const found = new Map();
    const visited = new WeakSet();
    let inspected = 0;
    function visit(value, depth) {
      if (!value || typeof value !== "object" || depth > 20 || inspected >= 50000) return;
      if (visited.has(value)) return;
      visited.add(value);
      inspected++;
      if (!Array.isArray(value)) {
        const item = normalizeMedia(value);
        if (item) found.set(item.id, item);
      }
      for (const child of Object.values(value)) visit(child, depth + 1);
    }
    visit(payload, 0);
    return [...found.values()].slice(0, MAX_ITEMS);
  }

  return { normalizeSavedPayload, normalizeMedia, normalizePostUrl };
});
