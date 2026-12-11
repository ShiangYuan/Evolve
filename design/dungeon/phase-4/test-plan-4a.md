# 階段 4a 測試計畫：平衡調整工具

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.1 |
| 狀態 | 待確認 |
| 依據 | `sa.md` v0.3、`sd-4a.md` v0.1 |

## 1. 測試策略

| 層級 | 工具 | 範圍 |
| --- | --- | --- |
| 單元 | `npm test`（根目錄） | `balance.js` 合併、驗證、差異、套用；`sim.js`；`core.js` 以 `cfg` 傳入的一致性 |
| 伺服器 API | `server/` 的 vitest | 版本表、衝突、還原、房間記錄版本、通知、升級 |
| 整合 | Playwright 連本機 `wrangler dev` | 管理網頁操作；遊戲端收到新數值 |
| 部署後冒煙 | `server/scripts/smoke.mjs` | 管理網頁可開、`/v1/balance` 可讀；不在正式環境存新版本 |
| 手動 | 你 | 實際用管理網頁調一次數值並請朋友確認 |

既有的階段 1 到 3 測試全部要繼續通過（版本 0 等於目前數值）。

## 2. 測試案例

### 2.1 單元：平衡表

| 編號 | 案例 | 預期 |
| --- | --- | --- |
| UT-BAL-1 | `merge({})` | 與 `config` 預設值深度相等 |
| UT-BAL-2 | `merge({'shop.card_mid.price': 150})` | 只有該欄不同；`config` 本身未被改動 |
| UT-BAL-3 | `listFields()` | 包含價格、怪物倍率、技能倍率、`caps.2`；不含 `server.url`、`party.codeChars`、`classes.knight.dmg` |
| UT-BAL-4 | 嚴格驗證：負價格、整數欄填 1.5、超出範圍、未知欄位、字串填進數字欄 | 各回傳對應欄位與錯誤碼 |
| UT-BAL-5 | 跨欄檢查：`caps` 非遞增、遺物範圍最小大於最大、`skillLevels` 超過職業上限、`party.maxMembers = 5`、難度 0 | 各回傳 SD 4.3 的錯誤碼 |
| UT-BAL-6 | 寬鬆驗證：混合合法、未知、不合法欄位 | 只保留合法欄位，不丟例外 |
| UT-BAL-7 | `diff` 新增、修改、移除覆寫 | 回傳正確的 `from`、`to`（合併後的實際值） |
| UT-BAL-8 | `applyBalance` 兩次（先 A 再 B） | `config` 等於 `merge(B)`，A 改過而 B 沒改的欄位回到預設 |
| UT-BAL-9 | 以 `scale` 顯示的欄位（每層時間） | 介面值 2 分鐘 ⇄ 儲存值 120000 |
| UT-BAL-10 | `core` 一致性：同種子下 `simulateParty(..., merge(o))` 與先 `applyBalance(o)` 再不傳 `cfg` | 結果相同（確認 `cfg` 一路傳到底） |
| UT-BAL-11 | 遺物不受影響：用舊範圍產生遺物後改範圍再 `applyBalance` | 既有遺物詞條不變；新遺物落在新範圍 |

### 2.2 單元：模擬器與同隊（FR-SIM、FR-MIX）

| 編號 | 案例 | 預期 |
| --- | --- | --- |
| UT-SIM-1 | 同輸入跑兩次 | 結果完全相同（固定種子） |
| UT-SIM-2 | 「已存檔」與「編輯中」相同 | 兩欄數字相同 |
| UT-SIM-3 | 把困難倍率調高 | 編輯中的通關率不高於已存檔 |
| UT-SIM-4 | 輸出欄位 | 通關率、平均層數、平均回合、每層勝率、每人獎勵都有且在合理範圍（0 到 100%） |
| UT-SIM-5 | 200 場 4 人隊伍執行時間 | 在 Node 下少於 1 秒（瀏覽器目標 2 秒） |
| UT-MIX-1 | 同難度、同人數、不同成員組合 | 每層怪物數值相同 |
| UT-MIX-2 | 預設數值下「新手＋老手」與「老手＋老手」各 200 場 | 前者平均回合數較多 |

### 2.3 伺服器 API

| 編號 | 案例 | 預期 |
| --- | --- | --- |
| SV-BAL-1 | 全新資料庫 `GET /admin/balance` | `ver = 0`、`overrides = {}`、附 `defaultsHash` |
| SV-BAL-2 | 沒有或錯誤的管理金鑰呼叫任一 `/admin/balance*` | 401 |
| SV-BAL-3 | `PUT` 合法覆寫與備註 | 回傳 v1；歷史有 1 列，`changes` 正確 |
| SV-BAL-4 | `PUT` 時 `base` 過期 | 409 `balance_conflict`，資料不變 |
| SV-BAL-5 | `PUT` 不合法值 | 400 `balance_invalid` 附 `errors`，資料不變 |
| SV-BAL-6 | `PUT` 空備註、與目前完全相同 | 400 `note_required`、`balance_unchanged` |
| SV-BAL-7 | 改商店價格後購買 | 扣新價格 |
| SV-BAL-8 | 改訓練費用、技能費用後升級與學技能 | 用新費用 |
| SV-BAL-9 | 房間出發後改獎勵與每層時間，再結算 | 層數公開時間與獎勵用出發時的版本；之後出發的房間用新版本 |
| SV-BAL-10 | 集結中改難度倍率，再出發 | 戰鬥用新版本 |
| SV-BAL-11 | 還原到 v1、還原到 v0 | 產生新版本；覆寫內容分別等於 v1 與空 |
| SV-BAL-12 | `GET /v1/balance` 與 `?have=目前版本` | 前者回完整覆寫；後者只回版本號 |
| SV-BAL-13 | `/v1/me` | 含 `balanceVer` |
| SV-BAL-14 | 存檔時有 WebSocket 連線 | 收到 `{type:'balance', ver}` |
| SV-BAL-15 | 資料庫裡有一版包含已不存在的欄位，重新啟動 | 伺服器正常運作，該欄被忽略 |
| SV-BAL-16 | 從階段 3 資料庫升級 | 舊房間 `balance_ver = 0` 並正常結算；`schema_version = 4` |
| SV-BAL-17 | 歷史分頁查詢 `before`、`limit` | 依版本由新到舊分頁 |
| SV-BAL-18 | 本文超過 64 KB、備註超過 200 字 | 400 |
| SV-BAL-19 | 統計上限：調高職業成長後，用新上限內的快照出發 | 通過驗證 |

### 2.4 整合測試（`test/it/dungeon-admin.it.mjs`）

| 編號 | 流程 | 預期 |
| --- | --- | --- |
| IT-ADM-1 | 開 `/admin.html`，輸入錯誤金鑰，再輸入正確金鑰 | 先顯示錯誤，再進入平衡表 |
| IT-ADM-2 | 搜尋「中加速卡」，改價格、看到 ● 與修改數 | 底部顯示「已修改 1 欄」 |
| IT-ADM-3 | 填 -5 | 欄位標 ✕，存檔按鈕停用 |
| IT-ADM-4 | 預覽並存檔、寫備註 | 頂端版本號 +1 |
| IT-ADM-5 | 遊戲分頁（已登入地下城）| 幾秒內商店顯示新價格；購買扣新價格 |
| IT-ADM-6 | 重新整理管理網頁時有未存的修改 | 修改仍在 |
| IT-ADM-7 | 兩個管理分頁先後存檔 | 後者看到衝突提示，重新載入後修改保留 |
| IT-ADM-8 | 模擬器：選「新手＋老手」、改困難倍率後執行 | 兩欄結果並排；完成時間少於 2 秒 |
| IT-ADM-9 | 歷史：查看差異、還原到上一版 | 產生新版本，遊戲價格回到舊值 |
| IT-ADM-10 | 匯出再匯入 | 編輯中內容與匯出時相同，沒有差異 |
| IT-ADM-11 | 帳號分頁發放 100 幣；房間分頁解散集結中的房間 | 遊戲錢包 +100；房間成員回到大廳 |
| IT-ADM-12 | 遊戲離線後重新開啟 | 使用上次快取的版本 |

### 2.5 部署後冒煙

1. `GET /admin.html` 回 200。
2. `GET /v1/balance` 回 `ver`。
3. 用管理金鑰 `GET /admin/balance`，`defaultsHash` 與本機建置相同。
4. 既有的 2 人房間冒煙照舊通過。

冒煙不在正式環境存新版本，避免留下測試紀錄；存檔流程由本機整合測試涵蓋。

### 2.6 手動（你）

1. 開管理網頁，用模擬器比較「新手單人」「新手＋老手」「老手＋老手」。
2. 改一個價格並存檔，請朋友重新整理看價格。
3. 用歷史還原回原價。

## 3. 需求對照

| 需求 | 測試 |
| --- | --- |
| FR-BAL-1 | UT-BAL-3、IT-ADM-2 |
| FR-BAL-2 | SV-BAL-3、SV-BAL-6、SV-BAL-17 |
| FR-BAL-3 | UT-BAL-4、UT-BAL-5、SV-BAL-5、IT-ADM-3 |
| FR-BAL-4 | SV-BAL-7 到 10 |
| FR-BAL-5 | SV-BAL-12、13、14、IT-ADM-5、IT-ADM-12 |
| FR-BAL-6 | SV-BAL-11、IT-ADM-9 |
| FR-BAL-7 | UT-BAL-11 |
| FR-ADMUI-1 | SV-BAL-2、IT-ADM-1 |
| FR-ADMUI-2、3 | IT-ADM-2、IT-ADM-4 |
| FR-ADMUI-4 | IT-ADM-9 |
| FR-ADMUI-5 | IT-ADM-10 |
| FR-ADMUI-6 | IT-ADM-11 |
| FR-SIM-1 到 4 | UT-SIM-1 到 5、IT-ADM-8 |
| FR-MIX-1 到 3 | UT-MIX-1、UT-MIX-2、既有 UT-RWD |
| NFR-2 | UT-BAL-10 |
| NFR-3 | UT-BAL-6、SV-BAL-15 |
| NFR-4 | SV-BAL-12 |
| NFR-5 | SV-BAL-2、IT-ADM-1 |

## 4. 完成標準

1. 第 2.1 到 2.4 節全部通過，階段 1 到 3 的既有測試全部通過。
2. 部署後冒煙通過。
3. PR #4 合併前，你用管理網頁做完第 2.6 節。
