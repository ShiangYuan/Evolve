// Phase 4c server tests: dungeon themes and the weekly rotating shop (phase 4c test plan section 3).
import { describe, it, expect, afterEach } from 'vitest';
import { exports } from 'cloudflare:workers';
import { runInDurableObject, env } from 'cloudflare:test';
import { config } from '../../src/dungeon/config.js';
import { runRewards, partyBonus, weekKeyTW, weekRotation, nextWeekStartTW } from '../../src/dungeon/core.js';

const T0 = Date.UTC(2026, 11, 14, 4, 0, 0);   // 2026-12-14 12:00 Taiwan (Monday)
const WEEK = 7 * 86400000;
const RUN = config.combat.runLimitMs + 1000;
const ADMIN = 'test-admin';
let seq = 1;

async function call(method, path, { body, auth, now = T0, admin } = {}){
    const headers = { 'X-Test-Now': String(now), 'CF-Connecting-IP': '10.9.4.1' };
    if (body !== undefined){ headers['content-type'] = 'application/json'; }
    if (auth){ headers.Authorization = `Bearer ${auth.id}.${auth.secret}`; }
    if (admin){ headers['X-Admin-Key'] = admin; }
    const res = await exports.default.fetch(new Request('https://api.test' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}

const rid = () => `p4c-${seq++}-${Math.random().toString(36).slice(2)}`;
const adm = (method, path, body, now = T0) => call(method, path, { admin: ADMIN, body, now });
const stub = () => env.LEDGER.get(env.LEDGER.idFromName('ledger'));
const hero = (cls = 'knight', power = 300) => ({ cls, stats: { str: power, con: power, int: power, agi: power / 2, def: power, eva: 10 }, skills: [], lv: 10 });
const me = (p, now = T0) => call('GET', '/v1/me', { auth: p, now });
const buy = (p, item, now = T0) => call('POST', '/v1/shop/buy', { auth: p, body: { reqId: rid(), item }, now });

async function player(coins = 0){
    const r = await call('POST', '/v1/accounts', { body: { reqId: rid() }, admin: ADMIN });
    expect(r.status).toBe(201);
    const p = r.body.account;
    if (coins){ await adm('POST', `/admin/accounts/${p.id}/grant`, { coins }); }
    return p;
}

// The shared config is changed in place by balance saves: go back to defaults after each test.
afterEach(async () => {
    const cur = (await adm('GET', '/admin/balance')).body;
    if (Object.keys(cur.overrides).length){
        expect((await adm('POST', '/admin/balance/0/restore', { base: cur.ver, note: 'reset' })).status).toBe(200);
    }
});

describe('themes', () => {
    it('SV-THM-1 a solo run in the forge', async () => {
        const p = await player();
        const t = T0 + 3600000;
        const r = await call('POST', '/v1/runs', { auth: p, body: { reqId: rid(), diff: 'easy', theme: 'forge', snapshot: hero() }, now: t });
        expect(r.status).toBe(200);
        expect(r.body.room.theme).toBe('forge');
        const v = (await me(p, t + RUN)).body;
        expect(v.results).toHaveLength(1);
        const res = v.results[0];
        expect(res.theme).toBe('forge');
        expect(res.floors.map(f => f.tilt).slice(0, 2)).toEqual(['fierce', 'normal']);
        if (res.cleared){ expect(res.floors[4].mech.erupt).toBeGreaterThanOrEqual(0); }
    });

    it('SV-THM-2 an unknown theme is refused', async () => {
        const p = await player();
        const r = await call('POST', '/v1/runs', { auth: p, body: { reqId: rid(), diff: 'easy', theme: 'moon', snapshot: hero() } });
        expect(r.status).toBe(400);
        expect(r.body.error).toBe('theme_invalid');
        const room = await call('POST', '/v1/rooms', { auth: p, body: { reqId: rid(), diff: 'easy', theme: 'moon', snapshot: hero() } });
        expect(room.body.error).toBe('theme_invalid');
    });

    it('SV-THM-3/4 the host decides the theme; rewards use its bonus', async () => {
        const [a, b] = [await player(), await player()];
        const t = T0 + 2 * 3600000;
        const opened = await call('POST', '/v1/rooms', { auth: a, body: { reqId: rid(), diff: 'easy', theme: 'colossus', snapshot: hero() }, now: t });
        expect(opened.status).toBe(201);
        expect(opened.body.room.theme).toBe('colossus');
        const joined = await call('POST', '/v1/rooms/join', { auth: b, body: { reqId: rid(), code: opened.body.room.code, theme: 'forge', snapshot: hero('priest') }, now: t });
        expect(joined.body.room.theme).toBe('colossus');
        expect((await call('POST', '/v1/rooms/start', { auth: a, now: t })).status).toBe(200);
        const v = (await me(a, t + RUN)).body;
        const res = v.results[0];
        expect(res.theme).toBe('colossus');
        expect(res.floors[0].tilt).toBe('thick');
        let want;
        await runInDurableObject(stub(), (inst) => {
            const room = inst.sql.exec('SELECT * FROM rooms WHERE id = ?', res.id).toArray()[0];
            expect(room.theme).toBe('colossus');
            const cfg = inst.cfgFor(room.balance_ver);
            want = runRewards(JSON.parse(room.result), res.slot, 'easy', { bonus: partyBonus(2, cfg) }, cfg);
        });
        expect(res.rewards.train).toBe(want.train);
    });

    it('SV-THM-5 upgrading to schema 6 adds the theme column', async () => {
        await runInDurableObject(stub(), (inst) => {
            inst.sql.exec('ALTER TABLE rooms DROP COLUMN theme');
            inst.sql.exec("UPDATE settings SET value = '5' WHERE key = 'schema_version'");
            inst.migrateThemes();
            inst.migrateThemes();
            expect(inst.setting('schema_version', 0)).toBe(6);
            const cols = inst.sql.exec('PRAGMA table_info(rooms)').toArray().map(c => c.name);
            expect(cols).toContain('theme');
            const bad = inst.sql.exec("SELECT COUNT(*) AS n FROM rooms WHERE theme != 'random'").toArray()[0].n;
            expect(bad).toBe(0);
            expect(inst.sql.exec("SELECT name FROM sqlite_master WHERE name = 'rotation_pins'").toArray()).toHaveLength(1);
        });
    });
});

describe('weekly rotating shop', () => {
    it('SV-ROT-1 /v1/me lists both shop sections', async () => {
        const p = await player();
        const shop = (await me(p)).body.shop;
        expect(shop.perm.map(i => i.id)).toEqual(Object.keys(config.shop));
        expect(shop.week).toHaveLength(config.rotation.count);
        expect(shop.weekKey).toBe(weekKeyTW(T0));
        expect(shop.nextRotation).toBe(Date.UTC(2026, 11, 20, 16, 0));
        expect(shop.week.map(i => i.id)).toEqual(weekRotation(weekKeyTW(T0)));
    });

    it('SV-ROT-2/3/4 buying weekly items', async () => {
        const t = T0 + 1 * WEEK;
        const wk = weekKeyTW(t);
        expect((await adm('PUT', `/admin/rotation/${wk}`, { items: ['arcane_pack', 'class_book', 'relic_reroll'] })).status).toBe(200);
        const p = await player(2000);
        const r = await buy(p, 'arcane_pack', t);
        expect(r.status).toBe(200);
        expect(r.body.wallet.coins).toBe(2000 - 150);
        expect(r.body.wallet.arcane).toBe(5);
        expect(r.body.shop.week.find(i => i.id === 'arcane_pack').left).toBe(1);
        expect((await buy(p, 'arcane_pack', t)).status).toBe(200);
        const third = await buy(p, 'arcane_pack', t);
        expect(third.status).toBe(422);
        expect(third.body.error).toBe('limit');
        const other = await buy(p, 'proof_one', t);
        expect(other.status).toBe(409);
        expect(other.body.error).toBe('not_this_week');
        expect((await buy(p, 'moon_rock', t)).body.error).toBe('item_invalid');
    });

    it('SV-ROT-5 tickets wait to be claimed', async () => {
        const t = T0 + 2 * WEEK;
        await adm('PUT', `/admin/rotation/${weekKeyTW(t)}`, { items: ['class_book', 'relic_reroll', 'proof_one'] });
        const p = await player(2000);
        const r = await buy(p, 'class_book', t);
        expect(r.body.items.map(i => i.kind)).toEqual(['class_book']);
        const c = await call('POST', '/v1/items/claim', { auth: p, body: { reqId: rid(), ids: r.body.items.map(i => i.id) }, now: t });
        expect(c.body.claimed.map(i => i.kind)).toEqual(['class_book']);
        expect((await buy(p, 'proof_one', t)).body.wallet.proof).toBe(1);
    });

    it('SV-ROT-6 a new week brings new items and fresh limits', async () => {
        const t = T0 + 3 * WEEK;
        await adm('PUT', `/admin/rotation/${weekKeyTW(t)}`, { items: ['relic_reroll', 'proof_one', 'train_pack_big'] });
        await adm('PUT', `/admin/rotation/${weekKeyTW(t + WEEK)}`, { items: ['relic_reroll', 'arcane_pack', 'class_book'] });
        const p = await player(2000);
        expect((await buy(p, 'relic_reroll', t)).status).toBe(200);
        expect((await buy(p, 'relic_reroll', t)).status).toBe(422);
        const next = nextWeekStartTW(t);
        const v = (await me(p, next)).body;
        expect(v.shop.week.map(i => i.id)).toEqual(['relic_reroll', 'arcane_pack', 'class_book']);
        expect(v.shop.week[0].left).toBe(1);
        expect((await buy(p, 'relic_reroll', next)).status).toBe(200);
    });

    it('SV-ROT-7 the current week stays the same after a balance change', async () => {
        const t = T0 + 5 * WEEK;
        const p = await player();
        const before = (await me(p, t)).body.shop.week.map(i => i.id);
        const cur = (await adm('GET', '/admin/balance')).body;
        const overrides = {};
        before.forEach(id => { overrides[`rotation.pool.${id}.weight`] = 0; });
        expect((await adm('PUT', '/admin/balance', { base: cur.ver, overrides, note: 'rotation' })).status).toBe(200);
        expect((await me(p, t)).body.shop.week.map(i => i.id)).toEqual(before);
        const later = (await me(p, t + WEEK)).body.shop.week.map(i => i.id);
        before.forEach(id => expect(later).not.toContain(id));
    });

    it('SV-ROT-8/10 pin and unpin a week', async () => {
        const wk = weekKeyTW(T0 + 6 * WEEK);
        const pinned = await adm('PUT', `/admin/rotation/${wk}`, { items: ['proof_one', 'class_book', 'train_pack_big'] });
        expect(pinned.status).toBe(200);
        const list = (await adm('GET', '/admin/rotation', undefined, T0 + 5 * WEEK)).body;
        const row = list.weeks.find(w => w.week === wk);
        expect(row.source).toBe('admin');
        expect(row.items).toEqual(['proof_one', 'class_book', 'train_pack_big']);
        expect(list.weeks).toHaveLength(4);
        expect(list.weeks[0].current).toBe(true);
        const un = await adm('DELETE', `/admin/rotation/${wk}`, undefined, T0 + 5 * WEEK);
        expect(un.status).toBe(200);
        const again = un.body.weeks.find(w => w.week === wk);
        expect(again.source).toBe('random');
        expect(again.items).toEqual(weekRotation(wk));
    });

    it('SV-ROT-9 bad pins are refused', async () => {
        const wk = weekKeyTW(T0 + 7 * WEEK);
        const past = weekKeyTW(T0 - WEEK);
        expect((await adm('PUT', `/admin/rotation/${past}`, { items: ['proof_one', 'class_book', 'train_pack_big'] })).body.error).toBe('week_invalid');
        expect((await adm('PUT', `/admin/rotation/${wk}`, { items: ['proof_one', 'moon', 'train_pack_big'] })).body.error).toBe('items_invalid');
        expect((await adm('PUT', `/admin/rotation/${wk}`, { items: ['proof_one', 'proof_one', 'train_pack_big'] })).body.error).toBe('items_invalid');
        expect((await adm('PUT', `/admin/rotation/${wk}`, { items: ['proof_one', 'class_book'] })).body.error).toBe('items_invalid');
        expect((await adm('PUT', '/admin/rotation/nonsense', { items: ['proof_one', 'class_book', 'train_pack_big'] })).body.error).toBe('week_invalid');
    });

    it('SV-ROT-11 rotation admin needs the key', async () => {
        expect((await call('GET', '/admin/rotation')).status).toBe(401);
        expect((await call('PUT', `/admin/rotation/${weekKeyTW(T0)}`, { body: { items: [] } })).status).toBe(401);
    });

    it('SV-ROT-12 admins can grant tickets', async () => {
        const p = await player();
        const r = await adm('POST', `/admin/accounts/${p.id}/grant`, { items: ['class_book', 'relic_reroll'] });
        expect(r.status).toBe(200);
        expect(r.body.items.map(i => i.kind).sort()).toEqual(['class_book', 'relic_reroll']);
        expect((await adm('POST', `/admin/accounts/${p.id}/grant`, { items: ['arcane_pack'] })).body.error).toBe('item_invalid');
    });

    it('SV-MAT-1 fractional wallets from old easy runs are rounded once and logged', async () => {
        const p = await player();
        await runInDurableObject(stub(), (inst) => {
            inst.sql.exec('UPDATE wallets SET train = ?, coins = ? WHERE account_id = ?', 13.899999999999999, 10.2, p.id);
            inst.sql.exec("UPDATE settings SET value = '6' WHERE key = 'schema_version'");
            inst.migrateWholeMats();
            const w = inst.wallet(p.id);
            expect(w.train).toBe(14);
            expect(w.coins).toBe(10);
            const t = inst.sql.exec("SELECT coins, train FROM transactions WHERE account_id = ? AND reason = 'round'", p.id).toArray();
            expect(t.length).toBe(1);
            expect(t[0].train).toBeCloseTo(0.1, 9);
            expect(t[0].coins).toBeCloseTo(-0.2, 9);
            inst.migrateWholeMats();
            expect(inst.sql.exec("SELECT COUNT(*) AS n FROM transactions WHERE reason = 'round'").toArray()[0].n).toBe(1);
        });
    });

    it('SV-MAT-2 wallet moves never store fractions', async () => {
        const p = await player();
        await runInDurableObject(stub(), (inst) => {
            inst.move(p.id, { train: 0.3 * 3 }, 'run', null, T0);
            expect(inst.wallet(p.id).train).toBe(1);
        });
    });
});
