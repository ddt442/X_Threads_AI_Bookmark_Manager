# X · Threads · IG 智慧書籤管家

<p>
  <img alt="Vibe Coding" src="https://img.shields.io/badge/Built%20with-Vibe%20Coding-8b5cf6?style=flat-square" />
  <img alt="Manifest V3" src="https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-38bdf8?style=flat-square" />
  <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" />
</p>

一款專為 **X (Twitter)**、**Threads** 與 **Instagram** 打造的跨平台社群書籤管理 Chrome / Edge 擴充功能。整合 **Google Gemini / DeepSeek 雙 AI 引擎自動分類**、**IndexedDB 輕量縮圖快取**、**Google Drive 雙向同步**、**異常書籤分批自動修復**與 **AI 選擇器自癒**，讓你把散落各平台的收藏統一整理成高可讀性的個人知識庫。

- **Chrome 線上應用程式商店**：[X · Threads · IG 智慧書籤管家](https://chromewebstore.google.com/detail/fohcokagajgodpffdcnocfocdnibmgjl)
- **完全新手教學**：請見 [新手入門指南（user_guide.md）](./user_guide.md)（含 API 申請測試、日常收藏與舊書籤補抓）
- **適用瀏覽器**：Google Chrome、Microsoft Edge（Manifest V3）

## ✨ 關於本專案：Vibe Coding 實戰成果

這個擴充功能是全程透過 **Vibe Coding（與 AI 深度協作設計、除錯、視覺原型對齊與迭代）** 打造並成功上架 Chrome Web Store 的開源作品。從最初解決自己跨平台書籤散落各處的痛點出發，透過「需求對話 → 互動介面原型對齊 → 實機除錯與自動化健檢」的循環一路演進到 v2.8.x。如果你也對 Vibe Coding 或瀏覽器擴充功能開發有興趣，歡迎 Fork、開 Issue 或一起交流！

## 核心特色

- **三平台即時收藏與舊書籤補抓**：瀏覽 X、Threads、Instagram 時自動攔截收藏並掛載補抓氣泡，也支援從儀表板點擊 **「📥 補抓書籤」** 前往各平台收藏頁一次補抓歷史書籤。
- **雙 AI 引擎自動分類＋關鍵字規則**：支援 **Google Gemini** 與 **DeepSeek**（可指定自訂模型），可先用 **「⚡ 套用關鍵字」** 快速歸類常見主題，再交由 **「🤖 AI 整理」** 批次智慧分類，省時又省 Token。
- **極簡深淺雙模介面與絲滑工具列**：
  - 自動跟隨系統深／淺色模式（`prefers-color-scheme`），深色模式採極簡 Zinc 質感配色。
  - **雙層手風琴懸浮工具列**：游標移上自動展開進階篩選、批次搬移、AI 整理與排序，移開自動收合，操作下拉選單時自動鎖定不誤關。
  - **統一高度卡片牆**：每張書籤固定版面比例、內文 4 行截斷搭配 **Read more** 全文閱讀視窗，刪除或移動卡片時**就地更新 DOM**，不清空重繪、不跳回頂端。
- **IndexedDB 輕量縮圖與原圖下載**：自動過濾作者頭貼與介面小圖示，精準擷取貼文實圖與影片封面並快取至 IndexedDB，瀏覽數百則書籤依然順暢，卡片底部支援一鍵下載原圖或開啟原貼文。
- **異常書籤檢視與安全佇列修復**：內建 **「🔧 修復異常 / 異常檢視」**，自動標記缺縮圖、異常內文、誤抓頭貼與破圖書籤，支援依原因篩選並以低速安全佇列（每 20 則自動冷卻防限流）在背景分頁重抓修復。
- **AI 選擇器自癒（Self-Healing）**：當 X / Threads / IG 前端改版導致擷取異常時，可透過 **「🩹 AI 自癒」** 面板讓 AI 分析即時 DOM 並熱套用新規則，免等更新即可恢復運作。
- **完整清理、備份與跨裝置同步**：
  - **🧬 一鍵去重**：自動比對相同網址或相同作者與內文前 50 字，保留最新且資料最完整的一筆。
  - **🧹 過期清理**：依門檻（超過 6 個月 / 1 年 / 2 年）篩選陳舊書籤批次清理。
  - **☁️ Google Drive 雙向同步**：透過你自己的 Google OAuth Client ID 將書籤與分類同步至個人雲端硬碟。
  - **JSON / Markdown 匯出匯入**：支援整庫 JSON 備份還原，或將特定分類／已選書籤匯出成 Markdown 筆記。
- **置頂即時日誌與自我健檢**：頂部可展開英文 Monospace 即時日誌，搭配 **「🛠️ 自我健檢」** 與 **「📋 複製診斷包」**，一鍵檢查儲存空間、設定與各平台腳本狀態。

## 安裝方式

### 方式一：從 Chrome 線上應用程式商店安裝（推薦）
直接前往 [Chrome Web Store 商店頁面](https://chromewebstore.google.com/detail/fohcokagajgodpffdcnocfocdnibmgjl) 點擊「加到 Chrome」（Microsoft Edge 同樣支援直接安裝）。

### 方式二：開發者模式本機載入
1. 下載或 Clone 本專案至本機。
2. 在瀏覽器網址列輸入 `chrome://extensions/`（Edge 請輸入 `edge://extensions/`）。
3. 開啟右上角 **「開發人員模式」**。
4. 點擊 **「載入未封裝項目」**，選擇專案資料夾即可完成安裝。

## 快速上手

第一次使用請直接看步驟清楚的 👉 **[新手入門指南（user_guide.md）](./user_guide.md)**，裡面包含：
1. 釘選圖示與開啟書籤牆儀表板
2. Google Gemini / DeepSeek API Key 申請、填寫與連線測試
3. 日常在 X / Threads / IG 一鍵收藏的方式
4. 補抓三平台歷史舊書籤與 AI 批次分類整理

## 專案檔案結構

```text
X_Threads_AI_Bookmark_Manager/
├── manifest.json             # Manifest V3 設定與權限宣告
├── background.js             # 背景 Service Worker（儲存、AI API、Drive 同步、佇列與 Log）
├── content.js                # X / Threads / IG 內容腳本與懸浮收藏氣泡
├── instagram_main.js         # Instagram MAIN world 資料攔截腳本
├── instagram_normalize.js    # Instagram 貼文與媒體格式正規化
├── backfill_utils.js         # 各平台歷史書籤補抓工具
├── repair_utils.js           # 異常書籤偵測與背景重抓修復工具
├── bookmark_cleanup_utils.js # 書籤文字清理、實體解碼與過期判定
├── selector_healer.js        # AI 選擇器自癒引擎與規則熱套用
├── dashboard.html / .css / .js # 書籤牆主儀表板介面與互動邏輯
├── popup.html / popup.js     # 瀏覽器工具列彈出視窗
├── icons/                    # 擴充功能圖示（16 / 48 / 128px）
├── readme.md                 # 專案說明
└── user_guide.md             # 新手入門指南
```

## 權限與隱私說明

本擴充功能**不包含任何第三方追蹤器或開發者後端伺服器**，所有書籤、縮圖與 API Key 皆儲存於你的本機瀏覽器（`chrome.storage` / IndexedDB）或你自行授權的個人 Google Drive。

| 權限 | 用途說明 |
| :--- | :--- |
| `storage` / `unlimitedStorage` | 儲存書籤資料、分類規則、設定與大量縮圖快取 |
| `tabs` / `windows` | 開啟儀表板／獨立視窗，以及在背景分頁進行異常書籤安全重抓 |
| `downloads` | 支援書籤原圖下載與 JSON / Markdown 匯出 |
| `identity` | 進行 Google Drive OAuth 2.0 授權同步 |
| 網站主機權限 | 僅存取 X、Threads、Instagram 與對應圖片 CDN，以及使用者選擇的 Gemini / DeepSeek / Google API |

## 近期更新亮點

- **v2.8.20**：工具列升級為**雙層絲滑手風琴抽屜（Vertical Glass Accordion）**，徹底解決中寬度視窗橫向溢出問題，並支援游標懸停展開與下拉選單焦點鎖定。
- **v2.8.19**：優化 `hasTruncatedText()` 與 Threads 回覆框雜訊過濾，消除正常貼文的「異常內文」誤判，並修正分類膠囊斷行。
- **v2.8.18**：新增異常書籤專屬篩選檢視與分批自動冷卻修復佇列（實測批次修復 107/107 通過）。
- **v2.8.17**：補齊診斷包 `[REPAIR]` 日誌輸出與 Threads 內頁多層備援擷取，自我健檢全數通過。

## License

本專案採用 [MIT License](./LICENSE) 開源授權。
