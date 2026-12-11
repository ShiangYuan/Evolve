# 階段 1 系統設計文件（SD）：單機原型

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.1 草稿 |
| 狀態 | 已確認（2026-12-11） |
| 依據 | `sa.md` v0.2（已確認） |
| 對應測試 | `test-plan.md` |

本文件說明階段 1 怎麼實作 SA 的需求：模組切分、資料結構、要改的既有檔案、各流程與公式。程式碼位置以本 fork 目前的 `master`（1.4.1）為準。

## 1. 設計原則

1. 新程式碼集中在 `src/dungeon/` 資料夾；既有檔案只加一兩行的掛載呼叫（NFR-1）。
2. 數值全部放在 `src/dungeon/config.js`（NFR-6）。
3. 計算邏輯（經驗值、能力值、遺物、戰鬥、獎勵）寫成不讀寫 `global` 的純函式，放在 `src/dungeon/core.js`，可直接用 Node 測試，階段 3 可原封搬到伺服器（NFR-3）。
4. 亂數只用自己的種子亂數產生器，不用 `Math.random`（NFR-5）。
5. 地下城未解鎖時，所有掛載點都直接返回，主線行為與原版相同（FR-SAV-4）。

## 2. 模組結構

| 檔案 | 責任 | 讀寫 `global` |
| --- | --- | --- |
| `src/dungeon/config.js` | 所有數值與對照表：重置分級、經驗值曲線、突破素材、職業成長、技能、遺物稀有度、種族類別對照、副本與怪物、獎勵、商店、卡池上限 | 否 |
| `src/dungeon/rng.js` | 種子亂數（mulberry32）與工具函式 `pick`、`range` | 否 |
| `src/dungeon/core.js` | 純函式：等級計算、能力值計算、成就加成、遺物產生、戰鬥模擬、獎勵計算 | 否 |
| `src/dungeon/state.js` | `global.dungeon` 的建立與版本升級；所有玩家操作（解鎖、突破、升職業、學技能、轉職、切換職業、攜帶遺物、分解、出征、領取、購買、使用卡片） | 是 |
| `src/dungeon/hooks.js` | 給既有檔案呼叫的掛載函式：`dungeonOnReset`、`dungeonTick`、`cardPoolActive`、`consumeCardPool` | 是 |
| `src/dungeon/ui.js` | 地下城頁籤與五個子頁籤（Vue 2 + Buefy，沿用遊戲寫法） | 讀 |

## 3. 資料結構

### 3.1 `global.dungeon`

```js
global.dungeon = {
  v: 1,                    // 資料版本，供日後升級
  unlocked: false,
  hero: {
    exp: 0,                // 未用來升級的經驗值
    level: 1,
    cls: 'warrior',        // 目前職業 id
    classes: {             // 每個已可用職業的狀態
      warrior: { lv: 1, skills: [] },
      mage:    { lv: 1, skills: [] },
      ranger:  { lv: 1, skills: [] },
      guard:   { lv: 1, skills: [] }
      // 轉職後加入，例如 berserker: { lv: 1, skills: [] }
    },
    relics: []             // 攜帶中的遺物 id
  },
  capTier: 0,              // 已突破的段數：0 = 上限 20，1 = 40，2 = 60
  relics: [],              // 見 3.2
  nextRelicId: 1,
  mats: { train: 0, arcane: 0, proof: 0 },
  coins: 0,
  cards: { small: 0, mid: 0, large: 0 },
  cardAt: 0,               // 加速卡卡池，單位與 global.settings.at 相同（遊戲天）
  daily: { key: '', coins: 0, cleared: false, buys: {} },   // key = 本地日期 YYYY-MM-DD
  weekly: { key: '', buys: {} },                            // key = ISO 週 YYYY-Www
  run: null,               // 見 3.3
  history: []              // 最近 10 場的摘要
};
```

### 3.2 遺物

```js
{ id: 12, race: 'elven', genus: 'fey', reset: 'mad', rarity: 1,
  affixes: [ { s: 'int', v: 3 } ], t: 1765430400000 }
```

- `rarity`：1 普通到 5 傳說。
- `s`：`str`、`con`、`int`、`agi`、`def`、`eva`。
- 估算大小：一件約 120 位元組，100 件約 12 KB（NFR-4）。

### 3.3 進行中的副本 `run`

```js
{ diff: 'normal', start: 1765430400000, seed: 123456,
  snapshot: { /* 出征時的英雄快照，見 5.6 */ },
  result: { floors: [ { win: true, log: [...], hpLeft: 120 } ], cleared: false },
  rewards: { coins: 0, train: 0, arcane: 0, proof: 0 },
  claimed: false }
```

出征時就把 5 層戰鬥全部模擬完存入 `result`，再依真實時間逐層「揭曉」。這樣離線補算只需比較時間，不需重跑（FR-DGN-5）。

### 3.4 `global.settings.showDungeon`

布林值，控制主頁籤是否顯示，預設 `false`；`global.stats.reset >= 1` 時設為 `true`（FR-UNL-1）。

## 4. 既有檔案的修改

| 檔案 | 位置 | 修改 | 對應需求 |
| --- | --- | --- | --- |
| `src/vars.js` | 存檔載入後的預設值區（`global.prestige` 初始化附近） | 呼叫 `ensureDungeon()` 建立或升級 `global.dungeon`；補 `global.settings.showDungeon` 預設值 | FR-SAV-1、2 |
| `src/resets.js` | 13 個重置函式中 `tagEvent('reset', {end})` 之後 | 加一行 `dungeonOnReset('<end>')`；此時 `global.race` 還是本輪種族 | FR-EXP-1、FR-REL-1 |
| `src/functions.js` | `loopTimers()` | 加速判斷由 `atrack.t > 0` 改為 `atrack.t > 0 \|\| cardPoolActive(global)`（直接用 `state.js`，見 10.1） | FR-ACC-3 |
| `src/main.js` | `longLoop()` 中扣 `atrack.t` 的區塊 | 原加速用完後改扣卡池；並呼叫 `dungeonTick(now)` | FR-ACC-3、FR-DGN-5 |
| `src/index.js` | 主頁籤：`settings` 與隱藏的 `observe` 之間 | 新增地下城頁籤（索引 8）；`loadTab` 加 `case 8` / `'mTabDungeon'` | FR-UI-1、2 |
| `strings/strings.json`、`strings/strings.zh-TW.json` | 新增 `dungeon_*` 鍵 | 英文與繁中文字 | FR-UI-3 |
| `src/evolve.less` | 檔尾 | 少量地下城樣式 | FR-UI-4 |
| `package.json` | `scripts` | 新增 `"test": "node test/run.mjs"`（見 10.5） | 測試計畫 |

### 4.1 頁籤位置與 SA 的差異

SA 的 FR-UI-1 寫「在統計之前」。實際上主頁籤用數字索引（`global.settings.civTabs`），統計是 6、設定是 7，快速鍵表（`src/main.js` 的 `quickMap`）與多處程式寫死這些數字；隱藏的地獄觀測頁籤則用「最後一個」定位（`src/portal.js` 的 `$('#mainTabs > nav ul li').length - 1`）。插在統計之前要改動多個檔案的索引，風險高。

設計改為：地下城頁籤放在「設定」之後、隱藏的觀測頁籤之前（索引 8），畫面上顯示在設定右邊。既有索引全部不變，觀測頁籤仍是最後一個。這一點請在確認 SD 時一併確認，確認後同步更新 SA。

### 4.2 加速卡卡池的掛法

目前的加速機制：`atrack.t > 0` 時 `loopTimers()` 把迴圈間隔減半；`longLoop()` 每個遊戲天把 `atrack.t` 與 `global.settings.at` 各減 1，歸零時重啟迴圈恢復正常速度。遊戲暫停時迴圈停止，因此不扣時間。

卡池沿用同一套：

```js
// longLoop() 內，原本的區塊
if (atrack.t > 0){
    atrack.t--; global.settings.at--;
    if (global.settings.at <= 0 || atrack.t <= 0){ global.settings.at = 0; restartNeeded = true; }
}
else if (consumeCardPool()){       // 新增：原加速用完才扣卡池
    if (!cardPoolActive()){ restartNeeded = true; }
}
```

- `cardPoolActive()`：`global.dungeon && global.dungeon.cardAt > 0`。
- `consumeCardPool()`：卡池 > 0 時減 1 並回傳 `true`。
- 因為只在 `longLoop()` 扣，遊戲暫停時自然不扣（FR-ACC-5）。
- `addATime()` 與 11520 的上限都不動（FR-ACC-4）。
- 原加速剛用完時原程式會重啟迴圈；重啟後 `loopTimers()` 看到卡池仍有值，所以繼續雙倍速。

## 5. 流程與公式

### 5.1 解鎖（FR-UNL）

1. `global.stats.reset >= 1` → `showDungeon = true`。
2. 按解鎖：一般宇宙扣 `global.prestige.Plasmid.count`，反物質宇宙（`global.race.universe === 'antimatter'`）扣 `global.prestige.AntiPlasmid.count`，數量 `config.unlockCost`（15）。
3. 設 `unlocked = true`，英雄為預設值（戰士、等級 1）。

### 5.2 重置掛載 `dungeonOnReset(end)`（FR-EXP、FR-REL）

1. 若未解鎖或 `global.sim` 為真 → 返回。
2. 以 `config.resets[end]` 查出重置等級 `tier`（1–5）。找不到時以等級 1 處理並在主控台警告。
3. 經驗值：`hero.exp += config.tierExp[tier]`，再呼叫 `applyLevelUps()`。
4. 遺物：種子 = `hash(global.seed, global.stats.reset, end)`，呼叫 `core.makeRelic({ race: global.race.species, genus: races[species].type, tier, seed })`，存入 `relics`。
5. 在訊息記錄寫一則：獲得多少經驗值、升到幾級、獲得什麼遺物（FR-EXP-5）。

`end` 字串與遊戲 `tagEvent` 相同：`mad`、`bioseed`、`cataclysm`、`blackhole`、`vacuum`、`ascend`、`descension`、`apotheosis`、`terraform`、`ai apocalypse`、`matrix`、`retired`、`eden`。

### 5.3 經驗值與等級（FR-EXP、FR-CAP）

- 升到下一級所需：`need(L) = round(100 × 1.15^(L − 1))`。
- `applyLevelUps()`：當 `exp >= need(level)` 且 `level < cap` 時，`exp -= need(level)`、`level++`，重複。達上限後經驗值保留，突破時再呼叫一次（FR-EXP-4）。
- 上限：`config.caps = [20, 40, 60, 80, 100]`，`cap = caps[capTier]`。
- 突破：`config.capBreak[1] = { any: [['Phage', 20], ['AntiPlasmid', 20]] }`、`capBreak[2] = { any: [['Dark', 1]] }`；80、100 段標記 `open: false`（FR-CAP-3）。扣 `global.prestige[res].count`。

### 5.4 職業與能力值（FR-CLS）

- 職業定義在 `config.classes`：`{ id, base: true/false, from: 'warrior', main: ['str','con'], growthMain, growthOther, skills: [...] }`。
- 能力值：`stat = 5 + lv × (main ? growthMain : growthOther)`；基礎職業 3 / 1，進階職業 4 / 1。
- 升級花費：`trainCost(n) = ceil(5 × 1.25^(n − 1))` 個訓練素材；上限 20。
- 技能：每個職業兩個，`{ id, reqLv, cost: { arcane: n }, effect }`；學會後存在 `classes[cls].skills`。
- 轉職：條件 `hero.level >= 20`、`classes[base].lv >= 10`、`mats.proof >= 1`；成功後在 `classes` 加入進階職業（等級 1）。
- 切換職業：只改 `hero.cls`，能力值由 `core.heroStats()` 即時算出，不存檔。
- 出征中（`run && !run.claimed && 尚未結束`）拒絕切換職業與更換遺物（FR-CLS-8）。

### 5.5 遺物（FR-REL）

- `core.makeRelic`：
  1. 稀有度 = 重置等級 `tier`。
  2. 詞條數 = `config.rarity[tier].affixes`；數值範圍 = `config.rarity[tier].range`。
  3. 主詞條能力值 = `config.genusStat[genus]`；`humanoid`、`hybrid` 或對照表沒有的類別 → 用亂數選一項。
  4. 其餘詞條能力值用亂數選，可與主詞條重複。
  5. 每個數值 = `range[0] + floor(rng() × (range[1] − range[0] + 1))`。
- 攜帶欄位：`slots(level) = min(6, 1 + floor(level / 10))`。
- 分解：攜帶中不可分解；移除遺物並 `exp += config.rarity[r].decomposeExp`，再呼叫 `applyLevelUps()`。

### 5.6 最終能力值與快照

```
final[s] = floor( (classStat[s] + Σ 攜帶遺物的 s 詞條) × (1 + achBonus) )
achBonus = min(0.30, floor(totalStars / 50) × 0.01)
totalStars = Σ min(5, global.stats.achieve[k].l)
```

出征快照：`{ cls, lv, skills, stats: final, level }`。快照只含數字，不含物件參考。

### 5.7 戰鬥模擬（FR-DGN-4、6）

`core.simulateRun(snapshot, diff, seed)` 回傳 5 層結果。全部參數只來自輸入與 `config`。

衍生數值：

| 數值 | 公式 |
| --- | --- |
| 生命 | 50 + 體質 × 10 |
| 攻擊 | 職業傷害類型為物理用力量 × 2，法術用智力 × 2 |
| 速度 | 敏捷 |
| 命中率 | clamp(0.95 − 防方閃避 ÷ (防方閃避 + 攻方敏捷 × 2 + 20), 0.30, 0.95) |
| 傷害 | max(1, 攻擊 × 亂數(0.9–1.1) − 防方防禦 × 0.5) |

規則：

1. 每層一隻怪物（第 5 層為首領）。怪物能力值 = `config.monster.base × 難度倍率 × (1 + 0.15 × (層數 − 1))`，首領生命 × 3。
2. 回合制：速度高的先手，同速英雄先。每層最多 30 回合，超過算失敗。
3. 英雄生命跨層保留，每層開始回復最大生命的 20%（待調）。
4. 技能在 `config` 以「觸發條件 + 效果」描述，例如 `{ every: 3, mult: 2 }`（每 3 回合一次 2 倍傷害）、`{ hpBelow: 0.5, heal: 0.3 }`。
5. 英雄生命歸零 → 本層失敗，後面不打。
6. 每層記錄精簡戰報：回合數、英雄造成與受到的總傷害、勝負、剩餘生命。

### 5.8 副本進行（FR-DGN）

- 出征：檢查沒有進行中的副本 → 產生種子（`hash(Date.now(), global.seed)`）→ 建快照 → 模擬 → 存 `run`。
- `dungeonTick(now)`（每個遊戲天由 `longLoop()` 呼叫）：
  - `revealed = min(5, floor((now − start) / config.floorMs))`，`floorMs` 預設 120000。
  - 新揭曉的層數寫訊息記錄。
  - 揭曉到最後一層或遇到失敗層 → 結算獎勵存入 `run.rewards`，等待玩家按「領取」。
- 遊戲暫停或關閉期間不呼叫 `dungeonTick`，恢復後以真實時間一次補上。
- 領取：把獎勵加到 `coins`、`mats`，推一筆摘要到 `history`（最多 10 筆），`run = null`。

### 5.9 獎勵（FR-RWD）

- 每通過一層：`coins += 10 × m`、`train += 1 × m`；困難以上 `arcane += 1`。`m` = 1、2、4。
- 首領：`coins += 50 × m`、`proof += 1`。
- 每日首次通關：`coins += 100`。
- 每日上限：幣加總後超過 `500 − daily.coins` 的部分捨去；素材不受限。
- `daily.key` 與今天的本地日期不同時，先重設 `daily`。

### 5.10 商店與卡片（FR-SHP、FR-ACC）

| 商品 id | 內容 | 價格 | 限購 |
| --- | --- | --- | --- |
| `card_small` | 小加速卡 1 張（360） | 60 | 無 |
| `card_mid` | 中加速卡 1 張（1440） | 200 | 每日 3 |
| `card_large` | 大加速卡 1 張（4320） | 550 | 每週 2 |
| `train_pack` | 訓練素材 10 個（待調） | 120 | 無 |

- 購買：扣幣，物品加到 `cards` 或 `mats`，更新 `daily.buys` / `weekly.buys`。
- 使用卡片：`cardAt + 值 <= 103680` 才允許，否則按鈕停用並提示；成功後若原本沒有加速，呼叫 `gameLoop('stop'); gameLoop('start')` 讓新間隔生效。

## 6. 介面設計

- 主頁籤 `mTabDungeon`，內含 `b-tabs`：英雄、職業、遺物、副本、商店（`global.settings.dungeonTabs` 記住子頁籤）。
- 未解鎖：只顯示說明文字、解鎖費用與按鈕。
- 寫法比照 `src/arpa.js` 等既有頁籤：jQuery 建立容器，`vBind` 綁到 Vue 實例，資料直接綁 `global.dungeon`。
- 能力值、遺物欄位、按鈕可否點擊都用 Vue computed 由 `core` 函式算出。
- 文字一律 `loc('dungeon_…')`。只提供英文與繁中；其他語言沒有該鍵時遊戲會退回英文。

## 7. 存檔與相容

- `ensureDungeon()`：沒有 `global.dungeon` 時建立 3.1 的預設值；有的話依 `v` 逐版補欄位。
- 匯出、匯入沿用遊戲的整份 `global` 序列化，不需改動（FR-SAV-3）。
- 遊戲的「重設遊戲」會清掉整個 `global`，地下城資料一併清除；這是預期行為。

## 8. 錯誤處理

- 所有操作函式先檢查條件，不符合時回傳 `false`，不丟例外，介面以按鈕停用表示。
- `dungeonOnReset`、`dungeonTick` 包在 `try/catch`，出錯時只在主控台記錄，不影響重置與主迴圈。

## 9. 已確認事項

1. 地下城頁籤放在「設定」右邊（4.1）。
2. 戰鬥細節（每層回復 20%、每層 30 回合上限）原型先用這些值。

## 10. 實作紀錄

實作時與上面設計不同或補充的地方：

1. **匯入順序**：遊戲的模組之間有循環引用，`achieve.js` 在載入時就會讀 `races`。地下城的 `import` 一律放在各檔案原有 `import` 的最後面，`functions.js` 只引用純邏輯的 `state.js`（不經過 `hooks.js`），否則載入順序改變會讓遊戲開不起來。之後新增掛載點也要遵守。
2. **重置訊息**：重置後遊戲會重新整理頁面並清空訊息記錄，所以重置當下只把結果存在 `dungeon.lastGain`，重新載入後的第一個遊戲天才寫入訊息記錄，英雄頁也會顯示上次獲得的內容。
3. **出征鎖定**：從出發到領取獎勵為止都鎖定職業與遺物（SD 原本只寫出征中），避免結果與快照對不上。
4. **加速卡生效**：原本沒有加速時使用卡片，會重新啟動遊戲迴圈讓速度立即變成兩倍，做法與原生加速相同。
5. **測試執行器**：專案把 Node 16 列為相依套件，`npm test` 會用 Node 16 執行，而 Node 16 沒有 `node --test`。改用 `test/harness.mjs` 與 `test/run.mjs` 的小型執行器（同樣的 `test(name, fn)` 寫法），並在 `src/dungeon/package.json` 標記 `"type": "module"`，讓 Node 16 能直接載入地下城模組。
