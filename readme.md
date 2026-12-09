# X · Threads · IG 智慧書籤管家

<p>
  <img alt="Vibe Coding" src="https://img.shields.io/badge/Built%20with-Vibe%20Coding-8b5cf6?style=flat-square" />
  <img alt="Chrome Extension" src="https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-38bdf8?style=flat-square" />
  <img alt="Version" src="https://img.shields.io/badge/Version-2.8.26-0284c7?style=flat-square" />
  <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" />
</p>

一款專為 **X (Twitter)**、**Threads** 與 **Instagram** 打造的跨平台社群書籤管理 Chrome / Edge 擴充功能。整合 **Google Gemini / DeepSeek 雙 AI 引擎自動分類**、**IndexedDB 輕量 480px WebP 縮圖快取**、**Google Drive 一鍵雙向同步**、**兩段式異常書籤自動修復**與 **AI 選擇器自癒**，讓你把散落各平台的收藏統一整理成高可讀性的個人知識庫。

* **Chrome 線上應用程式商店**：[X · Threads · IG 智慧書籤管家](https://chromewebstore.google.com/detail/fohcokagajgodpffdcnocfocdnibmgjl?utm_source=item-share-cb)

* **完全新手教學**：請見 [新手入門指南（user_guide.md）](https://github.com/ddt442/X_Threads_AI_Bookmark_Manager/blob/main/user_guide.md)（含 API 申請測試、一鍵同步、日常收藏與舊書籤補抓）

* **適用瀏覽器**：Google Chrome、Microsoft Edge（Manifest V3）

* **獨立儲存庫與本機根目錄**：[ddt442/X_Threads_AI_Bookmark_Manager](https://github.com/ddt442/X_Threads_AI_Bookmark_Manager)；`D:\Code\X_Threads_AI_Bookmark_Manager\X_Threads_AI_Bookmark_Manager`

## ✨ 關於本專案：Vibe Coding 實戰成果

這個擴充功能是全程透過 **Vibe Coding（與 AI 深度協作設計、除錯、視覺原型對齊與迭代）** 打造並成功上架 Chrome Web Store 的開源作品。從最初解決自己跨平台書籤散落各處的痛點出發，透過「需求對話 → 互動介面原型對齊 → 實機除錯與自動化健檢」的循環一路演進到 **v2.8.26**。如果你也對 Vibe Coding 或瀏覽器擴充功能開發有興趣，歡迎 Fork、開 Issue 或一起交流！

## 核心特色

* **三平台零風控收錄與舊書籤補抓**：

  * **X**：支援 `/i/history` 與 `/i/bookmarks` 補抓，脫離脆弱的 `data-testid` 改採結構化解析，並內建連續已存／連續 3 次空捲自動煞車；詳情頁 `/status/<id>` 在永久連結延遲出現時會安全補回主貼文身分，並保留回覆／引用邊界與診斷警告。

  * **Threads**：支援 `/saved` 與 `/saved/folder/<id>` 補抓、多資料夾一次掃描、多段串文拼接；可預設直接繼承 Threads 原生資料夾名稱為分類並跳過 AI／關鍵字重分類，自動清除 `回覆<author>......` 雜訊並解析讚數／瀏覽數熱度。

  * **Instagram**：採用 MAIN world 被動攔截珍藏 API（零額外請求）＋珍藏頁記憶體緩衝（免 F5）＋ `/reels/` 網址正規化。

  * **原站取消收藏同步**：在原站取消收藏時直接放行，同步移除本地書籤並透過 `deletedKeys` 防止同步復活。

* **雙 AI 引擎動態選單＋本機前置規則**：支援 **Google Gemini**（`gemini-3.5-flash-lite`、`gemini-3.8-flash`）與 **DeepSeek**（`deepseek-flash`、`deepseek-v4-pro`、`deepseek-chat`）並支援自訂模型；先跑本機關鍵字／作者規則，未命中再交由 **「🤖 AI 整理」** 分類，省時又省 Token。

* **極簡深淺雙模介面與垂直手風琴工具列**：

  * 自動跟隨系統深／淺色模式（`prefers-color-scheme`），深色模式採極簡 Zinc 質感配色。

  * **雙層霧面玻璃手風琴工具列（v2.8.20）**：採 CSS Grid `grid-template-rows: 0fr -> 1fr` 垂直展開，游標移入 `140ms` 自動展開、移開 `280ms` 收合，操作分類／排序選單時自動鎖定不誤關，徹底消除窄視窗按鈕溢出。

  * **等高 Bento 卡片牆**：無感無限捲動、內文 4 行截斷搭配 **Read more** 閱讀彈窗、支援 `Shift + 點擊` 區間連選，刪除或移動卡片時**就地更新 DOM** 不跳回頂端。

* **IndexedDB 輕量縮圖快取與原圖下載**：收錄當下即時轉存 480px WebP 迷你縮圖至 IndexedDB（徹底避免 IG / Threads CDN 簽章過期破圖），並自動過濾作者頭貼與介面小圖示。

* **兩段式異常修復與安全佇列**：內建 **「🔧 修復異常 / 異常檢視」**，Stage 1 快速解析失敗時自動升級 Stage 2 背景分頁實時重抓（無封面的影片會 seek `0.5s` 擷取畫面），支援依原因篩選並每 20 則自動冷卻 45 秒防風控。

* **頁面內浮動霧面玻璃分類膠囊（X / Threads）**：點原站書籤按鈕後，以緊湊單列膠囊提供 **「⚡ 快速儲存」** 自動分類；游標移入或點 **「選分類 ▾」** 展開分類抽屜，也可直接新增分類並建立儲存。Threads 選分類後會以最佳努力方式同步至同名原生資料夾，若原站未顯示選擇器則靜默略過且不影響收藏。點擊膠囊外、按 `Escape` 或 **「✕」** 可關閉；輸入框或選單有焦點時不會因外部點擊意外關閉。膠囊會依書籤按鈕位置自動向上翻轉並限制在視窗內，不推動頁面捲動。

* **AI 選擇器自癒（Self-Healing）**：當 X / Threads / IG 前端改版導致擷取異常時，可透過 **「🩹 AI 自癒」** 進行去隱私 DOM 骨架採樣、AI 產出 JSON 選擇器並經沙盒驗證後熱套用（免重載插件，隨時可還原預設）。Threads 也支援以 `[data-pressable-container="true"]` 辨識貼文容器。

* **完整清理與一鍵雲端同步**：

  * **☁️ Google Drive 一鍵雙向同步（v2.8.21）**：已內建預設公開 OAuth Client ID，一般使用者免建專案即可一鍵授權同步（僅採 `drive.file` 最小權限讀寫 `xt_bookmarks_sync.json`）；進階 OAuth 設定收於預設折疊區。

  * **🧹 陳舊書籤清理與同步取消收藏**：依原貼文發布日篩選超過 6 個月 / 1 年 / 2 年的書籤，可勾選以單一背景分頁低速排隊（每批最多 20 筆）同步取消原站收藏。

  * **🧬 一鍵去重 & JSON / Markdown 匯出匯入**：支援整庫 JSON 備份還原，或將指定分類／已選書籤匯出成 Markdown 筆記。

* **14 項自我健檢與脫敏診斷包**：頂部可展開統一英文 Monospace 即時日誌，搭配 **「🛠️ 自我健檢」**（涵蓋 14 項核心模組檢查）與 **「📋 複製診斷包」**（Allowlist 脫敏保護 API Key）。

* **自訂分類維護與 Variant B 雙色漸層互動效果（v2.8.22）**：自訂分類列的 **「−」** 可選擇將書籤移至其他分類後刪除，或確認連同分類內書籤一起刪除；完成後可按 **「↩️ 復原刪除」** 一鍵還原。「全部書籤」保持受保護。互動控制項與卡片使用支援深淺色模式的 Variant B 天藍 `#38bdf8` 至靛藍 `#818cf8` 雙色漸層邊框。

## 安裝方式

### 方式一：從 Chrome 線上應用程式商店安裝（推薦）

直接前往 [Chrome Web Store 商店頁面](https://chromewebstore.google.com/detail/fohcokagajgodpffdcnocfocdnibmgjl?utm_source=item-share-cb) 點擊「加到 Chrome」（Microsoft Edge 同樣支援直接安裝）。

### 方式二：開發者模式本機載入

1. 下載或 Clone 本專案至本機。

2. 在瀏覽器網址列輸入 `chrome://extensions/`（Edge 請輸入 `edge://extensions/`）。

3. 開啟右上角 **「開發人員模式」**。

4. 點擊 **「載入未封裝項目」**，選擇專案資料夾即可完成安裝。

## 快速上手

第一次使用請直接看步驟清楚的 👉 [**新手入門指南（user_guide.md）**](https://github.com/ddt442/X_Threads_AI_Bookmark_Manager/blob/main/user_guide.md)，裡面包含：

1. 釘選圖示與開啟書籤牆儀表板

2. Google Gemini / DeepSeek API Key 申請、預設模型選擇與連線測試

3. Google Drive 一鍵雙向同步設定

4. 日常收藏與三平台舊書籤補抓、分類整理流程

## 專案檔案結構

```
X_Threads_AI_Bookmark_Manager/
├── manifest.json               # Manifest V3 設定與權限宣告
├── background.js               # 背景 Service Worker（儲存、AI API、Drive 同步、佇列與 Log）
├── content.js                  # X / Threads / IG 內容腳本與懸浮收藏氣泡
├── instagram_main.js           # Instagram MAIN world 資料攔截腳本
├── instagram_normalize.js      # Instagram 貼文與媒體格式正規化
├── backfill_utils.js           # 各平台歷史書籤補抓工具
├── repair_utils.js             # 兩段式異常書籤偵測與背景重抓修復工具
├── bookmark_cleanup_utils.js   # 書籤文字清理、實體解碼與過期判定
├── selector_healer.js          # AI 選擇器自癒引擎與規則熱套用
├── capsule_utils.js            # 頁面內分類膠囊圖示與視窗防裁切定位
├── dashboard.html / .css / .js # 書籤牆主儀表板介面與互動邏輯
├── popup.html / popup.js       # 瀏覽器工具列彈出視窗
├── icons/                      # 擴充功能圖示（16 / 48 / 128px）
├── readme.md                   # 專案說明
└── user_guide.md               # 新手入門指南

```

## 權限與隱私說明

本擴充功能**不包含任何第三方追蹤器或開發者後端伺服器**，所有書籤、縮圖與 API Key 皆儲存於你的本機瀏覽器（`chrome.storage` / IndexedDB）或你自行授權的個人 Google Drive（僅 `drive.file` 權限）。

| 權限 | 用途說明 | 
| ----- | ----- | 
| `storage` / `unlimitedStorage` | 儲存書籤資料、分類規則、設定與 IndexedDB 縮圖快取 | 
| `tabs` / `windows` | 開啟儀表板／獨立視窗，以及在背景分頁進行異常書籤安全重抓與清理排隊 | 
| `downloads` | 支援書籤原圖下載與 JSON / Markdown 匯出 | 
| `identity` | 進行 Google Drive OAuth 2.0 授權同步 | 
| 網站主機權限 | 僅存取 X、Threads、Instagram 與對應圖片 CDN，以及使用者選擇的 Gemini / DeepSeek / Google API | 

## 近期更新亮點

* **v2.8.26**：Threads 補抓支援 `/saved/folder/<id>`、側邊欄資料夾辨識與全部資料夾掃描，並可預設繼承原生資料夾分類；日常選分類後會嘗試同步 Threads 原生資料夾。同步加固 X `/status/<id>` 詳情頁的延遲永久連結 fallback 與 `[WARN] [X]` 診斷。

* **v2.8.25**：設定中的頁面內分類膠囊可選擇預設「跟隨原貼文、滾出畫面才消失」，或「一捲動就自動收合」；設定立即儲存在本機。輸入框或選單有焦點時不會因捲動誤關，仍可使用 `Escape` 或 **「✕」** 關閉。

* **v2.8.24**：改善 X / Threads 頁面內浮動分類膠囊的關閉操作，支援點擊或觸碰膠囊外、按 `Escape` 或點 **「✕」** 關閉；輸入框與選單焦點鎖定、原站取消收藏放行及頁面捲動位置皆維持正常。

* **v2.8.23**：X / Threads 收藏後改用可自動向上翻轉的浮動霧面玻璃分類膠囊；Threads AI 自癒新增 `[data-pressable-container="true"]` 貼文容器辨識，並加強隱私脫敏骨架、選擇器驗證與失敗診斷。

* **v2.8.21**：Google Drive 同步改為預設一鍵連結（進階 OAuth 設定預設折疊並支援還原預設）；自我健檢擴充至 **14 項全綠燈通過（14 PASS, 0 WARN, 0 FAIL）**，X 補抓與 AI 分類流程實測穩定入庫。

* **v2.8.20**：工具列升級為**雙層絲滑手風琴抽屜（Vertical Glass Accordion）**，徹底解決中寬度視窗橫向溢出問題，並支援游標懸停展開與下拉選單焦點鎖定。

* **v2.8.19**：優化 `hasTruncatedText()` 與 Threads 回覆框雜訊過濾，消除正常貼文的「異常內文」誤判，並修正分類膠囊斷行。

* **v2.8.18**：新增異常書籤專屬篩選檢視與分批自動冷卻修復佇列（實測批次修復 107/107 通過）。

### Chrome Web Store 打包提醒

準備上傳 Chrome Web Store 時，請使用 `pack_store_zip.py` 打包擴充功能執行所需檔案；打包會排除 `.git`、`tests`、`package.json`、`package-lock.json`、`.gitignore`、`.gitattributes`、`LICENSE` 及所有 `.md` 檔案。

## License

本專案採用 [MIT License](https://www.google.com/search?q=https://github.com/ddt442/X_Threads_AI_Bookmark_Manager/blob/main/LICENSE) 開源授權。
