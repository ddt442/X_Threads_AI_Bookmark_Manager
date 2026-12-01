(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.XTBookmarkCapsuleUtils = api;
})(globalThis, function () {
  const FOLDER_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M1.5 4.5a1 1 0 0 1 1-1h4l1.5 1.7h5.5a1 1 0 0 1 1 1v6.3a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="none" stroke="#38bdf8" stroke-linejoin="round" stroke-width="1.5"/></svg>';

  function finite(value, fallback = 0) {
    return Number.isFinite(value) ? value : fallback;
  }

  function clamp(value, minimum, maximum) {
    return Math.min(Math.max(value, minimum), maximum);
  }

  function computeCapsulePlacement(anchor, viewportWidth, viewportHeight, capsuleWidth, collapsedHeight, expandedHeight, margin = 12, gap = 8) {
    const width = Math.min(Math.max(0, finite(capsuleWidth)), Math.max(0, viewportWidth - margin * 2));
    const safeLeft = Math.max(margin, viewportWidth - width - margin);
    const left = clamp(finite(anchor.left) + finite(anchor.width) / 2 - width / 2, margin, safeLeft);
    const below = Math.max(0, viewportHeight - margin - (finite(anchor.bottom) + gap));
    const above = Math.max(0, finite(anchor.top) - gap - margin);
    const flipUp = expandedHeight > below && above > below;
    const available = flipUp ? above : below;
    const maxHeight = Math.max(0, Math.min(finite(expandedHeight), available));
    const top = flipUp ? null : clamp(finite(anchor.bottom) + gap, margin, Math.max(margin, viewportHeight - margin - finite(collapsedHeight)));
    const bottom = flipUp ? Math.max(margin, viewportHeight - finite(anchor.top) + gap) : null;
    return {
      left,
      top,
      bottom,
      flipUp,
      maxHeight,
      drawerMaxHeight: Math.max(0, maxHeight - finite(collapsedHeight))
    };
  }

  return { FOLDER_ICON_SVG, computeCapsulePlacement };
});
