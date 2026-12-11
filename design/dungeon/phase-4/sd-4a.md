# 階段 4a 系統設計文件（SD）：平衡調整工具

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.2 |
| 狀態 | 已確認 |
| 依據 | `sa.md` v0.3（FR-BAL、FR-ADMUI、FR-SIM、FR-MIX、NFR-1 到 5）、`../phase-3/sd.md` |
| 不含 | 新副本、首領、進階職業、每週輪替商店（FR-NEW、FR-ROT），在 4b 設計 |

## 1. 設計原則

1. **程式碼裡的 `config.js` 是預設值，伺服器只存「改過的欄位」**。平衡表是一份稀疏的覆寫清單，例如 `{"shop.card_mid.price": 150}`。沒改過的欄位永遠跟著程式碼的預設值，之後 4b 加新欄位也不必搬資料。
2. **同一份合併規則、同一份戰鬥程式**。合併、驗證、差異計算放在 `src/dungeon/balance.js`，遊戲、伺服器、管理網頁三邊都用這一份（NFR-2）。`core.js` 的函式本來就有 `cfg` 參數，模擬器和舊版本結算直接傳入對應版本的設定。
3. **調數字不用部署，加種類才要**（NFR-1）。平衡表只能改既有欄位的值，不能新增欄位；新職業、新技能、新商品屬於 4b 的程式修改。
4. **管理網頁跟著伺服器部署**。整個網頁（HTML、樣式、程式）在部署時打包成一個字串，由 Worker 直接回應，網址是 `https://evolve-dungeon.evolve-dungeon-server.workers.dev/admin.html`。這樣網頁與 API 同源、不需要 CORS，網頁內建的預設值也一定與伺服器相同；不用等 PR 合併到 master 才能用。
5. **出錯就退回預設**（NFR-3）。存檔時嚴格驗證；讀取時寬鬆處理：不認得的欄位忽略、不合法的值用預設值，絕不讓遊戲無法開啟。

## 2. 整體架構

```
             ┌──────────── 管理網頁 /admin.html（由 Worker 回應）─────────────────┐
             │ 平衡表表單 ─ 差異預覽 ─ 存檔      模擬器（瀏覽器內跑 core.js）        │
             │ 歷史 ─ 還原                       帳號、房間（原指令列功能）          │
             └───────────────┬────────────────────────────────────────────────┘
                             │ X-Admin-Key（只存在 sessionStorage）
                             ▼
 遊戲（GitHub Pages）  ──►  Worker  ──►  Ledger Durable Object
  開啟時套用快取的平衡表        │           ├ balance_versions 表（每版一列）
  /v1/me 帶 balanceVer         │           ├ 記憶體：目前版本，已套用到共用的 config
  版本不同 → GET /v1/balance   │           └ rooms.balance_ver：出發時的版本，結算用它
  WebSocket 收到 balance 通知 ─┘
```

## 3. 目錄與檔案

| 檔案 | 說明 |
| --- | --- |
| `src/dungeon/balance.js`（新） | 純函式：預設值快照、欄位清單、合併、驗證、差異、套用 |
| `src/dungeon/balance-meta.js`（新） | 每個欄位的分類、中文說明、單位、範圍；管理網頁表單由它產生 |
| `src/dungeon/admin/`（新） | 管理網頁原始碼：`main.js`、`api.js`、`balance-tab.js`、`sim-tab.js`、`history-tab.js`、`accounts-tab.js`、`rooms-tab.js`、`admin.css` |
| `src/dungeon/sim.js`（新） | 模擬器核心（純函式）：依輸入組英雄快照、跑 N 場、彙總；單元測試與網頁共用 |
| `server/admin/admin.html`、`admin.css`（新） | 管理網頁外殼與樣式 |
| `server/scripts/build-admin.mjs`（新） | 用 esbuild 打包 `src/dungeon/admin/main.js`，連同外殼與樣式產生 `server/src/admin-page.js`（一個 HTML 字串，不提交） |
| `server/src/balance.js`（新） | Ledger 混入：版本表、讀取、存檔、還原、依版本取設定 |
| `server/src/ledger.js`、`rooms.js` | 每個請求前確認已套用目前版本；房間記錄版本；新 API |
| `server/src/index.js` | `GET /admin.html` 直接回應管理網頁，不進 Durable Object |
| `server/wrangler.toml` | 加 `[build]`，部署與本機開發前先建置管理網頁 |
| `src/dungeon/online.js`、`live.js`、`hooks.js` | 遊戲端下載、快取、套用平衡表 |
| `server/scripts/admin.mjs` | 加 `balance` 指令（備援） |

## 4. 平衡表（`balance.js`）

### 4.1 欄位

欄位用「路徑」表示，例如 `shop.card_mid.price`、`caps.2`、`classes.knight.growth.0`。可調欄位由程式自動列出：走訪 `config` 預設值，所有數字與布林值都是欄位，再排除下表的技術性欄位。字串只有在 `balance-meta.js` 給了選項時才可調。

| 類型 | 規則 |
| --- | --- |
| 可調（自動） | 所有數字與布林，例如價格、限購、經驗、等級上限、突破所需資源數量、職業成長、訓練費用、技能倍率、遺物稀有度、成就加成、怪物數值、難度倍率、獎勵、每日上限、加速卡、房間人數與集結時間、多人加成、重置類型對應的等級 |
| 可調（有選項） | `rewards.arcaneFrom`（難度清單）、`genusStat.*`（六項屬性） |
| 不可調 | `server.*`、`party.codeChars`、`party.codeLength`、`party.joinFailsPerMinute`、`party.ticketMs`、`party.keepDays`、各職業的 `base`、`from`、`dmg`、`main`、`skills`、`adv`、商品的 `card` 種類 |

伺服器營運設定（帳號上限、每 IP 每日註冊數）維持在階段 2 的 `settings` 表，管理網頁的「帳號」分頁可以改。

### 4.2 欄位說明（`balance-meta.js`）

每個分類一段設定，分類決定表單左側清單的順序：

```js
export const GROUPS = [
  { id: 'shop',    label: '商店',     paths: ['shop.*'] },
  { id: 'rewards', label: '獎勵',     paths: ['rewards.*', 'cards.*', 'cardPoolMax'] },
  { id: 'monster', label: '怪物與副本', paths: ['dungeon.*'] },
  { id: 'party',   label: '組隊',     paths: ['party.*'] },
  { id: 'hero',    label: '英雄等級', paths: ['unlockCost', 'resets.*', 'tierExp.*', 'exp.*', 'caps.*', 'capBreak.*'] },
  { id: 'class',   label: '職業',     paths: ['classBase', 'classMaxLevel', 'trainCost.*', 'promote.*', 'classes.*', 'skillLevels.*', 'skillCost.*'] },
  { id: 'skill',   label: '技能',     paths: ['skills.*'] },
  { id: 'relic',   label: '遺物與成就', paths: ['rarity.*', 'genusStat.*', 'relicSlots.*', 'achievement.*'] }
];
export const FIELDS = {
  'shop.card_mid.price': { label: '中加速卡價格', unit: '幣', int: true, min: 0, max: 100000 },
  'dungeon.difficulty.hard': { label: '困難怪物倍率', min: 0.1, max: 100 },
  'dungeon.floorMs': { label: '每層時間', unit: '分鐘', scale: 60000, min: 0.1, max: 60 },
  'rarity.*.range.0': { label: '遺物詞條最小值（{1} 星）', int: true, min: 0 },
  // ... 其餘欄位
};
```

- 沒寫說明的欄位仍會顯示，說明就是路徑；之後補說明不影響資料。
- `scale` 讓時間欄位用分鐘顯示與輸入，存的仍是毫秒。
- 預設範圍：數字 0 到 1,000,000；`int: true` 要整數。

### 4.3 跨欄檢查

| 規則 | 錯誤碼 |
| --- | --- |
| `caps` 遞增 | `caps_order` |
| `rarity.N.range.0 ≤ rarity.N.range.1` | `range_order` |
| `skillLevels` 遞增且不超過 `classMaxLevel` | `skill_levels` |
| `promote.classLevel ≤ classMaxLevel` | `promote_level` |
| `party.maxMembers` 為 1 到 4（畫面最多四格） | `max_members` |
| `dungeon.difficulty.*` 大於 0 | `difficulty_zero` |

### 4.4 函式

| 函式 | 說明 |
| --- | --- |
| `DEFAULTS` | 模組載入時深拷貝 `config` 得到的預設值 |
| `listFields()` | 依 4.1 規則列出所有可調欄位與它們的預設值、說明 |
| `merge(overrides)` | 回傳新的完整設定（預設值 + 覆寫），不改動 `config` |
| `validate(overrides, { strict })` | 嚴格模式回傳錯誤清單 `[{ path, code }]`；寬鬆模式回傳清理後的覆寫（丟掉未知或不合法的欄位） |
| `diff(fromOverrides, toOverrides)` | 回傳 `[{ path, from, to }]`，值是合併後的實際值 |
| `applyBalance(overrides, ver)` | 把合併結果原地寫回共用的 `config`（先還原預設再覆寫），並記下 `config` 目前的版本號 |
| `defaultsHash()` | 預設值的雜湊，用來發現網頁與伺服器版本不一致 |

原地寫回是因為 `ledger.js`、`rooms.js`、`validate.js`、遊戲畫面都直接讀 `config`；改成到處傳參數的改動太大。`core.js` 已經接受 `cfg` 參數，需要用其他版本時明確傳入。

## 5. 資料庫（Ledger SQLite 新增）

```sql
CREATE TABLE IF NOT EXISTS balance_versions (
  ver INTEGER PRIMARY KEY,         -- 1, 2, 3 ...；0 代表程式預設值，不存列
  created_at INTEGER NOT NULL,
  note TEXT NOT NULL,
  overrides TEXT NOT NULL,         -- 稀疏覆寫 JSON，上限 64 KB
  changes TEXT NOT NULL,           -- 與上一版的差異 [{path, from, to}]
  restored_from INTEGER            -- 還原產生的版本記錄來源版本
);
ALTER TABLE rooms ADD COLUMN balance_ver INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN floor_ms INTEGER;  -- 出發時的每層時間，避免改每層時間影響進行中的房間
```

升級用既有的 `schema_version` 機制，版本 3 → 4 時執行兩個 `ALTER`。舊房間 `balance_ver = 0`、`floor_ms` 為空時用預設值。

所有版本都保留（每版約 1 KB 以內，朋友規模可以永久保留）。

## 6. 伺服器流程

### 6.1 套用目前版本

- Durable Object 啟動時讀最新一列（沒有就是版本 0），呼叫 `applyBalance`，記在 `this.balance = { ver, overrides }`。
- 存檔或還原時，在同一個交易寫入新列後立刻更新記憶體並 `applyBalance`。Ledger 只有一個實例，記憶體就是權威，不必每個請求查資料庫。
- 讀到的覆寫若驗證失敗（例如程式更新後某欄位被移除），用寬鬆模式清理並記錄警告，伺服器照常運作（NFR-3）。

### 6.2 已出發的房間（FR-BAL-4）

| 時機 | 用哪個版本 |
| --- | --- |
| 單人出發、房間出發（`launch`） | 目前版本；寫入 `rooms.balance_ver` 與 `floor_ms`，戰鬥在此時算完 |
| 逐層公開（`tick`） | `rooms.floor_ms` |
| 結算入帳（`settle`） | `cfgFor(room.balance_ver)`，傳給 `runRewards` 與 `partyBonus` |
| 集結中的房間 | 還沒出發，出發時才決定版本 |
| 購買、訓練、學技能、轉職 | 目前版本 |

`cfgFor(ver)` 從 `balance_versions` 讀那一版的覆寫並 `merge`，結果放在小快取（最多 8 版）。

### 6.3 通知遊戲

存檔或還原成功後，對所有連線中的 WebSocket 送 `{"type":"balance","ver":N}`。沒連線的玩家在下次同步時從 `/v1/me` 的 `balanceVer` 發現。

## 7. API

### 7.1 玩家

| 方法與路徑 | 說明 |
| --- | --- |
| `GET /v1/me`（修改） | 回應多一個 `balanceVer` |
| `GET /v1/balance` | 不需登入。回應 `{ ver, overrides }`。帶 `?have=N` 且 N 等於目前版本時只回 `{ ver }` |

### 7.2 管理（`X-Admin-Key`）

| 方法與路徑 | 說明 |
| --- | --- |
| `GET /admin/balance` | `{ ver, overrides, defaultsHash, updatedAt }` |
| `PUT /admin/balance` | 本文 `{ base, overrides, note }`。`base` 不是目前版本 → 409 `balance_conflict`；驗證失敗 → 400 `balance_invalid` 附 `errors`；沒有任何差異 → 400 `balance_unchanged`；`note` 空白 → 400 `note_required`。成功回傳新版本 |
| `GET /admin/balance/history?before=N&limit=50` | 版本清單：`ver, created_at, note, changes 數量, restored_from` |
| `GET /admin/balance/:ver` | 該版本的完整列（含 `overrides`、`changes`） |
| `POST /admin/balance/:ver/restore` | 本文 `{ base, note }`；產生新版本，覆寫內容等於該版本；`:ver` 可為 0（全部回到預設值） |

帳號、房間的既有管理 API 不變，管理網頁直接使用。

### 7.3 管理網頁靜態檔

`GET /admin.html`（與 `/admin`）由 Worker 入口直接回應打包好的 HTML，不經過 Durable Object。`wrangler.toml` 的 `[build]` 在部署與本機開發前執行 `scripts/build-admin.mjs`；`npm test` 也會先執行它。

原本打算用 Workers Static Assets，但這個開發環境上傳靜態檔時會被網路代理換掉授權標頭而失敗，所以改由 Worker 回應。差別只是每開一次管理網頁算 1 次 Worker 請求（免費額度每天 10 萬次）。

## 8. 遊戲端

1. **開啟遊戲**：`hooks.js` 載入地下城時，從 `localStorage.dungeonBalance`（`{ ver, overrides }`）讀快取，寬鬆驗證後 `applyBalance`。沒有快取就是版本 0。放在 localStorage 而不是存檔，因為它屬於伺服器狀態，不該隨存檔匯出匯入。
2. **同步**：`applyMe` 看到 `me.balanceVer` 與快取版本不同，呼叫 `GET /v1/balance?have=快取版本`，存回 localStorage、`applyBalance`，重新繪製地下城頁籤。
3. **即時**：`live.js` 收到 `type: 'balance'` 時做同樣的事。
4. **離線**：沿用快取（FR-BAL-5）。
5. **已存在的資料不變**（FR-BAL-7）：遺物詞條、等級、經驗都存在存檔裡，套用新平衡表不會重算它們；只影響之後產生的遺物、之後的升級需求。

## 9. 模擬器（`sim.js`）

### 9.1 輸入

| 欄位 | 說明 |
| --- | --- |
| 難度 | 一般、困難、地獄 |
| 英雄 1 到 4 | 職業、職業等級、遺物加成（每項屬性 +N）、成就加成（%） |
| 技能 | 依職業等級自動學會 `skillLevels` 已達到的技能 |
| 場數 | 預設 200，上限 2000 |

英雄快照用 `core.finalStats` 算出，遺物加成換成一個六項各 +N 的虛擬遺物。

### 9.2 執行與輸出

- 種子固定為 1 到 N，兩個版本用同一批種子，差異只來自數值。
- 對「已存檔」與「編輯中」各 `merge` 一份設定，傳給 `simulateParty(..., cfg)` 與 `runRewards(..., cfg)`。
- 輸出：通關率、平均通過層數、平均回合數、每層勝率（第 1 到 5 層）、每人平均獎勵（幣、訓練素材、奧術素材、勇氣之證，含多人加成，不計每日上限）、隊伍倒下次數。
- 以每 50 場讓出一次主執行緒的方式分段跑，畫面不會卡住；200 場目標 2 秒內（FR-SIM-4）。

### 9.3 預設隊伍（FR-SIM-3）

| 名稱 | 內容 |
| --- | --- |
| 新手單人 | 戰士 5 級，遺物 +0，成就 0% |
| 老手單人 | 騎士 20 級，遺物 +20，成就 10% |
| 新手＋老手 | 戰士 5 級 + 騎士 20 級（遺物 +20、成就 10%） |
| 老手＋老手 | 騎士 20 級 + 祭司 20 級（同上） |
| 4 人滿級 | 騎士、祭司、元素使、弓箭手各 20 級，遺物 +40，成就 30% |

「新手＋老手」與「老手＋老手」並排，就是 FR-MIX-2 的驗收方式。預設隊伍的數字寫在 `sim.js`，不放平衡表。

## 10. 新手與老手同隊（FR-MIX）

依你的決定，戰鬥規則不改：怪物只依難度、層數與人數（血量 × 人數），不看隊伍戰力；獎勵每人相同。4a 只做兩件事：

1. 加測試鎖住「怪物數值與隊伍成員無關」。
2. 模擬器的預設隊伍讓你直接比較新手拖累的程度，再用平衡表調整（例如 `party.hpPerMember` 改成 0.8，讓多一人不再是完整一倍血量）。

## 11. UI/UX 設計

### 11.1 畫面線框

**登入**

```
┌──────────────────────────────────────────┐
│ 地下城管理                                 │
│                                          │
│ 管理金鑰 [••••••••••••••••••••]  [登入]   │
│ 金鑰只存在這個分頁，關閉分頁就要重新輸入。      │
│ （錯誤時）金鑰不正確。                        │
└──────────────────────────────────────────┘
```

**平衡表（主畫面）**

```
┌ 地下城管理 ── 平衡表 │ 模擬器 │ 歷史 │ 帳號 │ 房間 ───────── 目前 v12 ─ [登出] ┐
│ 搜尋欄位 [價格________]                                                    │
│ ┌──────────┐ ┌─────────────────────────────────────────────────────────┐ │
│ │▸商店 (2)  │ │ 商店                                                     │ │
│ │ 獎勵      │ │ 欄位            預設     已存檔    新值                     │ │
│ │ 怪物與副本 │ │ 小加速卡價格     60       60       [ 60  ]                  │ │
│ │ 組隊      │ │ 中加速卡價格     200      180      [ 150 ]● ↺               │ │
│ │ 英雄等級  │ │ 中加速卡每日限購  3        3        [ 3   ]                  │ │
│ │ 職業      │ │ 大加速卡價格     550      550      [ -5  ]✕ 不能小於 0       │ │
│ │ 技能      │ │ ...                                                      │ │
│ │ 遺物與成就 │ └─────────────────────────────────────────────────────────┘ │
│ └──────────┘                                                            │
├──────────────────────────────────────────────────────────────────────────┤
│ 已修改 2 欄，1 欄有錯   [匯出] [匯入]   [捨棄修改]  [模擬比較]  [預覽並存檔]  │
└──────────────────────────────────────────────────────────────────────────┘
```

- 「已存檔」與預設不同時以粗體顯示；「新值」改過的欄位標 ●，有錯標 ✕ 並寫原因。
- ↺ 把該欄改回預設值（也是一次修改，要存檔才生效）。
- 左側分類旁的數字是該分類修改中的欄位數。
- 編輯中的內容自動存在 `localStorage.dungeonAdminDraft`，重新整理不會遺失。

**預覽並存檔**

```
┌ 確認存檔 ───────────────────────────────────────┐
│ 將從 v12 存成 v13，下一場副本立即生效。              │
│                                                │
│ 欄位              舊值   →  新值                 │
│ 中加速卡價格        180   →  150                 │
│ 困難怪物倍率        2     →  2.5                 │
│                                                │
│ 備註（必填）[困難太簡單，價格調低____________]       │
│                              [取消]  [存檔]      │
└────────────────────────────────────────────────┘
```

**模擬器**

```
┌ 模擬器 ─────────────────────────────────────────────────────────────────┐
│ 預設隊伍：[新手單人][老手單人][新手＋老手][老手＋老手][4 人滿級]                 │
│ 難度 (●困難)  場數 [200]                                                   │
│ 英雄  職業        職業等級  遺物 +N  成就 %                                  │
│ 1    [戰士 ▾]     [5 ]     [0  ]   [0 ]                                  │
│ 2    [騎士 ▾]     [20]     [20 ]   [10]    [移除]                        │
│ [＋ 加入英雄]                                         [執行模擬]           │
├──────────────────────────────────────────────────────────────────────────┤
│                     已存檔 v12      編輯中（2 欄修改）   差異                 │
│ 通關率                 95%            71%              −24%               │
│ 平均通過層數            4.9            4.4              −0.5               │
│ 平均回合數              38             52               +14                │
│ 每層勝率   1 100% 2 100% 3 99% 4 97% 5 95% │ 1 100% 2 99% 3 93% 4 82% 5 71%  │
│ 每人平均獎勵   幣 143  訓練 5.5  奧術 1  證 0.95 │ 幣 131 ...                  │
└──────────────────────────────────────────────────────────────────────────┘
```

沒有修改時只顯示「已存檔」一欄。

**歷史**

```
┌ 歷史 ──────────────────────────────────────────────────────────────┐
│ 版本  時間               備註                 修改   動作              │
│ v13  12/12 20:31       困難太簡單，價格調低      2 欄   [查看] (目前)     │
│ v12  12/12 18:02       還原到 v10            3 欄   [查看] [還原到此版] │
│ ...                                                                │
│ v0   —                 程式預設值              —     [還原到此版]      │
│ [載入更多]                                                           │
└───────────────────────────────────────────────────────────────────┘
```

「查看」展開該版與前一版的差異表。「還原到此版」先顯示與目前版本的差異，再要求備註（預設「還原到 vN」）。

**帳號**與**房間**分頁就是指令列功能的表格版：帳號清單（名稱、ID、錢包、狀態）每列有「發放」「交易紀錄」「停用／啟用」「轉移」；上方可改帳號上限與每 IP 每日註冊數。房間清單可依狀態篩選，每列有「解散」（要再按一次確認）。

**遊戲端**沒有新畫面。平衡表更新後，地下城頁籤的價格、費用、上限會在下一次重新繪製時顯示新值。

### 11.2 操作流程

```
調數值：登入 → 平衡表 → 搜尋或點分類 → 改新值 → [模擬比較]（可略）→ [預覽並存檔]
       → 寫備註 → 存檔 → 頂端版本號 +1；朋友的遊戲在幾秒內（連線中）或下次同步時套用

還原：歷史 → 找到版本 → [還原到此版] → 看差異、寫備註 → 確認 → 產生新版本

衝突：存檔時伺服器已有更新版本 → 顯示「另一個分頁已存了 vN」→ [重新載入]
     → 取得新版本，你的修改保留在編輯中，再預覽一次差異

大改：[匯出] 下載 JSON → 用編輯器修改 → [匯入] → 驗證後成為編輯中內容 → 預覽並存檔
```

### 11.3 互動細節

- 匯出檔格式：`{ "format": "evolve-dungeon-balance", "ver": 12, "overrides": { ... } }`。匯入也接受「完整設定」，會自動轉成與預設值的差異。
- 匯入時不認得的欄位列出來並略過，不會讓整份匯入失敗。
- 網頁的預設值雜湊與伺服器不同時，頂端顯示黃色提示「管理網頁與伺服器版本不同，請重新整理」。
- 所有按鈕在請求進行中停用，避免重複送出。
- 介面文字只有繁體中文（管理網頁只有你用）。

## 12. 部署與升級

1. 伺服器：`npm run deploy`（會先建置管理網頁）。升級時 `schema_version` 3 → 4 加欄位。版本 0 的行為與階段 3 完全相同，所以部署後在你存第一個版本之前一切照舊。
2. 遊戲端：PR #4 合併到 master 後 GitHub Pages 更新；沒更新的舊遊戲照舊可玩，只是不會套用新數值（伺服器的價格與結算仍以伺服器為準，舊遊戲顯示的價格可能與實際不同）。
3. 管理網頁部署後就能用，不需要等合併。

## 13. 安全

- 管理網頁本身沒有任何秘密；所有資料都要管理金鑰才拿得到。
- 金鑰存在 `sessionStorage`，關閉分頁就消失；不放網址、不寫進 localStorage。
- 管理 API 與網頁同源，不需要開放 CORS 給其他網站。
- 平衡表本文上限 64 KB；備註上限 200 字。
- `GET /v1/balance` 公開：內容只是遊戲數值，與遊戲原始碼裡的預設值同等級。

## 14. 與階段 3 的相容

- 版本 0 等於目前的 `config.js`，所有既有測試不需改數值。
- 舊房間 `balance_ver = 0`、`floor_ms` 為空，結算行為不變。
- 指令列 `admin.mjs` 既有指令不變，新增 `balance get`、`balance history`、`balance set <file> --note`、`balance restore <ver> --note`。
