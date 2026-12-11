// Phase 4a balance table tests (phase 4a test plan section 2.3).
import { describe, it, expect, afterEach } from 'vitest';
import { exports } from 'cloudflare:workers';
import { runInDurableObject, env } from 'cloudflare:test';
import { config } from '../../src/dungeon/config.js';
import { runRewards, partyBonus, statCaps, trainCost } from '../../src/dungeon/core.js';
import { merge, defaultsHash } from '../../src/dungeon/balance.js';

const T0 = Date.UTC(2026, 11, 14, 4, 0, 0);
const MIN = 60000;
const ADMIN = 'test-admin';
let seq = 1;

async function call(method, path, { body, auth, now = T0, admin } = {}){
    const headers = { 'X-Test-Now': String(now), 'CF-Connecting-IP': '10.9.1.1' };
    if (body !== undefined){ headers['content-type'] = 'application/json'; }
    if (auth){ headers.Authorization = `Bearer ${auth.id}.${auth.secret}`; }
    if (admin){ headers['X-Admin-Key'] = admin; }
    const res = await exports.default.fetch(new Request('https://api.test' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}

const rid = () => `bal-${seq++}-${Math.random().toString(36).slice(2)}`;
const adm = (method, path, body) => call(method, path, { admin: ADMIN, body });
const stub = () => env.LEDGER.get(env.LEDGER.idFromName('ledger'));
const hero = (cls = 'knight', power = 300) => ({ cls, stats: { str: power, con: power, int: power, agi: power / 2, def: power, eva: 10 }, skills: [], lv: 10 });

async function player(coins = 0){
    const r = await call('POST', '/v1/accounts', { body: { reqId: rid() }, admin: ADMIN });
    expect(r.status).toBe(201);
    const p = r.body.account;
    if (coins){ await adm('POST', `/admin/accounts/${p.id}/grant`, { coins, train: coins, arcane: coins, proof: coins }); }
    return p;
}

async function current(){
    return (await adm('GET', '/admin/balance')).body;
}

async function save(overrides, note = 'test'){
    const cur = await current();
    return adm('PUT', '/admin/balance', { base: cur.ver, overrides, note });
}

// Every test leaves the server on default values, because the shared config is changed in place.
afterEach(async () => {
    const cur = await current();
    if (Object.keys(cur.overrides).length){
        const r = await adm('POST', '/admin/balance/0/restore', { base: cur.ver, note: 'reset' });
        expect(r.status).toBe(200);
    }
});

describe('balance versions', () => {
    it('SV-BAL-20 the Worker serves the admin page without data', async () => {
        const res = await exports.default.fetch(new Request('https://api.test/admin.html'));
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toMatch(/text\/html/);
        const html = await res.text();
        expect(html).toContain('地下城管理');
        expect(html).not.toContain('test-admin');
    });

    it('SV-BAL-1 a fresh database is version 0', async () => {
        const b = await current();
        expect(b.ver).toBe(0);
        expect(b.overrides).toEqual({});
        expect(b.defaultsHash).toBe(defaultsHash());
    });

    it('SV-BAL-2 admin routes need the key', async () => {
        for (const [m, p] of [['GET', '/admin/balance'], ['PUT', '/admin/balance'], ['GET', '/admin/balance/history'], ['GET', '/admin/balance/0'], ['POST', '/admin/balance/0/restore']]){
            expect((await call(m, p, { body: m === 'GET' ? undefined : {} })).status).toBe(401);
            expect((await call(m, p, { admin: 'wrong', body: m === 'GET' ? undefined : {} })).status).toBe(401);
        }
    });

    it('SV-BAL-3 saving creates a version with its changes', async () => {
        const r = await save({ 'shop.card_mid.price': 150, 'dungeon.difficulty.hard': 2.5 }, '困難太簡單');
        expect(r.status).toBe(200);
        const v = (await adm('GET', `/admin/balance/${r.body.ver}`)).body;
        expect(v.note).toBe('困難太簡單');
        expect(v.overrides).toEqual({ 'shop.card_mid.price': 150, 'dungeon.difficulty.hard': 2.5 });
        expect(v.changes).toEqual(expect.arrayContaining([{ path: 'shop.card_mid.price', from: 200, to: 150 }, { path: 'dungeon.difficulty.hard', from: 2, to: 2.5 }]));
        expect((await current()).ver).toBe(r.body.ver);
    });

    it('SV-BAL-4 a stale base is a conflict', async () => {
        const cur = await current();
        expect((await adm('PUT', '/admin/balance', { base: cur.ver, overrides: { 'rewards.dailyCap': 600 }, note: 'a' })).status).toBe(200);
        const r = await adm('PUT', '/admin/balance', { base: cur.ver, overrides: { 'rewards.dailyCap': 700 }, note: 'b' });
        expect(r.status).toBe(409);
        expect(r.body.error).toBe('balance_conflict');
        expect(r.body.ver).toBe(cur.ver + 1);
        expect((await current()).overrides).toEqual({ 'rewards.dailyCap': 600 });
    });

    it('SV-BAL-5 invalid values are refused with their fields', async () => {
        const before = await current();
        const r = await save({ 'shop.card_mid.price': -5, 'caps.1': 10 });
        expect(r.status).toBe(400);
        expect(r.body.error).toBe('balance_invalid');
        expect(r.body.errors).toEqual(expect.arrayContaining([{ path: 'shop.card_mid.price', code: 'min' }]));
        expect((await current()).ver).toBe(before.ver);
    });

    it('SV-BAL-6 a note is required and an identical table is refused', async () => {
        expect((await save({ 'rewards.dailyCap': 600 }, '  ')).body.error).toBe('note_required');
        expect((await save({ 'rewards.dailyCap': 500 })).body.error).toBe('balance_unchanged');
        expect((await save({})).body.error).toBe('balance_unchanged');
    });

    it('SV-BAL-18 size limits', async () => {
        expect((await save({ 'rewards.dailyCap': 600 }, 'x'.repeat(201))).body.error).toBe('note_too_long');
        const big = {};
        for (let i = 0; i < 4000; i++){ big['padding.field.number.' + i] = i; }
        expect((await save(big)).body.error).toBe('balance_too_large');
    });

    it('SV-BAL-11 restoring creates a new version equal to the target', async () => {
        const v1 = (await save({ 'rewards.dailyCap': 600 })).body.ver;
        const v2 = (await save({ 'rewards.dailyCap': 800, 'dungeon.bossHp': 4 })).body.ver;
        const cur = await current();
        let r = await adm('POST', `/admin/balance/${v1}/restore`, { base: cur.ver });
        expect(r.status).toBe(200);
        expect(r.body.ver).toBe(v2 + 1);
        expect((await current()).overrides).toEqual({ 'rewards.dailyCap': 600 });
        const v = (await adm('GET', `/admin/balance/${r.body.ver}`)).body;
        expect(v.restored_from).toBe(v1);
        expect(v.note).toBe(`還原到 v${v1}`);
        r = await adm('POST', '/admin/balance/0/restore', { base: r.body.ver, note: '回預設' });
        expect((await current()).overrides).toEqual({});
        expect(config.rewards.dailyCap).toBe(500);
        expect((await adm('POST', '/admin/balance/9999/restore', { base: r.body.ver })).status).toBe(404);
    });

    it('SV-BAL-17 history pages from newest to oldest', async () => {
        for (let i = 0; i < 3; i++){ await save({ 'rewards.dailyCap': 600 + i }, `n${i}`); }
        const h = (await adm('GET', '/admin/balance/history?limit=2')).body;
        expect(h.versions).toHaveLength(2);
        expect(h.versions[0].ver).toBe(h.ver);
        expect(h.versions[0].ver).toBeGreaterThan(h.versions[1].ver);
        expect(h.versions[0].changed).toBe(1);
        const next = (await adm('GET', `/admin/balance/history?before=${h.versions[1].ver}&limit=2`)).body;
        expect(next.versions[0].ver).toBe(h.versions[1].ver - 1);
    });
});

describe('balance in play', () => {
    it('SV-BAL-7 purchases use the new price', async () => {
        const p = await player(1000);
        await save({ 'shop.card_small.price': 25 });
        await call('POST', '/v1/shop/buy', { auth: p, body: { reqId: rid(), item: 'card_small' } });
        const m = await call('GET', '/v1/me', { auth: p });
        expect(m.body.wallet.coins).toBe(975);
        expect(m.body.shop.find(s => s.id === 'card_small').price).toBe(25);
    });

    it('SV-BAL-8 training and skills use the new costs', async () => {
        const p = await player(1000);
        await save({ 'trainCost.base': 2, 'skillCost.0': 4 });
        const before = (await call('GET', '/v1/me', { auth: p })).body.wallet;
        expect((await call('POST', '/v1/spend', { auth: p, body: { reqId: rid(), kind: 'train', cls: 'warrior', lv: 1 } })).status).toBe(200);
        expect((await call('POST', '/v1/spend', { auth: p, body: { reqId: rid(), kind: 'skill', cls: 'warrior', idx: 0, lv: 5 } })).status).toBe(200);
        const after = (await call('GET', '/v1/me', { auth: p })).body.wallet;
        expect(before.train - after.train).toBe(trainCost(1));
        expect(trainCost(1)).toBe(2);
        expect(before.arcane - after.arcane).toBe(4);
    });

    it('SV-BAL-9 a launched room keeps its version and floor time', async () => {
        const t = T0 + 3600000;
        const p = await player();
        const run = await call('POST', '/v1/runs', { auth: p, body: { reqId: rid(), diff: 'normal', snapshot: hero() }, now: t });
        expect(run.status).toBe(200);
        const floor = config.dungeon.floorMs;
        let result;
        await runInDurableObject(stub(), (inst) => {
            const r = inst.sql.exec('SELECT * FROM rooms WHERE host = ?', p.id).toArray()[0];
            result = JSON.parse(r.result);
            expect(r.floor_ms).toBe(floor);
            expect(r.balance_ver).toBe(inst.balance.ver);
        });
        await save({ 'rewards.floorCoins': 1000, 'rewards.dailyCap': 100000, 'dungeon.floorMs': floor * 10 }, 'mid-run');
        const end = t + result.floors.length * floor;
        let m = await call('GET', '/v1/me', { auth: p, now: t + floor + 10 });
        expect(m.body.room.revealed).toBe(1);
        expect(m.body.room.floorMs).toBe(floor);
        m = await call('GET', '/v1/me', { auth: p, now: end + 10 });
        expect(m.body.results).toHaveLength(1);
        const expected = runRewards(result, 'normal', {}, merge({}));
        expect(m.body.results[0].rewards.coins).toBe(expected.coins);
        // A run that starts now uses the new numbers.
        await call('POST', '/v1/results/seen', { auth: p, body: { ids: [m.body.results[0].id] }, now: end + 20 });
        const p2 = await player();
        await call('POST', '/v1/runs', { auth: p2, body: { reqId: rid(), diff: 'normal', snapshot: hero() }, now: end });
        await runInDurableObject(stub(), (inst) => {
            const r = inst.sql.exec('SELECT * FROM rooms WHERE host = ?', p2.id).toArray()[0];
            expect(r.floor_ms).toBe(floor * 10);
            expect(r.balance_ver).toBe(inst.balance.ver);
        });
    });

    it('SV-BAL-10 a gathering room launches with the version current at launch', async () => {
        const t = T0 + 2 * 3600000;
        const [a, b] = [await player(), await player()];
        const room = (await call('POST', '/v1/rooms', { auth: a, body: { reqId: rid(), diff: 'normal', snapshot: hero() }, now: t })).body.room;
        await call('POST', '/v1/rooms/join', { auth: b, body: { reqId: rid(), code: room.code, snapshot: hero('priest') }, now: t });
        const v = (await save({ 'party.bonusPerMember': 0.5 })).body.ver;
        await call('POST', '/v1/rooms/start', { auth: a, body: {}, now: t });
        await runInDurableObject(stub(), (inst) => {
            expect(inst.sql.exec('SELECT balance_ver FROM rooms WHERE id = ?', room.id).toArray()[0].balance_ver).toBe(v);
        });
        const m = await call('GET', '/v1/me', { auth: a, now: t + 10 });
        expect(m.body.room.bonus).toBe(1.5);
    });

    it('SV-BAL-12/13 public balance and me.balanceVer', async () => {
        const v = (await save({ 'rewards.dailyCap': 650 })).body.ver;
        let r = await call('GET', '/v1/balance');
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ ver: v, overrides: { 'rewards.dailyCap': 650 } });
        r = await call('GET', `/v1/balance?have=${v}`);
        expect(r.body).toEqual({ ver: v });
        r = await call('GET', `/v1/balance?have=${v - 1}`);
        expect(r.body.overrides).toBeDefined();
        const p = await player();
        expect((await call('GET', '/v1/me', { auth: p })).body.balanceVer).toBe(v);
    });

    it('SV-BAL-14 open sockets hear about a new version', async () => {
        const p = await player();
        const t = await call('POST', '/v1/live/ticket', { auth: p, body: {} });
        const res = await exports.default.fetch(new Request(`https://api.test/v1/live?ticket=${t.body.ticket}`, { headers: { Upgrade: 'websocket', 'X-Test-Now': String(T0) } }));
        const ws = res.webSocket;
        const msgs = [];
        ws.addEventListener('message', e => msgs.push(JSON.parse(e.data)));
        ws.accept();
        const v = (await save({ 'rewards.dailyCap': 660 })).body.ver;
        await new Promise(r => setTimeout(r, 50));
        expect(msgs).toContainEqual({ type: 'balance', ver: v });
        ws.close();
    });

    it('SV-BAL-15 a stored version with unknown fields still loads', async () => {
        await runInDurableObject(stub(), (inst) => {
            const ver = inst.balance.ver + 1;
            inst.sql.exec('INSERT INTO balance_versions (ver, created_at, note, overrides, changes) VALUES (?, ?, ?, ?, ?)',
                ver, T0, 'old build', JSON.stringify({ 'removed.field': 3, 'rewards.dailyCap': 640, 'shop.card_small.price': -1 }), '[]');
            inst.loadBalance();
            expect(inst.balance.ver).toBe(ver);
            expect(inst.balance.overrides).toEqual({ 'rewards.dailyCap': 640 });
            expect(config.rewards.dailyCap).toBe(640);
        });
        const p = await player();
        expect((await call('GET', '/v1/me', { auth: p })).status).toBe(200);
    });

    it('SV-BAL-16 upgrading a phase 3 database adds the room columns', async () => {
        await runInDurableObject(stub(), (inst) => {
            inst.sql.exec("UPDATE settings SET value = '3' WHERE key = 'schema_version'");
            inst.migrateBalance();
            inst.migrateBalance();
            const cols = inst.sql.exec('PRAGMA table_info(rooms)').toArray().map(c => c.name);
            expect(cols).toEqual(expect.arrayContaining(['balance_ver', 'floor_ms']));
            expect(inst.setting('schema_version', 0)).toBe(4);
            // An old room without the new columns settles with the defaults.
            const room = { id: 'r_old', balance_ver: 0, floor_ms: null, start: T0, result: JSON.stringify({ floors: [{ floor: 1, win: true }], cleared: false }) };
            expect(inst.roomFloorMs(room)).toBe(inst.floorMs());
            expect(inst.cfgFor(room.balance_ver).rewards.dailyCap).toBe(500);
        });
    });

    it('SV-BAL-19 raising class growth raises the snapshot cap', async () => {
        const p = await player();
        const cap = statCaps().str;
        const big = { cls: 'knight', stats: { str: cap + 50, con: 10, int: 10, agi: 10, def: 10, eva: 10 }, skills: [], lv: 10 };
        expect((await call('POST', '/v1/runs', { auth: p, body: { reqId: rid(), diff: 'normal', snapshot: big } })).status).toBe(400);
        await save({ 'classes.knight.growth.0': 8 });
        expect(statCaps().str).toBeGreaterThan(cap + 50);
        expect((await call('POST', '/v1/runs', { auth: p, body: { reqId: rid(), diff: 'normal', snapshot: big } })).status).toBe(200);
    });
});
