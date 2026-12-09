importScripts("backfill_utils.js");
importScripts("bookmark_cleanup_utils.js");
importScripts("instagram_normalize.js");
importScripts("selector_healer.js");
importScripts("repair_utils.js");

const DEFAULT_CATEGORIES = ["技術工具", "靈感設計", "AI 新知", "生活美食", "待讀清單"];
const DEFAULT_KEYWORD_RULES = [
  "figma,ui,ux,設計,排版,字體,配色,海報,插畫 => 靈感設計",
  "ai,llm,gemini,gpt,claude,deepseek,agent,提示詞 => AI 新知",
  "github,python,js,chrome,docker,api,code,程式,腳本 => 技術工具",
  "dog,狗,狗狗,貓,中途,領養,認養,送養 => 領養狗狗",
  "food,eat,meat,recipe,美食,食譜,餐廳,料理,小吃 => 生活美食"
].join("\n");

const DEFAULT_GDRIVE_CLIENT_ID = "98849779593-27ni7f4glvno2e6gs0orb5448kbi5aql.apps.googleusercontent.com";
const DEFAULT_SETTINGS = {
  aiProvider: "gemini",
  deepseekKey: "",
  deepseekModel: "deepseek-flash",
  geminiKey: "",
  geminiModel: "gemini-3.5-flash-lite",
  maxScan: 100,
  autoStopDupes: true,
  cacheThumbnails: true,
  keywordRules: DEFAULT_KEYWORD_RULES,
  gdriveClientId: DEFAULT_GDRIVE_CLIENT_ID,
  igUsername: "",
  lastDriveSync: ""
};

const DB_NAME = "xt_bm_cache_v25";
const STORE_THUMBS = "thumbs";
const DRIVE_SYNC_FILENAME = "xt_bookmarks_sync.json";
const LOG_SCOPES = new Set(["INIT", "CFG", "DRV", "SCAN", "AI", "RULE", "SORT", "SYNC", "ERR", "IG", "X", "THREADS", "UI", "FILTER", "DIAG", "CLEANUP", "UNSAVE", "HEAL", "REPAIR"]);
const DRIVE_SYNC_ALLOWLIST = new Set([
  "id", "postId", "platform", "url", "author", "text", "imageUrl", "media",
  "engagement", "postDate", "savedAt", "updatedAt", "category", "avatar", "igUsername"
]);
const DRIVE_SYNC_BOOKMARK_ALLOWLIST = new Set(
  [...DRIVE_SYNC_ALLOWLIST].filter((key) => key !== "igUsername")
);
const UNSAVE_QUEUE_LIMIT = 20;
let unsaveQueueState = { running: false, cancelled: false, processed: 0, total: 0, tabId: null };

function sanitizeDriveBookmark(item) {
  if (!item || typeof item !== "object") return null;
  const allowed = {};
  for (const key of DRIVE_SYNC_BOOKMARK_ALLOWLIST) {
    if (item[key] !== undefined) allowed[key] = item[key];
  }
  if (!allowed.url) return null;
  return allowed;
}

function normalizeLogEntry(entry) {
  const legacyScopes = {
    SYS: "INIT", CAT: "CFG", X: "SYNC", Threads: "SYNC",
    BULK: "SYNC", DEL: "SYNC", UNDO: "SYNC", IMP: "SYNC", CHK: "ERR"
  };
  const level = String(entry.level || "").toLowerCase();
  const message = String(entry.message || "");
  return {
    ...entry,
    level: level === "err" || level === "error" ? "ERROR" : level === "warn" ? "WARN" : "INFO",
    scope: LOG_SCOPES.has(entry.scope) ? entry.scope : (legacyScopes[entry.scope] || "SYNC"),
    message: /\p{Script=Han}/u.test(message) ? "Previous log entry." : message
  };
}

function openThumbDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_THUMBS)) {
        req.result.createObjectStore(STORE_THUMBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putThumbBlob(id, blob) {
  const db = await openThumbDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_THUMBS, "readwrite");
    tx.objectStore(STORE_THUMBS).put(blob, id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function countThumbBlobs() {
  if (typeof indexedDB.databases !== "function") return -1;
  const databases = await indexedDB.databases();
  if (!databases.some((database) => database.name === DB_NAME)) return -1;
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);
    request.onupgradeneeded = () => {
      request.transaction.abort();
      reject(new Error("Thumbnail database disappeared during read-only check"));
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  if (!db.objectStoreNames.contains(STORE_THUMBS)) {
    db.close();
    return -1;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_THUMBS, "readonly");
    const countReq = tx.objectStore(STORE_THUMBS).count();
    countReq.onsuccess = () => { db.close(); resolve(countReq.result || 0); };
    countReq.onerror = () => { db.close(); resolve(-1); };
  });
}

async function deleteThumbBlob(id) {
  const db = await openThumbDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_THUMBS, "readwrite");
    tx.objectStore(STORE_THUMBS).delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error("Thumbnail deletion aborted")); };
  });
}

async function cacheCompressedThumbnail(id, imageUrl) {
  if (!id || !imageUrl) return false;
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return false;
    const bmp = await createImageBitmap(await res.blob());
    const maxW = 480;
    const scale = bmp.width > maxW ? maxW / bmp.width : 1;
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    bmp.close();
    await putThumbBlob(id, await canvas.convertToBlob({ type: "image/webp", quality: 0.72 }));
    return true;
  } catch {
    return false;
  }
}

async function getStorage() {
  const res = await chrome.storage.local.get(["categories", "bookmarks", "deletedKeys", "settings", "logs", "igUsername", "gdriveToken", "gdriveTokenExp"]);
  const igUsername = String(res.igUsername || res.settings?.igUsername || "")
    .replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, "").slice(0, 30);
  return {
    categories: Array.isArray(res.categories) && res.categories.length ? res.categories : [...DEFAULT_CATEGORIES],
    bookmarks: Array.isArray(res.bookmarks) ? res.bookmarks : [],
    deletedKeys: Array.isArray(res.deletedKeys) ? res.deletedKeys : [],
    settings: { ...DEFAULT_SETTINGS, ...(res.settings || {}), gdriveClientId: res.settings?.gdriveClientId?.trim() || DEFAULT_GDRIVE_CLIENT_ID, igUsername },
    igUsername,
    logs: Array.isArray(res.logs) ? res.logs.map(normalizeLogEntry) : [],
    gdriveToken: res.gdriveToken || "",
    gdriveTokenExp: res.gdriveTokenExp || 0
  };
}

let logQueue = Promise.resolve();
async function appendLog(level, scope, message) {
  const run = logQueue.then(async () => {
    const { logs } = await getStorage();
    const ts = new Date().toTimeString().slice(0, 8);
    const next = [normalizeLogEntry({ ts, level, scope, message }), ...logs].slice(0, 100);
    await chrome.storage.local.set({ logs: next });
    return next;
  });
  logQueue = run.catch(() => {});
  return run;
}

let storageQueue = Promise.resolve();
function withStorageLock(task) {
  const run = storageQueue.then(task, task);
  storageQueue = run.catch(() => {});
  return run;
}

async function updateBookmarkById(id, mutator) {
  return withStorageLock(async () => {
    const st = await getStorage();
    const idx = st.bookmarks.findIndex((b) => b.id === id);
    if (idx < 0) return null;
    const next = mutator({ ...st.bookmarks[idx] }, st);
    if (!next) return null;
    st.bookmarks[idx] = next;
    await chrome.storage.local.set({ bookmarks: st.bookmarks, categories: st.categories });
    return next;
  });
}

async function classifyPendingBookmark(id) {
  const st = await getStorage();
  const item = st.bookmarks.find((b) => b.id === id);
  if (!item || !item.pendingClassify) return;
  let category = matchKeywordRule(item, st.settings.keywordRules);
  if (!category) {
    try {
      const sysPrompt = "你是社群書籤分類專家，請根據貼文作者與內文選擇最適合的分類。優先使用既有分類清單；若都不適合才建立簡短繁體中文新分類。";
      const usrPrompt = `既有分類：${JSON.stringify(st.categories)}\n貼文：${JSON.stringify([{ id: item.id, author: item.author || "", text: (item.text || "").slice(0, 260) }])}\n請回傳 JSON：{"assignments":{"貼文id":"分類名稱"}}`;
      const out = await callAI(st.settings, sysPrompt, usrPrompt);
      category = String(out?.assignments?.[item.id] || "").trim();
    } catch (error) {
      await appendLog("WARN", "AI", `Async classification fell back to default: ${String(error?.message || error).slice(0, 80)}`);
    }
  }
  category = category || "待讀清單";
  await updateBookmarkById(id, (b, cur) => {
    if (!cur.categories.includes(category)) cur.categories.push(category);
    const { pendingClassify, ...rest } = b;
    return { ...rest, category, updatedAt: new Date().toISOString() };
  });
  await appendLog("INFO", "RULE", `Auto-classified bookmark into "${category}".`);
}

async function resolveVideoThumbnail(id) {
  const st = await getStorage();
  const item = st.bookmarks.find((b) => b.id === id);
  if (!item || (Array.isArray(item.media) && item.media.length)) return false;
  let url;
  try { url = new URL(item.url); } catch { return false; }
  if (url.protocol !== "https:" || !XTBackfillUtils.platformForHost(url.hostname)) return false;
  try {
    const res = await fetch(url.href, { credentials: "omit", redirect: "follow" });
    if (!res.ok) return false;
    const html = (await res.text()).slice(0, 400000);
    const tag = html.match(/<meta[^>]+property=["']og:image["'][^>]*>/i);
    const content = tag && tag[0].match(/content=["']([^"']+)["']/i);
    if (!content) return false;
    const imageUrl = content[1].replace(/&amp;/g, "&");
    if (!/^https:\/\//i.test(imageUrl)) return false;
    await updateBookmarkById(id, (b) => ({ ...b, media: [imageUrl], updatedAt: new Date().toISOString() }));
    if (st.settings.cacheThumbnails) await cacheCompressedThumbnail(id, imageUrl);
    return true;
  } catch {
    return false;
  }
}

function getUnsaveTarget(item) {
  if (!item || typeof item !== "object") return null;
  try {
    const url = new URL(item.url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const platform = XTBackfillUtils.platformForHost(url.hostname);
    const validPath = platform === "x"
      ? /^\/(?:[^/]+\/status\/\d+|i\/status\/\d+)\/?$/.test(url.pathname)
      : platform === "threads"
        ? /^\/(?:t\/[A-Za-z0-9_-]+|@?[A-Za-z0-9._]+\/post\/[A-Za-z0-9_-]+)\/?$/.test(url.pathname)
        : platform === "instagram" && /^\/(?:p|reel|reels)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
    if (!validPath) return null;
    return { platform, url: `${url.origin}${url.pathname}` };
  } catch {
    return null;
  }
}

async function publishUnsaveQueueStatus() {
  await chrome.storage.local.set({
    unsaveQueueStatus: {
      running: unsaveQueueState.running,
      processed: unsaveQueueState.processed,
      total: unsaveQueueState.total
    }
  });
}

function waitForTabComplete(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (ready) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve(ready);
    };
    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === "complete") finish(true);
    };
    const onRemoved = (removedId) => { if (removedId === tabId) finish(false); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === "complete") finish(true);
    }).catch(() => finish(false));
  });
}

async function waitWhileQueueActive(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!unsaveQueueState.running || unsaveQueueState.cancelled) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, until - Date.now())));
  }
  return unsaveQueueState.running && !unsaveQueueState.cancelled;
}

async function runUnsaveQueue(targets) {
  let helperTabId = null;
  try {
    const tab = await chrome.tabs.create({ url: targets[0].url, active: false });
    helperTabId = tab.id;
    unsaveQueueState.tabId = helperTabId;
    for (let index = 0; index < targets.length; index++) {
      if (unsaveQueueState.cancelled) break;
      const target = targets[index];
      if (index > 0) {
        await chrome.tabs.update(helperTabId, { url: target.url, active: false });
      }
      const loaded = await waitForTabComplete(helperTabId);
      if (unsaveQueueState.cancelled) break;
      if (!loaded) {
        await appendLog("WARN", "UNSAVE", "Post unavailable; skipped.");
        unsaveQueueState.processed++;
        await publishUnsaveQueueStatus();
        continue;
      }
      const loadedTab = await chrome.tabs.get(helperTabId);
      let loadedUrl;
      try { loadedUrl = new URL(loadedTab.url); } catch {}
      if (loadedUrl && /\/(?:i\/flow\/login|login|accounts\/login|challenge|checkpoint)(?:\/|$)/.test(loadedUrl.pathname)) {
        await appendLog("WARN", "UNSAVE", "Login/challenge detected; queue stopped.");
        break;
      }
      if (!await waitWhileQueueActive(1000)) break;
      let result = null;
      try {
        result = await chrome.tabs.sendMessage(helperTabId, {
          action: "xt_unsave_post",
          platform: target.platform,
          targetUrl: target.url
        });
      } catch { result = { status: "error" }; }
      if (result?.status === "login") {
        await appendLog("WARN", "UNSAVE", "Login/challenge detected; queue stopped.");
        break;
      }
      if (result?.status === "unavailable") {
        await appendLog("WARN", "UNSAVE", "Post unavailable; skipped.");
      } else if (result?.status === "removed") {
        await appendLog("INFO", "UNSAVE", `Unbookmarked ${target.platform} post.`);
      } else if (result?.status === "error") {
        await appendLog("ERROR", "UNSAVE", "Unbookmark action failed; skipped.");
      } else {
        await appendLog("WARN", "UNSAVE", "No active saved button found; skipped.");
      }
      unsaveQueueState.processed++;
      await publishUnsaveQueueStatus();
      if (index < targets.length - 1 && !await waitWhileQueueActive(4000 + Math.floor(Math.random() * 2001))) break;
    }
  } catch {
    await appendLog("ERROR", "UNSAVE", "Unbookmark queue stopped after a tab error.");
  } finally {
    if (helperTabId !== null) {
      try { await chrome.tabs.remove(helperTabId); } catch {}
    }
    const wasCancelled = unsaveQueueState.cancelled;
    const { processed, total } = unsaveQueueState;
    unsaveQueueState = { running: false, cancelled: false, processed, total, tabId: null };
    await publishUnsaveQueueStatus();
    await appendLog(wasCancelled ? "WARN" : "INFO", "UNSAVE",
      wasCancelled ? `Queue stopped by user after ${processed}/${total} posts.` :
        `Queue complete: ${processed}/${total} posts processed.`);
  }
}

let repairState = { running: false, cancelled: false, processed: 0, total: 0, repaired: 0, tabId: null, mode: "20", phase: "idle", cooldownRemaining: 0, cooldownUntil: 0 };
let cancelRepairWait = null;

function currentRepairStatus() {
  const { running, processed, total, repaired, mode, phase, cooldownRemaining, cooldownUntil } = repairState;
  return { running, processed, total, repaired, mode, phase, cooldownRemaining, cooldownUntil,
    coolingDown: phase === "cooldown", cooldownSec: cooldownRemaining };
}

async function publishRepairStatus() {
  await chrome.storage.local.set({ repairStatus: currentRepairStatus() });
}

async function fetchRepairFastPath(item, target) {
  try {
    const res = await fetch(target.url, { credentials: "omit", redirect: "follow" });
    await appendLog("INFO", "REPAIR", `Stage 1 HTTP ${res.status}.`);
    const http = XTRepairUtils.classifyHttpStatus(res.status);
    if (http !== "ok") return { status: http };
    try {
      if (XTRepairUtils.classifyPage({ pathname: new URL(res.url).pathname }) === "login") return { status: "incomplete" };
    } catch {}
    const meta = XTRepairUtils.parseOgMeta((await res.text()).slice(0, 400000), item.author);
    const { complete } = XTRepairUtils.evaluateFastPath(meta, item);
    return { status: complete ? "ok" : "incomplete", text: meta.text, media: meta.media };
  } catch (error) {
    await appendLog("WARN", "REPAIR", `Stage 1 fetch failed: ${String(error?.message || error).slice(0, 100)}.`);
    return { status: "incomplete" };
  }
}

async function scrapeRepairInTab(tabId, item, target, shouldStop = () => false) {
  try {
    const url = new URL(target.url);
    if (target.platform === "threads" && /^(?:www\.)?threads\.net$/i.test(url.hostname)) url.hostname = "www.threads.com";
    if (shouldStop()) return { tabId, result: { status: "cancelled" } };
    if (tabId === null) tabId = (await chrome.tabs.create({ url: url.href, active: false })).id;
    else await chrome.tabs.update(tabId, { url: url.href, active: false });
    if (shouldStop()) return { tabId, result: { status: "cancelled" } };
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (shouldStop()) return { tabId, result: { status: "cancelled" } };
    if (!await waitForTabComplete(tabId)) return { tabId, result: { status: "incomplete" } };
    if (shouldStop()) return { tabId, result: { status: "cancelled" } };
    const loaded = await chrome.tabs.get(tabId);
    if (shouldStop()) return { tabId, result: { status: "cancelled" } };
    try {
      if (XTRepairUtils.classifyPage({ pathname: new URL(loaded.url).pathname }) === "login") {
        return { tabId, result: { status: "login" } };
      }
    } catch {}
    let result = null;
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      if (shouldStop()) return { tabId, result: { status: "cancelled" } };
      try {
        result = await chrome.tabs.sendMessage(tabId, {
          action: "xt_repair_extract", platform: target.platform, targetUrl: url.href, postId: item.postId || ""
        });
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
    }
    return { tabId, result: result || { status: "error" } };
  } catch {
    return { tabId, result: { status: "error" } };
  }
}

async function applyRepairResult(item, data, settings) {
  const decoded = XTRepairUtils.decodeHtmlEntities(data.text || "").trim();
  const repairedText = XTRepairUtils.validBodyText(decoded, item.author) ? decoded.slice(0, 500) : "";
  const media = Array.isArray(data.media) ? data.media.filter((m) => m && !XTRepairUtils.isAvatarUrl(m)).slice(0, 1) : [];
  const hasThumbData = typeof data.thumbData === "string" && data.thumbData.startsWith("data:image/");
  const finalMedia = media;
  const nowIso = new Date().toISOString();
  let blobFromData = false;
  if (!data.preserveExistingMedia) await deleteThumbBlob(item.id);
  if (!data.preserveExistingMedia && settings.cacheThumbnails !== false) {
    if (finalMedia.length) {
      if (!await cacheCompressedThumbnail(item.id, finalMedia[0])) {
        await appendLog("WARN", "REPAIR", "Thumbnail cache failed; using the original URL.");
      }
    } else if (hasThumbData) {
      await putThumbBlob(item.id, await (await fetch(data.thumbData)).blob());
      blobFromData = true;
    }
  }
  const next = await updateBookmarkById(item.id, (b) => {
    const { dead, deadAt, repairTextTruncated, thumbCached, ...rest } = b;
    const existingText = XTRepairUtils.decodeHtmlEntities(b.text || "").trim();
    const fallbackText = XTRepairUtils.validBodyText(existingText, b.author)
      ? existingText
      : XTRepairUtils.decodeHtmlEntities(item.text || "").trim() || item.text;
    return {
      ...rest,
      text: repairedText || fallbackText,
      ...(!data.text && repairTextTruncated ? { repairTextTruncated: true } : {}),
      media: data.preserveExistingMedia ? b.media : finalMedia,
      ...(Object.hasOwn(b, "imageUrl") ? { imageUrl: data.preserveExistingMedia ? b.imageUrl : finalMedia[0] || "" } : {}),
      ...(data.hasVideo || b.hasVideo ? { hasVideo: true } : {}),
      ...(typeof data.engagement === "number" && Number.isFinite(data.engagement) && data.engagement > 0
        ? { engagement: Math.max(Number(b.engagement) || 0, data.engagement) } : {}),
      ...(blobFromData || (data.preserveExistingMedia && thumbCached) ? { thumbCached: true } : {}),
      repairedAt: nowIso,
      repairTriedAt: nowIso,
      updatedAt: nowIso
    };
  });
  return next;
}

async function markBookmarkDead(item) {
  const nowIso = new Date().toISOString();
  return updateBookmarkById(item.id, (b) => ({ ...b, dead: true, deadAt: nowIso, repairTriedAt: nowIso, updatedAt: nowIso }));
}

async function repairBookmarkItem(item, tabId = null, shouldStop = () => false) {
  const target = getUnsaveTarget(item);
  if (!target) return { status: "error", tabId };
  const st = await getStorage();
  if (shouldStop()) return { status: "cancelled", tabId };
  const fast = await fetchRepairFastPath(item, target);
  if (shouldStop()) return { status: "cancelled", tabId };
  await appendLog("INFO", "REPAIR", `Stage 2 escalation: ${fast.status}.`);
  if (shouldStop()) return { status: "cancelled", tabId };
  const scraped = await scrapeRepairInTab(tabId, item, target, shouldStop);
  tabId = scraped.tabId;
  const result = scraped.result;
  if (shouldStop()) return { status: "cancelled", tabId };
  await appendLog(result.status === "ok" ? "INFO" : "WARN", "REPAIR",
    result.status === "ok"
      ? `Stage 2 result: textLen=${(result.text || "").length} hasMedia=${!!(result.media?.length || result.thumbData)} isVideo=${!!result.hasVideo}.`
      : result.status === "gone" ? `Stage 2 result: dead=${result.reason || "unavailable notice"}.`
        : `Stage 2 result: ${result.status}.`);
  if (shouldStop()) return { status: "cancelled", tabId };
  if (result.status === "gone") return { status: "gone", bookmark: await markBookmarkDead(item), tabId };
  const fastText = XTRepairUtils.validBodyText(fast.text, item.author) ? fast.text : "";
  const fastMedia = fast.media && !XTRepairUtils.isAvatarUrl(fast.media) ? fast.media : "";
  if (result.status !== "ok" && !(result.status === "incomplete" && (fastText || fastMedia))) {
    return { status: result.status === "login" || result.status === "ratelimit" ? result.status : "incomplete", tabId };
  }
  const data = { ...result, media: [...(result.media || [])] };
  if (!XTRepairUtils.validBodyText(data.text, item.author)) data.text = fastText;
  if (!data.media.length && !data.thumbData && fastMedia) data.media = [fastMedia];
  if (result.status === "incomplete" && !data.media.length && !data.thumbData) data.preserveExistingMedia = true;
  const bookmark = await applyRepairResult(item, data, st.settings);
  return { status: "repaired", bookmark, via: "tab", tabId };
}

async function waitWhileRepairActive(ms) {
  if (!repairState.running || repairState.cancelled) return false;
  return new Promise((resolve) => {
    let timer;
    const finish = (active) => {
      clearTimeout(timer);
      if (cancelRepairWait === cancel) cancelRepairWait = null;
      resolve(active && repairState.running && !repairState.cancelled);
    };
    const cancel = () => finish(false);
    cancelRepairWait = cancel;
    timer = setTimeout(() => finish(true), ms);
  });
}

async function waitRepairCooldown() {
  repairState.phase = "cooldown";
  repairState.cooldownUntil = Date.now() + XTRepairUtils.REPAIR_COOLDOWN_MS;
  while (repairState.running && !repairState.cancelled) {
    const remaining = XTRepairUtils.repairCooldownRemaining(repairState.cooldownUntil, Date.now());
    repairState.cooldownRemaining = remaining;
    await publishRepairStatus();
    if (!remaining) break;
    if (!await waitWhileRepairActive(Math.min(1000, Math.max(0, repairState.cooldownUntil - Date.now())))) return false;
  }
  if (repairState.cancelled || !repairState.running) return false;
  repairState.phase = "running";
  repairState.cooldownUntil = 0;
  await publishRepairStatus();
  return true;
}

async function runRepairQueue(ids) {
  let tabId = null;
  let haltReason = "";
  try {
    for (let index = 0; index < ids.length; index++) {
      if (repairState.cancelled) break;
      if (index % XTRepairUtils.REPAIR_CHUNK_SIZE === 0) {
        await appendLog("INFO", "REPAIR", `Chunk ${Math.floor(index / XTRepairUtils.REPAIR_CHUNK_SIZE) + 1} started (${index + 1}-${Math.min(index + XTRepairUtils.REPAIR_CHUNK_SIZE, ids.length)}/${ids.length}).`);
      }
      if (repairState.cancelled) break;
      const item = (await getStorage()).bookmarks.find((b) => b.id === ids[index]);
      if (repairState.cancelled) break;
      if (item) {
        const out = await repairBookmarkItem(item, tabId, () => repairState.cancelled);
        tabId = out.tabId;
        if (repairState.cancelled && out.status !== "repaired" && out.status !== "gone") break;
        if (out.status === "login" || out.status === "ratelimit") {
          haltReason = out.status === "login" ? "Login wall detected" : "Rate-limit challenge detected";
          break;
        }
        if (out.status === "repaired") repairState.repaired++;
        if (out.status === "gone") await appendLog("WARN", "REPAIR", "Post deleted or unavailable; marked and skipped.");
        else if (out.status === "error" || out.status === "incomplete") await appendLog("WARN", "REPAIR", "Re-scrape inconclusive; retry later.");
      }
      repairState.processed++;
      await publishRepairStatus();
      if (XTRepairUtils.shouldRepairCooldown(index + 1, ids.length)) {
        await appendLog("INFO", "REPAIR", `Chunk complete; cooling down for 45 seconds.`);
        if (!await waitRepairCooldown()) break;
        await appendLog("INFO", "REPAIR", "Cooldown complete.");
      }
      if (index < ids.length - 1 && !await waitWhileRepairActive(XTRepairUtils.repairDelayMs())) break;
    }
  } catch {
    haltReason = "Unexpected error";
  } finally {
    const tabToClose = tabId;
    if (tabToClose !== null) { try { await chrome.tabs.remove(tabToClose); } catch {} }
    const { cancelled, processed, total, repaired, mode } = repairState;
    repairState = { running: false, cancelled: false, processed, total, repaired, tabId: null, mode, phase: "idle", cooldownRemaining: 0, cooldownUntil: 0 };
    await publishRepairStatus();
    if (haltReason) await appendLog(haltReason === "Unexpected error" ? "ERROR" : "WARN", "REPAIR", `${haltReason}; queue halted after ${processed}/${total}, ${repaired} repaired.`);
    else await appendLog(cancelled ? "WARN" : "INFO", "REPAIR",
      cancelled ? `Queue stopped by user after ${processed}/${total}; ${repaired} repaired kept.` :
        `Queue complete: ${processed}/${total} processed, ${repaired} repaired.`);
  }
}

function parseMetricValue(value) {
  const match = String(value).trim().match(/^([\d,]+(?:\.\d+)?)\s*(萬|万|[kKmM])?$/);
  if (!match) return null;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const suffix = (match[2] || "").toLowerCase();
  const multiplier = suffix === "萬" || suffix === "万" ? 10000 : suffix === "k" ? 1000 : suffix === "m" ? 1000000 : 1;
  return base * multiplier;
}

function parseJsonSafe(text) {
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("AI 回傳內容不包含有效 JSON 物件");
  return JSON.parse(cleaned.slice(start, end + 1));
}

function matchKeywordRule(item, rulesText) {
  const hay = `${item.author || ""} ${item.text || ""}`.toLowerCase();
  const lines = (rulesText || "").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || !line.includes("=>")) continue;
    const [left, right] = line.split("=>");
    const cat = (right || "").trim();
    if (!cat) continue;
    const kws = left.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (kws.some((k) => hay.includes(k))) return cat;
  }
  return "";
}

async function fetchWithRetry(url, options) {
  let res = await fetch(url, options);
  if (res.status === 503 || res.status === 429) {
    await new Promise((r) => setTimeout(r, 2000));
    res = await fetch(url, options);
  }
  return res;
}

async function callAI(settings, systemPrompt, userPrompt) {
  if (settings.aiProvider === "deepseek") {
    if (!settings.deepseekKey) throw new Error("尚未設定 DeepSeek API Key");
    const res = await fetchWithRetry("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${settings.deepseekKey.trim()}`
      },
      body: JSON.stringify({
        model: (settings.deepseekModel || "deepseek-flash").trim(),
        response_format: { type: "json_object" },
        temperature: 0.2,
        messages: [
          { role: "system", content: `${systemPrompt} Please reply strictly in JSON format.` },
          { role: "user", content: `${userPrompt}\nReturn valid JSON.` }
        ]
      })
    });
    if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 240)}`);
    const data = await res.json();
    return parseJsonSafe(data?.choices?.[0]?.message?.content || "");
  }

  if (!settings.geminiKey) throw new Error("尚未設定 Gemini API Key");
  const model = (settings.geminiModel || "gemini-3.5-flash-lite").trim();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.geminiKey.trim())}`;
  const res = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\n${userPrompt}\n\n只輸出純 JSON，不要附加其他說明文字。` }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" }
    })
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 240)}`);
  const data = await res.json();
  return parseJsonSafe(data?.candidates?.[0]?.content?.parts?.[0]?.text || "");
}

let healing = false;
async function findHealingTab(platform) {
  if (!Object.hasOwn(XTSelectorHealer.DEFAULT_SELECTORS, platform)) throw new Error("Unsupported platform");
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find(item => {
    try { return XTBackfillUtils.platformForHost(new URL(item.url).hostname) === platform; }
    catch { return false; }
  });
  if (!tab?.id) throw new Error("No open tab for the selected platform");
  return tab;
}

async function healingMessage(tab, action, platform, candidate) {
  const response = await chrome.tabs.sendMessage(tab.id, { action, platform, candidate });
  if (!response?.ok) throw new Error(response?.error || "Content script did not respond");
  return response;
}

async function healProgress(step, status, detail) {
  await appendLog(status === "FAIL" ? "ERROR" : "INFO", "HEAL", detail);
  chrome.runtime.sendMessage({ type: "HEAL_PROGRESS", step, status, detail }).catch(() => {});
}

async function runHealing(platform) {
  if (healing) throw new Error("A healing operation is already running");
  healing = true;
  let step = 1;
  let applied = false;
  try {
    const tab = await findHealingTab(platform);
    const { skeleton } = await healingMessage(tab, "xt_heal_skeleton", platform);
    await healProgress(step, "PASS", "Privacy-scrubbed DOM skeleton captured.");
    step = 2;
    const { settings } = await getStorage();
    const candidate = await callAI(settings,
      "Return a JSON object containing only updated CSS selectors and aria regex strings. Use only these keys: postContainer, permalinkSelector, saveButtonSelector, saveButtonAriaRegex, unsaveButtonAriaRegex, mediaSelector. Regex must be simple | separated literal alternatives, with no parentheses or quantifiers. Do not output code.",
      JSON.stringify({ platform, defaults: XTSelectorHealer.DEFAULT_SELECTORS[platform], skeleton }));
    await healProgress(step, "PASS", "AI returned a selector proposal.");
    step = 3;
    let verified;
    let step3Reason = "selector verification request failed";
    try {
      verified = await healingMessage(tab, "xt_heal_verify", platform, candidate);
      if (!verified.passed) {
        step3Reason = "selector verification returned no matching posts";
        throw new Error("Selector verification failed");
      }
    } catch {
      const message = XTSelectorHealer.formatStep3Failure(step3Reason, verified?.postsFound, verified?.buttonsFound);
      await healProgress(step, "FAIL", message);
      return {
        ok: false, step,
        error: `Selector verification failed (postsFound=${Number.isSafeInteger(verified?.postsFound) ? verified.postsFound : 0}, buttonsFound=${Number.isSafeInteger(verified?.buttonsFound) ? verified.buttonsFound : 0}).`
      };
    }
    await healProgress(step, "PASS", `Found ${verified.postsFound} posts, ${verified.buttonsFound} bookmark buttons — PASS.`);
    step = 4;
    const currentTab = await chrome.tabs.get(tab.id);
    if (currentTab.url !== tab.url) throw new Error("The platform tab navigated during verification");
    const stored = await chrome.storage.local.get("selectorOverrides");
    await chrome.storage.local.set({ selectorOverrides: { ...(stored.selectorOverrides || {}), [platform]: candidate } });
    applied = true;
    await healProgress(step, "PASS", "Verified selectors applied to local storage.");
    return { ok: true };
  } catch (error) {
    if (step === 3 && !applied) {
      await healProgress(step, "FAIL", XTSelectorHealer.formatStep3Failure(
        "selector verification request failed", 0, 0
      ));
    } else {
      await healProgress(step, "FAIL", `Step ${step} failed; selectors were ${applied ? "already applied" : "not applied"}.`);
    }
    return { ok: false, step, error: applied ? "Selectors were applied, but reporting failed."
      : step === 2 ? "AI inference failed; check the configured engine and model." : error.message };
  } finally {
    healing = false;
  }
}

async function getDriveToken(clientId, interactive) {
  const st = await getStorage();
  if (st.gdriveToken && Date.now() < st.gdriveTokenExp - 60000) return st.gdriveToken;
  if (!clientId) throw new Error("尚未填寫 Google OAuth Client ID");
  const redirectUri = chrome.identity.getRedirectURL();
  const authUrl =
    "https://accounts.google.com/o/oauth2/v2/auth" +
    `?client_id=${encodeURIComponent(clientId.trim())}` +
    "&response_type=token" +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${encodeURIComponent("https://www.googleapis.com/auth/drive.file")}` +
    (interactive ? "&prompt=consent" : "");

  const finalUrl = await chrome.identity.launchWebAuthFlow({ url: authUrl, interactive });
  const params = new URLSearchParams(new URL(finalUrl).hash.replace(/^#/, ""));
  const token = params.get("access_token");
  const expiresIn = parseInt(params.get("expires_in") || "3600", 10);
  if (!token) throw new Error("Google 授權失敗：未取得 access_token");
  await chrome.storage.local.set({ gdriveToken: token, gdriveTokenExp: Date.now() + expiresIn * 1000 });
  return token;
}

async function syncWithGoogleDrive(interactive = false) {
  const st = await getStorage();
  const clientId = (st.settings.gdriveClientId || "").trim();
  if (!clientId) throw new Error("請先在設定填入 Google OAuth Client ID");
  const token = await getDriveToken(clientId, interactive);

  const q = encodeURIComponent(`name='${DRIVE_SYNC_FILENAME}' and trashed=false`);
  const listRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (listRes.status === 401) {
    await chrome.storage.local.set({ gdriveToken: "", gdriveTokenExp: 0 });
    throw new Error("Drive 授權已過期，請再點一次同步重新登入");
  }
  if (!listRes.ok) throw new Error(`Drive 查詢失敗 (${listRes.status})`);
  const listData = await listRes.json();
  const fileId = listData.files?.[0]?.id || "";

  let remoteData = { categories: [], bookmarks: [], deletedKeys: [] };
  if (fileId) {
    const dlRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (dlRes.ok) {
      try { remoteData = await dlRes.json(); } catch {}
    }
  }

  const delSet = new Set([...(st.deletedKeys || []), ...(Array.isArray(remoteData.deletedKeys) ? remoteData.deletedKeys : [])]);
  const catSet = new Set([...st.categories, ...(Array.isArray(remoteData.categories) ? remoteData.categories : [])]);
  const map = new Map();

  for (const b of (Array.isArray(remoteData.bookmarks) ? remoteData.bookmarks : [])) {
    const key = b.postId || b.url;
    const safe = sanitizeDriveBookmark(b);
    if (key && safe && !delSet.has(key)) map.set(key, safe);
  }
  for (const b of st.bookmarks) {
    const key = b.postId || b.url;
    if (!key || delSet.has(key)) continue;
    const prev = map.get(key);
    const safe = sanitizeDriveBookmark(b);
    if (!safe) continue;
    if (!prev || new Date(b.updatedAt || b.savedAt || 0) >= new Date(prev.updatedAt || prev.savedAt || 0)) {
      map.set(key, safe);
    }
  }

  const mergedCategories = [...catSet];
  const mergedBookmarks = [...map.values()];
  const mergedDeleted = [...delSet].slice(-300);
  const remoteIgUsername = typeof remoteData.igUsername === "string"
    ? remoteData.igUsername.replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, "").slice(0, 30) : "";
  const igUsername = st.igUsername || remoteIgUsername;
  const payload = {
    updatedAt: new Date().toISOString(),
    categories: mergedCategories,
    bookmarks: mergedBookmarks,
    deletedKeys: mergedDeleted,
    igUsername,
    allowlist: [...DRIVE_SYNC_ALLOWLIST].sort()
  };

  if (fileId) {
    const upRes = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!upRes.ok) throw new Error(`Drive 更新失敗 (${upRes.status})`);
  } else {
    const boundary = "xt_bm_sync_boundary";
    const meta = JSON.stringify({ name: DRIVE_SYNC_FILENAME, mimeType: "application/json" });
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(payload)}\r\n--${boundary}--`;
    const crRes = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
      body
    });
    if (!crRes.ok) throw new Error(`Drive 建立檔案失敗 (${crRes.status})`);
  }

  const nowStr = new Date().toTimeString().slice(0, 8);
  const nextSettings = { ...st.settings, lastDriveSync: nowStr };
  await chrome.storage.local.set({
    categories: mergedCategories,
    bookmarks: mergedBookmarks,
    deletedKeys: mergedDeleted,
    igUsername,
    settings: { ...nextSettings, igUsername }
  });
  await appendLog("INFO", "DRV", `Two-way sync complete (${mergedBookmarks.length} items).`);
  return { total: mergedBookmarks.length, lastDriveSync: nowStr };
}

chrome.runtime.onInstalled.addListener(async () => {
  const st = await getStorage();
  await chrome.storage.local.set({
    categories: st.categories,
    bookmarks: st.bookmarks,
    deletedKeys: st.deletedKeys,
    settings: st.settings,
    logs: st.logs
  });
  await appendLog("INFO", "INIT", "X, Threads, and Instagram Bookmark Manager v2.8.26 is ready.");
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "PING") { sendResponse({ ok: true, version: "2.8.26" }); return; }
      if (msg.type === "HEAL_RUN") { sendResponse(await runHealing(msg.platform)); return; }
      if (msg.type === "HEAL_SKELETON") {
        const tab = await findHealingTab(msg.platform);
        sendResponse(await healingMessage(tab, "xt_heal_skeleton", msg.platform));
        return;
      }
      if (msg.type === "HEAL_RESET") {
        if (healing) throw new Error("Cannot reset while healing is running");
        if (!Object.hasOwn(XTSelectorHealer.DEFAULT_SELECTORS, msg.platform)) throw new Error("Unsupported platform");
        const stored = await chrome.storage.local.get("selectorOverrides");
        const overrides = { ...(stored.selectorOverrides || {}) };
        delete overrides[msg.platform];
        await chrome.storage.local.set({ selectorOverrides: overrides });
        await appendLog("INFO", "HEAL", "Local selector overrides reset.");
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === "GET_STATE") {
        const st = await getStorage();
        sendResponse({ ...st, ok: true, redirectUri: chrome.identity.getRedirectURL() });
        return;
      }
      if (msg.type === "CLEAR_LOGS") { await chrome.storage.local.set({ logs: [] }); sendResponse({ ok: true }); return; }
      if (msg.type === "LOG_SORT") {
        const modes = new Set(["newest", "oldest", "engagement_desc", "author", "random"]);
        if (!modes.has(msg.mode) || !Number.isInteger(msg.count) || msg.count < 0) {
          throw new Error("Invalid sort log entry");
        }
        const logs = await appendLog("INFO", "SORT", `Sorted ${msg.count} bookmarks by ${msg.mode}`);
        sendResponse({ ok: true, logs });
        return;
      }
      if (msg.type === "LOG_EVENT") {
        const scopes = new Set(["IG", "X", "THREADS", "UI", "FILTER", "DIAG", "CLEANUP", "UNSAVE", "REPAIR", "DRV"]);
        const levels = new Set(["INFO", "WARN", "ERROR"]);
        if (!scopes.has(msg.scope) || !levels.has(msg.level) || typeof msg.message !== "string") {
          throw new Error("Invalid log event");
        }
        await appendLog(msg.level, msg.scope, msg.message.slice(0, 180));
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === "GET_UNSAVE_QUEUE_STATUS") {
        const stored = await chrome.storage.local.get("unsaveQueueStatus");
        sendResponse({ ok: true, status: stored.unsaveQueueStatus || { running: false, processed: 0, total: 0 } });
        return;
      }
      if (msg.type === "STOP_UNSAVE_QUEUE") {
        if (unsaveQueueState.running) {
          unsaveQueueState.cancelled = true;
          await appendLog("WARN", "UNSAVE", "Queue stop requested.");
          if (unsaveQueueState.tabId !== null) {
            try { await chrome.tabs.remove(unsaveQueueState.tabId); } catch {}
          }
        }
        sendResponse({ ok: true, running: unsaveQueueState.running });
        return;
      }
      if (msg.type === "START_UNSAVE_QUEUE") {
        if (unsaveQueueState.running) {
          sendResponse({ ok: false, error: "An unbookmark queue is already running." });
          return;
        }
        const candidates = (Array.isArray(msg.items) ? msg.items : [])
          .map(getUnsaveTarget).filter(Boolean);
        const capped = XTBookmarkCleanupUtils.capUnsaveQueue(candidates, UNSAVE_QUEUE_LIMIT);
        if (capped.capped || (Array.isArray(msg.items) && msg.items.length > UNSAVE_QUEUE_LIMIT)) {
          await appendLog("WARN", "UNSAVE", "Queue capped at 20 URLs.");
        }
        if (!capped.items.length) {
          await appendLog("WARN", "UNSAVE", "Queue not started; no supported post URLs.");
          sendResponse({ ok: true, started: false, count: 0 });
          return;
        }
        unsaveQueueState = {
          running: true,
          cancelled: false,
          processed: 0,
          total: capped.items.length,
          tabId: null
        };
        await publishUnsaveQueueStatus();
        await appendLog("INFO", "UNSAVE", `Queue started for ${capped.items.length} posts.`);
        runUnsaveQueue(capped.items)
          .then(() => sendResponse({ ok: true, started: true, count: capped.items.length }))
          .catch(() => sendResponse({ ok: false, error: "Unbookmark queue failed." }));
        return;
      }

      if (msg.type === "SAVE_SETTINGS") {
        const st = await getStorage();
        const next = { ...st.settings, ...(msg.settings || {}) };
        const igUsername = typeof msg.settings?.igUsername === "string"
          ? msg.settings.igUsername.replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, "").slice(0, 30)
          : st.igUsername;
        await chrome.storage.local.set({
          settings: { ...next, igUsername },
          ...(next.gdriveClientId !== st.settings.gdriveClientId ? { gdriveToken: "", gdriveTokenExp: 0 } : {}),
          ...(igUsername ? { igUsername } : {})
        });
        await appendLog("INFO", "CFG", "Settings saved.");
        sendResponse({ ok: true, settings: next });
        return;
      }

      if (msg.type === "ADD_CATEGORY") {
        const name = (msg.name || "").trim();
        if (!name) throw new Error("分類名稱不能為空");
        if (name === "all") throw new Error("「all」是保留分類名稱");
        const st = await getStorage();
        if (!st.categories.includes(name)) {
          st.categories.push(name);
          await chrome.storage.local.set({ categories: st.categories });
          await appendLog("INFO", "CFG", "Category added.");
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "DELETE_CATEGORY") {
        const category = typeof msg.category === "string" ? msg.category.trim() : "";
        if (msg.mode !== "move" && msg.mode !== "delete") throw new Error("無效的分類刪除方式");
        const mode = msg.mode;
        const targetCategory = typeof msg.targetCategory === "string" ? msg.targetCategory.trim() : "";
        if (!category || category === "all") throw new Error("無法刪除全部書籤分類");
        const st = await getStorage();
        if (!st.categories.includes(category)) throw new Error("找不到要刪除的分類");
        if (mode === "move" &&
            (!targetCategory || targetCategory === category || !st.categories.includes(targetCategory))) {
          throw new Error("請選擇有效的目標分類");
        }

        const affected = st.bookmarks.filter((bookmark) =>
          (bookmark.category || "待讀清單") === category);
        const nowIso = new Date().toISOString();
        let moved = 0;
        let deletedKeys = new Set(st.deletedKeys);
        if (mode === "move") {
          const affectedIds = new Set(affected.map((bookmark) => bookmark.id));
          st.bookmarks = st.bookmarks.map((bookmark) => {
            if (!affectedIds.has(bookmark.id)) return bookmark;
            moved++;
            return { ...bookmark, category: targetCategory, updatedAt: nowIso };
          });
        } else {
          const affectedIds = new Set(affected.map((bookmark) => bookmark.id));
          st.bookmarks = st.bookmarks.filter((bookmark) => !affectedIds.has(bookmark.id));
          for (const bookmark of affected) {
            const key = bookmark.postId || bookmark.url;
            if (key) deletedKeys.add(key);
            await deleteThumbBlob(bookmark.id);
          }
          deletedKeys = new Set([...deletedKeys].slice(-300));
        }
        st.categories = st.categories.filter((name) => name !== category);
        await chrome.storage.local.set({
          categories: st.categories,
          bookmarks: st.bookmarks,
          ...(mode === "delete" ? { deletedKeys: [...deletedKeys] } : {})
        });
        await appendLog("INFO", "CFG", mode === "move"
          ? `Custom category removed; moved ${moved} bookmarks.`
          : `Custom category removed; deleted ${affected.length} bookmarks.`);
        sendResponse({
          ok: true,
          mode,
          moved,
          deleted: mode === "delete" ? affected.length : 0,
          bookmarks: affected
        });
        return;
      }

      if (msg.type === "SAVE_BOOKMARK") {
        const item = msg.item;
        if (!item || !item.url) throw new Error("缺少書籤資料");
        const st = await getStorage();
        if (item.category && !st.categories.includes(item.category)) st.categories.push(item.category);
        const key = item.postId || item.url;
        const delSet = new Set(st.deletedKeys);
        delSet.delete(key);

        const nowIso = new Date().toISOString();
        const canonicalUrl = XTBackfillUtils.canonicalizePostUrl(item.url) || item.url;
        const { thumbData, ...itemRest } = item;
        const idx = st.bookmarks.findIndex((b) =>
          (b.postId && item.postId && b.postId === item.postId) || b.url === item.url ||
          XTBackfillUtils.canonicalizePostUrl(b.canonicalUrl || b.url) === canonicalUrl);
        const pending = !item.category;
        const record = {
          ...itemRest,
          canonicalUrl,
          id: item.id || `${item.platform || "web"}_${item.postId || Date.now()}`,
          ...(item.platform === "instagram" && !item.media?.[0] && item.imageUrl
            ? { media: [item.imageUrl] } : {}),
          savedAt: item.savedAt || nowIso,
          updatedAt: nowIso
        };
        let isNew = true;
        if (idx >= 0) {
          isNew = false;
          const prev = st.bookmarks[idx];
          const merged = { ...prev, ...record, id: prev.id, savedAt: prev.savedAt || record.savedAt };
          if (!item.category) merged.category = prev.category;
          if (!(Array.isArray(record.media) && record.media.length) && Array.isArray(prev.media)) merged.media = prev.media;
          Object.assign(record, merged);
          st.bookmarks[idx] = merged;
        } else {
          if (pending) { record.category = "待分類"; record.pendingClassify = true; }
          st.bookmarks.unshift(record);
        }
        await chrome.storage.local.set({ bookmarks: st.bookmarks, categories: st.categories, deletedKeys: [...delSet] });
        if (st.settings.cacheThumbnails) {
          if (typeof thumbData === "string" && thumbData.startsWith("data:image/")) {
            try { await putThumbBlob(record.id, await (await fetch(thumbData)).blob()); } catch {}
          } else if (Array.isArray(record.media) && record.media[0]) {
            const cachePromise = cacheCompressedThumbnail(record.id, record.media[0]);
            if (record.platform === "instagram") {
              const cached = await cachePromise;
              if (!cached) await appendLog("WARN", "IG", "Thumbnail cache failed; the saved CDN URL may expire.");
            }
          }
        }
        const platformName = item.platform === "instagram" ? "IG" : item.platform === "x" ? "X" : "Threads";
        const logScope = item.platform === "instagram" ? "IG" : item.platform === "x" ? "X" : "THREADS";
        await appendLog("INFO", logScope, isNew ? `Saved ${platformName} bookmark.` : `Updated existing ${platformName} bookmark (deduplicated).`);
        sendResponse({ ok: true, bookmark: record, deduplicated: !isNew });
        if (isNew && record.pendingClassify) classifyPendingBookmark(record.id).catch(() => {});
        if (record.hasVideo && !thumbData && !(Array.isArray(record.media) && record.media.length)) {
          resolveVideoThumbnail(record.id).catch(() => {});
        }
        return;
      }

      if (msg.type === "DEDUP_BOOKMARKS") {
        const result = await withStorageLock(async () => {
          const st = await getStorage();
          const groups = XTBackfillUtils.findDuplicateBookmarks(st.bookmarks);
          const removeIds = new Set();
          for (const group of groups) group.slice(1).forEach((b) => removeIds.add(b.id));
          if (!removeIds.size) return { removed: 0 };
          const bookmarks = st.bookmarks.filter((b) => !removeIds.has(b.id));
          await chrome.storage.local.set({ bookmarks });
          for (const id of removeIds) await deleteThumbBlob(id);
          return { removed: removeIds.size };
        });
        await appendLog("INFO", "DEDUP", `Dedup complete: removed ${result.removed} duplicate bookmarks.`);
        sendResponse({ ok: true, ...result });
        return;
      }

      if (msg.type === "CLEAN_REPAIR_TEXT") {
        const bookmarks = await withStorageLock(async () => {
          const st = await getStorage();
          let changed = false;
          const next = st.bookmarks.map((bookmark) => {
            let cleaned = XTRepairUtils.cleanBookmarkEntities(bookmark);
            if (bookmark.id === msg.retryId && (cleaned.dead || cleaned.deadAt)) {
              const { dead, deadAt, ...rest } = cleaned;
              cleaned = rest;
            }
            if (cleaned !== bookmark) changed = true;
            return cleaned;
          });
          if (changed) await chrome.storage.local.set({ bookmarks: next });
          return next;
        });
        sendResponse({ ok: true, bookmarks });
        return;
      }

      if (msg.type === "REPAIR_ONE") {
        const item = (await getStorage()).bookmarks.find((b) => b.id === String(msg.id || ""));
        if (!item) { sendResponse({ ok: false, error: "not-found" }); return; }
        const out = await repairBookmarkItem(item, null);
        if (out.tabId !== null && out.tabId !== undefined) { try { await chrome.tabs.remove(out.tabId); } catch {} }
        const via = out.via === "tab" ? "background tab" : "fast path";
        await appendLog(out.status === "repaired" ? "INFO" : "WARN", "REPAIR",
          out.status === "repaired" ? `Single re-scrape done via ${via}.` :
            out.status === "gone" ? "Single re-scrape: post deleted or unavailable." :
              `Single re-scrape ended: ${out.status}.`);
        sendResponse({ ok: true, status: out.status, bookmark: out.bookmark || null });
        return;
      }

      if (msg.type === "REPAIR_BATCH_START") {
        if (repairState.running) { sendResponse({ ok: false, error: "already-running" }); return; }
        const mode = msg.mode === undefined ? "20" : String(msg.mode);
        if (!["20", "50", "all"].includes(mode) || (msg.ids !== undefined && !Array.isArray(msg.ids))) {
          sendResponse({ ok: false, error: "invalid-selection" }); return;
        }
        const st = await getStorage();
        if (repairState.running) { sendResponse({ ok: false, error: "already-running" }); return; }
        const failedImageIds = Array.isArray(msg.failedImageIds) ? msg.failedImageIds.map(String) : [];
        const batch = XTRepairUtils.selectRepairBatch(st.bookmarks, { failedImageIds, ids: msg.ids, mode });
        if (!batch.items.length) { sendResponse({ ok: true, total: 0, found: 0, capped: false }); return; }
        repairState = { running: true, cancelled: false, processed: 0, total: batch.items.length, repaired: 0, tabId: null, mode, phase: "running", cooldownRemaining: 0, cooldownUntil: 0 };
        await publishRepairStatus();
        await appendLog("INFO", "REPAIR", `Queue started: ${batch.items.length} of ${batch.total} abnormal bookmarks${batch.capped ? ` (capped at ${mode})` : ""}.`);
        sendResponse({ ok: true, total: batch.items.length, found: batch.total, capped: batch.capped });
        runRepairQueue(batch.items.map((b) => b.id)).catch(() => {});
        return;
      }

      if (msg.type === "REPAIR_BATCH_STOP") {
        if (repairState.running) {
          repairState.cancelled = true;
          if (cancelRepairWait) cancelRepairWait();
          await appendLog("WARN", "REPAIR", "Queue stop requested.");
        }
        sendResponse({ ok: true, running: repairState.running });
        return;
      }

      if (msg.type === "GET_REPAIR_STATUS") {
        const stored = await chrome.storage.local.get("repairStatus");
        sendResponse({ ok: true, status: repairState.running ? currentRepairStatus()
          : { ...(stored.repairStatus || {}), running: false } });
        return;
      }

      if (msg.type === "RESOLVE_VIDEO_THUMB") {
        const ok = await resolveVideoThumbnail(String(msg.id || ""));
        sendResponse({ ok: true, resolved: ok });
        return;
      }

      if (msg.type === "NATIVE_UNSAVE_LOCAL") {
        let senderPlatform = "";
        try {
          senderPlatform = XTBackfillUtils.platformForHost(new URL(sender.url).hostname);
        } catch {}
        if ((msg.platform !== "x" && msg.platform !== "threads") ||
            senderPlatform !== msg.platform) {
          sendResponse({ ok: false, error: "Unsupported native unsave source." });
          return;
        }
        const normalizedUrl = XTBackfillUtils.normalizeSocialPostUrl(msg.platform, msg.url);
        if (!normalizedUrl) {
          sendResponse({ ok: false, error: "Invalid native unsave post URL." });
          return;
        }
        const st = await getStorage();
        const removed = st.bookmarks.filter((bookmark) =>
          bookmark.platform === msg.platform &&
          XTBackfillUtils.normalizeSocialPostUrl(msg.platform, bookmark.url) === normalizedUrl);
        if (!removed.length) {
          sendResponse({ ok: true, removed: 0 });
          return;
        }
        const removedIds = new Set(removed.map((bookmark) => bookmark.id));
        const deletedKeys = new Set(st.deletedKeys);
        for (const bookmark of removed) {
          const key = bookmark.postId || bookmark.url;
          if (key) deletedKeys.add(key);
          deleteThumbBlob(bookmark.id);
        }
        const bookmarks = st.bookmarks.filter((bookmark) => !removedIds.has(bookmark.id));
        await chrome.storage.local.set({
          bookmarks,
          deletedKeys: [...deletedKeys].slice(-300)
        });
        const platformName = msg.platform === "x" ? "X" : "Threads";
        await appendLog("INFO", "UNSAVE",
          `Native unsave passed through and synced locally (${platformName})`);
        sendResponse({ ok: true, removed: removed.length });
        return;
      }

      if (msg.type === "BULK_MOVE_CATEGORY") {
        const ids = new Set(msg.ids || []);
        const target = (msg.category || "").trim();
        if (!ids.size || !target) throw new Error("缺少目標分類或選取項目");
        const st = await getStorage();
        if (!st.categories.includes(target)) st.categories.push(target);
        const nowIso = new Date().toISOString();
        let moved = 0;
        st.bookmarks = st.bookmarks.map((b) => (ids.has(b.id) ? (moved++, { ...b, category: target, updatedAt: nowIso }) : b));
        await chrome.storage.local.set({ bookmarks: st.bookmarks, categories: st.categories });
        await appendLog("INFO", "SYNC", `Moved ${moved} bookmarks.`);
        sendResponse({ ok: true, moved });
        return;
      }

      if (msg.type === "APPLY_RULES_TO_CATEGORY") {
        const st = await getStorage();
        const targetCat = msg.category || "all";
        const nowIso = new Date().toISOString();
        let moved = 0;
        const catSet = new Set(st.categories);
        st.bookmarks = st.bookmarks.map((b) => {
          if (targetCat !== "all" && b.category !== targetCat) return b;
          const hit = matchKeywordRule(b, st.settings.keywordRules);
          if (hit && hit !== b.category) {
            catSet.add(hit);
            moved++;
            return { ...b, category: hit, updatedAt: nowIso };
          }
          return b;
        });
        await chrome.storage.local.set({ bookmarks: st.bookmarks, categories: [...catSet] });
        await appendLog("INFO", "RULE", `Keyword rules applied: moved ${moved} bookmarks.`);
        sendResponse({ ok: true, moved });
        return;
      }

      if (msg.type === "BULK_DELETE") {
        const ids = new Set(msg.ids || []);
        const st = await getStorage();
        const removed = st.bookmarks.filter((b) => ids.has(b.id));
        const next = st.bookmarks.filter((b) => !ids.has(b.id));
        const delSet = new Set(st.deletedKeys);
        removed.forEach((b) => {
          const k = b.postId || b.url;
          if (k) delSet.add(k);
          deleteThumbBlob(b.id);
        });
        await chrome.storage.local.set({ bookmarks: next, deletedKeys: [...delSet].slice(-300) });
        await appendLog("INFO", "SYNC", `Deleted ${removed.length} bookmarks.`);
        sendResponse({ ok: true, removed });
        return;
      }

      if (msg.type === "RESTORE_BOOKMARKS") {
        const items = Array.isArray(msg.items) ? msg.items : [];
        const categories = Array.isArray(msg.categories)
          ? msg.categories.filter((category) => typeof category === "string" && category.trim())
          : [];
        if (!items.length && !categories.length) { sendResponse({ ok: true, restored: 0 }); return; }
        const st = await getStorage();
        const delSet = new Set(st.deletedKeys);
        const map = new Map();
        const categorySet = new Set(st.categories);
        categories.forEach((category) => categorySet.add(category));
        for (const b of st.bookmarks) map.set(b.postId || b.url, b);
        let restored = 0;
        for (const it of items) {
          const k = it.postId || it.url;
          if (k) delSet.delete(k);
          if (k && (!map.has(k) || msg.replaceExisting === true)) {
            map.set(k, { ...it, updatedAt: new Date().toISOString() });
            restored++;
            if (st.settings.cacheThumbnails && it.media?.[0]) cacheCompressedThumbnail(it.id, it.media[0]);
          }
        }
        await chrome.storage.local.set({
          categories: [...categorySet],
          bookmarks: [...map.values()],
          deletedKeys: [...delSet]
        });
        await appendLog("INFO", "SYNC", `Restored ${restored} bookmarks.`);
        sendResponse({ ok: true, restored });
        return;
      }

      if (msg.type === "IMPORT_BACKUP") {
        const data = msg.data || {};
        const st = await getStorage();
        const catSet = new Set([...st.categories, ...(Array.isArray(data.categories) ? data.categories : [])]);
        const map = new Map();
        for (const b of st.bookmarks) map.set(b.postId || b.url, b);
        let added = 0;
        for (const b of (Array.isArray(data.bookmarks) ? data.bookmarks : [])) {
          const key = b.postId || b.url;
          if (key && !map.has(key)) { map.set(key, b); added++; }
        }
        await chrome.storage.local.set({ categories: [...catSet], bookmarks: [...map.values()] });
        await appendLog("INFO", "SYNC", `Import complete: added ${added} bookmarks.`);
        sendResponse({ ok: true, added });
        return;
      }

      if (msg.type === "TEST_AI") {
        const st = await getStorage();
        const testCfg = { ...st.settings, ...(msg.settings || {}) };
        const result = await callAI(testCfg, "Respond with JSON.", 'Return {"status":"ok"}');
        await appendLog("INFO", "AI", `AI connection test succeeded (${testCfg.aiProvider}).`);
        sendResponse({ ok: true, result });
        return;
      }

      if (msg.type === "SELF_CHECK") {
        const st = await getStorage();
        let passCount = 0;
        let warnCount = 0;
        let failCount = 0;
        const diag = async (level, scopeText, message) => {
          if (level === "PASS") passCount++;
          else if (level === "WARN") warnCount++;
          else failCount++;
          await appendLog(level === "PASS" ? "INFO" : level, "DIAG", `[${scopeText}] ${level} ${message}`);
        };

        const manifest = chrome.runtime.getManifest();
        const hostPermissions = manifest.host_permissions || [];
        const hostOk = ["x.com", "threads.net", "threads.com", "instagram.com"].every((host) =>
          hostPermissions.some((permission) => permission.includes(host)));
        const scripts = manifest.content_scripts || [];
        const platformMatches = [
          "https://x.com/*", "https://www.threads.com/*", "https://www.threads.net/*",
          "https://www.instagram.com/*"
        ].every((match) => scripts.some((script) => (script.matches || []).includes(match)));
        const igMainRegistered = scripts.some((script) =>
          script.world === "MAIN" && (script.js || []).includes("instagram_main.js") &&
          (script.matches || []).includes("https://www.instagram.com/*"));
        const igContentRegistered = scripts.some((script) =>
          (script.js || []).includes("content.js") &&
          (script.matches || []).includes("https://www.instagram.com/*"));
        if (hostOk && platformMatches && igMainRegistered && igContentRegistered && manifest.version) {
          await diag("PASS", "MANIFEST", `Hosts and X/Threads/IG content scripts registered; version=${manifest.version}.`);
        } else {
          await diag("FAIL", "MANIFEST", "Host permissions or IG content script registration is incomplete.");
        }

        const igUsername = st.igUsername || st.settings.igUsername || "";
        const validIgUsername = XTBackfillUtils.isInstagramUsername(igUsername);
        const savedUrl = validIgUsername
          ? XTBackfillUtils.canonicalSavedUrl("instagram", igUsername)
          : "";
        const normalizedTest = (() => {
          const normalized = XTInstagramNormalizer.normalizeSavedPayload({
            items: [{
              code: "DIAG123",
              owner: { username: "diag_user" },
              caption: { text: "diagnostic" },
              like_count: 6817,
              taken_at: 1730000000,
              display_url: "https://scontent.cdninstagram.com/diag.webp"
            }]
          });
          const item = normalized[0];
          return normalized.length === 1 && item.platform === "instagram" &&
            item.url === "https://www.instagram.com/p/DIAG123/" &&
            item.author === "@diag_user" && item.engagement === 6817 &&
            Number.isFinite(Date.parse(item.postDate)) && item.media.length === 1;
        })();
        if (validIgUsername && /^\/[^/]+\/saved\/all-posts\/$/.test(new URL(savedUrl).pathname) &&
            normalizedTest) {
          await diag("PASS", "IG", "Username configured; saved route format and payload normalizer test passed.");
        } else if (normalizedTest) {
          await diag("WARN", "IG", "IG normalizer passed, but igUsername is not configured/detected.");
        } else {
          await diag("FAIL", "IG", "IG saved URL format or payload normalizer self-test failed.");
        }

        const pathCheck = XTBackfillUtils.checkCanonicalSavedRoutes(igUsername);
        const reelsPostUrl = XTInstagramNormalizer.normalizePostUrl(
          "https://www.instagram.com/reels/Df1zxxFtSfU/"
        );
        const pathFailures = [
          ...pathCheck.failed,
          ...(reelsPostUrl === "https://www.instagram.com/reels/Df1zxxFtSfU/"
            ? [] : ["Instagram /reels/ post URL normalization"])
        ];
        if (!pathFailures.length) {
          await diag("PASS", "PATH", "Canonical saved URLs, strict path gate, and /reels/ permalink normalization passed.");
        } else {
          await diag("FAIL", "PATH", `Saved-route checks failed: ${pathFailures.join(", ")}.`);
        }

        if (XTBackfillUtils.checkNativeUnsaveMatchers()) {
          await diag("PASS", "UNSAVE", "X EN/zh-TW save and unsave controls and Threads matchers passed.");
        } else {
          await diag("FAIL", "UNSAVE", "X or Threads native unsave/save button matcher failed.");
        }
        if (XTBackfillUtils.checkXExtractionAndBrake()) {
          await diag("PASS", "SCAN", "X permalink extraction and three-scroll empty scan safety brake passed.");
        } else {
          await diag("FAIL", "SCAN", "X permalink extraction or empty scan safety brake failed.");
        }

        const fixedNow = Date.UTC(2025, 0, 1);
        const dateTests = XTBookmarkCleanupUtils.getBookmarkDate({
          postDate: "2020-02-03", text: "2023年11月2日", savedAt: "2024-01-01"
        })?.toISOString() === "2020-02-03T00:00:00.000Z" &&
          XTBookmarkCleanupUtils.getBookmarkDate({ text: "Post from 2023年11月2日" })?.toISOString() === "2023-11-02T00:00:00.000Z" &&
          XTBookmarkCleanupUtils.getBookmarkDate({ text: "Posted Nov 2, 2023" })?.toISOString() === "2023-11-02T00:00:00.000Z" &&
          XTBookmarkCleanupUtils.getBookmarkDate({ savedAt: "2022-01-01" })?.toISOString() === "2022-01-01T00:00:00.000Z" &&
          XTBookmarkCleanupUtils.getBookmarkDate({ createdAt: "2021-01-01" })?.toISOString() === "2021-01-01T00:00:00.000Z";
        const thresholdTests = [180, 365, 730].every((days) =>
          XTBookmarkCleanupUtils.staleBookmarks([
            { postDate: new Date(fixedNow - (days + 1) * XTBookmarkCleanupUtils.DAY_MS).toISOString() },
            { postDate: new Date(fixedNow - (days - 1) * XTBookmarkCleanupUtils.DAY_MS).toISOString() }
          ], days, fixedNow).length === 1);
        const testBuffer = XTBookmarkCleanupUtils.createInstagramSavedBuffer(100);
        const outsideGateRejected = !testBuffer.add({ id: "outside" }, false) && testBuffer.size === 0;
        for (let index = 0; index < 101; index++) testBuffer.add({ id: `ig-${index}` }, true);
        const bufferedItems = testBuffer.flush(true);
        testBuffer.add({ id: "clear-on-leave" }, true);
        testBuffer.updateRoute(false);
        const bufferTests = outsideGateRejected && bufferedItems.length === 100 &&
          testBuffer.size === 0 && testBuffer.flush(false).length === 0;
        const queueCapTest = XTBookmarkCleanupUtils.capUnsaveQueue(Array.from({ length: 25 }, (_, index) => index));
        const cleanupUtilitiesOk = dateTests && thresholdTests && bufferTests &&
          queueCapTest.items.length === 20 && queueCapTest.capped;
        try {
          const htmlText = await fetch(chrome.runtime.getURL("dashboard.html")).then((response) => response.text());
          const cleanupUiOk = ["cleanup-bar", "cleanup-threshold", "cleanup-sync-unsave",
            "btn-cleanup-delete", "btn-stop-unsave-queue"].every((id) => htmlText.includes(`id="${id}"`)) &&
            ["180", "365", "730"].every((days) => htmlText.includes(`value="${days}"`));
          if (cleanupUtilitiesOk && cleanupUiOk) {
            await diag("PASS", "CLEANUP", "Date parsing, stale thresholds, IG buffer gate/flush/clear, and 20-URL queue cap passed.");
          } else {
            await diag("FAIL", "CLEANUP", "A stale cleanup, IG buffer, queue cap, or cleanup control check failed.");
          }
        } catch {
          await diag("FAIL", "CLEANUP", "Cleanup UI resources could not be verified.");
        }

        try {
          const [htmlText, jsText] = await Promise.all([
            fetch(chrome.runtime.getURL("dashboard.html")).then((response) => response.text()),
            fetch(chrome.runtime.getURL("dashboard.js")).then((response) => response.text())
          ]);
          const filters = ["全部", "X", "Threads", "IG"].every((label) => htmlText.includes(`>${label}</button>`));
          const modes = ["newest", "oldest", "engagement_desc", "author", "random"].every((mode) =>
            jsText.includes(`"${mode}"`) || jsText.includes(`'${mode}'`) || jsText.includes(`value="${mode}"`));
          const parse25 = parseMetricValue("25萬");
          const parse6817 = parseMetricValue("6,817");
          const parse12 = parseMetricValue("1.2K");
          const parserOk = parse25 === 250000 && parse6817 === 6817 && parse12 === 1200 &&
            parseMetricValue("null") === null;
          const popoutOk = htmlText.includes('id="btn-open-window"') &&
            jsText.includes('getElementById("btn-open-window")') &&
            jsText.includes('chrome.runtime.getURL("dashboard.html")') &&
            jsText.includes('type: "popup"') &&
            jsText.includes("width: 1280") && jsText.includes("height: 860");
          const driveAdvanced = htmlText.match(/<details\b([^>]*)\bid="drive-advanced"([^>]*)>([\s\S]*?)<\/details>/);
          const driveUiOk = driveAdvanced && !/\bopen(?:\s|=|$)/i.test(`${driveAdvanced[1]} ${driveAdvanced[2]}`) &&
            ["cfg-gdrive-client-id", "cfg-redirect-uri", "btn-copy-redirect", "btn-reset-drive-client"]
              .every((id) => driveAdvanced[3].includes(`id="${id}"`)) &&
            htmlText.includes('id="btn-connect-drive"') &&
            jsText.includes('getElementById("btn-connect-drive").onclick = triggerDriveSync') &&
            jsText.includes('getElementById("btn-reset-drive-client").onclick') &&
            jsText.includes("saveDriveClientId(DEFAULT_GDRIVE_CLIENT_ID)") &&
            jsText.includes("return value?.trim() || DEFAULT_GDRIVE_CLIENT_ID") &&
            jsText.includes(`const DEFAULT_GDRIVE_CLIENT_ID = "${DEFAULT_GDRIVE_CLIENT_ID}"`);
          await diag(driveUiOk ? "PASS" : "FAIL", "DRIVE",
            driveUiOk ? "Default OAuth fallback/reset, collapsed advanced settings, and sync wiring verified."
              : "Drive OAuth fallback/reset or settings UI verification failed.");
          if (filters && modes && parserOk && popoutOk) {
            await diag("PASS", "UI", "Four platform pills, five sort modes, engagement parser, and pop-out wiring passed.");
          } else {
            await diag("FAIL", "UI", "A platform pill, sort mode, engagement parser, or pop-out wiring test failed.");
          }
        } catch {
          await diag("WARN", "FILTER/SORT", "Dashboard resources unavailable for static filter/sort verification.");
        }

        let bytes = -1;
        let storageOk = false;
        try {
          bytes = await chrome.storage.local.getBytesInUse(null);
          storageOk = true;
        } catch {}
        let thumbCount = -1;
        try { thumbCount = await countThumbBlobs(); } catch {}
        const platformCounts = ["x", "threads", "instagram"].reduce((counts, platform) => {
          counts[platform] = st.bookmarks.filter((bookmark) => bookmark.platform === platform).length;
          return counts;
        }, {});
        const allowlistOk =
          st.settings.igUsername === igUsername &&
          ["id", "postId", "platform", "engagement", "postDate", "media", "url", "igUsername"].every((key) =>
            DRIVE_SYNC_ALLOWLIST.has(key));
        if (storageOk && thumbCount >= 0 && allowlistOk) {
          await diag("PASS", "STORAGE", `Readability OK; X=${platformCounts.x}, Threads=${platformCounts.threads}, IG=${platformCounts.instagram}; IndexedDB entries=${thumbCount}; storage=${bytes} bytes; Drive allowlist OK.`);
        } else {
          await diag("WARN", "STORAGE", `Storage/IndexedDB/allowlist partial check: storage=${storageOk ? "OK" : "FAIL"}, IndexedDB entries=${thumbCount}, allowlist=${allowlistOk ? "OK" : "FAIL"}.`);
        }

        let tabs;
        try { tabs = await chrome.tabs.query({}); } catch { tabs = []; }
        const relevantTabs = tabs.filter((tab) => {
          try {
            const hostname = new URL(tab.url).hostname;
            return ["x.com", "twitter.com", "threads.net", "threads.com", "www.threads.net", "www.threads.com", "www.instagram.com"].includes(hostname);
          } catch { return false; }
        });
        if (!relevantTabs.length) {
          await diag("WARN", "TAB", "No open X/Threads/IG tab available for content-script ping.");
        }
        const platformKey = (host) => host.replace(/^www\./, "").replace("twitter.com", "x.com").replace("threads.net", "threads.com");
        const groups = new Map();
        for (const tab of relevantTabs) {
          const key = platformKey(new URL(tab.url).hostname);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(tab);
        }
        let healTabId = null;
        for (const [groupKey, groupTabs] of groups) {
          let groupPassed = false;
          let lastWarn = "";
          groupTabs.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || (a.discarded ? 1 : 0) - (b.discarded ? 1 : 0));
          for (const tab of groupTabs) {
            if (tab.discarded) { lastWarn = `${groupKey} tab is discarded/sleeping.`; continue; }
            const hostname = new URL(tab.url).hostname;
            const action = "xt_ping";
            try {
            const response = await new Promise((resolve) => {
              let settled = false;
              const timer = setTimeout(() => { if (!settled) resolve(null); }, 1200);
              chrome.tabs.sendMessage(tab.id, { action }, (value) => {
                settled = true;
                clearTimeout(timer);
                resolve(chrome.runtime.lastError ? null : value);
              });
            });
            if (response?.ok) {
              if (response.bubbleMounted) {
                await diag("PASS", "TAB", `${response.platform || hostname} ping OK; ⚡ bubble mounted.`);
                groupPassed = true;
                if (healTabId === null) healTabId = tab.id;
                break;
              }
              lastWarn = `${response.platform || hostname} ping OK; ⚡ bubble not mounted.`;
            } else {
              lastWarn = `${hostname} ping did not receive a content-script response.`;
            }
          } catch {
            lastWarn = `${hostname} content-script ping failed.`;
          }
          }
          if (!groupPassed) await diag("WARN", "TAB", lastWarn || `${groupKey} no responsive tab.`);
        }

        if (healTabId !== null) {
          try {
            const result = await chrome.tabs.sendMessage(healTabId, { action: "xt_heal_self_check" });
            await diag(result?.ok ? "PASS" : "FAIL", "HEAL",
              result?.ok ? "Privacy scrub, allowlist, CSS/regex validation, merge and reset passed."
                : "Selector healer self-check failed.");
          } catch {
            await diag("WARN", "HEAL", "Selector healer self-check needs a responsive platform tab.");
          }
        } else {
          await diag("WARN", "HEAL", "Selector healer self-check needs an open platform tab.");
        }

        {
          const U = XTRepairUtils;
          const broken = { id: "d1", platform: "instagram", author: "@x", text: "ok", media: [] };
          const sameAsAuthor = { id: "d2", platform: "threads", author: "@aiposthub", text: "aiposthub", media: ["https://e/x.jpg"] };
          const healthy = { id: "d3", platform: "threads", author: "@a", text: "hello", media: [] };
          const detectorOk = U.detectAbnormal(broken).includes("missing-thumbnail") &&
            U.detectAbnormal(healthy).length === 0 && U.detectAbnormal(sameAsAuthor).includes("bad-body") &&
            U.detectAbnormal({ ...healthy, media: ["https://e/y.jpg"] }, { imageFailed: true }).includes("broken-image") &&
            U.detectAbnormal({ ...healthy, text: "&#123;" }).includes("bad-entities") &&
            !U.isAbnormalBookmark({ ...healthy, text: "hello..." }) &&
            U.detectAbnormal({ ...healthy, repairTextTruncated: true }).includes("truncated-text") &&
            U.detectAbnormal({ ...healthy, media: ["https://e/profile_images/a.jpg"] }).includes("avatar-thumbnail");
          await diag(detectorOk ? "PASS" : "FAIL", "REPAIR", detectorOk
            ? "Abnormal reason detection passed."
            : "Abnormal detector failed.");
          const many = Array.from({ length: 55 }, (_, i) => ({ ...sameAsAuthor, id: `d${i}` }));
          const capped = U.selectRepairBatch(many);
          const delays = Array.from({ length: 20 }, () => U.repairDelayMs());
          const queueOk = capped.items.length === 20 && capped.capped &&
            U.selectRepairBatch(many, { mode: "50" }).items.length === 50 &&
            U.selectRepairBatch(many, { mode: "all" }).items.length === 55 &&
            U.selectRepairBatch(many, { mode: "all", ids: ["d1"] }).items.length === 1 &&
            U.shouldRepairCooldown(20, 21) && !U.shouldRepairCooldown(20, 20) &&
            U.repairCooldownRemaining(45000, 0) === 45 && U.repairCooldownRemaining(45000, 45000) === 0 &&
            delays.every((d) => d >= 4000 && d <= 6000);
          await diag(queueOk ? "PASS" : "FAIL", "REPAIR", queueOk
            ? "Batch selection, cooldown and 4-6s delay passed." : "Batch selection/cooldown check failed.");
          let checkTime = 0;
          const unavailable = await U.pollRepairPage(() => ({ pageText: "Sorry, this page isn't available" }), {
            now: () => checkTime, sleep: async (ms) => { checkTime += ms; }
          });
          const stopOk = U.classifyPage({ pathname: "/login" }) === "login" &&
            U.classifyPage({ text: "Too many requests, try again later" }) === "ratelimit" &&
            [404, 429, 500].every((status) => U.classifyHttpStatus(status) === "incomplete") &&
            unavailable.status === "gone";
          await diag(stopOk ? "PASS" : "FAIL", "REPAIR", stopOk
            ? "Safe-stop (Stage 1 escalation / login wall / rate limit / confirmed unavailable) classification passed."
            : "Safe-stop classification failed.");
        }

        await appendLog("INFO", "DIAG", `Self-check complete: ${passCount} PASS, ${warnCount} WARN, ${failCount} FAIL.`);
        sendResponse({
          ok: true,
          summary: `Self-check v2.8.26 | Bookmarks:${st.bookmarks.length} | IG:${igUsername || "not configured"} | Storage:${storageOk ? "OK" : "ERR"} | IndexedDB:${thumbCount >= 0 ? thumbCount : "ERR"} | X:${platformCounts.x} Threads:${platformCounts.threads} IG:${platformCounts.instagram} | Result:${passCount} PASS / ${warnCount} WARN / ${failCount} FAIL`
        });
        return;
      }

      if (msg.type === "SYNC_DRIVE") {
        const res = await syncWithGoogleDrive(!!msg.interactive);
        sendResponse({ ok: true, ...res });
        return;
      }

      if (msg.type === "AI_CLASSIFY_BATCH") {
        const st = await getStorage();
        const items = Array.isArray(msg.items) ? msg.items : [];
        if (!items.length) { sendResponse({ ok: true, savedCount: 0 }); return; }

        const assignments = {};
        const needAI = [];
        let inheritedCount = 0;
        for (const it of items) {
          if (it.platform === "threads") {
            const inherited = String(it.inheritedCategory || "").replace(/\s+/g, " ").trim().slice(0, 80);
            if (inherited) {
              assignments[it.id] = inherited;
              inheritedCount++;
              continue;
            }
          }
          const hit = matchKeywordRule(it, st.settings.keywordRules);
          if (hit) assignments[it.id] = hit;
          else needAI.push(it);
        }

        if (needAI.length) {
          const sysPrompt = "你是社群書籤分類專家，請根據貼文作者與內文，為每則貼文選擇最適合的分類。優先使用既有分類清單；若都不適合才建立簡短繁體中文新分類。";
          const compact = needAI.map((it) => ({ id: it.id, author: it.author || "", text: (it.text || "").slice(0, 260) }));
          const usrPrompt = `既有分類：${JSON.stringify(st.categories)}\n貼文：${JSON.stringify(compact)}\n請回傳 JSON：{"assignments":{"貼文id":"分類名稱"}}`;
          const out = await callAI(st.settings, sysPrompt, usrPrompt);
          Object.assign(assignments, out.assignments || {});
        }

        const nextCategories = [...st.categories];
        const map = new Map();
        for (const b of st.bookmarks) map.set(b.postId || b.url, b);
        const nowIso = new Date().toISOString();

        let savedCount = 0;
        for (const it of items) {
          const chosenCat = (assignments[it.id] || "待讀清單").trim();
          if (chosenCat && !nextCategories.includes(chosenCat)) nextCategories.push(chosenCat);
          const key = it.postId || it.url;
          const existing = map.get(key);
          if (existing && msg.overwriteExisting) {
            map.set(key, { ...existing, category: chosenCat, updatedAt: nowIso });
            savedCount++;
          } else if (!existing) {
            const { inheritedCategory, ...itemRest } = it;
            const rec = { ...itemRest, category: chosenCat, savedAt: nowIso, updatedAt: nowIso };
            map.set(key, rec);
            savedCount++;
            if (st.settings.cacheThumbnails && Array.isArray(rec.media) && rec.media[0]) {
              cacheCompressedThumbnail(rec.id, rec.media[0]);
            }
          }
        }
        await chrome.storage.local.set({ categories: nextCategories, bookmarks: [...map.values()] });
        await appendLog("INFO", "AI",
          `[THREADS] ${inheritedCount} inherited; [AI] ${needAI.length} classified, ${items.length - needAI.length - inheritedCount} rule matches; [SYNC] ${savedCount} saved.`);
        sendResponse({
          ok: true,
          savedCount,
          inheritedCount,
          ruleCount: items.length - needAI.length - inheritedCount,
          aiCount: needAI.length
        });
        return;
      }

      if (msg.type === "DOWNLOAD_MEDIA") {
        if (!msg.url) throw new Error("缺少媒體網址");
        await chrome.downloads.download({ url: msg.url, saveAs: false });
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "OPEN_BACKFILL_TAB" || msg.type === "OPEN_IG_SAVED_TAB") {
        const platform = msg.type === "OPEN_IG_SAVED_TAB" ? "instagram" : msg.platform;
        if (!["x", "threads", "instagram"].includes(platform)) throw new Error("Invalid backfill platform");
        const st = await getStorage();
        const tabs = await chrome.tabs.query({});
        const savedTab = tabs.find((tab) => {
          try {
            const url = new URL(tab.url);
            return XTBackfillUtils.platformForHost(url.hostname) === platform &&
              XTBackfillUtils.isSavedPath(platform, url.href);
          } catch { return false; }
        });
        if (savedTab?.id) {
          await chrome.tabs.update(savedTab.id, { active: true });
          try {
            await chrome.tabs.sendMessage(savedTab.id, { action: "xt_open_backfill_modal" });
            sendResponse({ ok: true, reused: true });
            return;
          } catch {}
        }
        let targetUrl = platform === "instagram"
          ? XTBackfillUtils.canonicalSavedUrl("instagram", st.igUsername)
          : XTBackfillUtils.canonicalSavedUrl(platform);
        if (!targetUrl) targetUrl = "https://www.instagram.com/";
        const target = new URL(targetUrl);
        target.searchParams.set("xt_bm_backfill_until", String(Date.now() + 30000));
        await chrome.tabs.create({ url: target.href, active: true });
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === "OPEN_SAVED_TAB") { await chrome.tabs.create({ url: "https://www.threads.com/saved", active: true }); sendResponse({ ok: true }); return; }
      if (msg.type === "OPEN_X_BOOKMARKS_TAB") { await chrome.tabs.create({ url: "https://x.com/i/history", active: true }); sendResponse({ ok: true }); return; }
      sendResponse({ ok: false, error: "未知指令" });
    } catch (err) {
      await appendLog("ERROR", "ERR", "Operation failed. Check the related panel for details.");
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();
  return true;
});
