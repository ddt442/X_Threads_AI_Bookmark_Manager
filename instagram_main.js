(() => {
  if (window.__XT_IG_PASSIVE_CAPTURE__) return;
  window.__XT_IG_PASSIVE_CAPTURE__ = true;

  const normalizer = window.XTInstagramNormalizer;
  if (!normalizer) return;
  const MESSAGE_SOURCE = "xt-instagram-bookmark-capture";
  const IG_ORIGIN = "https://www.instagram.com";
  const RESERVED_PATHS = new Set([
    "explore", "reels", "direct", "accounts", "saved", "p", "reel",
    "stories", "notifications", "emails", "about", "developer"
  ]);

  function isInstagramSavedPage() {
    const match = location.pathname.match(/^\/([A-Za-z0-9._]+)\/saved(?:\/|$)/);
    return !!match && match[1].length <= 30 && !RESERVED_PATHS.has(match[1].toLowerCase());
  }

  function isRelevantUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return parsed.origin === location.origin &&
        (/\/api\/v1\/feed\/saved\/posts\/?$/.test(parsed.pathname) ||
          /\/graphql\/(?:query\/?)?$/.test(parsed.pathname));
    } catch {
      return false;
    }
  }

  function isSavedResponse(url, payload) {
    let parsed;
    try {
      parsed = new URL(url, location.href);
    } catch {
      return false;
    }
    if (parsed.origin !== location.origin) return false;
    if (/\/api\/v1\/feed\/saved\/posts\/?$/.test(parsed.pathname)) return true;
    if (!/\/graphql\/(?:query\/?)?$/.test(parsed.pathname)) return false;
    const markers = `${parsed.search} ${parsed.pathname}`.toLowerCase();
    if (/(saved|collection)/.test(markers)) return true;
    try {
      const serialized = JSON.stringify(payload).slice(0, 200000);
      return /"[^"]*(?:saved|collection)[^"]*"\s*:/i.test(serialized);
    } catch {
      return false;
    }
  }

  function publish(payload, url) {
    if (!isInstagramSavedPage() || !isSavedResponse(url, payload)) return;
    const items = normalizer.normalizeSavedPayload(payload);
    if (!items.length) return;
    window.postMessage({
      source: MESSAGE_SOURCE,
      type: "SAVED_ITEMS",
      items
    }, IG_ORIGIN);
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (...args) {
      const requestUrl = args[0] instanceof Request ? args[0].url : String(args[0]);
      const responsePromise = originalFetch.apply(this, args);
      responsePromise.then((response) => {
        if (!response?.url || response.type === "opaque") return;
        const responseUrl = response.url || requestUrl;
        if (!isRelevantUrl(responseUrl)) return;
        response.clone().json().then((payload) => publish(payload, responseUrl)).catch(() => {});
      }).catch(() => {});
      return responsePromise;
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xtIgRequestUrl = String(url);
    return originalOpen.call(this, method, url, ...rest);
  };
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", function () {
      const responseUrl = this.responseURL || this.__xtIgRequestUrl || "";
      if (!isRelevantUrl(responseUrl)) return;
      try {
        const payload = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
        publish(payload, responseUrl);
      } catch {}
    }, { once: true });
    return originalSend.apply(this, args);
  };
})();
