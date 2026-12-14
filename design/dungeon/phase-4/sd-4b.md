# 階段 4b 系統設計文件（SD）：戰鬥模型改版

| 項目 | 內容 |
| --- | --- |
| 版本 | v0.2 |
| 狀態 | 待確認（v0.2：拿掉副本主題與新舊並存） |
| 依據 | `sa-4b.md` v0.4、`sd-4a.md` v0.2、`../phase-3/sd.md` |

## 1. 設計原則

1. **直接取代，不並存**。新戰鬥放在新檔 `src/dungeon/combat.js`；`core.js` 的回合制 `simulateRun`、`simulateParty` 刪除，`runRewards` 改成讀新結果。結果不帶版本號，伺服器只有一套逐層公開與結算。目前沒有其他使用者，部署時若有進行中的房間就直接解散（FR-CMB-10，第 11 節）。
2. **戰鬥在出發時一次算完**，與階段 3 相同。結果裡已經包含每層的時間、誰倒下、誰幸運加倍，結算時只算錢。
3. **所有數字進平衡表**。新參數集中在 `config.combat`、`config.tilts`，4a 的管理網頁與版本機制直接沿用。
4. **時間是累積的，不再固定每層 2 分鐘**。結果記錄每層結束時間（相對出發的毫秒），逐層公開、鬧鐘、結算都看它。
5. **屬性代號不變**。`eva` 只改顯示名稱為「運氣」，存檔、遺物、快照驗證都不用動。

## 2. 整體流程

```
出發（單人或房間）
  └ launch：simulateExpedition(快照們, 難度, 種子, 目前平衡表)
       → result { floors[ { tilt, move, kill, rest, endMs, heroes[...] } ], totalMs, cleared }
       → rooms.result、balance_ver
逐層公開（tick / 鬧鐘）
  └ revealed = 結束時間 ≤ 現在 − 出發 的層數
結算（全部公開後）
  └ 每位成員：runRewards(result, 自己的 slot, 難度, 每日狀態, 出發時的平衡表)
       → 通過的層各自計獎勵；該層 lucky 就加倍 → 多人加成 → 每日上限
```

## 3. 目錄與檔案

| 檔案 | 說明 |
| --- | --- |
| `src/dungeon/combat.js`（新） | 新戰鬥模型：英雄數值換算、技能換算、逐波模擬、幸運加倍、隊伍角色 |
| `src/dungeon/core.js` | 刪除 `simulateRun`、`simulateParty`；`runRewards` 改讀新結果；`partyMonster` 改用新公式 |
| `src/dungeon/config.js` | 新增 `combat`、`tilts` 區塊；`floorMs` 刪除（第 4 節） |
| `src/dungeon/balance-meta.js` | 新欄位的說明；新分類「戰鬥」「層傾向」；`eva` 顯示為「運氣」 |
| `src/dungeon/sim.js` | 模擬器改用新模型，輸出新增時間、每小時獎勵、加倍次數 |
| `server/src/rooms.js` | 依每層結束時間逐層公開與結算；鬧鐘看下一層結束時間；不再用 `floor_ms` |
| `server/src/ledger.js` | 升級 `schema_version` 4 → 5：解散進行中的舊房間 |
| `src/dungeon/online.js`、`ui.js` | 戰報顯示三段時間、倒下、幸運加倍；倒數改看 `nextAt` |
| `strings/*.json` | 「閃避」改「運氣」，新增約 20 個字串 |
| `src/dungeon/admin/sim-tab.js` | 模擬器新輸出欄位 |

## 4. 設定（`config.js` 新增）

```js
combat: {
    kAtk: 2, apsPerAgi: 0.005,                // 輸出 = kAtk × 攻擊屬性 × (1 + 敏捷 × apsPerAgi) × 爆擊 × 技能
    hpBase: 50, hpPerCon: 10,
    defK: 100, defCap: 0.75,                  // 減傷 = 防禦 ÷ (防禦 + defK)
    evaK: 150, evaCap: 0.5,                   // 閃避 = 敏捷 ÷ (敏捷 + evaK)
    critK: 200, critCap: 0.5, critMult: 1.5,  // 爆擊機率 = 運氣 ÷ (運氣 + critK)
    monsterHp: 2000, monsterDps: 15,          // 每層基礎值；再乘難度、dungeon.floorGrowth、傾向、人數
    packs: 3,                                  // 一般層波數；首領層 1 波，血量 × dungeon.bossHp
    moveBase: 20, movePerAgi: 0.01,            // 模擬秒
    restPct: 0.02, healRest: 2,
    tauntShare: 0.7, revivePct: 0.2,
    blessingCut: 0.2,                          // 祝福：戰鬥中受到的傷害 −20%
    variance: 0.1,                             // 每波怪物血量與輸出 ±10%
    doubleBase: 0.1, doublePerLuck: 0.01, doubleCap: 0.5,
    timeScale: 4,                              // 1 模擬秒 = 4 真實秒
    runLimitMs: 30 * 60 * 1000
},
tilts: {
    normal: { hp: 1, dmg: 1, len: 1 },
    thick:  { hp: 1.6, dmg: 0.7, len: 1 },     // 厚血
    fierce: { hp: 0.7, dmg: 1.6, len: 1 },     // 高攻
    maze:   { hp: 1, dmg: 1, len: 2 }          // 迷宮
},
tiltPool: { normal: 1, thick: 1, fierce: 1, maze: 1 }   // 非首領層抽傾向的權重
```

- 首領層一律是第 `dungeon.floors` 層，傾向固定 `normal`；其他層依 `tiltPool` 權重隨機抽。權重設 0 就不會出現該傾向。
- 新增傾向屬於「種類」，要改程式；傾向的倍率與抽中權重都是平衡表欄位（全是數字，4a 的規則自動成為欄位）。
- `dungeon.floorMs`（固定每層時間）刪除，平衡表裡舊的覆寫值在載入時忽略（4a 已經會略過不存在的欄位）。
- 副本主題（固定的傾向組合）延後設計；之後要做時，只要把「抽傾向」換成「照主題序列」。

## 5. 戰鬥模型（`combat.js`）

### 5.1 英雄換算

```js
export function combatUnit(snapshot, cfg){
    // stats: str con int agi def eva(運氣)
    const cls = cfg.classes[snapshot.cls], c = cfg.combat, s = snapshot.stats;
    const atkStat = cls.dmg === 'magic' ? s.int : s.str;
    const crit = Math.min(c.critCap, s.eva / (s.eva + c.critK));
    let dps = c.kAtk * atkStat * (1 + s.agi * c.apsPerAgi) * (1 + crit * (c.critMult - 1));
    let mit = Math.min(c.defCap, s.def / (s.def + c.defK));
    let eva = Math.min(c.evaCap, s.agi / (s.agi + c.evaK));
    // 技能（5.2）修改 dps、mit、eva，並設定 taunt、heal、protect、blessing、backstab
    return { slot, maxHp: c.hpBase + c.hpPerCon * s.con, dps, mit, eva, luck: s.eva, agi: s.agi, ... };
}
```

### 5.2 技能換算（SA 5.8）

| 技能 | 實作 |
| --- | --- |
| 有 `every` 的技能（重擊、火球、連擊、齊射、風暴） | `dps × (1 + ((hits ‖ 1) × mult − 1) ÷ every)` |
| 背刺（`first`） | 每一波前 `first` 模擬秒輸出 × 2 |
| 狂怒（`atkMult`） | `dps × (1 + (atkMult − 1) ÷ 2)` |
| 挑釁 | `taunt = true`；受到的傷害再 × `dmgTaken` |
| 格擋 | 受到的傷害再 × `dmgTaken` |
| 閃身 | `eva × evaMult`，仍受 `evaCap` |
| 治療 | 隊伍休息回血 × `combat.healRest`；每層一次：隊友血量將歸零時改為回到 `heal` × 最大血量 |
| 守護 | 每層一次：隊友血量將歸零時給 `shield` × 最大血量的護盾 |
| 祝福 | 全隊受到的傷害 × (1 − `combat.blessingCut`)（同隊多人有祝福不疊加） |

技能的原始數字（`mult`、`every`、`dmgTaken`…）沿用 `config.skills`，4a 平衡表已經可以改。

### 5.3 逐波模擬

```
simulateExpedition(snapshots, diff, seed, cfg):
  rng = makeRng(seed)
  units = snapshots.map(combatUnit)，血量 = 最大血量
  tilts = 非首領層用 rng 依 tiltPool 權重抽；首領層 normal
  elapsed = 0（真實毫秒）
  每層 f：
    倒下的人以 revivePct 血量回來；治療、守護的「每層一次」重置
    移動 = moveBase × 傾向.len ÷ (1 + 平均敏捷 × movePerAgi)
    怪物：血量 H = monsterHp × 難度 × (1 + floorGrowth)^(f−1) × 傾向.hp × (1 + hpPerMember × (人數 − 1))，首領層 × bossHp
          輸出 D = monsterDps × 難度 × (1 + floorGrowth)^(f−1) × 傾向.dmg
    每一波（首領層 1 波）：
      這一波的 H、D 各乘 (1 ± variance) 的隨機值
      事件迴圈：
        存活者的總輸出、承受比例（有坦克 70%／其他平分 30%；否則平分）
        算出「怪物死亡」與「下一位存活者血量歸零」哪個先到
        時間前進到該事件；扣怪物血、扣每位存活者的血
        有人歸零：先看治療、守護能不能救（每層一次）；救不了就倒下
        全員倒下 → 這一層失敗，副本結束
      怪物死亡 → 存活者休息到滿血：休息 = 缺的血 ÷ (存活者總最大血量 × restPct × (有治療 ? healRest : 1))
    一層時間（模擬秒）= 移動 + 各波擊殺 + 各波休息
    endMs = elapsed + 一層時間 × timeScale × 1000
    超過 runLimitMs → 這一層失敗，副本結束
    通過時：每位隊員 lucky = rng() < min(doubleCap, doubleBase × (1 + 運氣 × doublePerLuck))
  回傳 { floors, totalMs: 最後一層的 endMs, cleared }
```

- **全部 rng 呼叫順序固定**（傾向 → 各波浮動 → 幸運擲骰），同樣的輸入一定得到同樣結果（FR-CMB-2）。
- 倒下的人也擲幸運骰（SA 5.5）。
- 數字在存進結果前四捨五入：時間到 0.1 模擬秒、傷害到整數，結果 JSON 不會過大。

### 5.4 結果格式

```js
{
  cleared: false, totalMs: 412000,
  floors: [
    { floor: 1, tilt: 'thick', win: true, boss: false,
      move: 13.8, kill: 21.4, rest: 5.2, endMs: 161600,
      heroes: [ { dealt: 5400, taken: 380, down: false, healed: 0, shielded: 0, lucky: true }, ... ] },
    ...
  ]
}
```

- `heroes[].dealt`、`taken`、`down`、`healed`、`shielded` 與階段 3 同名，戰報畫面可以沿用。
- 失敗的那一層也在陣列裡（`win: false`），與現在相同。

### 5.5 隊伍角色

`roles(snapshot, cfg)` 回傳 `['tank', 'healer', 'dps', 'scout']` 的子集（SA 7.1），只給戰報與模擬器顯示，不影響計算。

## 6. 獎勵（`core.js`）

```js
export function runRewards(result, slot, diff, { dailyCoins, clearedToday, bonus }, cfg){
    // 每層通過：floorCoins × 難度、floorTrain × 難度、奧術（難度達 arcaneFrom）、首領層 bossCoins × 難度 與 bossProof
    // 該層 heroes[slot].lucky → 這一層的上述獎勵 × 2
    // 全部通關且今天未首通 → + firstClear（不加倍）
    // × 多人加成（取整，與階段 3 相同）→ 每日上限
    return { coins, train, arcane, proof, firstClear, doubled: 加倍的層數 };
}
```

`rooms.settle` 呼叫新的 `runRewards`。成員的 `rewards` 多存一個 `doubled`。

## 7. 伺服器

### 7.1 資料庫

不加欄位。`schema_version` 4 → 5 的升級只做一件事：把還在集結或進行中的房間設為解散（結果是舊格式，新程式讀不懂），不發獎勵。`rooms.floor_ms` 欄位留著不用（SQLite 刪欄位麻煩，也沒有好處）。

### 7.2 逐層公開、鬧鐘、結算

| 項目 | 階段 3（舊） | 4b |
| --- | --- | --- |
| 已公開層數 | `(現在 − 出發) ÷ floor_ms` | `floors` 中 `endMs ≤ 現在 − 出發` 的數量 |
| 下一次鬧鐘 | 出發 + (已推送 + 1) × floor_ms | 出發 + 下一層的 `endMs` |
| 結算時間（每日上限用） | 出發 + 層數 × floor_ms | 出發 + `totalMs` |

`roomView` 多回傳 `nextAt`（下一層公開的絕對時間，沒有下一層時為 null）與 `endAt`（全部公開的時間），拿掉 `floorMs`。

### 7.3 API 變更

| 路徑 | 變更 |
| --- | --- |
| `POST /v1/runs`、`POST /v1/rooms` | 參數不變 |
| `/v1/me` | 新增 `room.nextAt`、`room.endAt`、`results[].rewards.doubled`；拿掉 `room.floorMs` |

### 7.4 測試用時間

本機整合測試用 `TEST_TIME_SCALE`（只在 `TEST_MODE=1` 時生效）覆寫 `combat.timeScale`，例如 0.2 讓一層只要 5 到 30 秒。原本的 `TEST_FLOOR_MS` 刪除。

## 8. 模擬器（`sim.js` 與管理網頁）

- `simChunk` 改呼叫 `simulateExpedition` 與新的 `runRewards`。
- 輸入不變（隊伍、難度、場數）。
- 輸出：

| 欄位 | 說明 |
| --- | --- |
| 通關率、平均通過層數、每層勝率 | 同 4a |
| 平均副本時間 | 真實分鐘，含失敗提早結束 |
| 每層平均時間 | 移動／擊殺／休息三段，各層分開 |
| 平均倒下人次 | 同 4a |
| 每人平均獎勵 | 含幸運加倍與多人加成，不含每日首通與每日上限 |
| **每小時獎勵** | 每人平均幣 ÷ 平均副本時間 |
| 平均加倍層數 | 每人 |
| 隊伍角色 | 例如「坦克、治療、輸出」 |

## 9. 前端修改

| 檔案 | 修改 |
| --- | --- |
| `ui.js` | 大廳不變 |
| `ui.js` | 戰報：每層標題加傾向與三段時間；隊員行加「幸運加倍」；結果標題加總時間 |
| `ui.js` | 進行中：倒數改用 `room.nextAt`；進度條改用時間（已過時間 ÷ `endAt − start`） |
| `ui.js` | 歷史一行加總時間 |
| `strings` | `dungeon_stat_eva`：「運氣」／Luck；新增傾向、時間、幸運加倍的字串 |
| `state.js` | `pushHistory` 多存 `totalMs` |

## 10. UI/UX 設計

### 10.1 畫面線框

**大廳（遠征頁籤）**：與階段 3 相同，只把說明文字「每層 2 分鐘」改成「時間依隊伍強弱而定，最多 30 分鐘」。

**進行中**

```
┌ 遠征 ──────────────────────────────────────────────────────┐
│ 困難 · 2 人 · 預計 6 分 50 秒打完                               │
│                                                             │
│ 第 1 層（厚血）通過 · 移動 55 秒、擊殺 1 分 26 秒、休息 21 秒          │
│   小明（騎士）輸出 6,120 承受 1,240                               │
│   阿華（祭司）輸出 5,880 承受 310 · 幸運加倍！                      │
│ 第 2 層（普通）通過 · 移動 55 秒、擊殺 41 秒、休息 9 秒              │
│   小明（騎士）輸出 3,980 承受 660 · 幸運加倍！                      │
│   阿華（祭司）輸出 3,870 承受 170                                 │
│                                                             │
│ 第 3 層進行中，約 1 分 32 秒後公開                                 │
│ [██████████░░░░░░░░░░░░░] 39%                                │
│ 結果會自動入帳，可以先離開。                                       │
└─────────────────────────────────────────────────────────────┘
```

時間都換成真實時間顯示（模擬秒 × 4）。倒下的人整行紅字並標「倒下」，與現在相同。

**結果**

```
┌ [新] 困難 · 2 人 · 打到第 4 層 · 共 7 分 12 秒 ─────────────────┐
│ 獎勵：幣 186、訓練手冊 13、奧術粉塵 4（已自動入帳）· 2 人加成 +10%    │
│ 其中 2 層幸運加倍                                                │
│ 第 1 層（厚血）…                                                │
│ 第 4 層（迷宮）全員倒下                                           │
│ [知道了]                                                        │
└───────────────────────────────────────────────────────────────┘
```

**英雄頁**：屬性表的「閃避」顯示為「運氣」，旁邊小字「爆擊、獎勵加倍」。

**管理網頁**

- 平衡表新增分類「戰鬥」（`combat.*`）與「層傾向」（`tilts.*`、`tiltPool.*`）。
- 模擬器：

```
┌ 模擬器 ───────────────────────────────────────────────────────┐
│ 預設隊伍：[新手單人][老手單人][新手＋老手][老手＋老手][4 人滿級]        │
│ 難度 (○普通 ●困難 ○地獄)  場數 [200]                                │
│ … 英雄列 …                                         [執行模擬]       │
├─────────────────────────────────────────────────────────────────┤
│                    已存檔 v3          編輯中（2 欄）      差異          │
│ 隊伍角色             坦克、治療、輸出    同左                          │
│ 通關率                 62%              80%            +18%         │
│ 平均副本時間           6.8 分            5.9 分          −0.9 分       │
│ 每小時獎勵（幣）        1,640            2,010           +370          │
│ 每人平均加倍層數        0.7              0.7             +0            │
│ 每層時間（移動/擊殺/休息，秒）                                         │
│   第 1 層             55/86/21         55/70/18                     │
│   …                                                              │
└─────────────────────────────────────────────────────────────────┘
```

### 10.2 操作流程

```
出發：遠征頁籤 → 按難度 → 進行中畫面（與階段 3 相同）
組隊：房主選難度開房 → 隊友輸入房間碼 → 集結 → 出發（與階段 3 相同）
看結果：每層依實際花費的時間陸續公開 → 全部公開後自動入帳 → [知道了]
調平衡：管理網頁 → 戰鬥／層傾向分類改數字 → 模擬器比較「每小時獎勵」→ 存檔
```

### 10.3 互動細節

- 倒數每秒更新（沿用現在的計時器）；`nextAt` 以伺服器時間計算，前端用既有的時鐘差修正。
- 戰報很長時（4 人 × 5 層），隊員行預設只顯示自己與倒下的人，點「展開」看全部。

## 11. 部署與升級

1. 合併 PR 後部署伺服器，GitHub Pages 同時更新。升級時 `schema_version` 4 → 5，進行中的舊房間直接解散（沒有其他使用者，部署前我會先確認正式環境沒有進行中的房間）。
2. 不支援舊版遊戲畫面：部署後請重新整理頁面。舊畫面讀不到 `floorMs`，倒數會不準，但不會影響入帳。
4. 平衡表：新欄位的預設值來自程式；部署後平衡表版本不變（只存改過的欄位）。管理網頁會出現新欄位。
5. SA 第 8.2 節顯示首領層用預設值太硬。實作完成後，我會先用模擬器把 `dungeon.bossHp` 的預設值調到「兩位 20 級老手困難約 60% 通關」，把建議值寫進 PR 讓你決定。

## 12. 安全與相容

- 難度由伺服器驗證，快照驗證沿用 4a（上限跟著平衡表）。
- 新結果每層多約 60 位元組，5 層 4 人仍在 4 KB 內。
- 階段 2 的 `me.run` 格式不變，`floors` 換成新格式中自己的那一份。
