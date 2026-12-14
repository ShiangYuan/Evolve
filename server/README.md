# 地下城伺服器（階段 2、3）

Cloudflare Workers + 一個 SQLite Durable Object（`Ledger`）。保存帳號、錢包、商店、待領取道具，以及多人房間（階段 3：房間碼、鬧鐘結算、WebSocket 即時推送）。設計見 `design/dungeon/phase-2/sd.md` 與 `design/dungeon/phase-3/sd.md`。

需要 Node 22 以上（根目錄的 npm 腳本用 Node 16，這裡的腳本會改用執行 npm 的那個 Node）。

## 本機開發

```sh
cd server
npm install
printf 'ADMIN_KEY=dev-admin\nIP_SALT=dev-salt\nTEST_MODE=1\nTEST_TIME_SCALE=0.2\nTEST_MUSTER_MS=20000\n' > .dev.vars   # 不進 repo
npm run dev          # http://127.0.0.1:8787
npm test             # 後端測試
```

遊戲連本機伺服器：在瀏覽器主控台執行 `localStorage.dungeonServer = 'http://127.0.0.1:8787'` 後重新整理；頁面須由 `http://localhost:8000` 或 `http://localhost:8123` 開啟（CORS 白名單）。`TEST_TIME_SCALE`、`TEST_MUSTER_MS` 只在 `TEST_MODE=1` 時生效：1 模擬秒 = 0.2 真實秒（正式是 4），集結 20 秒。

整合測試（另開終端機先 `npm run dev`）：

```sh
node test/it/dungeon-party.it.mjs
node test/it/dungeon-online.it.mjs
node test/it/dungeon.it.mjs
```

## 部署與管理

```sh
CLOUDFLARE_API_TOKEN=... npm run deploy
DUNGEON_SERVER=https://evolve-dungeon.evolve-dungeon-server.workers.dev ADMIN_KEY=... node scripts/smoke.mjs
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs accounts
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs grant a_xxxx coins=500 items=card_small
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs transfer a_old a_new
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs rooms running
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs disband r_xxxx
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs balance history
DUNGEON_SERVER=... ADMIN_KEY=... node scripts/admin.mjs balance restore 3 note=回到v3
```

### 平衡表與管理網頁（階段 4a）

- 管理網頁：`https://evolve-dungeon.evolve-dungeon-server.workers.dev/admin.html`，輸入管理金鑰後使用。原始碼在 `admin/`（外殼與樣式）和 `src/dungeon/admin/`（程式），`npm run deploy`、`npm run dev`、`npm test` 都會先執行 `scripts/build-admin.mjs`，把它們打包成一個 HTML 字串 `src/admin-page.js`（不提交），由 Worker 在 `/admin.html` 回應。
- 數值預設值在 `src/dungeon/config.js`；伺服器只存改過的欄位（`balance_versions` 表），版本 0 就是預設值。
- 欄位的中文說明、單位與範圍在 `src/dungeon/balance-meta.js`。新增欄位不寫說明也會出現在表單上。
- 本機：`npm run dev`，開 `http://127.0.0.1:8787/admin.html`，金鑰是 `.dev.vars` 的 `ADMIN_KEY`。整合測試：`node test/it/dungeon-admin.it.mjs`。

### 地城主題與每週輪替商店（階段 4c）

- `POST /v1/runs`、`POST /v1/rooms` 可帶 `theme`（`random`、`colossus`、`forge`），房間主題由房主決定。
- 本週商品由週數決定（`weekRotation`），第一次有人看商店時寫進 `rotation_pins` 固定下來。管理網頁「輪替商店」頁籤，或 `GET /admin/rotation`、`PUT /admin/rotation/<週>` `{ items: [...] }`、`DELETE /admin/rotation/<週>` 可以指定或取消某週的商品。
- 職業經驗書、遺物重骰券跟加速卡一樣是「待領取」物品，領取後在遊戲存檔的 `dungeon.tickets` 使用。

`ADMIN_KEY` 只存在 Worker 密鑰與管理者手上，不進 repo。
