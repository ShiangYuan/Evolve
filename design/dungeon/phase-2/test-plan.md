# 階段 2 測試計畫：後端與商店

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.3 |
| 狀態 | 已確認 |
| 依據 | `sa.md` v0.4、`sd.md` v0.3 |

## 1. 測試策略

| 層級 | 對象 | 工具 | 何時跑 |
| --- | --- | --- | --- |
| 前端單元與狀態 | `core.js`（新增台灣時間）、`state.js`、`net.js`（假的 fetch） | `npm test`（階段 1 的執行器） | 每次提交前 |
| 伺服器 API | Worker 與 Ledger Durable Object，在本機的 workerd 執行，不需 Cloudflare 帳號 | `cd server && npm test`（vitest + `@cloudflare/vitest-pool-workers`） | 每次提交前 |
| 整合測試 | 建置後的遊戲 + 本機 `wrangler dev` | Playwright（沿用 `test/it/`，新增 `dungeon-online.it.mjs`） | 推上 PR 前 |
| 部署後冒煙 | 正式 Worker + GitHub Pages | 指令列腳本（建立測試帳號、買、領、刪） | 每次部署後 |
| 手動試玩 | 兩個瀏覽器、兩個帳號 | 你的瀏覽器 | 階段 2 完成時 |

原則：

- 每條 SA 驗收條件至少對應一個案例（第 3 節）。
- 伺服器測試每個案例都用新的 Durable Object，互不影響。
- 時間用可注入的時鐘（`now()` 參數），測跨日、跨週與逐層揭曉不必等待。

## 2. 測試案例

### 2.1 前端單元與狀態

| 編號 | 案例 | 預期 |
| --- | --- | --- |
| UT-TW-1 | `dayKeyTW` 在 UTC 15:59 與 16:00 | 分別是當天與隔天（台灣 23:59 與 00:00） |
| UT-TW-2 | `weekKeyTW` 在台灣週日 23:59 與週一 00:00 | 週次不同 |
| ST-NET-1 | 假 fetch 逾時 | `online=false`，本地資料不變 |
| ST-NET-2 | 假 fetch 回 422 | 回傳錯誤代碼，本地不變 |
| ST-MIG-1 | 未匯入的存檔建立帳號 | 請求帶 `migrate`；成功後本地幣與素材歸零、`migrated` 有值 |
| ST-MIG-2 | 已匯入的存檔再建立帳號 | 請求不帶 `migrate` |
| ST-ITM-1 | 領取回傳兩件道具 | 本地卡片 +2，ID 記入 `claimedItems` |
| ST-ITM-2 | 同一回應套用兩次 | 卡片只加一次 |
| ST-SPD-1 | 升級職業，伺服器拒絕 | 本地職業等級不變 |
| ST-SPD-2 | 升級職業，伺服器成功 | 本地職業等級 +1 |
| ST-CARD-1 | 小加速卡名稱 | 顯示「15 分鐘」，不是「0 小時」 |

### 2.2 伺服器 API

| 編號 | 案例 | 預期 |
| --- | --- | --- |
| SV-ACC-1 | 建立帳號 | 201，回傳帳號 ID 與密鑰，名稱為「冒險者 #四位數字」 |
| SV-ACC-2 | 同一 IP 當天第 6 次建立 | 429 `signup_limit`；隔天可建立 |
| ST-UNL-5 | 建立帳號失敗時解鎖 | 回傳失敗，質粒不變、`unlocked` 仍為 false |
| SV-ACC-7 | 帳號總數達上限 | 429 `signup_limit`；管理者調高後可建立 |
| SV-ACC-8 | 同一 `reqId` 建立兩次 | 只建一個帳號，兩次回應相同 |
| SV-ACC-3 | 名稱 1 字或 17 字 | 400 `name_invalid` |
| SV-ACC-4 | 錯誤的密鑰 | 401 `auth_invalid` |
| SV-ACC-5 | 停用帳號後任何請求 | 403 `disabled` |
| SV-ACC-6 | 資料庫只存雜湊 | 資料表內找不到密鑰明文 |
| SV-MIG-1 | 建立時匯入 120 幣、5 手冊 | 錢包相同，一筆 `migrate` 交易 |
| SV-MIG-2 | 匯入 999999 幣 | 以上限 10000 匯入 |
| SV-WAL-1 | 任意操作序列後 | 交易紀錄加總等於錢包 |
| SV-WAL-2 | 同一 `reqId` 購買送兩次 | 只扣一次，兩次回應相同 |
| SV-RUN-1 | 出征後立即查詢 | `revealed=0`，`floors` 為空 |
| SV-RUN-2 | 時鐘 +2 分 10 秒 | 只回傳第 1 層 |
| SV-RUN-3 | 已有出征再出征 | 409 `run_active` |
| SV-RUN-4 | 全部揭曉前領取 | 409 `run_not_done` |
| SV-RUN-5 | 領取 | 錢包入帳，`run` 清空，交易 `run` |
| SV-RUN-6 | 同一場領兩次（不同 `reqId`） | 第二次 409 |
| SV-RUN-7 | 同一快照、同一種子 | 伺服器結果與前端 `simulateRun` 相同（證明共用程式） |
| SV-RUN-8 | 快照能力值 20000 或未知職業 | 400 `snapshot_invalid` |
| SV-DAY-1 | 當日已得 480 幣再領 100 | 只入 20 |
| SV-DAY-2 | 台灣 23:59 與 00:01 各通關一次 | 兩次都有首通獎勵 |
| SV-SHP-1 | 幣不足購買 | 422 `insufficient` |
| SV-SHP-2 | 當日第 4 張中卡 | 422 `limit`；台灣隔日 00:00 後可買 |
| SV-SHP-3 | 當週第 3 張大卡 | 422；下週一可買 |
| SV-SHP-4 | 買加速卡 | 幣減少，`items` 多一件 |
| SV-SHP-5 | 買手冊包 | 手冊 +10，沒有新道具 |
| SV-ITM-1 | 領取同一件道具兩次 | 第二次 `claimed` 為空 |
| SV-ITM-2 | A 帳號領 B 帳號的道具 | `claimed` 為空，B 的道具不變 |
| SV-SPD-1 | 送 `train`、`lv=1`，手冊 5 | 扣 5 |
| SV-SPD-2 | 手冊不足 | 422，不扣 |
| SV-ADM-1 | 無或錯誤的管理金鑰 | 401 |
| SV-ADM-2 | 調整帳號總數上限 | 立即生效 |
| SV-ADM-3 | 發放 500 幣與一張大卡 | 錢包 +500、`items` +1、交易 `admin` |
| SV-ADM-4 | 把 A 帳號轉到 B | B 得到 A 的錢包與未領取道具，A 停用，雙方各有交易紀錄 |
| SV-SEC-1 | 不在允許清單的 Origin | 沒有 CORS 標頭 |
| SV-SEC-2 | 同帳號一分鐘 61 個請求 | 第 61 個 429 |

### 2.3 整合測試（Playwright + 本機 `wrangler dev`）

| 編號 | 案例 | 預期 |
| --- | --- | --- |
| IT-ON-1 | 用 `post-first-mad` 存檔解鎖 | 自動建立帳號並寫入存檔；本地幣匯入伺服器 |
| IT-ON-10 | 伺服器停止時按解鎖 | 顯示需要連線，質粒不變、未解鎖；啟動伺服器後再按即成功 |
| IT-ON-11 | 載入階段 1 已解鎖的 `late-game` 存檔 | 第一次連上時自動建立帳號並匯入 |
| IT-ON-2 | 修改本地存檔的 `dungeon.coins` 後重新整理 | 畫面數字仍是伺服器的值（SA 完成條件） |
| IT-ON-3 | 出征、時鐘快轉、重新整理頁面、領取 | 結果不遺失，獎勵入帳 |
| IT-ON-4 | 兩個瀏覽器環境、兩個帳號各買並領一張卡 | 各自卡片 +1，不互相影響、不重複（SA 完成條件） |
| IT-ON-5 | 停掉 `wrangler dev` | 離線橫幅出現，主線照跑，無主控台錯誤；重啟後按重試恢復 |
| IT-ON-6 | 匯出存檔、在第二個瀏覽器匯入 | 看到同樣錢包與待領取；另一份存檔是不同帳號 |
| IT-ON-7 | 未解鎖的存檔跑 1 分鐘 | 沒有任何對伺服器的請求 |
| IT-ON-8 | 已建立帳號時打開設定頁匯出區 | 看到帳號密鑰提示 |
| IT-ON-9 | 繁中與英文截圖每個子頁 | 文字正確、無溢出 |
| IT-ON-12 | 使用加速卡後看頂端列 | 出現卡池倒數並逐日減少；卡池用完後消失 |

### 2.4 部署後冒煙（`server/scripts/smoke.mjs`）

1. 建立測試帳號（冒煙測試用的 IP 不受每日上限影響的方式：管理金鑰標頭可略過 IP 限制）。
2. 發放 600 幣，買一張小卡與一張中卡，領取。
3. 檢查交易紀錄加總。
4. 停用測試帳號。

### 2.5 手動試玩腳本

1. 在 GitHub Pages 開遊戲，匯入 `post-first-mad` 存檔並解鎖。
2. 確認解鎖後自動建立帳號、英雄頁顯示名稱，改成你想要的名字。
3. 打一場普通副本，中途關掉分頁，10 分鐘後回來領取。
4. 買一張小加速卡並領取、使用。
5. 匯出存檔，在無痕視窗匯入，確認數字一致。
6. 拔網路線（或關 Wi-Fi）一分鐘，確認主線照跑、橫幅出現、恢復後可重試。

## 3. 需求對照

| 需求 | 測試 |
| --- | --- |
| FR-ACC-1 | SV-ACC-1、8，IT-ON-1、10 |
| FR-ACC-7 | SV-ACC-2、7 |
| FR-ACC-8 | IT-ON-11 |
| FR-ACC-2 | SV-ACC-4、6，IT-ON-1 |
| FR-ACC-3 | IT-ON-6 |
| FR-ACC-4 | SV-ACC-3 |
| FR-ACC-5 | SV-ACC-5 |
| FR-ACC-6 | IT-ON-8 |
| FR-WAL-1 | IT-ON-2 |
| FR-WAL-2 | SV-WAL-1 |
| FR-WAL-3 | SV-SPD-1、2，ST-SPD-1、2 |
| FR-WAL-4 | SV-WAL-2 |
| FR-RUN-1 | SV-RUN-1、3、7、8 |
| FR-RUN-2 | SV-RUN-2，IT-ON-3 |
| FR-RUN-3 | SV-RUN-4、5、6，SV-DAY-1、2 |
| FR-RUN-4 | 階段 1 的 ST-CLS-5 |
| FR-SHP-1 | SV-SHP-1 到 5 |
| FR-SHP-2 | SV-SHP-4、5 |
| FR-SHP-3 | SV-ITM-1、2，ST-ITM-1、2，IT-ON-4 |
| FR-SHP-4 | 階段 1 的 ST-ACC 系列 |
| FR-SHP-5 | IT-ON-12 |
| FR-NET-1 到 3 | ST-NET-1、2，IT-ON-5、7 |
| FR-ADM-1 到 3 | SV-ADM-1 到 3 |
| FR-MIG-1 | SV-MIG-1、2，ST-MIG-1、2，IT-ON-1 |
| FR-MIG-2 | IT-ON-7 |
| FR-MIG-3 | SV-ADM-3 |
| NFR-2 | SV-RUN-7 |
| NFR-3 | SV-ACC-6 |
| NFR-4 | SV-SEC-1 |
| NFR-5 | 伺服器測試全部在本機跑 |

## 4. 完成標準

1. `npm test` 與 `cd server && npm test` 全部通過。
2. 整合測試全部通過，特別是 IT-ON-2 與 IT-ON-4（SA 的完成條件）。
3. 部署成功、冒煙腳本通過。
4. 你走完手動試玩腳本。
5. PR 描述附上測試結果、截圖與部署網址。
