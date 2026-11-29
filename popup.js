document.addEventListener("DOMContentLoaded", async () => {
  const ping = await chrome.runtime.sendMessage({ type: "PING" });
  const st = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  document.getElementById("popup-stat").textContent =
    ping?.ok ? `背景休眠省電中｜已收錄 ${st?.bookmarks?.length || 0} 筆・${st?.categories?.length || 0} 分類` : "背景引擎未回應";

  document.getElementById("btn-open-dash").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  document.getElementById("btn-open-saved").onclick = () => chrome.runtime.sendMessage({ type: "OPEN_SAVED_TAB" });
  document.getElementById("btn-open-x-bm").onclick = () => chrome.runtime.sendMessage({ type: "OPEN_X_BOOKMARKS_TAB" });
});
