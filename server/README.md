# 地下城伺服器（階段 2、3）

Cloudflare Workers + 一個 SQLite Durable Object（`Ledger`）。保存帳號、錢包、商店、待領取道具，以及多人房間（階段 3：房間碼、鬧鐘結算、WebSocket 即時推送）。設計見 `design/dungeon/phase-2/sd.md` 與 `design/dungeon/phase-3/sd.md`。

需要 Node 22 以上（根目錄的 npm 腳本用 Node 16，這裡的腳本會改用執行 npm 的那個 Node）。

## 本機開發

```sh
cd server
npm install
printf 'ADMIN_KEY=dev-admin\nIP_SALT=dev-salt\nTEST_MODE=1\nTEST_FLOOR_MS=3000\nTEST_MUSTER_MS=20000\n' > .dev.vars   # 不進 repo
npm run dev          # http://127.0.0.1:8787
npm test             # 後端測試
```

遊戲連本機伺服器：在瀏覽器主控台執行 `localStorage.dungeonServer = 'http://127.0.0.1:8787'` 後重新整理；頁面須由 `http://localhost:8000` 或 `http://localhost:8123` 開啟（CORS 白名單）。`TEST_FLOOR_MS`、`TEST_MUSTER_MS` 只在 `TEST_MODE=1` 時生效，讓每層 3 秒、集結 20 秒。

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
```

`ADMIN_KEY` 只存在 Worker 密鑰與管理者手上，不進 repo。
