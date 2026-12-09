const DB_NAME = "xt_bm_cache_v25";
const STORE_THUMBS = "thumbs";
const SORT_STORAGE_KEY = "bookmarkSortMode";
const SORT_MODES = new Set(["newest", "oldest", "engagement_desc", "author", "random"]);
const CLEANUP_THRESHOLDS = new Set([180, 365, 730]);
const DEFAULT_GDRIVE_CLIENT_ID = "98849779593-27ni7f4glvno2e6gs0orb5448kbi5aql.apps.googleusercontent.com";
const MODEL_OPTIONS = {
  deepseek: ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat"],
  gemini: ["gemini-3.5-flash-lite", "gemini-3.8-flash"]
};
let modelDrafts = {};
let modelProvider = "gemini";
let state = { categories: [], bookmarks: [], settings: {}, logs: [], redirectUri: "" };
let activeCat = "all";
let activePlatform = "all";
let cleanupMode = false;
let repairMode = false;
let repairReason = "all";
let cleanupThresholdDays = 365;
let unsaveQueueStatus = { running: false, processed: 0, total: 0 };
let sortMode = "newest";
let currentFiltered = [];
let renderedCount = 0;
let isAppending = false;
let appendPromise = null;
let renderGeneration = 0;
let selectedIds = new Set();
let lastClickedIndex = -1;
let activeObjectUrls = [];
let lastDeletedItems = [];
let lastDeletedCategory = null;
let lastDeletedCategoryMode = null;
let randomOrderIds = [];

function driveClientId(value) {
  return value?.trim() || DEFAULT_GDRIVE_CLIENT_ID;
}

async function setupScrollDismissSettings() {
  const select = document.getElementById("cfg-scroll-dismiss-mode");
  const stored = await chrome.storage.local.get("scrollDismissMode");
  let savedMode = stored.scrollDismissMode === "on_scroll" ? "on_scroll" : "follow_post";
  select.value = savedMode;
  select.addEventListener("change", async () => {
    const mode = select.value;
    select.disabled = true;
    try {
      await chrome.storage.local.set({ scrollDismissMode: mode });
      savedMode = mode;
    } catch (error) {
      alert("捲動收合方式儲存失敗，請重新選擇。");
      select.value = savedMode;
    } finally {
      select.disabled = false;
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.scrollDismissMode) {
      savedMode = changes.scrollDismissMode.newValue === "on_scroll" ? "on_scroll" : "follow_post";
      select.value = savedMode;
    }
  });
}

function setupDriveSettings() {
  const clientInput = document.getElementById("cfg-gdrive-client-id");
  const saveDriveClientId = async (value) => {
    const clientId = driveClientId(value);
    const result = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { gdriveClientId: clientId } });
    if (!result?.ok) {
      alert(`設定儲存失敗：${result?.error || "未知錯誤"}`);
      return false;
    }
    clientInput.value = clientId;
    state.settings.gdriveClientId = clientId;
    return true;
  };
  document.getElementById("btn-reset-drive-client").onclick = async () => {
    if (!await saveDriveClientId(DEFAULT_GDRIVE_CLIENT_ID)) return;
    const result = await chrome.runtime.sendMessage({
      type: "LOG_EVENT", scope: "DRV", level: "INFO", message: "Default OAuth client restored."
    });
    if (!result?.ok) alert("已還原預設設定，但無法寫入日誌。");
  };
  document.getElementById("btn-copy-redirect").onclick = async () => {
    await navigator.clipboard.writeText(document.getElementById("cfg-redirect-uri").value);
  };
  const triggerDriveSync = async () => {
    if (!await saveDriveClientId(clientInput.value)) return;
    document.getElementById("btn-sync-drive").textContent = "🔄 Drive 同步中...";
    const result = await chrome.runtime.sendMessage({ type: "SYNC_DRIVE", interactive: true });
    if (!result?.ok) alert(`Google Drive 同步失敗：${result?.error || "未知錯誤"}`);
    await loadState();
  };
  document.getElementById("btn-sync-drive").onclick = triggerDriveSync;
  document.getElementById("btn-connect-drive").onclick = triggerDriveSync;
}

function initializeModelDrafts(settings) {
  for (const provider of Object.keys(MODEL_OPTIONS)) {
    const model = settings[`${provider}Model`] || MODEL_OPTIONS[provider][0];
    modelDrafts[provider] = {
      selection: MODEL_OPTIONS[provider].includes(model) ? model : "custom",
      custom: MODEL_OPTIONS[provider].includes(model) ? "" : model
    };
  }
  modelProvider = settings.aiProvider === "deepseek" ? "deepseek" : "gemini";
  document.getElementById("cfg-provider").value = modelProvider;
  renderModelOptions();
}

function renderModelOptions() {
  const select = document.getElementById("cfg-model");
  select.replaceChildren();
  for (const model of MODEL_OPTIONS[modelProvider]) {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = model;
    select.appendChild(option);
  }
  const customOption = document.createElement("option");
  customOption.value = "custom";
  customOption.textContent = "自訂模型...";
  select.appendChild(customOption);
  select.value = modelDrafts[modelProvider].selection;
  const customInput = document.getElementById("cfg-custom-model");
  customInput.value = modelDrafts[modelProvider].custom;
  customInput.hidden = select.value !== "custom";
}

function captureModelDraft() {
  const draft = modelDrafts[modelProvider];
  draft.selection = document.getElementById("cfg-model").value;
  draft.custom = document.getElementById("cfg-custom-model").value;
}

function selectedModel(provider) {
  const draft = modelDrafts[provider];
  return draft.selection === "custom" ? draft.custom.trim() : draft.selection;
}

function changeModelProvider(event) {
  captureModelDraft();
  modelProvider = event.target.value;
  renderModelOptions();
}

function changeModel() {
  captureModelDraft();
  renderModelOptions();
}

function revokeAllObjectUrls() {
  for (const u of activeObjectUrls) URL.revokeObjectURL(u);
  activeObjectUrls = [];
}

function getThumbBlob(id) {
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_THUMBS)) req.result.createObjectStore(STORE_THUMBS);
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(STORE_THUMBS, "readonly");
      const getReq = tx.objectStore(STORE_THUMBS).get(id);
      getReq.onsuccess = () => { db.close(); resolve(getReq.result || null); };
      getReq.onerror = () => { db.close(); resolve(null); };
    };
    req.onerror = () => resolve(null);
  });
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

function getEngagementScore(item) {
  const storedEngagement = item?.engagement;
  if ((typeof storedEngagement === "number" || typeof storedEngagement === "string") &&
      String(storedEngagement).trim() !== "") {
    const storedScore = Number(storedEngagement);
    if (Number.isFinite(storedScore)) return storedScore;
  }
  const metricLine = /^\s*(?:🔥\s*)?([\d,]+(?:\.\d+)?)\s*(萬|万|[kKmM])?\s*(?:(?:個|次)?(?:likes?|views?|reposts?|replies|comments?|shares?|bookmarks?|讚數?|喜歡|觀看數?|瀏覽數?|轉發|回覆|留言|分享|收藏))?\s*$/i;
  const scores = [];
  for (const line of String(item?.text || "").split(/\r?\n/)) {
    const match = line.match(metricLine);
    if (!match) continue;
    const hasSuffixOrLabel = Boolean(match[2] || /[A-Za-z\u3400-\u9fff]/.test(line));
    if (!hasSuffixOrLabel && !/^\s*\d{1,3}(?:,\d{3})+\s*$/.test(line)) continue;
    const score = parseMetricValue(`${match[1]}${match[2] || ""}`);
    if (score !== null) scores.push(score);
  }
  return scores.length ? Math.max(...scores) : null;
}

function savedTimestamp(item) {
  const timestamp = Date.parse(item?.savedAt || "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function getBookmarkDate(item) {
  return XTBookmarkCleanupUtils.getBookmarkDate(item);
}

function authorKey(item) {
  return String(item?.author || "").trim().toLowerCase();
}

function shuffle(items) {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function reconcileRandomOrder(bookmarks, reshuffle = false) {
  const ids = bookmarks.map((b) => b.id);
  if (reshuffle || !randomOrderIds.length) {
    randomOrderIds = shuffle(ids);
    return;
  }
  const available = new Set(ids);
  randomOrderIds = randomOrderIds.filter((id) => available.has(id));
  const known = new Set(randomOrderIds);
  randomOrderIds.push(...shuffle(ids.filter((id) => !known.has(id))));
}

function sortBookmarks(items, mode, allBookmarks = items, randomIds = []) {
  const sorted = [...items];
  const newestFirst = (a, b) => savedTimestamp(b) - savedTimestamp(a);
  if (mode === "oldest") return sorted.sort((a, b) => savedTimestamp(a) - savedTimestamp(b));
  if (mode === "engagement_desc") {
    return sorted.sort((a, b) => {
      const scoreA = getEngagementScore(a);
      const scoreB = getEngagementScore(b);
      if (scoreA === null && scoreB !== null) return 1;
      if (scoreA !== null && scoreB === null) return -1;
      if (scoreA !== null && scoreB !== null && scoreA !== scoreB) return scoreB - scoreA;
      return newestFirst(a, b);
    });
  }
  if (mode === "author") {
    const counts = new Map();
    allBookmarks.forEach((b) => {
      const key = authorKey(b);
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return sorted.sort((a, b) => {
      const keyA = authorKey(a);
      const keyB = authorKey(b);
      const countDifference = (counts.get(keyB) || 0) - (counts.get(keyA) || 0);
      if (countDifference) return countDifference;
      if (keyA !== keyB) return keyA.localeCompare(keyB);
      return newestFirst(a, b);
    });
  }
  if (mode === "random") {
    const order = new Map(randomIds.map((id, index) => [id, index]));
    return sorted.sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }
  return sorted.sort(newestFirst);
}

function formatEngagementScore(score) {
  if (score >= 10000) return `${Number((score / 10000).toFixed(1))}萬`;
  if (score >= 1000) return `${Number((score / 1000).toFixed(1))}K`;
  return Math.round(score).toLocaleString("en-US");
}

function getFilteredBookmarks() {
  const q = document.getElementById("filter-search").value.trim().toLowerCase();
  const filtered = state.bookmarks.filter((b) => {
    if (activeCat !== "all" && b.category !== activeCat) return false;
    if (activePlatform !== "all" && b.platform !== activePlatform) return false;
    if (cleanupMode && !XTBookmarkCleanupUtils.isStaleBookmark(b, cleanupThresholdDays)) return false;
    if (repairMode && (!isRepairCandidate(b) ||
        (repairReason !== "all" && !bookmarkRepairReasons(b).includes(repairReason)))) return false;
    if (q) {
      const hay = `${b.author || ""} ${b.text || ""} ${b.category || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return sortBookmarks(filtered, sortMode, state.bookmarks, randomOrderIds);
}

function logLevelClass(level) {
  const value = String(level || "INFO").toUpperCase();
  if (value === "WARN") return "lv-warn";
  if (value === "FAIL" || value === "ERROR") return "lv-fail";
  return "lv-ok";
}

function describeLog(log) {
  const diagLevel = /^\[[^\]]*\]\s+(PASS|WARN|FAIL)\b/.exec(String(log.message || ""));
  const level = diagLevel ? diagLevel[1] : String(log.level || "INFO").toUpperCase();
  return { level, text: `[${log.ts}] [${level}] [${log.scope}] ${log.message}` };
}

function renderLogs() {
  const el = document.getElementById("dash-log");
  el.className = "log-text";
  if (state.logs.length) {
    const { level, text } = describeLog(state.logs[0]);
    el.textContent = text;
    el.classList.add(logLevelClass(level));
  } else {
    el.textContent = "(尚無日誌)";
  }
  const list = document.getElementById("log-drawer-list");
  if (list) {
    list.innerHTML = "";
    state.logs.slice(0, 12).forEach((log) => {
      const { level, text } = describeLog(log);
      const row = document.createElement("div");
      row.className = `log-row ${logLevelClass(level)}`;
      row.textContent = text;
      list.appendChild(row);
    });
  }
  document.getElementById("btn-undo-del").style.display =
    lastDeletedItems.length || lastDeletedCategory ? "inline-block" : "none";
}

let toastTimer = null;
function showToast(message) {
  let toast = document.getElementById("xt-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "xt-toast";
    toast.className = "xt-toast";
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function syncStickyOffsets() {
  const head = document.getElementById("sticky-head");
  if (head) document.documentElement.style.setProperty("--head-h", `${head.offsetHeight}px`);
}

function updateCleanupControls() {
  const staleCount = XTBookmarkCleanupUtils.staleBookmarks(state.bookmarks, cleanupThresholdDays).length;
  const cleanupSelectedCount = currentFiltered.filter((item) => selectedIds.has(item.id)).length;
  document.getElementById("btn-cleanup-toggle").textContent = `🧹 過期清理 (${staleCount})`;
  document.getElementById("btn-cleanup-toggle").setAttribute("aria-expanded", String(cleanupMode));
  document.getElementById("cleanup-bar").hidden = !cleanupMode;
  document.getElementById("btn-cleanup-delete").textContent = `🗑️ 清理所選 (${cleanupSelectedCount})`;
  document.getElementById("btn-stop-unsave-queue").hidden = !unsaveQueueStatus.running;
}

const REPAIR_REASON_LABELS = {
  "missing-thumbnail": "缺縮圖",
  "bad-body": "異常內文",
  "avatar-thumbnail": "誤抓頭貼",
  "broken-image": "破圖"
};

function bookmarkRepairReasons(bookmark) {
  const reasons = XTRepairUtils.detectAbnormal(bookmark, { imageFailed: brokenImageIds.has(bookmark.id) });
  if (reasons.includes("bad-entities") || reasons.includes("truncated-text")) reasons.push("bad-body");
  return [...new Set(reasons)];
}

function isRepairCandidate(bookmark) {
  return XTRepairUtils.isRepairCandidate(bookmark, { imageFailed: brokenImageIds.has(bookmark.id) });
}

function updateRepairView() {
  const candidates = state.bookmarks.filter(isRepairCandidate);
  const visible = repairMode ? currentFiltered : [];
  const selected = visible.filter((item) => selectedIds.has(item.id)).length;
  const btn = document.getElementById("btn-repair");
  btn.textContent = `🔧 異常檢視 (${candidates.length})`;
  btn.classList.toggle("active", repairMode);
  btn.setAttribute("aria-expanded", String(repairMode));
  document.getElementById("repair-bar").hidden = !repairMode;
  document.getElementById("repair-count").textContent = `共 ${visible.length} 則待修`;
  const start = document.getElementById("btn-start-repair");
  start.textContent = selected ? `▶ 修復所選 (${selected})` : `▶ 開始修復全部 (${visible.length})`;
  start.disabled = repairStatus.running || !visible.length;
  document.getElementById("repair-batch-mode").disabled = repairStatus.running;
  document.querySelectorAll("#reason-filters [data-reason]").forEach((button) => {
    const reason = button.dataset.reason;
    const count = reason === "all" ? candidates.length :
      candidates.filter((item) => bookmarkRepairReasons(item).includes(reason)).length;
    button.textContent = `${reason === "all" ? "全部異常" : REPAIR_REASON_LABELS[reason]} (${count})`;
    button.classList.toggle("active", reason === repairReason);
    button.setAttribute("aria-pressed", String(reason === repairReason));
  });
}

async function updateUnsaveQueueStatus(status = {}) {
  const shouldEnterCleanupView = !!status.running && !cleanupMode;
  if (shouldEnterCleanupView) while (appendPromise) await appendPromise;
  const previousRenderedCount = renderedCount;
  const previousBookmarkIds = new Set(state.bookmarks.map((bookmark) => bookmark.id));
  unsaveQueueStatus = {
    running: !!status.running,
    processed: Number(status.processed) || 0,
    total: Number(status.total) || 0
  };
  if (unsaveQueueStatus.running) { cleanupMode = true; repairMode = false; }
  updateCleanupControls();
  updateRepairView();
  if (shouldEnterCleanupView) await updateCardsAfterMutation(previousRenderedCount, previousBookmarkIds);
  if (unsaveQueueStatus.running) {
    const cleanupSelectedCount = currentFiltered.filter((item) => selectedIds.has(item.id)).length;
    document.getElementById("btn-cleanup-delete").textContent =
      `🗑️ 清理所選 (${cleanupSelectedCount}) · ${unsaveQueueStatus.processed}/${unsaveQueueStatus.total}`;
  }
}

function formatCleanupAge(item) {
  const date = getBookmarkDate(item);
  if (!date) return "";
  const now = new Date();
  let months = (now.getUTCFullYear() - date.getUTCFullYear()) * 12 +
    now.getUTCMonth() - date.getUTCMonth();
  if (now.getUTCDate() < date.getUTCDate()) months--;
  months = Math.max(0, months);
  if (months >= 24) return `⏳ ${Math.floor(months / 12)} 年前`;
  return `⏳ ${months} 個月前`;
}

function renderDriveStatus() {
  const btn = document.getElementById("btn-sync-drive");
  if (!state.settings.gdriveClientId) btn.textContent = "⚪ Drive 未設定";
  else if (state.settings.lastDriveSync) btn.textContent = `🟢 Drive 已同步 (${state.settings.lastDriveSync})`;
  else btn.textContent = "🟡 點此同步 Drive";
}

function renderCategories() {
  const wrap = document.getElementById("cat-list");
  wrap.innerHTML = "";
  const counts = {};
  state.bookmarks.forEach((b) => { counts[b.category || "待讀清單"] = (counts[b.category || "待讀清單"] || 0) + 1; });

  const makeItem = (key, label, count) => {
    const div = document.createElement("div");
    div.className = `cat-item ${activeCat === key ? "active" : ""}`;
    div.dataset.categoryKey = key;
    const name = document.createElement("span");
    name.className = "cat-item-label";
    name.textContent = label;
    const number = document.createElement("span");
    number.className = "cat-item-count";
    number.textContent = String(count);
    div.append(name, number);
    if (key === "all") {
      const spacer = document.createElement("span");
      spacer.className = "category-delete-spacer";
      spacer.setAttribute("aria-hidden", "true");
      div.appendChild(spacer);
    } else {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "category-delete-button";
      remove.textContent = "−";
      remove.title = `刪除分類「${label}」`;
      remove.setAttribute("aria-label", `刪除分類「${label}」`);
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        openCategoryDeleteModal(key);
      });
      div.appendChild(remove);
    }
    div.onclick = () => {
      activeCat = key;
      lastClickedIndex = -1;
      renderCategories();
      resetAndRenderCards();
    };
    wrap.appendChild(div);
  };
  makeItem("all", "全部書籤", state.bookmarks.length);
  state.categories.forEach((c) => makeItem(c, c, counts[c] || 0));

  const sel = document.getElementById("bulk-target-cat");
  sel.innerHTML = "";
  state.categories.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    sel.appendChild(opt);
  });
}

function openCategoryDeleteModal(category) {
  const count = state.bookmarks.filter((bookmark) => (bookmark.category || "待讀清單") === category).length;
  const modal = document.getElementById("category-delete-modal");
  const options = document.getElementById("category-delete-options");
  const moveRadio = options.querySelector('input[value="move"]');
  const deleteRadio = options.querySelector('input[value="delete"]');
  const target = document.getElementById("category-delete-target");
  const targetWrap = target.closest(".category-delete-target");
  const warning = document.getElementById("category-delete-warning");

  document.getElementById("category-delete-summary").textContent = count
    ? `「${category}」目前有 ${count} 則書籤。刪除分類前，請選擇搬移書籤或一併刪除。`
    : `「${category}」目前沒有書籤。確定要刪除這個分類嗎？`;
  target.replaceChildren();
  for (const name of state.categories.filter((item) => item !== category)) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    target.appendChild(option);
  }
  const hasTarget = target.options.length > 0;
  options.hidden = count === 0;
  targetWrap.hidden = !hasTarget;
  moveRadio.disabled = !hasTarget;
  moveRadio.checked = hasTarget;
  deleteRadio.checked = !hasTarget;
  warning.hidden = count === 0 || !deleteRadio.checked;
  options.querySelectorAll('input[name="category-delete-mode"]').forEach((radio) => {
    radio.onchange = () => { warning.hidden = count === 0 || !deleteRadio.checked; };
  });
  document.getElementById("category-delete-confirm").textContent = count ? "確認刪除分類" : "刪除分類";
  modal.dataset.category = category;
  modal.showModal();
}

async function confirmCategoryDeletion() {
  const modal = document.getElementById("category-delete-modal");
  const category = modal.dataset.category;
  const count = state.bookmarks.filter((bookmark) => (bookmark.category || "待讀清單") === category).length;
  const mode = count
    ? (document.querySelector('input[name="category-delete-mode"]:checked')?.value || "delete")
    : "delete";
  const target = document.getElementById("category-delete-target").value;
  if (count && mode === "move" && (!target || target === category || !state.categories.includes(target))) {
    showToast("請選擇有效的目標分類。");
    return;
  }

  const result = await chrome.runtime.sendMessage({
    type: "DELETE_CATEGORY",
    category,
    mode,
    targetCategory: mode === "move" ? target : ""
  });
  if (!result?.ok) {
    showToast(`刪除分類失敗：${result?.error || "請稍後再試。"}`);
    return;
  }
  modal.close();
  lastDeletedCategory = category;
  lastDeletedCategoryMode = mode;
  lastDeletedItems = Array.isArray(result.bookmarks) ? result.bookmarks : [];
  selectedIds.clear();
  if (activeCat === category) activeCat = "all";
  updateBulkBar();
  showToast(mode === "move"
    ? `已刪除分類並搬移 ${result.moved || 0} 則書籤，可用「復原刪除」還原`
    : `已刪除分類${result.deleted || 0 ? `與 ${result.deleted} 則書籤` : ""}，可用「復原刪除」還原`);
  await loadState({ preserveGrid: true });
}

function updateBulkBar() {
  const count = document.getElementById("bulk-count");
  count.textContent = `已選 ${selectedIds.size}`;
  count.hidden = selectedIds.size === 0;
  document.getElementById("capsule").classList.toggle("has-selection", selectedIds.size > 0);
  if (document.getElementById("btn-cleanup-delete")) updateCleanupControls();
  if (document.getElementById("btn-start-repair")) updateRepairView();
}

function syncCardSelectionVisuals() {
  document.querySelectorAll("#cards-grid .card").forEach((el) => {
    el.classList.toggle("selected", selectedIds.has(el.dataset.id));
  });
}

function updateReadMoreVisibility(card) {
  const text = card.querySelector(".card-text");
  const button = card.querySelector(".btn-readmore");
  if (!text || !button) return false;
  const overflows = text.scrollHeight > text.clientHeight + 2;
  button.hidden = !overflows;
  return overflows;
}

function openReadMoreModal(bookmark) {
  const modal = document.getElementById("readmore-modal");
  const labels = { instagram: "IG", x: "X", threads: "Threads" };
  document.getElementById("readmore-title").textContent = bookmark.author || "未知作者";
  document.getElementById("readmore-platform").textContent = labels[bookmark.platform] || "Threads";
  document.getElementById("readmore-category").textContent = bookmark.category || "待讀清單";
  document.getElementById("readmore-text").textContent = bookmark.text || "(無文字內容)";

  const media = document.getElementById("readmore-media");
  const mediaUrl = bookmark.media?.[0] || bookmark.imageUrl || "";
  media.hidden = !mediaUrl;
  if (mediaUrl) media.src = mediaUrl;
  else media.removeAttribute("src");

  const link = document.getElementById("readmore-link");
  link.hidden = !bookmark.url;
  link.href = bookmark.url || "#";
  modal.showModal();
}

function bindReadMoreButton(card, bookmark) {
  const button = card.querySelector(".btn-readmore");
  if (!button) return;
  button.onclick = (event) => {
    event.stopPropagation();
    openReadMoreModal(bookmark);
  };
}

function setupReadMoreModal() {
  const modal = document.getElementById("readmore-modal");
  document.getElementById("readmore-close-x").onclick = () => modal.close();
  document.getElementById("readmore-close").onclick = () => modal.close();
  modal.addEventListener("click", (event) => {
    if (event.target === modal) modal.close();
  });
}

async function runReadMoreSelfCheck() {
  const probe = document.createElement("div");
  probe.className = "card-text";
  document.body.appendChild(probe);
  const clampOk = getComputedStyle(probe).webkitLineClamp === "4";
  probe.remove();

  const card = document.createElement("div");
  const text = document.createElement("div");
  const button = document.createElement("button");
  text.className = "card-text";
  button.className = "btn-readmore";
  button.hidden = true;
  Object.defineProperties(text, {
    scrollHeight: { value: 63 },
    clientHeight: { value: 60 }
  });
  card.append(text, button);
  const overflowOk = updateReadMoreVisibility(card) && !button.hidden;
  bindReadMoreButton(card, { author: "self-check", platform: "threads", text: "test" });
  const modal = document.getElementById("readmore-modal");
  const wiringOk = typeof button.onclick === "function" &&
    typeof document.getElementById("readmore-close-x").onclick === "function" &&
    typeof document.getElementById("readmore-close").onclick === "function";
  const ok = !!modal && clampOk && overflowOk && wiringOk;
  await chrome.runtime.sendMessage({
    type: "LOG_EVENT", level: ok ? "INFO" : "ERROR", scope: "UI",
    message: ok
      ? "[PASS] Read more overflow, four-line clamp, and modal wiring verified."
      : "[FAIL] Read more overflow, four-line clamp, or modal wiring check failed."
  }).catch(() => {});
}

function isVideoBookmark(bookmark) {
  return bookmark.hasVideo === true || /instagram\.com\/reels?\//i.test(bookmark.url || "");
}

const videoThumbAttempted = new Set();
const brokenImageIds = new Set();
let repairStatus = { running: false, processed: 0, total: 0, repaired: 0 };

async function refreshImageAnomalyView() {
  if (!repairMode) { updateRepairView(); return; }
  while (appendPromise) await appendPromise;
  await updateCardsAfterMutation(renderedCount, new Set(state.bookmarks.map((item) => item.id)));
}

async function patchRepairedCard(bookmark) {
  brokenImageIds.delete(bookmark.id);
  const card = document.querySelector(`#cards-grid .card[data-id="${CSS.escape(bookmark.id)}"]`);
  if (!card) return false;
  let imageUrl = "";
  const blob = await getThumbBlob(bookmark.id);
  if (blob) {
    imageUrl = URL.createObjectURL(blob);
    activeObjectUrls.push(imageUrl);
  }
  const patched = XTRepairUtils.patchCardInPlace(card, bookmark, { imageUrl, dead: bookmark.dead === true });
  if (patched) updateReadMoreVisibility(card);
  return patched;
}

async function cleanRepairText(retryId = "") {
  if (retryId) {
    const card = document.querySelector(`#cards-grid .card[data-id="${CSS.escape(retryId)}"]`);
    card?.querySelector(".dead-flag")?.remove();
  }
  const res = await chrome.runtime.sendMessage({ type: "CLEAN_REPAIR_TEXT", retryId });
  if (!res?.ok) throw new Error("Unable to clean bookmark text");
  state.bookmarks = res.bookmarks;
  for (const bookmark of res.bookmarks) {
    const card = document.querySelector(`#cards-grid .card[data-id="${CSS.escape(bookmark.id)}"]`);
    if (!card) continue;
    const text = card.querySelector(".card-text");
    if (text) text.textContent = bookmark.text || "(無文字內容)";
    updateReadMoreVisibility(card);
    if (!bookmark.dead) card.querySelector(".dead-flag")?.remove();
  }
}

async function rescrapeBookmark(bookmark, button) {
  if (button.disabled) return;
  button.disabled = true;
  button.classList.add("loading");
  try {
    await cleanRepairText(bookmark.id);
    const res = await chrome.runtime.sendMessage({ type: "REPAIR_ONE", id: bookmark.id });
    if (res?.bookmark) await patchRepairedCard(res.bookmark);
    if (!res?.ok) showToast("重抓失敗，請查看日誌。");
    else if (res.status === "gone") showToast("原貼文已失效（已刪除或無法存取）");
    else if (res.status === "repaired") showToast("已更新這則貼文");
    else if (res.status === "login" || res.status === "ratelimit") showToast("遇到登入牆或限流，請稍後再試");
    else showToast("重抓失敗，請稍後再試");
  } catch {
    showToast("重抓失敗，請查看日誌。");
  } finally {
    button.disabled = false;
    button.classList.remove("loading");
  }
}

function updateRepairControls(status = {}) {
  const wasRunning = repairStatus.running;
  repairStatus = {
    running: !!status.running,
    processed: Number(status.processed) || 0,
    total: Number(status.total) || 0,
    repaired: Number(status.repaired) || 0,
    coolingDown: !!status.coolingDown,
    cooldownSec: Number(status.cooldownSec) || 0
  };
  document.getElementById("btn-repair-stop").hidden = !repairStatus.running;
  document.getElementById("repair-progress-wrap").hidden = !repairStatus.running;
  document.getElementById("repair-progress-label").textContent = repairStatus.coolingDown
    ? `⏸️ 防風控冷卻中 ${repairStatus.cooldownSec}s · 已完成 ${repairStatus.processed}/${repairStatus.total}`
    : `修復中 ${repairStatus.processed}/${repairStatus.total}`;
  const progress = document.getElementById("repair-progress");
  const percent = repairStatus.total ? Math.min(100, repairStatus.processed / repairStatus.total * 100) : 0;
  progress.style.width = `${percent}%`;
  progress.setAttribute("aria-valuenow", String(Math.round(percent)));
  progress.classList.toggle("cooling", repairStatus.coolingDown);
  updateRepairView();
  if (wasRunning && !repairStatus.running) showToast(`修復完成：已修復 ${repairStatus.repaired} 則（共處理 ${repairStatus.processed}/${repairStatus.total}）`);
}

async function runRepairSelfCheck() {
  const grid = document.createElement("div");
  grid.innerHTML = '<div class="card" data-id="diag"><div class="card-top"><span><strong>a</strong></span><span><span class="pill card-category">x</span></span></div><div class="card-text">(無文字內容)</div><div class="media-wrap" style="display:none;"><img class="card-media" style="display:none;"><div class="video-ph" style="display:none;"></div></div><div class="card-footer"><span class="footer-right"></span></div></div>';
  const card = grid.firstElementChild;
  const before = { y: window.scrollY, count: renderedCount };
  XTRepairUtils.patchCardInPlace(card, { id: "diag", text: "fixed", media: ["https://example.com/a.jpg"], hasVideo: true, url: "https://example.com" });
  const ok = card.querySelector(".card-text").textContent === "fixed" &&
    card.querySelector(".card-media").style.display === "block" && !!card.querySelector(".play-badge") &&
    window.scrollY === before.y && renderedCount === before.count;
  await chrome.runtime.sendMessage({ type: "LOG_EVENT", level: ok ? "INFO" : "ERROR", scope: "REPAIR",
    message: ok ? "[PASS] In-place card patcher preserved scrollY and renderedCount." : "[FAIL] In-place card patcher check failed." }).catch(() => {});
}

async function runCategoryDeleteRimSelfCheck() {
  let ok = false;
  try {
    const rows = [...document.querySelectorAll("#cat-list .cat-item")];
    const allRow = rows.find((row) => row.dataset.categoryKey === "all");
    const customRows = rows.filter((row) => row.dataset.categoryKey !== "all");
    const allProtected = !!allRow && !allRow.querySelector(".category-delete-button");
    const customControls = customRows.length === state.categories.length &&
      customRows.every((row) => row.querySelector(".category-delete-button")?.type === "button");
    const columns = rows.map((row) => getComputedStyle(row).gridTemplateColumns);
    const aligned = columns.length > 0 && columns.every((value) => value === columns[0]);
    const [cssText, jsText] = await Promise.all([
      fetch(chrome.runtime.getURL("dashboard.css")).then((response) => response.text()),
      fetch(chrome.runtime.getURL("dashboard.js")).then((response) => response.text())
    ]);
    const rimStyles = cssText.includes("linear-gradient(135deg, #38bdf8, #818cf8)") &&
      [".cat-item:hover::after", ".cat-item:focus-within::after", ".capsule:hover::after",
        ".capsule:focus-within::after", ".card:hover::after", ".card:focus-within::after",
        ".topbar button:focus-visible::after", ".capsule button:focus-visible::after",
        ".sidebar button:focus-visible::after"].every((selector) => cssText.includes(selector)) &&
      cssText.includes("transition: opacity .22s ease");
    const deleteWiring = jsText.includes('remove.className = "category-delete-button"') &&
      jsText.includes("event.stopPropagation()") && jsText.includes("openCategoryDeleteModal(key)");
    const placement = XTBookmarkCapsuleUtils.computeCapsulePlacement(
      { left: 250, width: 40, top: 350, bottom: 390 }, 320, 400, 280, 42, 220
    );
    const folderIcon = XTBookmarkCapsuleUtils.FOLDER_ICON_SVG;
    const capsulePlacement = placement.flipUp && placement.left >= 12 &&
      placement.left + 280 <= 308 && placement.bottom !== null;
    const capsuleIcon = /width="14" height="14"/.test(folderIcon) &&
      folderIcon.includes('stroke="#38bdf8"') && !folderIcon.includes("📁");
    const threadsFixture = document.createElement("div");
    threadsFixture.innerHTML = '<div data-pressable-container="true"><a href="/@diagnostic/post/1"></a><a href="/@diagnostic/post/1"></a><button aria-label="not safe"><svg aria-label="More"></svg></button><button aria-label="Save"></button></div>';
    const threadsSkeleton = XTSelectorHealer.buildPrivacyScrubbedDomSkeleton(threadsFixture, "threads");
    const threadsVerification = XTSelectorHealer.verifySelectors(threadsFixture, "threads", {
      postContainer: XTSelectorHealer.DEFAULT_SELECTORS.threads.postContainer
    });
    const threadsEntry = threadsSkeleton.entries.find((entry) => entry.element.href);
    const healerDiagnostic = !!threadsEntry?.parents.some((parent) => parent["data-pressable-container"] === "true") &&
      threadsSkeleton.entries.some((entry) => entry.element["aria-label"] === "More") &&
      new Set(threadsSkeleton.entries.map((entry) => JSON.stringify(entry))).size === threadsSkeleton.entries.length &&
      threadsVerification.passed && threadsVerification.postsFound === 1 &&
      XTSelectorHealer.formatStep3Failure("selector verification returned no matching posts", 0, 0) ===
        "Step 3 failed (selector verification returned no matching posts; postsFound=0, buttonsFound=0); selectors were not applied.";
    ok = allProtected && customControls && aligned && rimStyles && deleteWiring &&
      capsulePlacement && capsuleIcon && healerDiagnostic;
  } catch {
    ok = false;
  }
  await chrome.runtime.sendMessage({
    type: "LOG_EVENT", scope: "DIAG", level: ok ? "INFO" : "ERROR",
    message: ok
      ? "[PASS] Sidebar/category styling, floating capsule placement/icon, Threads pressable-selector healing, and Step 3 safe diagnostics verified."
      : "[FAIL] Sidebar/category styling, floating capsule, Threads selector healing, or Step 3 diagnostic check failed."
  }).catch(() => {});
}

function updateCardDetails(card, bookmark, index) {
  card.dataset.id = bookmark.id;
  card.dataset.filteredIndex = String(index);
  card.classList.toggle("selected", selectedIds.has(bookmark.id));
  card.querySelector(".card-category").textContent =
    bookmark.pendingClassify ? "⏳ 分類中…" : (bookmark.category || "待讀清單");
  let reasonPill = card.querySelector(".repair-reason");
  const reasons = repairMode ? bookmarkRepairReasons(bookmark) : [];
  const reason = repairReason !== "all" && reasons.includes(repairReason)
    ? repairReason : reasons.find((item) => REPAIR_REASON_LABELS[item]);
  if (reason) {
    if (!reasonPill) {
      reasonPill = document.createElement("span");
      reasonPill.className = "pill repair-reason";
      card.querySelector(".card-category").after(reasonPill);
    }
    reasonPill.textContent = `⚠️ ${REPAIR_REASON_LABELS[reason]}`;
  } else if (reasonPill) reasonPill.remove();
}

async function deleteSingleBookmark(bookmark) {
  const res = await chrome.runtime.sendMessage({ type: "BULK_DELETE", ids: [bookmark.id] });
  if (!res?.ok) return;
  if (Array.isArray(res.removed) && res.removed.length) lastDeletedItems = res.removed;
  lastDeletedCategory = null;
  lastDeletedCategoryMode = null;
  selectedIds.delete(bookmark.id);
  updateBulkBar();
  showToast(`已刪除 1 則書籤（${bookmark.author || "未知作者"}），可用「復原刪除」救回`);
  await loadState({ preserveGrid: true });
}

async function createBookmarkCard(bookmark, index, generation = renderGeneration) {
  const card = document.createElement("div");
  card.className = "card";
  const fallbackImg = Array.isArray(bookmark.media) && bookmark.media.length ? bookmark.media[0] : "";
  const isVideo = isVideoBookmark(bookmark);
  const score = getEngagementScore(bookmark);
  const platformLabel = bookmark.platform === "instagram" ? "IG" : bookmark.platform === "x" ? "X" : "Threads";
  const ageBadge = cleanupMode && XTBookmarkCleanupUtils.isStaleBookmark(bookmark, cleanupThresholdDays)
    ? `<span class="pill cleanup-age-badge">${formatCleanupAge(bookmark)}</span>` : "";
  const rightAction = isVideo
    ? `<button class="btn-video" type="button" style="padding:3px 8px;font-size:11px;">開啟影片</button>`
    : (fallbackImg ? `<button class="btn-dl" type="button" style="padding:3px 8px;font-size:11px;">下載原圖</button>` : "");
  card.innerHTML = `
    <div class="card-top">
      <span><strong></strong> · ${platformLabel}</span>
      <span style="display:flex;gap:4px;align-items:center;"><button class="btn-rescrape" type="button" title="重抓此貼文（修復破圖或異常內文）" aria-label="重抓此貼文（修復破圖或異常內文）">↻</button>${score > 0 ? `<span class="engagement-badge" title="Engagement">🔥 ${formatEngagementScore(score)}</span>` : ""}<span class="pill card-category"></span>${ageBadge}</span>
    </div>
    <div class="card-text-wrap">
      <div class="card-text"></div>
      <button class="btn-readmore" type="button" hidden>Read more</button>
    </div>
    <div class="media-wrap" style="display:none;">
      <img class="card-media" style="display:none;" loading="lazy" />
      <div class="video-ph" style="display:none;"></div>
      ${isVideo ? `<span class="play-badge" aria-hidden="true">▶</span>` : ""}
    </div>
    <div class="card-footer">
      <span class="footer-left"><a href="${bookmark.url}" target="_blank" rel="noreferrer" style="color:var(--accent);font-size:12px;">開啟原貼文 ↗</a></span>
      <button class="btn-trash" type="button" title="刪除這則書籤" aria-label="刪除這則書籤">🗑</button>
      <span class="footer-right">${rightAction}</span>
    </div>
  `;
  card.querySelector(".card-top strong").textContent = bookmark.author || "未知作者";
  card.querySelector(".card-text").textContent = bookmark.text || "(無文字內容)";
  updateCardDetails(card, bookmark, index);

  const imgEl = card.querySelector(".card-media");
  const wrap = card.querySelector(".media-wrap");
  const placeholder = card.querySelector(".video-ph");
  const cachedBlob = await getThumbBlob(bookmark.id);
  if (generation !== renderGeneration) return null;
  if (cachedBlob) {
    const objUrl = URL.createObjectURL(cachedBlob);
    activeObjectUrls.push(objUrl);
    imgEl.src = objUrl;
    imgEl.style.display = "block";
    wrap.style.display = "block";
  } else if (fallbackImg) {
    imgEl.src = fallbackImg;
    imgEl.style.display = "block";
    wrap.style.display = "block";
  } else if (isVideo) {
    placeholder.style.display = "block";
    wrap.style.display = "block";
    if (!videoThumbAttempted.has(bookmark.id)) {
      videoThumbAttempted.add(bookmark.id);
      chrome.runtime.sendMessage({ type: "RESOLVE_VIDEO_THUMB", id: bookmark.id }).catch(() => {});
    }
  }
  imgEl.addEventListener("load", () => {
    if (brokenImageIds.delete(bookmark.id)) void refreshImageAnomalyView();
  });
  imgEl.addEventListener("error", () => {
    if (imgEl.getAttribute("src") && !brokenImageIds.has(bookmark.id)) {
      brokenImageIds.add(bookmark.id);
      void refreshImageAnomalyView();
    }
    if (!isVideo) return;
    imgEl.style.display = "none";
    placeholder.style.display = "block";
  });

  card.onclick = (event) => {
    if (event.target.closest("a, button")) return;
    const cardIndex = Number(card.dataset.filteredIndex);
    if (event.shiftKey && lastClickedIndex >= 0) {
      const start = Math.min(lastClickedIndex, cardIndex);
      const end = Math.max(lastClickedIndex, cardIndex);
      for (let i = start; i <= end; i++) {
        if (currentFiltered[i]) selectedIds.add(currentFiltered[i].id);
      }
      syncCardSelectionVisuals();
    } else {
      if (selectedIds.has(bookmark.id)) selectedIds.delete(bookmark.id);
      else selectedIds.add(bookmark.id);
      card.classList.toggle("selected", selectedIds.has(bookmark.id));
    }
    lastClickedIndex = cardIndex;
    updateBulkBar();
  };

  card.querySelector(".btn-rescrape").onclick = (event) => {
    event.stopPropagation();
    void rescrapeBookmark(bookmark, event.currentTarget);
  };
  bindReadMoreButton(card, bookmark);
  if (bookmark.dead) XTRepairUtils.patchCardInPlace(card, bookmark, { dead: true });
  card.querySelector(".btn-trash").onclick = (event) => {
    event.stopPropagation();
    void deleteSingleBookmark(bookmark);
  };
  const dlBtn = card.querySelector(".btn-dl");
  if (dlBtn) dlBtn.onclick = (event) => { event.stopPropagation(); chrome.runtime.sendMessage({ type: "DOWNLOAD_MEDIA", url: fallbackImg }); };
  const videoBtn = card.querySelector(".btn-video");
  if (videoBtn) videoBtn.onclick = (event) => { event.stopPropagation(); window.open(bookmark.url, "_blank", "noopener"); };
  return card;
}

function reorderRenderedCards() {
  const grid = document.getElementById("cards-grid");
  const cardsById = new Map([...grid.querySelectorAll(".card")].map((card) => [card.dataset.id, card]));
  const orderedCards = [];
  currentFiltered.forEach((bookmark, index) => {
    const card = cardsById.get(bookmark.id);
    if (!card) return;
    updateCardDetails(card, bookmark, index);
    orderedCards.push(card);
  });
  const currentCards = [...grid.querySelectorAll(".card")];
  if (orderedCards.length === currentCards.length &&
      orderedCards.every((card, index) => card === currentCards[index])) return;
  orderedCards.forEach((card) => grid.appendChild(card));
}

async function appendNextBatch(batchSize = 40) {
  if (isAppending) return appendPromise;
  const grid = document.getElementById("cards-grid");
  const presentIds = new Set([...grid.querySelectorAll(".card")].map((card) => card.dataset.id));
  const missingPrefix = currentFiltered
    .slice(0, Math.min(renderedCount, currentFiltered.length))
    .map((bookmark, index) => ({ bookmark, index }))
    .filter(({ bookmark }) => !presentIds.has(bookmark.id));
  if (renderedCount >= currentFiltered.length && !missingPrefix.length) return;

  isAppending = true;
  const generation = renderGeneration;
  const task = (async () => {
    try {
      const fillingPrefix = missingPrefix.length > 0;
      const slice = fillingPrefix
        ? missingPrefix.slice(0, batchSize)
        : currentFiltered.slice(renderedCount, renderedCount + batchSize)
          .map((bookmark, offset) => ({ bookmark, index: renderedCount + offset }));
      for (const { bookmark, index } of slice) {
        if (generation !== renderGeneration) break;
        const card = await createBookmarkCard(bookmark, index, generation);
        if (!card || generation !== renderGeneration) break;
        grid.appendChild(card);
        updateReadMoreVisibility(card);
        if (!fillingPrefix) renderedCount = index + 1;
      }
      if (generation === renderGeneration) reorderRenderedCards();
    } finally {
      isAppending = false;
    }
    if (generation !== renderGeneration) await appendNextBatch(batchSize);
  })();
  appendPromise = task;
  try {
    await task;
  } finally {
    if (appendPromise === task) appendPromise = null;
  }
}

async function resetAndRenderCards() {
  renderGeneration++;
  revokeAllObjectUrls();
  currentFiltered = getFilteredBookmarks();
  renderedCount = 0;
  updateCardViewInfo();
  updateCleanupControls();
  updateRepairView();

  const grid = document.getElementById("cards-grid");
  grid.innerHTML = "";
  if (!currentFiltered.length) {
    const emptyState = document.createElement("div");
    emptyState.className = "empty-state";
    emptyState.style.color = "var(--muted)";
    emptyState.textContent = "沒有符合的書籤。";
    grid.appendChild(emptyState);
    return;
  }
  await appendNextBatch(40);
}

function downloadMarkdown(items, filename) {
  const md = items.map((b) =>
    `### ${b.author || "貼文"} (${b.platform?.toUpperCase() || "WEB"} · ${b.category || "未分類"})\n${b.text || ""}\n- 原文連結: ${b.url}\n`
  ).join("\n---\n\n");
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const u = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = u; a.download = filename; a.click();
  URL.revokeObjectURL(u);
}

function updateCardViewInfo() {
  const label = activeCat === "all" ? "全部書籤" : activeCat;
  const viewLabel = cleanupMode ? "陳舊書籤" : repairMode ? "異常書籤" : label;
  document.getElementById("cat-toolbar-info").textContent =
    `${viewLabel} · ${currentFiltered.length} 則`;
}

function removeBookmarkCard(card) {
  const image = card.querySelector(".card-media");
  const objectUrlIndex = image ? activeObjectUrls.indexOf(image.src) : -1;
  if (objectUrlIndex >= 0) {
    URL.revokeObjectURL(activeObjectUrls[objectUrlIndex]);
    activeObjectUrls.splice(objectUrlIndex, 1);
  }
  card.remove();
}

async function updateCardsAfterMutation(previousRenderedCount, previousBookmarkIds) {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const grid = document.getElementById("cards-grid");
  currentFiltered = getFilteredBookmarks();
  const filteredIds = new Set(currentFiltered.map((bookmark) => bookmark.id));
  const existingIds = new Set(state.bookmarks.map((bookmark) => bookmark.id));
  for (const id of selectedIds) {
    if (!existingIds.has(id)) selectedIds.delete(id);
  }
  lastClickedIndex = -1;

  grid.querySelectorAll(".card").forEach((card) => {
    if (!filteredIds.has(card.dataset.id)) removeBookmarkCard(card);
  });
  const bookmarksById = new Map(state.bookmarks.map((bookmark) => [bookmark.id, bookmark]));
  const filteredIndexById = new Map(currentFiltered.map((bookmark, index) => [bookmark.id, index]));
  grid.querySelectorAll(".card").forEach((card) => {
    const bookmark = bookmarksById.get(card.dataset.id);
    if (bookmark) updateCardDetails(card, bookmark, filteredIndexById.get(bookmark.id) ?? 0);
  });
  const restoredCount = currentFiltered.filter((bookmark) => !previousBookmarkIds.has(bookmark.id)).length;
  renderedCount = Math.min(currentFiltered.length, previousRenderedCount + restoredCount);

  if (currentFiltered.length) {
    grid.querySelector(".empty-state")?.remove();
    reorderRenderedCards();
  } else {
    let emptyState = grid.querySelector(".empty-state");
    if (!emptyState) {
      emptyState = document.createElement("div");
      emptyState.className = "empty-state";
      emptyState.style.color = "var(--muted)";
      emptyState.textContent = "沒有符合的書籤。";
      grid.appendChild(emptyState);
    }
  }

  updateCardViewInfo();
  updateCleanupControls();
  updateBulkBar();

  let presentIds = new Set([...grid.querySelectorAll(".card")].map((card) => card.dataset.id));
  while (true) {
    const hasMissingPrefix = currentFiltered
      .slice(0, renderedCount)
      .some((bookmark) => !presentIds.has(bookmark.id));
    const sentinel = document.getElementById("scroll-sentinel");
    const sentinelNearViewport = sentinel &&
      sentinel.getBoundingClientRect().top <= window.innerHeight + 300;
    if (!hasMissingPrefix && (renderedCount >= currentFiltered.length || !sentinelNearViewport)) break;
    const previousCount = renderedCount;
    const previousCardCount = presentIds.size;
    await appendNextBatch(40);
    presentIds = new Set([...grid.querySelectorAll(".card")].map((card) => card.dataset.id));
    if (renderedCount === previousCount && presentIds.size === previousCardCount) break;
  }

  await new Promise((resolve) => requestAnimationFrame(resolve));
  const previousScrollBehavior = document.documentElement.style.scrollBehavior;
  document.documentElement.style.scrollBehavior = "auto";
  window.scrollTo(scrollX, scrollY);
  document.documentElement.style.scrollBehavior = previousScrollBehavior;
}

async function performDeleteSelected() {
  if (!selectedIds.size) return alert("請先點選（或按全選此分類）要刪除的書籤。");
  const allowedIds = cleanupMode ? new Set(currentFiltered.map((item) => item.id)) : null;
  const ids = [...selectedIds].filter((id) => !allowedIds || allowedIds.has(id));
  if (!ids.length) return alert("目前檢視中沒有已選取的書籤。");
  const syncUnsave = cleanupMode && document.getElementById("cleanup-sync-unsave").checked;
  const confirmText = syncUnsave
    ? `確定刪除所選 ${ids.length} 則本機書籤，並以低速佇列同步取消原站收藏（最多 20 則）？可用「復原刪除」還原本機書籤。`
    : `確定要刪除已選取的 ${ids.length} 則書籤嗎？（刪除後可用上方「復原刪除」救回）`;
  if (!confirm(confirmText)) return;
  const res = await chrome.runtime.sendMessage({ type: "BULK_DELETE", ids });
  if (!res?.ok) return;
  if (Array.isArray(res.removed)) lastDeletedItems = res.removed;
  lastDeletedCategory = null;
  lastDeletedCategoryMode = null;
  if (syncUnsave && res.removed?.length) {
    const logQueueStartFailure = () => {
      chrome.runtime.sendMessage({
        type: "LOG_EVENT", scope: "UNSAVE", level: "ERROR",
        message: "Could not start the unbookmark queue."
      }).catch(() => {});
    };
    const queueRequest = chrome.runtime.sendMessage({ type: "START_UNSAVE_QUEUE", items: res.removed });
    document.getElementById("cleanup-sync-unsave").checked = false;
    queueRequest.then((queueResult) => {
      if (!queueResult?.ok) logQueueStartFailure();
    }).catch(logQueueStartFailure);
  }
  selectedIds.clear();
  updateBulkBar();
  showToast(`已刪除 ${ids.length} 則書籤`);
  await loadState({ preserveGrid: true });
}

async function loadState({ preserveGrid = false } = {}) {
  if (preserveGrid) while (appendPromise) await appendPromise; while (appendPromise) await appendPromise;
  const previousRenderedCount = renderedCount;
  const previousBookmarkIds = new Set(state.bookmarks.map((bookmark) => bookmark.id));
  const res = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  if (!res?.ok) return;
  state = res;
  reconcileRandomOrder(state.bookmarks);
  initializeModelDrafts(state.settings);
  document.getElementById("cfg-gemini-key").value = state.settings.geminiKey || "";
  document.getElementById("cfg-deepseek-key").value = state.settings.deepseekKey || "";
  document.getElementById("cfg-cache-thumbs").checked = state.settings.cacheThumbnails !== false;
  document.getElementById("cfg-ig-username").value =
    state.igUsername || state.settings.igUsername || "";
  document.getElementById("cfg-keyword-rules").value = state.settings.keywordRules || "";
  document.getElementById("cfg-gdrive-client-id").value = driveClientId(state.settings.gdriveClientId);
  document.getElementById("cfg-redirect-uri").value = state.redirectUri || "";
  renderLogs();
  renderDriveStatus();
  renderCategories();
  updateCleanupControls();
  if (preserveGrid) {
    await updateCardsAfterMutation(previousRenderedCount, previousBookmarkIds);
  } else {
    await resetAndRenderCards();
  }
}

window.addEventListener("beforeunload", revokeAllObjectUrls);

document.addEventListener("DOMContentLoaded", async () => {
  setupReadMoreModal();
  try { await cleanRepairText(); } catch { showToast("無法清理書籤文字，請查看日誌。"); }
  await setupScrollDismissSettings();
  const savedSort = await chrome.storage.local.get(SORT_STORAGE_KEY);
  sortMode = SORT_MODES.has(savedSort[SORT_STORAGE_KEY]) ? savedSort[SORT_STORAGE_KEY] : "newest";
  document.getElementById("sort-mode").value = sortMode;
  document.getElementById("btn-reshuffle").style.display = sortMode === "random" ? "inline-block" : "none";
  if (!SORT_MODES.has(savedSort[SORT_STORAGE_KEY])) await chrome.storage.local.set({ [SORT_STORAGE_KEY]: "newest" });
  await loadState();
  document.getElementById("cfg-provider").addEventListener("change", changeModelProvider);
  document.getElementById("cfg-model").addEventListener("change", changeModel);
  const queueResponse = await chrome.runtime.sendMessage({ type: "GET_UNSAVE_QUEUE_STATUS" });
  await updateUnsaveQueueStatus(queueResponse?.status);
  let bookmarkSignature = (list) => list.map((b) => `${b.id}|${b.category || ""}|${b.updatedAt || ""}|${b.repairedAt || ""}|${b.deadAt || ""}|${b.pendingClassify ? 1 : 0}|${(b.media || [])[0] || ""}|${b.text || ""}|${b.dead ? 1 : 0}`).join("\n");
  let refreshChain = Promise.resolve();
  let refreshTimer = null;
  const refreshFromStorage = (newBookmarks, newCategories) => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshChain = refreshChain.then(async () => {
        while (appendPromise) await appendPromise;
        const nextBookmarks = Array.isArray(newBookmarks) ? newBookmarks : state.bookmarks;
        const categoriesChanged = Array.isArray(newCategories) &&
          JSON.stringify(newCategories) !== JSON.stringify(state.categories);
        if (bookmarkSignature(nextBookmarks) === bookmarkSignature(state.bookmarks) && !categoriesChanged) return;
        const previousRenderedCount = renderedCount;
        const previousBookmarkIds = new Set(state.bookmarks.map((bookmark) => bookmark.id));
        state = { ...state, bookmarks: nextBookmarks, ...(Array.isArray(newCategories) ? { categories: newCategories } : {}) };
        reconcileRandomOrder(state.bookmarks);
        renderCategories();
        await updateCardsAfterMutation(previousRenderedCount, previousBookmarkIds);
        document.querySelectorAll("#cards-grid .card").forEach((card) => {
          if (!previousBookmarkIds.has(card.dataset.id)) card.classList.add("card-new");
        });
      }).catch(() => {});
    }, 120);
  };
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.logs) {
      state.logs = Array.isArray(changes.logs.newValue) ? changes.logs.newValue : [];
      renderLogs();
    }
    if (areaName === "local" && changes.repairStatus) updateRepairControls(changes.repairStatus.newValue);
    if (areaName === "local" && Array.isArray(changes.bookmarks?.newValue)) {
      const previous = new Map(state.bookmarks.map((b) => [b.id, b]));
      for (const next of changes.bookmarks.newValue) {
        const old = previous.get(next.id);
        if (old && (old.repairedAt !== next.repairedAt || old.deadAt !== next.deadAt)) void patchRepairedCard(next);
      }
    }
    if (areaName === "local" && (changes.bookmarks || changes.categories)) {
      refreshFromStorage(changes.bookmarks?.newValue, changes.categories?.newValue);
    }
    if (areaName === "local" && changes.unsaveQueueStatus) {
      void updateUnsaveQueueStatus(changes.unsaveQueueStatus.newValue);
    }
  });

  // Seamless infinite scroll observer
  const sentinel = document.getElementById("scroll-sentinel");
  const observer = new IntersectionObserver((entries) => {
    if (entries[0]?.isIntersecting) appendNextBatch(40);
  }, { rootMargin: "300px" });
  observer.observe(sentinel);

  const backfillMenuButton = document.getElementById("btn-backfill-menu");
  const backfillMenu = document.getElementById("backfill-menu-list");
  const closeBackfillMenu = () => {
    backfillMenu.hidden = true;
    backfillMenuButton.setAttribute("aria-expanded", "false");
  };
  backfillMenuButton.onclick = () => {
    backfillMenu.hidden = !backfillMenu.hidden;
    backfillMenuButton.setAttribute("aria-expanded", String(!backfillMenu.hidden));
  };
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".backfill-menu")) closeBackfillMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeBackfillMenu();
  });
  document.getElementById("btn-go-x-bm").onclick = () => {
    closeBackfillMenu();
    chrome.runtime.sendMessage({ type: "OPEN_BACKFILL_TAB", platform: "x" });
  };
  document.getElementById("btn-go-saved").onclick = () => {
    closeBackfillMenu();
    chrome.runtime.sendMessage({ type: "OPEN_BACKFILL_TAB", platform: "threads" }).then((res) => {
      if (res?.ok) showToast("已開啟 Threads 收藏頁；可選擇掃描全部原生資料夾");
    });
  };
  document.getElementById("btn-go-ig-bm").onclick = () => {
    closeBackfillMenu();
    chrome.runtime.sendMessage({ type: "OPEN_BACKFILL_TAB", platform: "instagram" });
  };
  const popoutButton = document.getElementById("btn-open-window");
  chrome.windows.getCurrent((currentWindow) => {
    if (currentWindow?.type === "popup") popoutButton.hidden = true;
  });
  popoutButton.onclick = () => {
    chrome.windows.create({
      url: chrome.runtime.getURL("dashboard.html"),
      type: "popup",
      width: 1280,
      height: 860
    }).then(() => chrome.runtime.sendMessage({
      type: "LOG_EVENT",
      scope: "UI",
      level: "INFO",
      message: "Opened standalone dashboard window."
    }));
  };
  document.getElementById("btn-toggle-settings").onclick = () => document.getElementById("settings-drawer").classList.toggle("open");
  document.getElementById("btn-self-check").onclick = async () => {
    await chrome.runtime.sendMessage({ type: "SELF_CHECK" });
    await runCategoryDeleteRimSelfCheck();
    await runRepairSelfCheck();
    await runReadMoreSelfCheck();
    await loadState();
  };
  document.getElementById("btn-repair").onclick = async () => {
    if (unsaveQueueStatus.running && cleanupMode) {
      showToast("請先停止清理佇列");
      return;
    }
    repairMode = !repairMode;
    if (repairMode) cleanupMode = false;
    lastClickedIndex = -1;
    await resetAndRenderCards();
  };
  document.querySelectorAll("#reason-filters [data-reason]").forEach((button) => {
    button.onclick = async () => {
      repairReason = button.dataset.reason;
      lastClickedIndex = -1;
      await resetAndRenderCards();
    };
  });
  document.getElementById("btn-start-repair").onclick = async () => {
    try {
      const selected = currentFiltered.filter((item) => selectedIds.has(item.id));
      const ids = (selected.length ? selected : currentFiltered).map((item) => item.id);
      const mode = document.getElementById("repair-batch-mode").value;
      const res = await chrome.runtime.sendMessage({ type: "REPAIR_BATCH_START", ids, mode, failedImageIds: [...brokenImageIds] });
      if (!res?.ok) return showToast(res?.error === "already-running" ? "修復佇列執行中" : "無法啟動修復，請查看日誌。");
      if (!res.total) return showToast("沒有發現需要修復的書籤");
      showToast(`開始修復 ${res.total} 則${res.capped ? `（共偵測 ${res.found} 則）` : ""}`);
    } catch {
      showToast("無法啟動修復，請查看日誌。");
    }
  };
  document.getElementById("btn-repair-stop").onclick = async () => {
    await chrome.runtime.sendMessage({ type: "REPAIR_BATCH_STOP" });
    showToast("正在停止，已修復的項目會保留");
  };
  const repairResponse = await chrome.runtime.sendMessage({ type: "GET_REPAIR_STATUS" }).catch(() => null);
  updateRepairControls(repairResponse?.status);
  document.getElementById("btn-cleanup-toggle").onclick = async () => {
    if (unsaveQueueStatus.running && cleanupMode) return;
    cleanupMode = !cleanupMode;
    if (cleanupMode) repairMode = false;
    lastClickedIndex = -1;
    await resetAndRenderCards();
    await chrome.runtime.sendMessage({
      type: "LOG_EVENT", scope: "CLEANUP", level: "INFO",
      message: `Stale cleanup view ${cleanupMode ? "opened" : "closed"} (${cleanupThresholdDays} days).`
    });
  };
  document.getElementById("cleanup-threshold").addEventListener("change", async (event) => {
    const selected = Number(event.target.value);
    cleanupThresholdDays = CLEANUP_THRESHOLDS.has(selected) ? selected : 365;
    event.target.value = String(cleanupThresholdDays);
    lastClickedIndex = -1;
    await resetAndRenderCards();
    await chrome.runtime.sendMessage({
      type: "LOG_EVENT", scope: "CLEANUP", level: "INFO",
      message: `Stale threshold set to ${cleanupThresholdDays} days.`
    });
  });
  document.getElementById("btn-cleanup-delete").onclick = performDeleteSelected;
  document.getElementById("btn-stop-unsave-queue").onclick = async () => {
    await chrome.runtime.sendMessage({ type: "STOP_UNSAVE_QUEUE" });
  };

  const saveCfg = async () => {
    captureModelDraft();
    if (!selectedModel("gemini") || !selectedModel("deepseek")) {
      alert("請輸入自訂模型名稱。");
      return false;
    }
    const result = await chrome.runtime.sendMessage({
      type: "SAVE_SETTINGS",
      settings: {
        aiProvider: document.getElementById("cfg-provider").value,
        geminiModel: selectedModel("gemini"),
        deepseekModel: selectedModel("deepseek"),
        geminiKey: document.getElementById("cfg-gemini-key").value.trim(),
        deepseekKey: document.getElementById("cfg-deepseek-key").value.trim(),
        cacheThumbnails: document.getElementById("cfg-cache-thumbs").checked,
        igUsername: document.getElementById("cfg-ig-username").value.trim().replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, "").slice(0, 30),
        keywordRules: document.getElementById("cfg-keyword-rules").value,
        gdriveClientId: driveClientId(document.getElementById("cfg-gdrive-client-id").value)
      }
    });
    if (!result?.ok) {
      alert(`設定儲存失敗：${result?.error || "未知錯誤"}`);
      return false;
    }
    return true;
  };
  document.getElementById("btn-save-cfg").onclick = async () => { if (await saveCfg()) await loadState(); };
  document.getElementById("btn-test-ai").onclick = async () => { if (!await saveCfg()) return; await chrome.runtime.sendMessage({ type: "TEST_AI" }); await loadState(); };
  setupDriveSettings();

  document.getElementById("btn-add-cat").onclick = async () => {
    const val = document.getElementById("new-cat-name").value.trim();
    if (!val) return;
    await chrome.runtime.sendMessage({ type: "ADD_CATEGORY", name: val });
    document.getElementById("new-cat-name").value = "";
    await loadState();
  };

  document.getElementById("category-delete-cancel").onclick = () => {
    document.getElementById("category-delete-modal").close();
  };
  document.getElementById("category-delete-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await confirmCategoryDeletion();
  });

  document.getElementById("btn-undo-del").onclick = async () => {
    if (!lastDeletedItems.length && !lastDeletedCategory) return;
    const result = await chrome.runtime.sendMessage({
      type: "RESTORE_BOOKMARKS",
      items: lastDeletedItems,
      categories: lastDeletedCategory ? [lastDeletedCategory] : [],
      replaceExisting: lastDeletedCategoryMode === "move"
    });
    if (!result?.ok) return;
    lastDeletedItems = [];
    lastDeletedCategory = null;
    lastDeletedCategoryMode = null;
    await loadState({ preserveGrid: true });
  };
  const buildDiagnosticReport = async () => {
    const manifest = chrome.runtime.getManifest();
    const settings = state.settings || {};
    const provider = settings.aiProvider || "gemini";
    const model = provider === "deepseek" ? (settings.deepseekModel || "deepseek-flash") : (settings.geminiModel || "gemini-3.5-flash-lite");
    const secrets = [settings.geminiKey, settings.deepseekKey, state.gdriveToken].filter(Boolean);
    const redact = value => {
      let text = String(value ?? "");
      for (const secret of secrets) {
        if (secret.length >= 4) {
          text = text.split(secret).join("[REDACTED]");
          text = text.split(encodeURIComponent(secret)).join("[REDACTED]");
        }
      }
      return text
        .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]")
        .replace(/sk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]")
        .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
        .replace(/([?&](?:key|api_key|access_token|token)=)[^&\s]+/gi, "$1[REDACTED]")
        .replace(/((?:api[_-]?key|access[_-]?token|gdriveToken|geminiKey|deepseekKey|token)\s*[:=]\s*["']?)[^"'&\s,;]+/gi, "$1[REDACTED]")
        .replace(/[\r\n]+/g, " ");
    };

    let storageStatus = "無法讀取";
    try {
      const bytes = await chrome.storage.local.getBytesInUse(null);
      storageStatus = `可讀取 (${bytes} bytes)`;
    } catch {
      storageStatus = "無法讀取";
    }
    let indexedDbStatus = "無法查詢";
    try {
      if (typeof indexedDB.databases === "function") {
        const databases = await indexedDB.databases();
        indexedDbStatus = databases.some(db => db.name === DB_NAME) ? "已建立" : "尚未建立";
      }
    } catch {
      indexedDbStatus = "無法查詢";
    }

    const rules = String(settings.keywordRules || "").split(/\r?\n/).filter(line => line.trim()).length;
    const diagnosticScopes = new Set(["DIAG", "IG", "X", "THREADS", "UI", "FILTER", "CLEANUP", "UNSAVE", "HEAL", "REPAIR"]);
    const allowlistedLogs = (Array.isArray(state.logs) ? state.logs : [])
      .filter((log) => diagnosticScopes.has(log.scope));
    const latestDiagnostic = allowlistedLogs.find((log) =>
      log.scope === "DIAG" && String(log.message || "").includes("Self-check complete"));
    const logs = allowlistedLogs
      .slice(0, 15)
      .map(log => redact(`[${log.ts || ""}] [${log.level || "INFO"}] [${log.scope || "SYS"}] ${log.message || ""}`));
    const report = [
      `=== ${manifest.name} v${manifest.version} 除錯診斷包 ===`,
      `時間: ${new Date().toISOString()}`,
      `環境狀態: AI 引擎=${provider}；模型=${model}；書籤數=${(state.bookmarks || []).length}；分類數=${(state.categories || []).length}；關鍵字規則=${rules}；Chrome Storage=${storageStatus}；縮圖 IndexedDB=${indexedDbStatus}；Drive Client ID=${settings.gdriveClientId ? "已設定" : "未設定"}；上次同步=${settings.lastDriveSync || "無"}`,
      `最新自我健檢: ${latestDiagnostic ? redact(latestDiagnostic.message) : "尚未執行"}`,
      "--- 最近 15 筆 Log ---",
      ...logs
    ].map(redact).join("\n");
    return report;
  };
  document.getElementById("btn-copy-log").onclick = async () => {
    await navigator.clipboard.writeText(await buildDiagnosticReport());
  };

  const healModal = document.getElementById("heal-modal");
  const healPlatform = document.getElementById("heal-platform");
  const healDetail = document.getElementById("heal-detail");
  const healSteps = [...document.querySelectorAll("#heal-steps span")];
  const healControls = ["heal-start", "heal-copy", "heal-reset", "heal-platform"].map(id => document.getElementById(id));
  const refreshHealPreview = async () => {
    const stored = await chrome.storage.local.get("selectorOverrides");
    const rules = stored.selectorOverrides?.[healPlatform.value];
    document.getElementById("heal-preview").textContent = rules && Object.keys(rules).length
      ? JSON.stringify(rules, null, 2) : "目前使用內建預設規則";
  };
  document.getElementById("btn-heal").onclick = async () => {
    await refreshHealPreview();
    healModal.showModal();
  };
  document.getElementById("heal-close").onclick = () => healModal.close();
  healPlatform.onchange = async () => {
    healSteps.forEach(step => { step.textContent = "—"; });
    healDetail.textContent = "";
    await refreshHealPreview();
  };
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "HEAL_PROGRESS" || !healModal.open) return;
    if (healSteps[message.step - 1]) healSteps[message.step - 1].textContent = message.status;
    healDetail.textContent = message.detail;
  });
  document.getElementById("heal-start").onclick = async () => {
    healSteps.forEach(step => { step.textContent = "—"; });
    healControls.forEach(control => { control.disabled = true; });
    healDetail.textContent = "診斷中；去隱私 DOM 骨架將傳送至已設定的 AI 引擎。";
    try {
      const result = await chrome.runtime.sendMessage({ type: "HEAL_RUN", platform: healPlatform.value });
      if (!result?.ok) healDetail.textContent = `修復失敗：${result?.error || "未知錯誤"}`;
      await refreshHealPreview();
      await loadState();
    } catch (error) {
      healDetail.textContent = `修復失敗：${error.message}`;
    } finally {
      healControls.forEach(control => { control.disabled = false; });
    }
  };
  document.getElementById("heal-copy").onclick = async () => {
    try {
      const result = await chrome.runtime.sendMessage({ type: "HEAL_SKELETON", platform: healPlatform.value });
      if (!result?.ok) throw new Error(result?.error || "無法擷取 DOM 骨架");
      await navigator.clipboard.writeText(`${await buildDiagnosticReport()}\n--- Privacy-scrubbed DOM skeleton ---\n${JSON.stringify(result.skeleton, null, 2)}`);
      healDetail.textContent = "診斷包已複製。";
    } catch (error) { healDetail.textContent = `複製失敗：${error.message}`; }
  };
  document.getElementById("heal-reset").onclick = async () => {
    try {
      const result = await chrome.runtime.sendMessage({ type: "HEAL_RESET", platform: healPlatform.value });
      if (!result?.ok) throw new Error(result?.error || "無法還原");
      await refreshHealPreview();
      healDetail.textContent = "已還原預設規則。";
    } catch (error) { healDetail.textContent = `還原失敗：${error.message}`; }
  };
  document.getElementById("btn-clear-log").onclick = async () => { await chrome.runtime.sendMessage({ type: "CLEAR_LOGS" }); await loadState(); };

  document.getElementById("btn-export-json").onclick = () => {
    const blob = new Blob([JSON.stringify({ categories: state.categories, bookmarks: state.bookmarks }, null, 2)], { type: "application/json" });
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u; a.download = `xt_bookmarks_${new Date().toISOString().slice(0, 10)}.json`; a.click();
    URL.revokeObjectURL(u);
  };
  document.getElementById("btn-export-md").onclick = () => downloadMarkdown(state.bookmarks, `xt_bookmarks_${new Date().toISOString().slice(0, 10)}.md`);

  const fileInput = document.getElementById("file-import");
  document.getElementById("btn-import").onclick = () => fileInput.click();
  fileInput.onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    await chrome.runtime.sendMessage({ type: "IMPORT_BACKUP", data: JSON.parse(await f.text()) });
    fileInput.value = "";
    await loadState();
  };

  document.getElementById("filter-search").addEventListener("input", resetAndRenderCards);
  document.querySelectorAll(".platform-filter").forEach((button) => {
    button.addEventListener("click", async () => {
      activePlatform = button.dataset.platform;
      document.querySelectorAll(".platform-filter").forEach((filterButton) => {
        const selected = filterButton === button;
        filterButton.classList.toggle("active", selected);
        filterButton.setAttribute("aria-pressed", String(selected));
      });
      lastClickedIndex = -1;
      await resetAndRenderCards();
      const labels = { all: "All", x: "X", threads: "Threads", instagram: "IG" };
      await chrome.runtime.sendMessage({
        type: "LOG_EVENT",
        scope: "FILTER",
        level: "INFO",
        message: `Platform filter: ${labels[activePlatform] || "All"}`
      });
    });
  });
  const sortSelect = document.getElementById("sort-mode");
  sortSelect.addEventListener("change", async () => {
    sortMode = SORT_MODES.has(sortSelect.value) ? sortSelect.value : "newest";
    sortSelect.value = sortMode;
    document.getElementById("btn-reshuffle").style.display = sortMode === "random" ? "inline-block" : "none";
    if (sortMode === "random") reconcileRandomOrder(state.bookmarks, true);
    lastClickedIndex = -1;
    await chrome.storage.local.set({ [SORT_STORAGE_KEY]: sortMode });
    await resetAndRenderCards();
    await logSortChange();
  });
  document.getElementById("btn-reshuffle").onclick = async () => {
    reconcileRandomOrder(state.bookmarks, true);
    lastClickedIndex = -1;
    await resetAndRenderCards();
    await logSortChange();
  };

  // Category Toolbar Actions
  document.getElementById("btn-sel-all-cat").onclick = () => {
    currentFiltered.forEach((b) => selectedIds.add(b.id));
    syncCardSelectionVisuals();
    updateBulkBar();
  };
  document.getElementById("btn-sel-none").onclick = () => {
    selectedIds.clear();
    syncCardSelectionVisuals();
    updateBulkBar();
  };
  document.getElementById("btn-apply-rules").onclick = async () => {
    if (!await saveCfg()) return;
    await chrome.runtime.sendMessage({ type: "APPLY_RULES_TO_CATEGORY", category: activeCat });
    await loadState();
  };
  document.getElementById("btn-ai-sort-cat").onclick = async () => {
    const targets = selectedIds.size
      ? state.bookmarks.filter((b) => selectedIds.has(b.id))
      : currentFiltered;
    if (!targets.length) return;
    if (!confirm(`確定要使用關鍵字與 AI 批次整理這 ${targets.length} 則書籤嗎？`)) return;
    if (!await saveCfg()) return;
    for (let i = 0; i < targets.length; i += 15) {
      const res = await chrome.runtime.sendMessage({
        type: "AI_CLASSIFY_BATCH",
        items: targets.slice(i, i + 15),
        overwriteExisting: true
      });
      if (!res?.ok) break;
    }
    selectedIds.clear();
    updateBulkBar();
    await loadState();
  };
  document.getElementById("btn-del-selected").onclick = performDeleteSelected;

  // Capsule actions
  document.getElementById("btn-bulk-move").onclick = async () => {
    const result = await chrome.runtime.sendMessage({
      type: "BULK_MOVE_CATEGORY",
      ids: [...selectedIds],
      category: document.getElementById("bulk-target-cat").value
    });
    if (!result?.ok) return;
    selectedIds.clear();
    updateBulkBar();
    await loadState({ preserveGrid: true });
  };
  document.getElementById("btn-bulk-md").onclick = () => downloadMarkdown(
    selectedIds.size ? state.bookmarks.filter((b) => selectedIds.has(b.id)) : currentFiltered,
    "xt_selected_bookmarks.md");

  const capsule = document.getElementById("capsule");
  const capsuleHandle = document.getElementById("capsule-handle");
  const capsuleDrawer = capsule.querySelector(".capsule-drawer");
  let capsuleTimer;
  let capsuleHovered = false;
  const capsuleInputFocused = () => capsule.contains(document.activeElement) &&
    document.activeElement.matches("select, input");
  const setCapsuleExpanded = (expanded) => {
    capsule.classList.toggle("expanded", expanded);
    capsuleDrawer.inert = !expanded;
    capsuleHandle.setAttribute("aria-expanded", String(expanded));
    capsuleHandle.setAttribute("aria-label", expanded ? "收合更多工具" : "展開更多工具");
  };
  const scheduleCapsuleCollapse = () => {
    clearTimeout(capsuleTimer);
    capsuleTimer = setTimeout(() => {
      if (!capsuleHovered && !capsuleInputFocused()) setCapsuleExpanded(false);
    }, 280);
  };
  capsule.addEventListener("mouseenter", () => {
    capsuleHovered = true;
    clearTimeout(capsuleTimer);
    capsuleTimer = setTimeout(() => setCapsuleExpanded(true), 140);
  });
  capsule.addEventListener("mouseleave", () => {
    capsuleHovered = false;
    scheduleCapsuleCollapse();
  });
  capsule.addEventListener("focusin", (event) => {
    if (event.target.matches("select, input")) {
      clearTimeout(capsuleTimer);
      setCapsuleExpanded(true);
    }
  });
  capsule.addEventListener("focusout", () => {
    if (!capsuleHovered) scheduleCapsuleCollapse();
  });
  capsuleHandle.onclick = () => {
    clearTimeout(capsuleTimer);
    setCapsuleExpanded(!capsule.classList.contains("expanded"));
  };

  // Sticky header: log drawer, offsets, dedup, scroll-top
  const logToggle = document.getElementById("btn-log-toggle");
  const logDrawer = document.getElementById("log-drawer");
  logToggle.onclick = () => {
    const open = logDrawer.classList.toggle("open");
    logToggle.textContent = open ? "▾" : "▸";
    logToggle.setAttribute("aria-expanded", String(open));
    syncStickyOffsets();
  };
  const stickyHead = document.getElementById("sticky-head");
  if (typeof ResizeObserver === "function") new ResizeObserver(syncStickyOffsets).observe(stickyHead);
  window.addEventListener("resize", syncStickyOffsets);
  syncStickyOffsets();

  document.getElementById("btn-dedup").onclick = async () => {
    const res = await chrome.runtime.sendMessage({ type: "DEDUP_BOOKMARKS" });
    if (!res?.ok) return showToast("去重失敗，請查看日誌。");
    showToast(res.removed ? `已移除 ${res.removed} 則重複書籤` : "沒有發現重複書籤");
    await loadState({ preserveGrid: true });
  };

  const scrollTopBtn = document.getElementById("btn-scroll-top");
  scrollTopBtn.onclick = () => window.scrollTo({ top: 0, behavior: "smooth" });
  const toggleScrollTop = () => scrollTopBtn.classList.toggle("show", window.scrollY > 300);
  window.addEventListener("scroll", toggleScrollTop, { passive: true });
  toggleScrollTop();

  // Delayed (450ms) glass tooltips
  const tip = document.createElement("div");
  tip.className = "xt-tip";
  document.body.appendChild(tip);
  let tipTimer = null;
  const hideTip = () => { clearTimeout(tipTimer); tip.classList.remove("show"); };
  document.querySelectorAll("[data-tip-title]").forEach((el) => {
    el.addEventListener("mouseenter", () => {
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => {
        tip.innerHTML = "";
        const title = document.createElement("strong");
        title.textContent = el.dataset.tipTitle;
        const desc = document.createElement("div");
        desc.textContent = el.dataset.tipDesc || "";
        const hint = document.createElement("em");
        hint.textContent = el.dataset.tipHint || "";
        tip.append(title, desc, hint);
        const rect = el.getBoundingClientRect();
        tip.classList.add("show");
        const width = tip.offsetWidth;
        tip.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2))}px`;
        tip.style.top = `${rect.bottom + 8}px`;
      }, 450);
    });
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("click", hideTip);
  });
  window.addEventListener("scroll", hideTip, { passive: true });
});

async function logSortChange() {
  const res = await chrome.runtime.sendMessage({
    type: "LOG_SORT",
    mode: sortMode,
    count: currentFiltered.length
  });
  if (res?.ok && Array.isArray(res.logs)) {
    state.logs = res.logs;
    renderLogs();
  }
}
