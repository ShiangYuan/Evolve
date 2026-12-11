# 階段 2 系統設計文件（SD）：後端與商店

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.5 |
| 狀態 | 已確認 |
| 依據 | `sa.md` v0.2、`../phase-1/sd.md` |

## 1. 設計原則

1. **錢只在伺服器**：地下城幣、三種素材、商店購買、副本結果都以伺服器為準；本地只保留畫面用的暫存，不寫進存檔。
2. **一份戰鬥程式**：伺服器直接引用 `src/dungeon/core.js` 與 `config.js`，不另寫一份。
3. **主線不受影響**：網路請求只在地下城頁籤操作與自動同步時發生，失敗不改本地資料、不丟到主迴圈。
4. **免費方案、低請求量**：朋友規模（10 人內），一個 Durable Object 就裝得下所有帳號。
5. **重送安全**：所有會改錢包的請求帶請求 ID，同一個 ID 只生效一次。

## 2. 整體架構

```mermaid
flowchart LR
    subgraph Browser["瀏覽器（GitHub Pages）"]
        Game["遊戲主線 global"]
        DUI["地下城頁籤 ui.js"]
        Net["net.js 連線層"]
        LS[("localStorage：存檔（含帳號密鑰）")]
    end
    subgraph CF["Cloudflare（免費方案）"]
        W["Worker：路由、驗證、CORS"]
        DO[("Ledger Durable Object<br/>SQLite")]
    end
    DUI --> Net -->|HTTPS JSON| W --> DO
    Game --- DUI
    Net --- LS
```

- **Worker**（`server/src/index.js`）：解析路由、CORS、把請求轉給同一個 Durable Object（固定名稱 `ledger`）。
- **Ledger Durable Object**（`server/src/ledger.js`）：所有資料與規則。Durable Object 一次只處理一個請求，扣款不會有競爭問題。
- 階段 3 的副本房間會另外用一種 Durable Object，不影響 Ledger。

## 3. 目錄結構

```
server/
  package.json          # 獨立的 Node 18+ 專案，不受根目錄 node 16 影響
  wrangler.toml         # Worker 名稱、Durable Object 綁定、允許的網址
  src/
    index.js            # Worker 進入點
    ledger.js           # Durable Object：資料表、交易
    routes.js           # API 處理函式
    auth.js             # 帳號密鑰、雜湊
    validate.js         # 請求與英雄快照檢查
    time.js             # 台灣時間的日、週
  scripts/
    admin.mjs           # 管理指令列工具
  test/                 # vitest + @cloudflare/vitest-pool-workers
src/dungeon/
  net.js                # 新增：前端連線層
  config.js             # 新增 server 區段（網址、逾時）
  core.js               # 新增 dayKeyTW / weekKeyTW
  state.js、ui.js       # 改為讀寫伺服器
```

## 4. 資料庫（Durable Object SQLite）

```sql
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,              -- 隨機 ID
  name TEXT NOT NULL,
  secret_hash TEXT NOT NULL,        -- SHA-256(帳號密鑰)
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE signups (              -- 每個 IP 每日建立數（只存 IP 的雜湊）
  ip_hash TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, day)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- max_accounts 等
CREATE TABLE wallets (
  account_id TEXT PRIMARY KEY,
  coins INTEGER NOT NULL DEFAULT 0, train INTEGER NOT NULL DEFAULT 0,
  arcane INTEGER NOT NULL DEFAULT 0, proof INTEGER NOT NULL DEFAULT 0,
  CHECK (coins >= 0 AND train >= 0 AND arcane >= 0 AND proof >= 0)
);
CREATE TABLE transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL, t INTEGER NOT NULL,
  reason TEXT NOT NULL,             -- migrate / run / buy / train / skill / promote / admin
  ref TEXT,                         -- 相關的副本、商品或道具 ID
  coins INTEGER NOT NULL DEFAULT 0, train INTEGER NOT NULL DEFAULT 0,
  arcane INTEGER NOT NULL DEFAULT 0, proof INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE periods (               -- 每日幣上限、當日首通、限購
  account_id TEXT NOT NULL, key TEXT NOT NULL,  -- '2026-12-11' 或 '2026-W50'
  coins INTEGER NOT NULL DEFAULT 0, cleared INTEGER NOT NULL DEFAULT 0,
  buys TEXT NOT NULL DEFAULT '{}',  -- {"card_mid": 2}
  PRIMARY KEY (account_id, key)
);
CREATE TABLE items (                 -- 待領取道具
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
  kind TEXT NOT NULL,                -- card_small / card_mid / card_large
  created_at INTEGER NOT NULL, claimed_at INTEGER
);
CREATE TABLE runs (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
  diff TEXT NOT NULL, start INTEGER NOT NULL, seed INTEGER NOT NULL,
  snapshot TEXT NOT NULL, result TEXT NOT NULL, rewards TEXT,
  claimed_at INTEGER
);
CREATE TABLE requests (              -- 重送防護，保留 7 天
  account_id TEXT NOT NULL, req_id TEXT NOT NULL,
  response TEXT NOT NULL, t INTEGER NOT NULL,
  PRIMARY KEY (account_id, req_id)
);
```

錢包每次變動都在同一個交易內「更新 wallets + 新增 transactions」，餘額不足由 CHECK 擋下並回 `insufficient`。

## 5. API

所有回應都是 JSON。玩家請求帶 `Authorization: Bearer <帳號ID>.<密鑰>`（取自存檔的 `global.dungeon.account`）；會改錢包的請求帶 `reqId`（前端產生的 UUID）。建立帳號的 `reqId` 讓斷線重送不會建出兩個帳號。

### 5.1 玩家

| 方法與路徑 | 內容 | 回應 |
| --- | --- | --- |
| `POST /v1/accounts` | `{reqId, migrate:{coins,train,arcane,proof}}` | `{account:{id, secret}, me}`；預設名稱「冒險者 #四位數字」；IP 每日上限或總數上限時 429 `signup_limit` |
| `GET /v1/me` | — | `me`（見下） |
| `PATCH /v1/me` | `{name}` | `me` |
| `POST /v1/runs` | `{reqId, diff, snapshot}` | `me` |
| `POST /v1/runs/claim` | `{reqId}` | `me` |
| `POST /v1/spend` | `{reqId, kind:'train'\|'skill'\|'promote', cls, lv, idx}` | `me` |
| `POST /v1/shop/buy` | `{reqId, item}` | `me` |
| `POST /v1/items/claim` | `{ids:[...]}` | `{claimed:[{id,kind}], me}` |

`me` 是前端需要的一切，一次拿齊，減少請求數：

```json
{
  "account": {"id": "a_x", "name": "Sychien"},
  "wallet": {"coins": 120, "train": 5, "arcane": 0, "proof": 1},
  "today": {"key": "2026-12-11", "coins": 80, "cleared": true, "buys": {"card_mid": 1}},
  "week": {"key": "2026-W50", "buys": {}},
  "shop": [{"id": "card_small", "price": 60, "left": null}, ...],
  "items": [{"id": "i_x", "kind": "card_mid"}],
  "run": {"diff": "normal", "start": 0, "revealed": 2, "total": 5,
          "floors": [ ...只有已揭曉的層... ], "done": false, "rewards": null},
  "serverTime": 1765440000000
}
```

`spend` 的費用由伺服器依 `config.js` 與前端送來的職業等級 `lv` 計算。英雄等級仍在本地，階段 2 信任客戶端（SA 範圍外），階段 3 再加檢查。

### 5.2 管理（`X-Admin-Key` 標頭，值為 Worker 密鑰 `ADMIN_KEY`）

| 方法與路徑 | 內容 |
| --- | --- |
| `PUT /admin/settings` | `{max_accounts, signups_per_ip_day}`（兩者皆可調整） |
| `GET /admin/accounts` | 帳號、錢包、停用狀態 |
| `GET /admin/accounts/:id/transactions` | 交易紀錄 |
| `POST /admin/accounts/:id/disable`、`/enable` | 停用、恢復 |
| `POST /admin/accounts/:id/transfer` | `{to}`：把錢包與未領取道具轉到另一個帳號，原帳號停用（存檔遺失時用） |
| `POST /admin/accounts/:id/grant` | `{coins,train,arcane,proof,items:[kind...],note}`，記為 `admin` 交易 |

`server/scripts/admin.mjs` 包裝成指令：`node scripts/admin.mjs settings --max-accounts 300`、`... accounts`、`... grant <id> --coins 500` 等。

### 5.3 錯誤格式

`{"error": "<代碼>", "message": "..."}`，HTTP 狀態碼：400 參數錯、401 帳號密鑰無效、403 停用、404 找不到、409 狀態衝突（已有出征、已領取）、422 餘額或限購不足、429 請求過多。前端依代碼顯示對應字串。

## 6. 主要流程

### 6.1 建立帳號與匯入

```mermaid
sequenceDiagram
    participant U as 玩家
    participant C as 前端
    participant S as 伺服器
    U->>C: 按下解鎖（質粒足夠才可按）
    C->>S: POST /v1/accounts {reqId, migrate}
    Note over C: 失敗或逾時：顯示「需要連線」，不扣質粒，解鎖取消
    S->>S: 檢查 IP 與總數上限、建立帳號、匯入錢包（reason=migrate）
    S-->>C: {account:{id, secret}, me}
    C->>C: 扣質粒、unlocked=true，存檔寫 account={id, secret}、migrated=帳號ID，本地幣與素材清零，立即存檔
    C-->>U: 顯示帳號已建立（提示：換電腦時匯出、匯入存檔即可）
```

`migrate` 數值上限：幣 10000、各素材 1000（防止明顯竄改的數字；超過則以上限匯入）。已有 `migrated` 的存檔不再送 `migrate`。

### 6.2 出征

```mermaid
sequenceDiagram
    participant C as 前端
    participant S as 伺服器
    C->>S: POST /v1/runs {reqId, diff, snapshot}
    S->>S: 檢查快照、seed=隨機、simulateRun（core.js）、存 runs
    S-->>C: me（run.revealed=0）
    loop 每個遊戲天（約 5 秒）且頁籤開著，或每 60 秒
        C->>S: GET /v1/me
        S-->>C: 只回傳 floor ≤ (now-start)/2分鐘 的層
    end
    C->>S: POST /v1/runs/claim {reqId}
    S->>S: 依台灣時間的今日紀錄算獎勵、入帳（reason=run）
    S-->>C: me
```

逐層訊息：前端比較前後兩次 `run.revealed`，把新揭曉的層寫進訊息記錄（沿用階段 1 字串）。

### 6.3 購買與領取

```mermaid
sequenceDiagram
    participant C as 前端
    participant S as 伺服器
    C->>S: POST /v1/shop/buy {reqId, item}
    S->>S: 扣幣、限購 +1、加速卡建立 items（未領取）；素材包直接入錢包
    S-->>C: me（items 多一件）
    C->>S: POST /v1/items/claim {ids}
    S->>S: 未領取的才標記 claimed_at
    S-->>C: {claimed, me}
    C->>C: claimed 的卡片加入本地 cards，ID 記入存檔 claimedItems
```

若前端收到回應前斷線：重新整理後 `GET /v1/me`，該道具已不在 `items`，但本地沒加卡。為避免這種遺失，`items/claim` 的回應也記在 `requests` 表（用 `reqId`），前端重送同一個 `reqId` 會拿到同一個 `claimed` 清單；本地以 `claimedItems` 判斷是否已加過卡，所以不會重複加。

### 6.4 離線

- `net.js` 每個請求 10 秒逾時；失敗把 `online=false`，地下城頁籤顯示橫幅與「重試」。
- 需要伺服器的按鈕全部停用；英雄、職業等級、遺物、卡池使用等本地功能照常。
- 主迴圈的自動同步失敗只記一次主控台警告，不重試洪水（之後每 60 秒試一次）。

## 7. 前端修改

| 檔案 | 修改 |
| --- | --- |
| `src/dungeon/net.js`（新增） | `api(method, path, body)`：從存檔取帳號密鑰加到標頭、逾時、錯誤轉換；`session` 物件（`me`、`online`、`lastSync`）只存在記憶體 |
| `src/dungeon/config.js` | `server: { url, timeoutMs: 10000, syncMs: 60000 }`；本機開發可用 `localStorage.dungeonServer` 覆寫網址 |
| `src/dungeon/core.js` | `dayKeyTW(t)`、`weekKeyTW(t)`（UTC+8、週一開始）；前後端共用 |
| `src/dungeon/state.js` | 移除本地錢包操作（`buy`、`claimRun`、`levelClass` 的扣款）；改為「呼叫伺服器成功後才改本地」的非同步動作；`ensureDungeon` 加 `migrated`、`claimedItems`；舊的 `coins`、`mats`、`daily`、`weekly`、`run`、`history` 保留到匯入後清零 |
| `src/dungeon/hooks.js` | `dungeonTick` 改為：頁籤開著或有出征時，依 `syncMs` 同步 `me` 並產生逐層訊息 |
| `src/dungeon/ui.js` | 帳號區、離線橫幅、待領取清單、所有數字改讀 `session.me`（見第 8 節） |
| `strings/*.json` | 新增 `dungeon_net_*`、`dungeon_acc_*`、錯誤代碼字串 |
| `src/index.js` 頂端列 | 原生加速剩餘時間（`.atime`）旁加卡池倒數，只在卡池 > 0 時顯示；提示文字「先用完原本的加速，再用加速卡」 |

存檔欄位（`global.dungeon`）新增：`account`（`{id, secret}` 或 null）、`migrated`（帳號 ID 或 false）、`claimedItems`（最近 200 個已套用的道具 ID）。帳號綁定存檔：一份存檔一個帳號，匯出、匯入時帳號跟著存檔走。已建立帳號時，設定頁匯出按鈕旁顯示提示「存檔含地下城帳號密鑰，給別人等於給出帳號」（FR-ACC-6），改動 `src/index.js` 匯出區一行。

## 8. UI/UX 設計

### 8.1 畫面線框

**英雄頁：帳號建立中或失敗**（解鎖後自動建立，平常不會停在這裡）

```
┌ 地下城 ─────────────────────────────────────────────┐
│ [英雄] 職業  遺物  副本  商店                          │
├─────────────────────────────────────────────────────┤
│ ┌ 地下城帳號 ───────────────────────────────────┐   │
│ │ 正在建立地下城帳號…（或：建立失敗 [重試]）      │   │
│ │ 帳號綁定這份存檔；換電腦時匯出、匯入存檔即可。 │   │
│ │ ⓘ 建立時會匯入此存檔的 120 幣與素材（一次）     │   │
│ └────────────────────────────────────────────────┘   │
│ 英雄等級 12 / 20   經驗值 340 / 535                  │
│ （以下同階段 1：能力值表、成就加成、遺物欄位）         │
└─────────────────────────────────────────────────────┘
```

**英雄頁：已登入**

```
┌ 地下城帳號 ── Sychien ● 已連線 ─────────────── [改名] ┐
│ 地下城幣 120 · 手冊 5 · 粉塵 0 · 證明 1                  │
└──────────────────────────────────────────────────────────┘
```

**頂端列：卡池倒數**（遊戲原本的頂端列，暫停按鈕左側）

```
 … 年 12 春 34   ⏱ 1h 20m   🂠 2h 45m   ⏸
                  │原生加速   │加速卡池（滑鼠移上：先用完原本的加速，再用加速卡）
```

**離線橫幅（所有子頁頂端）**

```
┌──────────────────────────────────────────────────────┐
│ ⚠ 連不上地下城伺服器。主線遊戲不受影響。  [重試]       │
└──────────────────────────────────────────────────────┘
```

**商店頁**

```
│ 地下城幣 120（今日 80 / 500）                        │
│ 小加速卡（15 分鐘）     60 幣                [購買]  │
│ 中加速卡（1 小時）     200 幣  今日剩 2      [購買]  │
│ 大加速卡（3 小時）     550 幣  本週剩 2      [購買]  │
│ 訓練手冊 x10           120 幣                [購買]  │
│ ── 待領取（2）─────────────────── [全部領取]         │
│ 中加速卡  12/11 15:02                        [領取]  │
│ 小加速卡  12/11 14:40                        [領取]  │
│ ── 我的加速卡 ──（同階段 1：使用按鈕、卡池時間）      │
```

**副本頁：出征中**

```
│ 出征：普通，職業 戰士        開始於 15:10             │
│ 第 1 層通過，6 回合（造成 120，承受 40）              │
│ 第 2 層通過，8 回合（造成 150，承受 70）              │
│ 第 3 層結果還有 1 分 20 秒   ▓▓▓▓▓▓░░░░               │
│ ⓘ 關掉遊戲也會繼續，回來時結果會在這裡。               │
```

### 8.2 操作流程

```mermaid
flowchart TD
    A[打開地下城頁籤] --> B{已解鎖?}
    B -- 否 --> B1[解鎖畫面（階段 1）]
    B -- 是 --> C{存檔有帳號?}
    C -- 否 --> D[自動 POST /v1/accounts]
    D -->|成功| E[寫入存檔並立即存檔]
    D -->|失敗| G
    E --> F
    C -- 是 --> F[同步 me]
    F -->|失敗| G[離線橫幅 + 本地功能可用]
    G -->|重試| F
    F -->|成功| H[各子頁顯示伺服器數字]
    H --> I{有待領取道具?}
    I -- 是 --> J[商店頁籤顯示紅點數字]
```

### 8.3 互動細節

- 送出中的按鈕顯示轉圈並停用，避免連點；回應回來才更新數字（不做樂觀更新，數字永遠是伺服器的）。
- 錯誤以按鈕旁一行紅字顯示，3 秒後淡出；離線錯誤改用橫幅。
- 建立帳號成功後立即存檔，避免帳號建立了但密鑰還沒寫進存檔就關掉頁面。
- 子頁籤標題加數字徽章：商店（待領取數）、副本（可領取時顯示「!」）。
- 所有時間以玩家電腦的時區顯示；每日與每週重設提示固定寫「台灣時間 00:00」。

## 8.4 GitHub Pages

- 在 repo 設定啟用 Pages：來源 `master` 分支根目錄。網址為 `https://shiangyuan.github.io/Evolve/`。
- 建置後的 `evolve/main.js` 已在 repo，不需另外的建置流程。
- Worker 的 CORS 允許清單：`https://shiangyuan.github.io`、`http://localhost:8000`、`http://localhost:8123`（測試用）。

## 9. 部署

| 項目 | 做法 |
| --- | --- |
| 憑證 | 權杖是雲端工作環境的網路密鑰，連 `api.cloudflare.com` 時由代理自動帶入 `Authorization` 標頭；執行 wrangler 時 `CLOUDFLARE_API_TOKEN` 給任意佔位值即可。`CLOUDFLARE_ACCOUNT_ID` 為環境變數。權杖 2027-12-11 到期 |
| 首次部署 | `cd server && npx wrangler deploy`；`npx wrangler secret put ADMIN_KEY`（隨機產生，告訴你存放處） |
| 網址 | `https://evolve-dungeon.evolve-dungeon-server.workers.dev`，寫進 `src/dungeon/config.js` |
| 更新 | 同一個 PR 內改程式後再 `wrangler deploy`；資料表變更以 `schema_version` 表做遞增遷移 |
| 額度 | 部署前核對 Workers 與 Durable Objects 免費額度；本設計每位玩家每小時約 60 次以內的請求 |

## 10. 安全

- 帳號密鑰 32 位元組隨機值，伺服器只存 SHA-256。存檔遺失時沒有自助復原，由管理者把錢包轉到新帳號（`POST /admin/accounts/:id/transfer {to}`）。
- 建立帳號的防濫用：IP 只以「IP + 伺服器密鑰」的雜湊保存；同 IP 每日 5 個、總數 200（可由管理指令調整）。
- 英雄快照檢查：職業存在、技能屬於該職業、六項能力值為 0 到 10000 的整數。超出就拒絕（簡單防呆，完整上限檢查在階段 3）。
- 每個帳號每分鐘最多 60 個請求（Durable Object 內計數），超過回 429。
- `ADMIN_KEY` 只存在 Worker 密鑰與你的電腦，不進 repo。

## 11. 與階段 1 程式的相容

- 未解鎖、未登入的玩家：遊戲行為與階段 1 相同，不發任何網路請求。
- 階段 1 的出征若在升級時還沒領取：建立帳號前可以照舊在本地領取；建立帳號時一併匯入。建立帳號後本地出征功能停用。
- `test/fixtures/` 三份存檔仍可載入；新增一份「已登入」狀態的測試流程（見測試計畫）。

## 12. 順帶修正的階段 1 問題

- 加速卡名稱以小時四捨五入，小加速卡（15 分鐘）會顯示成「0 小時」。改為不足 1 小時時以分鐘顯示。
