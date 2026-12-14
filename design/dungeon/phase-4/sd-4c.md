# 階段 4c 系統設計文件（SD）：進階職業、地城主題與每週輪替商店

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.1 |
| 狀態 | 待確認 |
| 依據 | `sa-4c.md` v0.3、`sd-4b.md` v0.2、`sd-4a.md` v0.2 |

## 1. 設計原則

1. **沿用 4b 的戰鬥流程**。主題、首領機制、僕從、光環都加在 `combat.js` 的同一個事件迴圈裡，不另寫一套。一般副本的結果和 4b 完全相同（同樣的種子得到同樣的戰報）。
2. **種類寫程式，數字進平衡表**。新主題、新機制、新職業、新技能、新商品是程式；倍率、間隔、價格、權重全部是平衡表欄位。
3. **本週商品不用存**。每週的 3 件由「週」算出來（同一週任何時候算都一樣），只有管理者指定時才存一筆。
4. **新物品比照加速卡**。經驗書和重骰券買了先在伺服器「待領取」，領取後放進存檔使用。重骰的結果由物品編號決定，所以重新整理刷不掉。

## 2. 目錄與檔案

| 檔案 | 修改 |
| --- | --- |
| `src/dungeon/config.js` | 新增 `themes`、`rotation`；新增職業 `bard`、`summoner` 與 4 個技能；堡壘主屬性改為 `def`、`agi` |
| `src/dungeon/combat.js` | 主題傾向、再生、熔岩噴發、骷髏、生命虹吸、戰歌、幸運之歌、角色「輔助」 |
| `src/dungeon/core.js` | `runRewards` 加主題加成；`weekRotation(weekKey, cfg, pinned)`；`rerollRelic(relic, seed, cfg)` |
| `src/dungeon/state.js` | 新物品的領取與使用；`pushHistory` 多存 `theme` |
| `src/dungeon/sim.js`、`admin/sim-tab.js` | 模擬器加主題選單與首領機制的輸出 |
| `src/dungeon/balance-meta.js` | 新欄位說明；新分類「副本主題」「輪替商店」；傾向序列是下拉選單 |
| `src/dungeon/admin/rotation-tab.js`（新） | 管理網頁「輪替商店」頁籤：看本週與後 3 週、指定某週商品 |
| `src/dungeon/online.js`、`ui.js` | 大廳主題選單；戰報主題與機制；商店兩區；經驗書、重骰券的使用按鈕 |
| `server/src/rooms.js`、`ledger.js` | 房間存主題；商店買本週商品；物品種類；管理者指定週商品；升級 `schema_version` 5 → 6 |
| `strings/*.json` | 主題、首領、職業、技能、商品、按鈕的字串（中英） |

## 3. 設定（`config.js`）

```js
classes: {
    ...
    bastion:  { from: 'guard', dmg: 'phys', main: ['def', 'agi'], growth: [4, 1], skills: ['block', 'protect'] },
    bard:     { from: 'ranger', dmg: 'phys', main: ['agi', 'eva'], growth: [4, 1], skills: ['warsong', 'fortune'] },
    summoner: { from: 'mage', dmg: 'magic', main: ['int', 'con'], growth: [4, 1], skills: ['skeleton', 'siphon'] }
},
// ranger.adv 加 'bard'，mage.adv 加 'summoner'
skills: {
    ...
    warsong:  { partyDps: 1.10 },                  // 光環：全隊輸出倍率
    fortune:  { partyLuck: 0.05 },                 // 光環：全隊加倍機率 +5 個百分點
    skeleton: { minionHp: 0.6, minionDps: 0.3 },   // 每波一隻骷髏
    siphon:   { siphonPct: 0.04 }                  // 傷害的 4% 治療血量比例最低的隊員
},
themes: {
    colossus: { floors: ['thick', 'normal', 'thick', 'maze', 'thick'], regenPct: 0.003, bonus: { train: 1.5 } },
    forge:    { floors: ['fierce', 'normal', 'fierce', 'maze', 'fierce'], eruptEvery: 15, eruptPct: 0.2,
                bonus: { arcane: 1.5 }, arcaneFrom: 'normal' }
},
rotation: {
    count: 3,
    pool: {
        arcane_pack:    { price: 150, weekly: 2, weight: 1, mats: { arcane: 5 } },
        proof_one:      { price: 400, weekly: 1, weight: 1, mats: { proof: 1 } },
        class_book:     { price: 250, weekly: 2, weight: 1, item: true },
        relic_reroll:   { price: 300, weekly: 1, weight: 1, item: true },
        train_pack_big: { price: 300, weekly: 1, weight: 1, mats: { train: 30 } }
    }
}
```

- 一般副本的代號是 `random`，不在 `themes` 裡（沿用 `tiltPool`）。
- 主題的首領層是 `floors` 的最後一格；`dungeon.floors` 改成其他層數時，序列不夠長的部分用 `normal` 補，多的忽略。
- `themes.*.floors.*` 是字串，在 `balance-meta.js` 給選項（傾向清單），管理網頁顯示成下拉選單。`themes.forge.arcaneFrom` 的選項是難度清單。
- 加新主題、新商品要改程式（名稱字串、畫面、規則）；以上數字都能在管理網頁改。

## 4. 戰鬥（`combat.js`）

### 4.1 介面

```js
simulateExpedition(snapshots, diff, seed, cfg = config, opts = {})
// opts.theme：'random'（預設）、'colossus'、'forge'；opts.timeScale 同 4b
// 結果多一個 theme；首領層多一個 mech：{ regen: 回復總量 } 或 { erupt: 噴發次數 }
```

- 主題不是 `random` 時，傾向照序列，**不呼叫 rng 抽傾向**；之後的 rng 呼叫順序與 4b 相同（各波浮動 → 幸運擲骰）。
- 一般副本的結果與 4b 完全相同（UT 會用 4b 的測試資料比對）。

### 4.2 光環

| 光環 | 實作 |
| --- | --- |
| 戰歌 | 出發時隊伍裡有人學會 → 每位英雄的 `dps × partyDps`（取最大值，不疊加；倒下的人光環照樣有效，因為是出發時的編成） |
| 幸運之歌 | 同上 → 每位英雄的加倍機率 + `partyLuck`，再套 `doubleCap` |

### 4.3 骷髏（僕從）

- 學會召喚骷髏的英雄，每一波開始時（含首領層）如果自己站著，就產生一隻骷髏：`maxHp = 主人 maxHp × minionHp`，`dps = 主人 dps × minionDps`，減傷、閃避為 0。
- 骷髏加入「承受比例」的計算：沒有坦克時大家平分；有坦克時坦克 70%，其餘 30% 由其他英雄和骷髏平分。
- 骷髏的輸出算進隊伍輸出，`dealt` 記在主人身上；主人的 `minionTaken` 記骷髏承受的傷害。
- 骷髏倒下只是消失，不記 `down`，不觸發治療救援、守護。全員倒下只看英雄。
- 一波結束時骷髏消失，不參與休息計算。

### 4.4 生命虹吸

- 每一段時間，虹吸治療量 = （主人輸出＋骷髏輸出）× `siphonPct` × 時間，給「血量比例最低的站著的英雄」。
- 事件迴圈的每一段開始時決定治療對象；那位英雄的淨受傷速度 = 受傷速度 − 治療速度（不低於 0），計算倒下時間時用淨速度。治療不超過最大血量。
- 主人的 `siphon` 記治療總量。

### 4.5 首領機制

**再生（巨像墓穴）**

- 首領那一波，怪物每秒回復 `regenPct × 首領最大血量`。
- 擊殺時間的計算改用「隊伍輸出 − 回血速度」。這個值 ≤ 0 時（打不動），這一層直接算失敗，結束時間是時間上限。
- `mech.regen` 記回復總量。

**熔岩噴發（熔爐深坑）**

- 首領那一波開打後，每 `eruptEvery` 模擬秒一次。噴發是事件迴圈裡的一個事件（和「怪物死亡」「有人倒下」並列）。
- 噴發時，每位站著的英雄受到 `eruptPct × 自己最大血量`：先扣護盾，再扣血；不分擔、不減傷、不閃避，骷髏不受影響。
- 扣到 0 的人照一般規則：先看治療救援、守護（每層一次），救不了就倒下。
- `mech.erupt` 記噴發次數；噴發傷害也算進各人的 `taken`。

### 4.6 角色

`roles()` 多兩條：學會戰歌或幸運之歌 → `support`（輔助）；學會召喚骷髏 → `tank`。

## 5. 獎勵（`core.js`）

```js
runRewards(result, slot, diff, opts, cfg)
// 每層：手冊 = floorTrain × 難度 × 主題 bonus.train（預設 1）
//       粉塵：難度 ≥ 主題的 arcaneFrom（沒有就用 rewards.arcaneFrom）時 1 × 主題 bonus.arcane
//       幣、勇氣之證不受主題影響
//       幸運加倍 × 2 → 多人加成 → 取整 → 每日上限（只限幣）
```

- 小數在最後取整一次（`Math.floor`），所以 1.5 倍的手冊不會每層都捨去。
- 主題是房間出發時的平衡表版本決定，與 4a 的版本機制相同。

## 6. 伺服器

### 6.1 資料庫（`schema_version` 5 → 6）

```sql
ALTER TABLE rooms ADD COLUMN theme TEXT NOT NULL DEFAULT 'random';
CREATE TABLE IF NOT EXISTS rotation_pins (week TEXT PRIMARY KEY, items TEXT NOT NULL, created_at INTEGER NOT NULL);
```

- `items` 表的 `kind` 多兩種：`class_book`、`relic_reroll`。

### 6.2 API

| 路徑 | 變更 |
| --- | --- |
| `POST /v1/runs`、`POST /v1/rooms` | 本文可帶 `theme`（`random`、`colossus`、`forge`），預設 `random`；不認得 → 400 `theme_invalid`。房間的主題由房主決定，加入時帶的主題被忽略 |
| `/v1/me` | `room.theme`、`results[].theme`；`shop` 改成 `{ perm: [...], week: [...], weekKey, nextRotation }`，每件有 `id`、`price`、`left` |
| `POST /v1/shop/buy` | `item` 可以是常駐或本週商品；本週商品不在這週名單 → 409 `not_this_week`；超過每週限購 → 422 `limit` |
| `GET /admin/rotation` | 本週與後 3 週的名單，標示哪週是指定的 |
| `PUT /admin/rotation/:week` | 本文 `{ items: [3 個商品代號] }`，指定某週；不能指定已過去的週 |
| `DELETE /admin/rotation/:week` | 取消指定，回到隨機 |
| `POST /admin/accounts/:id/grant` | `items` 也接受 `class_book`、`relic_reroll`（測試用） |

舊版遊戲畫面讀 `me.shop` 會壞：部署伺服器與更新 Pages 同時做（PR 分支就是 Pages，見第 11 節）。

### 6.3 本週商品的算法（`core.js` 的 `weekRotation`）

```
weekRotation(weekKey, cfg, pinned):
  pinned 有值且都還在商品池 → 直接回傳
  rng = makeRng(hashSeed('rotation', weekKey))
  依 weight 抽 cfg.rotation.count 件，不重複；weight 為 0 的不出現；池子不夠就全部
```

- `weekKey` 沿用現有的台灣時間週（週一開始）。伺服器與遊戲用同一個函式，管理網頁也用它預覽後 3 週。
- 平衡表改了權重或商品池，**下週以後**的名單會變；本週名單在第一次有人看商店時就存進 `rotation_pins`（自動釘住），所以週中改平衡表不會讓本週商品突然換掉。

### 6.4 購買

- 常駐商品照舊。本週商品：檢查在本週名單 → 檢查每週限購（存在 `periods` 的週紀錄，鍵是商品代號）→ 扣幣。
- `mats` 類直接進錢包；`item` 類寫一筆 `items`（和加速卡相同）。

## 7. 遊戲端

### 7.1 存檔（`global.dungeon`）

```js
tickets: [ { id: 'i_…', kind: 'class_book' | 'relic_reroll' } ]   // 已領取、還沒用的物品
```

- `applyClaimedItems` 依種類處理：加速卡照舊加數量；經驗書、重骰券加進 `tickets`。都會記進 `claimedItems`，不會重複領取。

### 7.2 使用

| 動作 | 規則 |
| --- | --- |
| `useClassBook(g, cls)` | 有經驗書、擁有這個職業、等級未達上限、英雄沒有被副本鎖定 → 等級 +1，移除一張經驗書（用最早領取的那張） |
| `useReroll(g, relicId)` | 有重骰券、遺物存在、英雄沒有被鎖定 → 用 `rerollRelic(relic, hashSeed(ticket.id, relic.id))` 重抽，移除那張券 |

- `rerollRelic`：每個詞條的屬性不變，數值在該稀有度的 `range` 內重抽。
- 同一張券對同一件遺物的結果固定。重新整理後券還在（因為還沒存檔），再用一次會得到同樣的數值。
- 經驗書升的等級和訓練升的等級一樣，可以拿來滿足轉職與技能的等級條件。

## 8. 模擬器

- 新輸入：主題（一般、巨像墓穴、熔爐深坑）。
- 新輸出：首領層平均回復量（巨像墓穴）或平均噴發次數（熔爐深坑）；各主題的每小時手冊、每小時粉塵。
- 預設隊伍多兩組：「召喚師單人」「4 人含吟遊詩人」。

## 9. UI/UX 設計

### 9.1 大廳（副本頁籤）

```
┌ 副本 ──────────────────────────────────────────────────────────┐
│ 地城                                                             │
│  (●) 一般副本   每層隨機                                         │
│  ( ) 巨像墓穴   怪物血厚，首領會再生 · 訓練手冊 ×1.5                │
│  ( ) 熔爐深坑   怪物兇猛，首領會噴發熔岩 · 奧術粉塵 ×1.5              │
│                                                                  │
│ 單人出發   [簡單] [普通] [困難] [地獄]                              │
│ 組隊       開房間 [簡單] [普通] [困難] [地獄]                        │
│            加入房間 [______] [加入]                                │
└──────────────────────────────────────────────────────────────────┘
```

- 選的主題記在 `localStorage.dungeonTheme`，下次預設選它；不進存檔。
- 集結畫面第一行：`房間 ABC123 · 熔爐深坑 · 普通 · 集結剩 12:34`。

### 9.2 戰報

```
熔爐深坑 · 普通 · 2 人 · 預計 6:40 後打完
第 1 層（高攻）通過 · 移動 0:55、擊殺 1:20、休息 0:42
  小明（騎士）造成 6,120，承受 2,240
  阿華（召喚師）造成 5,300，承受 410 · 骷髏承受 980 · 虹吸治療 320 · 幸運加倍！
…
第 5 層（高攻）首領「熔岩領主」 · 熔岩噴發 6 次 · 通過 …
```

- 首領層標題加首領名稱與機制數字；巨像墓穴是「再生共回復 N」。
- 結果與歷史的第一行加主題名稱。

### 9.3 職業頁

```
┌ 職業 ──────────────────────────────────────────────────────────┐
│ 經驗書 × 2                                                       │
│ 戰士      Lv 12  [訓練 18 本] [用經驗書]                         │
│ 騎士      Lv 5   [訓練 9 本]  [用經驗書]                         │
│ 吟遊詩人  （轉職：英雄 20 級、遊俠 10 級、勇氣之證 1）  [轉職]     │
└──────────────────────────────────────────────────────────────────┘
```

- 有經驗書時，每個已擁有職業的右邊多一個「用經驗書」按鈕；滿級或副本進行中時不能按。

### 9.4 遺物頁

- 有重骰券時，頁面上方顯示「重骰券 × N」，每件遺物多一個「重骰」按鈕。
- 按下後先跳確認：「重骰後原本的數值會消失：力量 +8、運氣 +5 → 重新抽」，確認後顯示新數值。

### 9.5 商店

```
┌ 商店 ──────────────────────────────────────────────────────────┐
│ 常駐                                                             │
│  小加速卡 20 幣 [購買]  中加速卡 200 幣（今日剩 3）[購買] …          │
│ 本週（下次輪替：週一 00:00）                                       │
│  粉塵包（奧術粉塵 ×5） 150 幣（本週剩 2）[購買]                     │
│  職業經驗書          250 幣（本週剩 2）[購買]                     │
│  遺物重骰券          300 幣（本週剩 1）[購買]                     │
│ 待領取：職業經驗書 ×1  [全部領取]                                   │
└──────────────────────────────────────────────────────────────────┘
```

### 9.6 管理網頁

- 平衡表新分類「副本主題」（`themes.*`）與「輪替商店」（`rotation.*`）；新職業與技能出現在原本的「職業」「技能」分類。
- 新頁籤「輪替商店」：

```
┌ 輪替商店 ──────────────────────────────────────────────────────┐
│ 週          商品                                   來源          │
│ 本週 12/14  粉塵包、職業經驗書、遺物重骰券             隨機（已釘住） │
│ 12/21       勇氣之證、粉塵包、大訓練手冊包             隨機  [指定]   │
│ 12/28       …                                       指定  [取消]   │
│ 1/4         …                                       隨機  [指定]   │
└──────────────────────────────────────────────────────────────────┘
```

- 按「指定」跳出 3 個下拉選單（商品池），存檔後該週顯示「指定」。

### 9.7 流程

```
選主題出發：副本頁 → 選主題 → 按難度 → 進行中（標題有主題）
買本週商品：商店 → 本週區購買 → 待領取 → 全部領取 → 職業頁或遺物頁使用
管理者指定商品：管理網頁 → 輪替商店 → 某週 [指定] → 選 3 件 → 存檔
```

## 10. 安全與一致性

- 主題、商品是否在本週、限購，全部由伺服器驗證。
- 經驗書與重骰券的使用在存檔裡，和職業等級、遺物一樣屬於本機資料（沿用階段 2 的信任範圍）；伺服器只管「買了幾張、領了幾張」。
- 重骰結果由伺服器發的物品編號決定，玩家不能靠重新整理挑結果。
- 快照驗證的屬性上限會因堡壘、新職業的主屬性自動重算（4a 的機制）。

## 11. 部署與升級

1. 你的 Pages 跑 PR 分支，所以照 4b 的做法：推到分支後直接部署伺服器。
2. 升級時 `schema_version` 5 → 6：`rooms` 加 `theme`（舊房間是 `random`），新增 `rotation_pins`。
3. 舊存檔沒有 `tickets`，讀取時補空陣列。堡壘玩家的屬性在下次讀取時依新主屬性重算。
4. 部署後跑正式環境冒煙測試（多一步：帶主題開房、讀本週商品）。
5. 實作完成後用模擬器檢查第 9 節（SA）的預期玩法，數字不符時把建議的預設值寫進 PR。
