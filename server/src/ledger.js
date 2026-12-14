// Ledger Durable Object: every account, wallet and rule of the phase 2 backend (SD sections 4 and 5).
// Durable Objects handle one request at a time, so balance checks and writes cannot race.
import { DurableObject } from 'cloudflare:workers';
import { config } from '../../src/dungeon/config.js';
import { trainCost, dayKeyTW, weekKeyTW, weekRotation, nextWeekStartTW } from '../../src/dungeon/core.js';
import { ApiError, json, randomHex, sha256, readJson } from './util.js';
import { validateName } from './validate.js';
import { roomMethods, ROOM_SCHEMA } from './rooms.js';
import { balanceMethods, BALANCE_SCHEMA } from './balance.js';

const MATS = ['coins', 'train', 'arcane', 'proof'];
const S = config.server;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, secret_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS signups (
  ip_hash TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (ip_hash, day));
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wallets (
  account_id TEXT PRIMARY KEY,
  coins INTEGER NOT NULL DEFAULT 0, train INTEGER NOT NULL DEFAULT 0,
  arcane INTEGER NOT NULL DEFAULT 0, proof INTEGER NOT NULL DEFAULT 0,
  CHECK (coins >= 0 AND train >= 0 AND arcane >= 0 AND proof >= 0));
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, t INTEGER NOT NULL,
  reason TEXT NOT NULL, ref TEXT,
  coins INTEGER NOT NULL DEFAULT 0, train INTEGER NOT NULL DEFAULT 0,
  arcane INTEGER NOT NULL DEFAULT 0, proof INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS periods (
  account_id TEXT NOT NULL, key TEXT NOT NULL,
  coins INTEGER NOT NULL DEFAULT 0, cleared INTEGER NOT NULL DEFAULT 0, buys TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (account_id, key));
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL,
  created_at INTEGER NOT NULL, claimed_at INTEGER);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, diff TEXT NOT NULL, start INTEGER NOT NULL,
  seed INTEGER NOT NULL, snapshot TEXT NOT NULL, result TEXT NOT NULL, rewards TEXT, claimed_at INTEGER);
CREATE TABLE IF NOT EXISTS requests (
  scope TEXT NOT NULL, req_id TEXT NOT NULL, status INTEGER NOT NULL, response TEXT NOT NULL, t INTEGER NOT NULL,
  PRIMARY KEY (scope, req_id));
`;

export class Ledger extends DurableObject {
    constructor(ctx, env){
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.rate = new Map();
        ctx.blockConcurrencyWhile(async () => {
            (SCHEMA + ROOM_SCHEMA + BALANCE_SCHEMA).split(';').map(q => q.trim()).filter(Boolean).forEach(q => this.sql.exec(q));
            this.migrateRuns();
            this.migrateBalance();
            this.migrateCombat();
            this.migrateThemes();
            this.migrateWholeMats();
            this.loadBalance();
        });
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
    }

    // ---- helpers ----

    rows(q, ...args){ return this.sql.exec(q, ...args).toArray(); }
    row(q, ...args){ return this.rows(q, ...args)[0]; }

    now(request){
        const t = request.headers.get('X-Test-Now');
        // A test clock must not arm real alarms, which would fire at the real time.
        this.testClock = this.env.TEST_MODE === '1' && !!t;
        return this.testClock ? Number(t) : Date.now();
    }

    // Local integration tests may speed up expeditions (only with TEST_MODE=1); null keeps combat.timeScale.
    testTimeScale(){
        return this.env.TEST_MODE === '1' && this.env.TEST_TIME_SCALE ? Number(this.env.TEST_TIME_SCALE) : null;
    }

    setting(key, def){
        const r = this.row('SELECT value FROM settings WHERE key = ?', key);
        return r ? JSON.parse(r.value) : def;
    }

    // schema_version 6 -> 7: easy runs before phase 4c paid fractional manuals (0.3 per floor), which left
    // wallets like 13.899999999999999. Round every balance to the nearest whole number once and log the
    // difference as a 'round' transaction so the transaction sums still match the wallets.
    migrateWholeMats(){
        if (this.setting('schema_version', 2) >= 7){ return; }
        this.ctx.storage.transactionSync(() => {
            this.rows('SELECT account_id, coins, train, arcane, proof FROM wallets').forEach(w => {
                const delta = {};
                MATS.forEach(k => { delta[k] = Math.round(w[k]) - w[k]; });
                if (MATS.every(k => delta[k] === 0)){ return; }
                this.sql.exec('UPDATE wallets SET coins = ?, train = ?, arcane = ?, proof = ? WHERE account_id = ?',
                    ...MATS.map(k => Math.round(w[k])), w.account_id);
                this.sql.exec(
                    'INSERT INTO transactions (account_id, t, reason, ref, coins, train, arcane, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                    w.account_id, Date.now(), 'round', null, ...MATS.map(k => delta[k]));
            });
            this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', '7') ON CONFLICT (key) DO UPDATE SET value = '7'");
        });
    }

    // Adds `delta` ({coins, train, ...}) to the wallet and logs it. Throws `insufficient` if any balance would go negative.
    // Amounts are always whole numbers: a fractional delta is a bug upstream, so it is rounded here rather than stored.
    move(accountId, rawDelta, reason, ref, now){
        const delta = {};
        MATS.forEach(k => { delta[k] = Math.round(rawDelta[k] || 0); });
        const w = this.wallet(accountId);
        MATS.forEach(k => {
            if ((w[k] + (delta[k] || 0)) < 0){ throw new ApiError(422, 'insufficient'); }
        });
        this.sql.exec(
            'UPDATE wallets SET coins = coins + ?, train = train + ?, arcane = arcane + ?, proof = proof + ? WHERE account_id = ?',
            delta.coins || 0, delta.train || 0, delta.arcane || 0, delta.proof || 0, accountId);
        this.sql.exec(
            'INSERT INTO transactions (account_id, t, reason, ref, coins, train, arcane, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            accountId, now, reason, ref || null, delta.coins || 0, delta.train || 0, delta.arcane || 0, delta.proof || 0);
    }

    wallet(accountId){
        const w = this.row('SELECT coins, train, arcane, proof FROM wallets WHERE account_id = ?', accountId);
        return w || { coins: 0, train: 0, arcane: 0, proof: 0 };
    }

    period(accountId, key){
        const p = this.row('SELECT coins, cleared, buys FROM periods WHERE account_id = ? AND key = ?', accountId, key);
        return p ? { key, coins: p.coins, cleared: !!p.cleared, buys: JSON.parse(p.buys) } : { key, coins: 0, cleared: false, buys: {} };
    }

    savePeriod(accountId, p){
        this.sql.exec(
            'INSERT INTO periods (account_id, key, coins, cleared, buys) VALUES (?, ?, ?, ?, ?) ' +
            'ON CONFLICT (account_id, key) DO UPDATE SET coins = excluded.coins, cleared = excluded.cleared, buys = excluded.buys',
            accountId, p.key, p.coins, p.cleared ? 1 : 0, JSON.stringify(p.buys));
    }

    // Items of the weekly rotating shop in a week (SD 4c 6.3). The current week is pinned the first time anyone
    // looks, so a balance change during the week cannot swap its items.
    rotation(week, now){
        const r = this.row('SELECT items, admin FROM rotation_pins WHERE week = ?', week);
        const items = weekRotation(week, config, r ? JSON.parse(r.items) : null);
        if (!r && week === weekKeyTW(now)){
            this.sql.exec('INSERT INTO rotation_pins (week, items, admin, created_at) VALUES (?, ?, 0, ?) ON CONFLICT (week) DO NOTHING',
                week, JSON.stringify(items), now);
        }
        return { items, source: r ? (r.admin ? 'admin' : 'auto') : 'random' };
    }

    shopView(accountId, now){
        const today = this.period(accountId, dayKeyTW(now));
        const wk = weekKeyTW(now);
        const week = this.period(accountId, wk);
        const pool = config.rotation.pool;
        return {
            perm: Object.keys(config.shop).map(id => {
                const def = config.shop[id];
                let left = null;
                if (def.daily){ left = def.daily - (today.buys[id] || 0); }
                if (def.weekly){ left = def.weekly - (week.buys[id] || 0); }
                return { id, price: def.price, left, daily: !!def.daily, weekly: !!def.weekly };
            }),
            week: this.rotation(wk, now).items.map(id => ({
                id, price: pool[id].price, left: Math.max(0, pool[id].weekly - (week.buys[id] || 0)), weekly: true,
                mats: pool[id].mats || null, item: !!pool[id].item
            })),
            weekKey: wk,
            nextRotation: nextWeekStartTW(now)
        };
    }

    me(accountId, now){
        const a = this.row('SELECT id, name FROM accounts WHERE id = ?', accountId);
        const room = this.activeRoom(accountId);
        return {
            account: a,
            wallet: this.wallet(accountId),
            today: this.period(accountId, dayKeyTW(now)),
            week: this.period(accountId, weekKeyTW(now)),
            shop: this.shopView(accountId, now),
            items: this.rows('SELECT id, kind, created_at AS t FROM items WHERE account_id = ? AND claimed_at IS NULL ORDER BY created_at', accountId),
            room: room ? this.roomView(room, accountId, now) : null,
            results: this.results(accountId),
            run: this.legacyRun(room, accountId, now),
            balanceVer: this.balance.ver,
            serverTime: now
        };
    }

    async authenticate(request){
        const h = request.headers.get('Authorization') || '';
        const m = /^Bearer (a_[0-9a-f]+)\.([0-9a-f]+)$/.exec(h);
        if (!m){ throw new ApiError(401, 'auth_invalid'); }
        const a = this.row('SELECT id, secret_hash, disabled FROM accounts WHERE id = ?', m[1]);
        if (!a || a.secret_hash !== await sha256(m[2])){ throw new ApiError(401, 'auth_invalid'); }
        if (a.disabled){ throw new ApiError(403, 'disabled'); }
        return a.id;
    }

    rateLimit(key, now){
        const minute = Math.floor(now / 60000);
        const r = this.rate.get(key);
        if (!r || r.minute !== minute){
            this.rate.set(key, { minute, n: 1 });
            return;
        }
        r.n++;
        if (r.n > S.requestsPerMinute){ throw new ApiError(429, 'rate_limited'); }
    }

    // Runs `fn` once per (scope, reqId): a repeated reqId returns the stored response (SD section 1.5).
    idempotent(scope, reqId, now, fn){
        if (typeof reqId !== 'string' || reqId.length < 8 || reqId.length > 64){ throw new ApiError(400, 'req_id_invalid'); }
        const prev = this.row('SELECT status, response FROM requests WHERE scope = ? AND req_id = ?', scope, reqId);
        if (prev){ return json(JSON.parse(prev.response), prev.status); }
        let status = 200, body, touched = [];
        this.ctx.storage.transactionSync(() => {
            const out = fn();
            status = out.status || 200;
            body = out.body;
            touched = out.touched || [];
            this.sql.exec('INSERT INTO requests (scope, req_id, status, response, t) VALUES (?, ?, ?, ?, ?)',
                scope, reqId, status, JSON.stringify(body), now);
        });
        this.sql.exec('DELETE FROM requests WHERE t < ?', now - 7 * 86400000);
        this.afterChange(touched, now);
        return json(body, status);
    }

    // Pushes fresh state to the other members of a changed room and moves the alarm.
    afterChange(touched, now){
        this.push(touched, now);
        this.scheduleAlarm(now).catch(e => console.error('alarm', e));
    }

    async alarm(){
        const now = Date.now();
        this.push(this.tick(now), now);
    }

    webSocketMessage(){ /* clients only ping, answered by the auto response */ }

    webSocketClose(ws, code){
        try { ws.close(code, 'bye'); } catch (e) { /* already closed */ }
    }

    // ---- routing ----

    async fetch(request){
        try {
            return await this.route(request);
        }
        catch (e){
            if (e instanceof ApiError){ return json({ error: e.code, message: e.message, ...(e.extra || {}) }, e.status); }
            console.error(e);
            return json({ error: 'server_error' }, 500);
        }
    }

    async route(request){
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method;
        const now = this.now(request);

        if (path.startsWith('/admin/')){
            if (!this.env.ADMIN_KEY || request.headers.get('X-Admin-Key') !== this.env.ADMIN_KEY){ throw new ApiError(401, 'admin_invalid'); }
            return this.admin(method, path, request, now);
        }

        if (method === 'POST' && path === '/v1/accounts'){
            return this.createAccount(request, now);
        }
        if (method === 'GET' && path === '/v1/balance'){
            this.rateLimit('ip:' + (request.headers.get('X-Client-IP') || ''), now);
            return json(this.publicBalance(url));
        }

        this.push(this.tick(now), now);
        if (method === 'GET' && path === '/v1/live'){
            if (request.headers.get('Upgrade') !== 'websocket'){ throw new ApiError(426, 'upgrade_required'); }
            return this.acceptLive(url, now);
        }

        const id = await this.authenticate(request);
        this.rateLimit(id, now);

        if (method === 'GET' && path === '/v1/me'){ return json(this.me(id, now)); }
        const body = await readJson(request);
        if (method === 'PATCH' && path === '/v1/me'){
            const name = validateName(body.name);
            this.sql.exec('UPDATE accounts SET name = ? WHERE id = ?', name, id);
            return json(this.me(id, now));
        }
        if (method === 'POST' && path === '/v1/runs'){ return this.idempotent(id, body.reqId, now, () => this.soloRun(id, body, now)); }
        if (method === 'POST' && path === '/v1/runs/claim'){ return this.idempotent(id, body.reqId, now, () => this.legacyClaim(id, now)); }
        if (method === 'POST' && path === '/v1/rooms'){ return this.idempotent(id, body.reqId, now, () => this.createRoom(id, body, now)); }
        if (method === 'POST' && path === '/v1/rooms/join'){ return this.idempotent(id, body.reqId, now, () => this.joinRoom(id, body, now)); }
        if (method === 'PUT' && path === '/v1/rooms/snapshot'){ return this.change(() => this.updateSnapshot(id, body, now), now); }
        if (method === 'POST' && path === '/v1/rooms/leave'){ return this.change(() => this.leaveRoom(id, now), now); }
        if (method === 'POST' && path === '/v1/rooms/start'){ return this.change(() => this.startRoom(id, now), now); }
        if (method === 'POST' && path === '/v1/results/seen'){ return this.change(() => this.seeResults(id, body, now), now); }
        if (method === 'POST' && path === '/v1/live/ticket'){ return json(this.ticket(id, now)); }
        if (method === 'POST' && path === '/v1/spend'){ return this.idempotent(id, body.reqId, now, () => this.spend(id, body, now)); }
        if (method === 'POST' && path === '/v1/shop/buy'){ return this.idempotent(id, body.reqId, now, () => this.buy(id, body, now)); }
        if (method === 'POST' && path === '/v1/items/claim'){ return this.idempotent(id, body.reqId, now, () => this.claimItems(id, body, now)); }
        throw new ApiError(404, 'not_found');
    }

    // A non-idempotent change (safe to repeat): runs in a transaction, then pushes.
    change(fn, now){
        let out;
        this.ctx.storage.transactionSync(() => { out = fn(); });
        this.afterChange(out.touched || [], now);
        return json(out.body, out.status || 200);
    }

    // ---- accounts ----

    async createAccount(request, now){
        const body = await readJson(request);
        const ip = request.headers.get('X-Client-IP') || '';
        const ipHash = await sha256(ip + '|' + (this.env.IP_SALT || ''));
        const isAdmin = !!this.env.ADMIN_KEY && request.headers.get('X-Admin-Key') === this.env.ADMIN_KEY;
        const secret = randomHex(32);
        const secretHash = await sha256(secret);
        const scope = 'signup:' + ipHash;
        return this.idempotent(scope, body.reqId, now, () => {
            const day = dayKeyTW(now);
            const used = this.row('SELECT count FROM signups WHERE ip_hash = ? AND day = ?', ipHash, day);
            if (!isAdmin && used && used.count >= this.setting('signups_per_ip_day', S.signupsPerIpDay)){ throw new ApiError(429, 'signup_limit'); }
            const total = this.row('SELECT COUNT(*) AS n FROM accounts').n;
            if (total >= this.setting('max_accounts', S.maxAccounts)){ throw new ApiError(429, 'signup_limit'); }
            const id = 'a_' + randomHex(8);
            const name = `冒險者 #${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
            this.sql.exec('INSERT INTO accounts (id, name, secret_hash, created_at) VALUES (?, ?, ?, ?)', id, name, secretHash, now);
            this.sql.exec('INSERT INTO wallets (account_id) VALUES (?)', id);
            this.sql.exec('INSERT INTO signups (ip_hash, day, count) VALUES (?, ?, 1) ON CONFLICT (ip_hash, day) DO UPDATE SET count = count + 1', ipHash, day);
            const m = body.migrate && typeof body.migrate === 'object' ? body.migrate : null;
            if (m){
                const delta = {};
                MATS.forEach(k => {
                    const v = Math.floor(Number(m[k]) || 0);
                    delta[k] = Math.max(0, Math.min(v, S.migrateCap[k]));
                });
                if (MATS.some(k => delta[k] > 0)){ this.move(id, delta, 'migrate', null, now); }
            }
            return { status: 201, body: { account: { id, secret }, me: this.me(id, now) } };
        });
    }

    // ---- spending materials on classes ----

    spend(id, body, now){
        const cls = config.classes[body.cls];
        if (!cls){ throw new ApiError(400, 'class_invalid'); }
        const lv = Number(body.lv);
        if (!Number.isInteger(lv) || lv < 1 || lv > config.classMaxLevel){ throw new ApiError(400, 'level_invalid'); }
        let delta, ref;
        if (body.kind === 'train'){
            if (lv >= config.classMaxLevel){ throw new ApiError(400, 'level_invalid'); }
            delta = { train: -trainCost(lv) };
            ref = `${body.cls}:${lv}`;
        }
        else if (body.kind === 'skill'){
            const idx = Number(body.idx);
            if (!cls.skills[idx] || lv < config.skillLevels[idx]){ throw new ApiError(400, 'skill_invalid'); }
            delta = { arcane: -config.skillCost[idx] };
            ref = `${body.cls}:${cls.skills[idx]}`;
        }
        else if (body.kind === 'promote'){
            if (!cls.from){ throw new ApiError(400, 'class_invalid'); }
            delta = { proof: -config.promote.proof };
            ref = body.cls;
        }
        else {
            throw new ApiError(400, 'kind_invalid');
        }
        this.move(id, delta, body.kind, ref, now);
        return { body: this.me(id, now) };
    }

    // ---- shop ----

    buy(id, body, now){
        const perm = config.shop[body.item];
        const rot = !perm && Object.prototype.hasOwnProperty.call(config.rotation.pool, body.item) ? config.rotation.pool[body.item] : null;
        if (!perm && !rot){ throw new ApiError(400, 'item_invalid'); }
        const today = this.period(id, dayKeyTW(now));
        const week = this.period(id, weekKeyTW(now));
        const def = perm || rot;
        if (rot){
            if (!this.rotation(weekKeyTW(now), now).items.includes(body.item)){ throw new ApiError(409, 'not_this_week'); }
            if ((week.buys[body.item] || 0) >= rot.weekly){ throw new ApiError(422, 'limit'); }
        }
        else {
            if (def.daily && (today.buys[body.item] || 0) >= def.daily){ throw new ApiError(422, 'limit'); }
            if (def.weekly && (week.buys[body.item] || 0) >= def.weekly){ throw new ApiError(422, 'limit'); }
        }
        const delta = { coins: -def.price };
        if (def.mats){ Object.assign(delta, def.mats); }
        this.move(id, delta, 'buy', body.item, now);
        if (!rot && def.daily){ today.buys[body.item] = (today.buys[body.item] || 0) + 1; this.savePeriod(id, today); }
        if (rot || def.weekly){ week.buys[body.item] = (week.buys[body.item] || 0) + 1; this.savePeriod(id, week); }
        if (def.card || def.item){
            this.sql.exec('INSERT INTO items (id, account_id, kind, created_at) VALUES (?, ?, ?, ?)', 'i_' + randomHex(8), id, body.item, now);
        }
        return { body: this.me(id, now) };
    }

    // Admin view of the weekly rotation: this week and the next three (SD 4c 6.2).
    adminRotation(now){
        const first = nextWeekStartTW(now) - 7 * 86400000;
        const out = [];
        for (let i = 0; i < 4; i++){
            const start = first + i * 7 * 86400000;
            const week = weekKeyTW(start + 3600000);
            out.push({ week, start, current: i === 0, ...this.rotation(week, now) });
        }
        return { weeks: out, pool: Object.keys(config.rotation.pool), count: config.rotation.count };
    }

    pinRotation(week, body, now){
        if (!/^\d{4}-W\d{2}$/.test(week) || week < weekKeyTW(now)){ throw new ApiError(400, 'week_invalid'); }
        const pool = config.rotation.pool;
        const items = Array.isArray(body.items) ? body.items : null;
        if (!items || items.length !== config.rotation.count || new Set(items).size !== items.length
            || !items.every(x => typeof x === 'string' && Object.prototype.hasOwnProperty.call(pool, x))){
            throw new ApiError(400, 'items_invalid');
        }
        this.sql.exec('INSERT INTO rotation_pins (week, items, admin, created_at) VALUES (?, ?, 1, ?) ' +
            'ON CONFLICT (week) DO UPDATE SET items = excluded.items, admin = 1, created_at = excluded.created_at', week, JSON.stringify(items), now);
    }

    claimItems(id, body, now){
        const ids = Array.isArray(body.ids) ? body.ids.filter(x => typeof x === 'string').slice(0, 100) : [];
        const claimed = [];
        ids.forEach(itemId => {
            const it = this.row('SELECT id, kind FROM items WHERE id = ? AND account_id = ? AND claimed_at IS NULL', itemId, id);
            if (it){
                this.sql.exec('UPDATE items SET claimed_at = ? WHERE id = ?', now, itemId);
                claimed.push({ id: it.id, kind: it.kind });
            }
        });
        return { body: { claimed, me: this.me(id, now) } };
    }

    // ---- admin ----

    // Deletes every account created before body.before (ms) with all of its data, for a fresh test start.
    // dry_run: true only reports. The response carries the deleted rows as a backup.
    adminPurge(body, now){
        const before = Number(body.before);
        if (!Number.isFinite(before) || before <= 0){ throw new ApiError(400, 'before_invalid'); }
        const ids = this.rows('SELECT id FROM accounts WHERE created_at < ?', before).map(r => r.id);
        const inIds = `(SELECT id FROM accounts WHERE created_at < ${Math.floor(before)})`;
        const backup = {
            before, taken_at: now,
            accounts: this.rows(`SELECT * FROM accounts WHERE id IN ${inIds}`)
        };
        ['wallets', 'transactions', 'periods', 'items', 'runs', 'members', 'live_tickets'].forEach(t => {
            backup[t] = this.rows(`SELECT * FROM ${t} WHERE account_id IN ${inIds}`);
        });
        backup.requests = this.rows(`SELECT * FROM requests WHERE scope IN ${inIds}`);
        // Rooms left with no surviving member go too; other rooms only lose the purged members.
        const roomIds = this.rows(`SELECT id FROM rooms WHERE host IN ${inIds} OR id IN (SELECT room_id FROM members WHERE account_id IN ${inIds})`).map(r => r.id);
        const emptied = roomIds.filter(rid => !this.row(`SELECT 1 AS x FROM members WHERE room_id = ? AND account_id NOT IN ${inIds}`, rid));
        backup.rooms = roomIds.map(rid => this.row('SELECT * FROM rooms WHERE id = ?', rid));
        backup.signups = body.reset_signups ? this.rows('SELECT * FROM signups') : [];
        const counts = { accounts: ids.length, rooms_deleted: emptied.length, rooms_touched: roomIds.length - emptied.length };
        if (body.dry_run){ return { dry_run: true, counts, backup }; }
        let touched = [];
        this.ctx.storage.transactionSync(() => {
            roomIds.filter(rid => !emptied.includes(rid)).forEach(rid => {
                const room = this.row('SELECT state FROM rooms WHERE id = ?', rid);
                if (room.state === 'gathering' || room.state === 'running'){
                    this.sql.exec("UPDATE rooms SET state = 'disbanded', code = NULL WHERE id = ?", rid);
                    touched.push(...this.rows(`SELECT account_id FROM members WHERE room_id = ? AND account_id NOT IN ${inIds}`, rid).map(m => m.account_id));
                }
            });
            emptied.forEach(rid => {
                this.sql.exec('DELETE FROM members WHERE room_id = ?', rid);
                this.sql.exec('DELETE FROM rooms WHERE id = ?', rid);
            });
            ['wallets', 'transactions', 'periods', 'items', 'runs', 'members', 'live_tickets'].forEach(t => {
                this.sql.exec(`DELETE FROM ${t} WHERE account_id IN ${inIds}`);
            });
            this.sql.exec(`DELETE FROM requests WHERE scope IN ${inIds}`);
            if (body.reset_signups){ this.sql.exec('DELETE FROM signups'); }
            this.sql.exec(`DELETE FROM accounts WHERE created_at < ?`, Math.floor(before));
        });
        ids.forEach(id => this.ctx.getWebSockets(id).forEach(ws => { try { ws.close(4001, 'account_deleted'); } catch (e) { /* closed */ } }));
        this.afterChange([...new Set(touched)], now);
        return { dry_run: false, counts, backup };
    }

    async admin(method, path, request, now){
        const body = method === 'GET' ? {} : await readJson(request);
        if (path.startsWith('/admin/balance')){
            const res = this.adminBalance(method, path, new URL(request.url), body, now);
            if (res){ return res; }
            throw new ApiError(404, 'not_found');
        }
        if (method === 'GET' && path === '/admin/rotation'){ return json(this.adminRotation(now)); }
        const rm = /^\/admin\/rotation\/([^/]+)$/.exec(path);
        if (rm && method === 'PUT'){
            this.pinRotation(decodeURIComponent(rm[1]), body, now);
            return json(this.adminRotation(now));
        }
        if (rm && method === 'DELETE'){
            const week = decodeURIComponent(rm[1]);
            if (week < weekKeyTW(now)){ throw new ApiError(400, 'week_invalid'); }
            this.sql.exec('DELETE FROM rotation_pins WHERE week = ?', week);
            return json(this.adminRotation(now));
        }
        if (method === 'GET' && path === '/admin/settings'){
            return json({ max_accounts: this.setting('max_accounts', S.maxAccounts), signups_per_ip_day: this.setting('signups_per_ip_day', S.signupsPerIpDay) });
        }
        if (method === 'GET' && path === '/admin/accounts'){
            return json(this.rows('SELECT a.id, a.name, a.disabled, a.created_at, w.coins, w.train, w.arcane, w.proof FROM accounts a JOIN wallets w ON w.account_id = a.id ORDER BY a.created_at'));
        }
        if (method === 'GET' && path === '/admin/rooms'){
            return json(this.adminRooms(new URL(request.url).searchParams.get('state')));
        }
        const dm = /^\/admin\/rooms\/(r_[0-9a-f]+)\/disband$/.exec(path);
        if (method === 'POST' && dm){
            let touched;
            this.ctx.storage.transactionSync(() => { touched = this.adminDisband(dm[1]); });
            this.afterChange(touched, now);
            return json({ ok: true });
        }
        if (method === 'POST' && path === '/admin/purge-accounts'){
            return json(this.adminPurge(body, now));
        }
        if (method === 'PUT' && path === '/admin/settings'){
            ['max_accounts', 'signups_per_ip_day'].forEach(key => {
                if (body[key] === undefined){ return; }
                const v = Number(body[key]);
                if (!Number.isInteger(v) || v < 0){ throw new ApiError(400, 'setting_invalid'); }
                this.sql.exec('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(v));
            });
            return json({ max_accounts: this.setting('max_accounts', S.maxAccounts), signups_per_ip_day: this.setting('signups_per_ip_day', S.signupsPerIpDay) });
        }
        const m = /^\/admin\/accounts\/(a_[0-9a-f]+)\/(transactions|disable|enable|grant|transfer)$/.exec(path);
        if (!m){ throw new ApiError(404, 'not_found'); }
        const id = m[1];
        if (!this.row('SELECT id FROM accounts WHERE id = ?', id)){ throw new ApiError(404, 'account_not_found'); }
        if (m[2] === 'transactions'){
            return json(this.rows('SELECT * FROM transactions WHERE account_id = ? ORDER BY id', id));
        }
        if (m[2] === 'disable' || m[2] === 'enable'){
            this.sql.exec('UPDATE accounts SET disabled = ? WHERE id = ?', m[2] === 'disable' ? 1 : 0, id);
            return json({ ok: true });
        }
        if (m[2] === 'grant'){
            this.ctx.storage.transactionSync(() => {
                const delta = {};
                MATS.forEach(k => { delta[k] = Math.floor(Number(body[k]) || 0); });
                if (MATS.some(k => delta[k] !== 0)){ this.move(id, delta, 'admin', body.note || null, now); }
                (Array.isArray(body.items) ? body.items : []).forEach(kind => {
                    const ok = (config.shop[kind] && config.shop[kind].card) || (config.rotation.pool[kind] && config.rotation.pool[kind].item);
                    if (!ok){ throw new ApiError(400, 'item_invalid'); }
                    this.sql.exec('INSERT INTO items (id, account_id, kind, created_at) VALUES (?, ?, ?, ?)', 'i_' + randomHex(8), id, kind, now);
                });
            });
            return json(this.me(id, now));
        }
        // transfer
        const to = body.to;
        if (!to || to === id || !this.row('SELECT id FROM accounts WHERE id = ?', to)){ throw new ApiError(400, 'target_invalid'); }
        this.ctx.storage.transactionSync(() => {
            const w = this.wallet(id);
            const neg = {}, pos = {};
            MATS.forEach(k => { neg[k] = -w[k]; pos[k] = w[k]; });
            this.move(id, neg, 'transfer_out', to, now);
            this.move(to, pos, 'transfer_in', id, now);
            this.sql.exec('UPDATE items SET account_id = ? WHERE account_id = ? AND claimed_at IS NULL', to, id);
            this.sql.exec('UPDATE accounts SET disabled = 1 WHERE id = ?', id);
        });
        return json(this.me(to, now));
    }
}

Object.assign(Ledger.prototype, roomMethods, balanceMethods);
