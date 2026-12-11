# 階段 3 系統設計文件（SD）：多人副本

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.1 |
| 狀態 | 待確認 |
| 依據 | `sa.md` v0.2、`../phase-2/sd.md` |

## 1. 設計原則

1. **一個帳本放全部**：房間、成員、戰鬥結果和錢包都放在階段 2 的 `Ledger` Durable Object。朋友規模（200 個帳號以內）一個 Durable Object 就裝得下。結算時，標記房間已結束和入帳在同一個 SQLite 交易裡完成，不需要跨 Durable Object 通訊。
2. **單人是一人的房間**：單人副本和多人房間共用同一張表和同一條結算路徑，只是單人沒有房間碼和集結時間。
3. **一份戰鬥程式**：隊伍模擬 `simulateParty` 寫在 `core.js`，前後端共用。只有一名英雄時，直接呼叫階段 1 的 `simulateRun`，所以單人結果和以前完全相同。
4. **時間到就發生**：集結到期、每層揭曉、結束入帳都由 Durable Object 的鬧鐘（alarm）觸發。所有人都離線也照樣進行。任何請求進來時也會先補做已到期的事，所以鬧鐘晚到也不會出錯。
5. **推送只是加速**：WebSocket 只負責「有新東西了」的通知和最新狀態。資料仍以 `/v1/me` 為準，沒有 WebSocket 時退回每分鐘查詢（沿用階段 2）。

## 2. 整體架構

```mermaid
flowchart LR
    subgraph Browser["瀏覽器（每位玩家）"]
        UI["副本頁籤 ui.js"]
        Online["online.js 動作"]
        Live["live.js WebSocket"]
    end
    subgraph CF["Cloudflare"]
        W["Worker：路由、CORS、WebSocket 升級"]
        L[("Ledger Durable Object<br/>SQLite：帳號、錢包、房間、成員<br/>alarm：集結、揭曉、入帳<br/>WebSocket Hibernation")]
    end
    Online -- "HTTPS /v1/rooms…" --> W
    Live -- "wss /v1/live?ticket=…" --> W
    W --> L
    L -- "推送 me" --> Live
```

## 3. 目錄與檔案

```
src/dungeon/
  core.js        + simulateParty、partyMonster、statCaps、runRewards 加 bonus
  config.js      + party 設定（集結時間、人數、加成、房間碼字元）
  online.js      + 開房、加入、離開、提早出發、更新快照、看過結果
  live.js        新增：WebSocket 連線、重連、退回查詢
  ui.js          副本頁改為大廳／集結中／進行中／結果四種畫面
  state.js       + 房間鎖定（沿用 run 鎖）、結果寫入歷史
server/src/
  ledger.js      + rooms、members 資料表，alarm()，webSocketMessage/Close
  rooms.js       新增：房間邏輯（建立、加入、開打、結算），由 ledger 呼叫
  validate.js    + 快照數值上限
  index.js       + /v1/live 升級轉交 Durable Object
```

## 4. 設定（`config.js` 新增）

```js
party: {
    maxMembers: 4,
    musterMs: 30 * 60 * 1000,      // 集結 30 分鐘
    earlyStartMin: 2,              // 房主提早出發至少要 2 人
    hpPerMember: 1,                // 怪物血量 × (1 + hpPerMember × (人數 - 1))，即 × 人數
    bonusPerMember: 0.10,          // 每多一人，每人獎勵 +10%
    codeChars: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',   // 去掉 0 O 1 I L
    codeLength: 6,
    joinFailsPerMinute: 10,
    keepDays: 7,                   // 結束的房間保留天數
    historyMax: 10
}
```

## 5. 資料庫（Ledger SQLite 新增）

```sql
CREATE TABLE rooms (
  id TEXT PRIMARY KEY,                 -- r_xxxxxxxx
  code TEXT UNIQUE,                    -- 集結中才有，單人為 NULL
  host TEXT NOT NULL,                  -- 帳號 ID
  diff TEXT NOT NULL,
  state TEXT NOT NULL,                 -- gathering | running | done | disbanded
  created_at INTEGER NOT NULL,
  muster_end INTEGER,                  -- 單人為 NULL
  start INTEGER,                       -- 出發時間
  seed INTEGER,
  result TEXT,                         -- simulateParty 結果 JSON
  pushed INTEGER NOT NULL DEFAULT 0,   -- 已推送的揭曉層數
  settled_at INTEGER);
CREATE INDEX rooms_state ON rooms (state);

CREATE TABLE members (
  room_id TEXT NOT NULL, account_id TEXT NOT NULL,
  slot INTEGER NOT NULL,               -- 加入順序，決定模擬中的英雄編號
  snapshot TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  rewards TEXT,                        -- 入帳時寫入
  seen_at INTEGER,                     -- 玩家按「知道了」
  PRIMARY KEY (room_id, account_id));
CREATE INDEX members_account ON members (account_id, seen_at);

CREATE TABLE live_tickets (ticket TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires INTEGER NOT NULL);
```

- 「進行中」的定義：帳號在某個 `state` 為 gathering 或 running 的房間中。一個帳號同時只能有一個。
- 階段 2 的 `runs` 表：升級時把未領取的單人副本照舊結算入帳，標記已領取。之後只讀不寫，歷史改從 `members` 讀。
- 每天第一次鬧鐘清掉超過 7 天的 done 或 disbanded 房間，以及過期的 ticket。

## 6. 隊伍戰鬥（`core.js`）

```js
// snapshots: [{ cls, stats, skills, name }]，依加入順序
simulateParty(snapshots, diff, seed, cfg) → {
  floors: [{ floor, win, rounds, boss,
             heroes: [{ dealt, taken, hpLeft, down, healed, shielded }] }],
  cleared
}
```

- **一人時**：直接呼叫 `simulateRun`，再把結果轉成上面的格式（`heroes` 只有一筆）。這樣保證單人結果與階段 2 完全相同（FR-PARTY-7）。
- **怪物**：沿用 `monsterFor`，血量再乘人數。
- **回合**：所有英雄與怪物依敏捷由高到低行動，同敏捷時英雄先，英雄之間依加入順序。倒下的英雄跳過。
- **怪物選目標**：存活英雄中有嘲諷（`taunt`）的優先。有多名時選目前血量比例最高的，沒有就用亂數平均選。
- **作用於隊友的技能**：
  - `heal`（治療）：觸發條件改看「血量比例最低的存活隊友」，補在他身上。
  - `protect`（保護）：同上，給他護盾。
  - `blessing`（祝福）：每回合回復全隊存活者。
  - `taunt`：只影響怪物選目標。
  - 其他技能（攻擊類、`rage`、`block`、`dodge`）維持作用於自己。
- **倒下與下一層**：血量歸零就標記 `down`，本層不再行動。下一層開始時，所有人回復 `floorHeal`（20%）最大血量；倒下的人以這個血量復活。
- **勝敗**：怪物血量歸零為勝；全隊倒下或超過回合上限為敗，敗了副本結束。
- **獎勵**：`runRewards(result, diff, { dailyCoins, clearedToday, bonus })`，`bonus = 1 + 0.1 × (人數 − 1)`。先乘加成，再套每日上限。每位成員各算一次：依自己今天已拿的幣與當日首通狀態，各自計算。

## 7. 快照數值上限（`validate.js`）

伺服器啟動時，依設定算出每項能力值的上限：

```
上限[s] = floor( (max_職業 classStats(職業, classMaxLevel)[s]
                 + relicSlots.max × rarity[5].affixes × rarity[5].range[1])
                × (1 + achievement.cap) )
```

以目前設定計算：最高職業能力 5 + 20 × 4 = 85，遺物 6 × 5 × 18 = 540，合計 625 × 1.3，約 812。超過任何一項就回 `snapshot_invalid`。這只是寬鬆的防呆，擋住明顯竄改。完整驗證要等英雄資料上伺服器才做得到，不在本專案範圍。

## 8. API

### 8.1 玩家（`Authorization: Bearer <id>.<secret>`，同階段 2）

| 方法與路徑 | 內容 | 回傳 |
| --- | --- | --- |
| `GET /v1/me` | 階段 2 欄位，加上 `room`（目前房間，見下）與 `results`（未看過的結果） | me |
| `POST /v1/rooms` | `{reqId, diff, snapshot}` 開房 | me，`room.code` 為房間碼 |
| `POST /v1/rooms/join` | `{reqId, code, snapshot}` | me；錯誤 `room_not_found`、`room_full`、`room_started`、`busy` |
| `PUT /v1/rooms/snapshot` | `{snapshot}` 集結中更新自己的快照 | me |
| `POST /v1/rooms/leave` | 成員離開；房主離開等於解散 | me |
| `POST /v1/rooms/start` | 房主提早出發（至少 2 人） | me；錯誤 `not_host`、`too_few` |
| `POST /v1/runs` | `{reqId, diff, snapshot}` 單人出發：建立一人房間，直接 running | me |
| `POST /v1/results/seen` | `{ids}` 把結果收進歷史 | me |
| `POST /v1/runs/claim` | 保留給還在用舊頁面的玩家：等同把目前結果標記為看過 | me |
| `POST /v1/live/ticket` | 取得 60 秒有效的連線票 | `{ticket}` |
| `GET /v1/live?ticket=` | WebSocket 升級 | 推送訊息 |

`room` 的格式：

```json
{
  "id": "r_…", "code": "K7MPQ2", "diff": "hard", "state": "gathering",
  "host": "a_…", "musterEnd": 1797000000000, "start": null,
  "members": [{ "id": "a_…", "name": "Sychien", "cls": "knight", "slot": 0, "me": true }],
  "floorMs": 120000, "revealed": 0, "total": 5,
  "floors": []
}
```

- 進行中時，`floors` 只包含已揭曉的層（同階段 2），每層有 `heroes` 陣列，順序與 `members` 相同。
- `results` 是已入帳、還沒按「知道了」的場次，含房間摘要、隊友、`rewards`（自己的）、`cleared`。

### 8.2 WebSocket

- 連線：`POST /v1/live/ticket` 取得票，再連 `wss://…/v1/live?ticket=…`。瀏覽器的 WebSocket 不能帶 `Authorization` 標頭，所以用一次性的票。Worker 把升級請求轉給 Ledger，Ledger 用 `ctx.acceptWebSocket(ws, [accountId])` 接下，標籤是帳號 ID。
- 伺服器推送 `{ "type": "me", "me": {…} }`，只推給受影響的帳號。觸發時機：成員加入、離開或更新快照、出發、每層揭曉、入帳、解散。
- 客戶端可送 `{ "type": "ping" }`。伺服器用 `setWebSocketAutoResponse` 回 `pong`，不會喚醒 Durable Object。
- 斷線後依 2、4、8 秒…重連，上限 60 秒。連不上時照階段 2 每分鐘查詢。

### 8.3 管理（`X-Admin-Key`）

| 方法與路徑 | 內容 |
| --- | --- |
| `GET /admin/rooms?state=` | 房間清單 |
| `POST /admin/rooms/:id/disband` | 強制解散（集結中或進行中皆可；進行中解散不發獎勵） |

`scripts/admin.mjs` 加上 `rooms` 與 `disband <id>` 兩個指令。

## 9. 主要流程

### 9.1 開房到入帳

```mermaid
sequenceDiagram
    participant H as 房主
    participant F as 朋友
    participant L as Ledger
    H->>L: POST /v1/rooms {diff, snapshot}
    L-->>H: room.code = K7MPQ2，鬧鐘設在 musterEnd
    H-->>F: （聊天軟體）貼上房間碼
    F->>L: POST /v1/rooms/join {code, snapshot}
    L-->>H: WS 推送：成員 +1
    alt 房主提早出發
        H->>L: POST /v1/rooms/start
    else 集結時間到
        L->>L: alarm()：開打
    end
    L->>L: simulateParty，存 result，鬧鐘設在第 1 層揭曉
    loop 每 2 分鐘
        L->>L: alarm()：揭曉一層
        L-->>H: WS 推送
        L-->>F: WS 推送
    end
    L->>L: 最後一層：同一交易內入帳每位成員、state = done
    L-->>H: WS 推送 results
    L-->>F: WS 推送 results
```

### 9.2 鬧鐘

`alarm()` 與每個請求開頭都會呼叫 `tick(now)`：

1. 集結中、`muster_end ≤ now` 的房間：開打（只剩房主一人也開打）。
2. 進行中的房間：算出已揭曉層數，大於 `pushed` 就推送並更新 `pushed`。
3. 已全部揭曉的房間：在一個 `transactionSync` 裡替每位成員算獎勵、寫錢包與交易紀錄（原因 `run`，ref 為房間 ID）、寫 `members.rewards`、`state = done`。
4. 把鬧鐘設在下一個事件時間：最早的 `muster_end` 或下一層揭曉時間。沒有就不設。

因為每一步都依 `state` 與 `pushed` 判斷，重複執行不會重複入帳。

### 9.3 房間碼

- 從 31 個字元中隨機取 6 個，約 8.9 億種組合。產生時若和集結中的房間重複就重抽。
- 開打或解散時把 `code` 設為 NULL，房間碼立刻失效。
- 加入失敗（找不到房間）每帳號每分鐘最多 10 次，超過回 `rate_limited`。

## 10. 前端修改

- `online.js`：
  - 新增 `createRoomOnline(diff)`、`joinRoomOnline(code)`、`leaveRoomOnline()`、`startRoomOnline()`、`updateSnapshotOnline()`、`seeResultsOnline(ids)`。
  - `claimRunOnline` 改為 `seeResultsOnline`。
  - `applyMe` 依 `me.room` 設定本地鎖定：只有進行中才鎖職業與遺物（沿用 `markServerRun`），集結中不鎖。
- 集結中換職業、升級或換遺物（FR-ROOM-7）：本地改完後自動送 `PUT /v1/rooms/snapshot`，名單立即更新。送出失敗時顯示錯誤列，名單維持舊職業，出發時以伺服器上的快照為準。
- `live.js`：
  - 頁籤打開、而且有房間或未看過的結果時才連線，關掉頁籤 60 秒後斷線，平常不常駐連線。
  - 收到 `me` 就呼叫 `applyMe`。
- `state.js`：看過的結果寫進 `global.dungeon.history`（最多 10 筆，加上 `party` 欄位：隊友名稱與職業）。
- 訊息紀錄：入帳時寫一則「地下城：副本結束，獲得 120 幣…」。

## 11. UI/UX 設計

### 11.1 畫面線框

**副本頁：大廳**

```
┌ 地下城 ─────────────────────────────────────────────┐
│ 英雄  職業  遺物  [副本]  商店                        │
├─────────────────────────────────────────────────────┤
│ ┌ 單人 ────────────────────────────────────────┐    │
│ │ 選難度出發：[普通] [困難] [地獄]                │    │
│ └────────────────────────────────────────────────┘    │
│ ┌ 和朋友一起 ──────────────────────────────────┐    │
│ │ 開房：[普通] [困難] [地獄]                      │    │
│ │ 加入：[ K7MPQ2  ] [加入]                         │    │
│ │ ⓘ 開房後把房間碼傳給朋友，30 分鐘後自動出發。   │    │
│ └────────────────────────────────────────────────┘    │
│ ── 最近紀錄 ──                                        │
│ 12/11 20:30 困難 3 人 通關 +156 幣                     │
└─────────────────────────────────────────────────────┘
```

**副本頁：集結中（房主看到的畫面）**

```
│ 房間 K7MPQ2 [複製]        困難        自動出發 24:13   │
│ ┌──────────────────────────────────────────────┐     │
│ │ 1 Sychien（房主）  騎士  Lv 14                │     │
│ │ 2 阿明             牧師  Lv 9                 │     │
│ │ 3 等待加入…                                  │     │
│ │ 4 等待加入…                                  │     │
│ └──────────────────────────────────────────────┘     │
│ 獎勵加成 +10%（每多一人 +10%）                         │
│ [提早出發]  [解散]                                     │
│ ⓘ 出發前可以換職業或遺物，名單會自動更新。             │
```

成員看到的畫面相同，只是按鈕換成 `[離開]`。

**副本頁：進行中**

```
│ 困難 · 3 人 · 出發於 20:30                             │
│ 第 1 層 通過 7 回合                                    │
│   Sychien 騎士  造成 210 承受 180  ♥ 62%               │
│   阿明   牧師  造成  60 承受  20  ♥ 95%  治療 140       │
│   小芳   刺客  造成 340 承受  90  ✖ 倒下               │
│ 第 2 層 結果還有 1 分 05 秒   ▓▓▓▓▓░░░░░               │
│ ⓘ 關掉遊戲也會繼續，結束時獎勵自動入帳。               │
```

**副本頁：結果（未看過）**

```
│ ┌ 新 ─────────────────────────────────────────┐      │
│ │ 困難 · 3 人 · 通關！                          │      │
│ │ 已入帳：156 幣 · 手冊 6 · 粉塵 3 · 證明 1      │      │
│ │ （含 3 人加成 +20%）                            │      │
│ │ （逐層結果同進行中）                    [知道了] │      │
│ └──────────────────────────────────────────────┘      │
```

**副本子頁籤徽章**：集結中顯示人數（例如 `2/4`），有未看過的結果時顯示「!」。

### 11.2 操作流程

```mermaid
flowchart TD
    A[打開副本頁] --> B{有未看過的結果?}
    B -- 是 --> R[結果畫面] -->|知道了| C
    B -- 否 --> C{目前房間?}
    C -- 無 --> L[大廳]
    L -->|單人出發| RUN[進行中]
    L -->|開房| G[集結中]
    L -->|輸入房間碼加入| J{加入成功?}
    J -- 是 --> G
    J -- 否 --> L1[按鈕旁顯示原因：找不到、已滿、已出發] --> L
    C -- 集結中 --> G
    G -->|房主提早出發或時間到| RUN
    G -->|離開或解散| L
    C -- 進行中 --> RUN
    RUN -->|最後一層揭曉，自動入帳| R
```

### 11.3 互動細節

- 房間碼輸入會自動轉成大寫，並去掉空白與破折號。易混淆的字元在產生時就排除了。
- `[複製]` 用 `navigator.clipboard`，成功時按鈕短暫變成「已複製」。
- 倒數每秒更新，只在副本頁開著時計算。
- 成員變動時名單那一列短暫閃一下（CSS 動畫 0.6 秒）。
- 加入時的英雄快照依目前職業產生；名單上顯示職業與職業等級。
- 錯誤沿用階段 2 的錯誤列，新增錯誤碼：`room_not_found`、`room_full`、`room_started`、`busy`、`not_host`、`too_few`。

## 12. 部署與升級

- `wrangler.toml` 不需要新的 Durable Object 類別，也不需要新的遷移標籤。資料表在 Ledger 啟動時以 `CREATE TABLE IF NOT EXISTS` 建立，另加一個 `schema_version` 設定值控制一次性升級（結算舊的 `runs`）。
- 本機測試：`TEST_MODE=1` 時，`TEST_MUSTER_MS` 可縮短集結時間（同階段 2 的 `TEST_FLOOR_MS`）。
- 前後端同一個 PR 部署：先部署伺服器（相容舊前端：`/v1/runs` 與 `/v1/runs/claim` 保留），再合併 PR，GitHub Pages 更新前端。

## 13. 安全

- 房間碼不能當身分：加入仍要帳號驗證。每帳號每分鐘的加入失敗次數有上限。
- WebSocket 票是一次性的，60 秒過期，只存在 SQLite。
- 快照數值上限見第 7 節。
- 推送只送給房間成員，不透露其他房間的資訊。

## 14. 與階段 2 的相容

| 項目 | 處理 |
| --- | --- |
| 未領取的單人副本 | 伺服器升級時自動結算入帳；前端顯示為一筆未看過的結果 |
| `POST /v1/runs/claim` | 保留，等同看過結果 |
| 本地 `global.dungeon.run` 鎖 | 沿用，`markServerRun` 改讀 `me.room`，只在進行中鎖定 |
| 歷史紀錄 | 舊紀錄沒有 `party` 欄位，顯示為單人 |
