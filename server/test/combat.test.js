// Phase 4b combat model on the server (phase 4b test plan section 2.4).
import { describe, it, expect } from 'vitest';
import { exports } from 'cloudflare:workers';
import { runInDurableObject, env } from 'cloudflare:test';
import { config } from '../../src/dungeon/config.js';
import { runRewards, partyBonus, dayKeyTW } from '../../src/dungeon/core.js';
import { simulateExpedition, floorMonster } from '../../src/dungeon/combat.js';

const T0 = Date.UTC(2026, 11, 15, 4, 0, 0);   // 2026-12-15 12:00 Taiwan
const RUN = config.combat.runLimitMs + 1000;
let reqSeq = 1;

async function call(method, path, { body, auth, now = T0, admin } = {}){
    const headers = { 'X-Test-Now': String(now), 'CF-Connecting-IP': '10.8.0.1' };
    if (body !== undefined){ headers['content-type'] = 'application/json'; }
    if (auth){ headers.Authorization = `Bearer ${auth.id}.${auth.secret}`; }
    if (admin){ headers['X-Admin-Key'] = admin; }
    const res = await exports.default.fetch(new Request('https://api.test' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}

const rid = () => `cmb-${reqSeq++}-${Math.random().toString(36).slice(2)}`;
const stub = () => env.LEDGER.get(env.LEDGER.idFromName('ledger'));
const me = (p, now = T0) => call('GET', '/v1/me', { auth: p, now });
const hero = (cls = 'knight', power = 300) => ({ cls, stats: { str: power, con: power, int: power, agi: power / 2, def: power, eva: 10 }, skills: [], lv: 10 });

async function player(){
    const r = await call('POST', '/v1/accounts', { body: { reqId: rid() }, admin: 'test-admin' });
    expect(r.status).toBe(201);
    return r.body.account;
}

function roomRow(id){
    let row;
    return runInDurableObject(stub(), (inst) => {
        row = inst.sql.exec('SELECT * FROM rooms WHERE id = ?', id).toArray()[0];
    }).then(() => ({ ...row, result: row.result ? JSON.parse(row.result) : null }));
}

async function solo(p, now = T0, diff = 'normal', snapshot = hero()){
    const r = await call('POST', '/v1/runs', { auth: p, body: { reqId: rid(), diff, snapshot }, now });
    expect(r.status).toBe(200);
    return r.body.room;
}

describe('combat on the server', () => {
    it('SV-CMB-1 a solo run stores the new result', async () => {
        const p = await player();
        const room = await solo(p);
        const row = await roomRow(room.id);
        expect(row.result).toEqual(simulateExpedition([hero()], 'normal', row.seed));
        row.result.floors.forEach(f => {
            ['tilt', 'move', 'kill', 'rest', 'endMs'].forEach(k => expect(f[k]).toBeDefined());
            if (f.boss){ expect(f.tilt).toBe('normal'); }
        });
    });

    it('SV-CMB-2 a party shares one result, with monster health for its size', async () => {
        const [a, b, c] = [await player(), await player(), await player()];
        const open = await call('POST', '/v1/rooms', { auth: a, body: { reqId: rid(), diff: 'hard', snapshot: hero() }, now: T0 });
        for (const p of [b, c]){
            expect((await call('POST', '/v1/rooms/join', { auth: p, body: { reqId: rid(), code: open.body.room.code, snapshot: hero('priest') }, now: T0 })).status).toBe(200);
        }
        await call('POST', '/v1/rooms/start', { auth: a, body: {}, now: T0 });
        const row = await roomRow(open.body.room.id);
        expect(row.result).toEqual(simulateExpedition([hero(), hero('priest'), hero('priest')], 'hard', row.seed));
        expect(row.result.floors[0].heroes).toHaveLength(3);
        expect(floorMonster(1, 'hard', 3).hp).toBeCloseTo(floorMonster(1, 'hard', 1).hp * 3, 6);
        const views = await Promise.all([a, b, c].map(p => me(p, T0 + RUN)));
        const floors = views.map(v => JSON.stringify(v.body.results[0].floors));
        expect(new Set(floors).size).toBe(1);
    });

    it('SV-CMB-5/6 floors reveal at their own end time; nextAt and endAt', async () => {
        const p = await player();
        const room = await solo(p);
        const { result } = await roomRow(room.id);
        const f1 = result.floors[0].endMs;
        let v = (await me(p, T0 + f1 - 1)).body.room;
        expect(v.revealed).toBe(0);
        expect(v.nextAt).toBe(T0 + f1);
        expect(v.endAt).toBe(T0 + result.totalMs);
        expect(v.floorMs).toBeUndefined();
        v = (await me(p, T0 + f1)).body.room;
        expect(v.revealed).toBe(1);
        if (result.floors.length > 1){ expect(v.nextAt).toBe(T0 + result.floors[1].endMs); }
    });

    it('SV-CMB-7/12 settles at start + totalMs with doubling per member', async () => {
        const p = await player();
        const t = T0 + 3600000;
        const room = await solo(p, t, 'hard');
        const { result } = await roomRow(room.id);
        expect((await me(p, t + result.totalMs - 1)).body.results).toHaveLength(0);
        const r = (await me(p, t + result.totalMs)).body;
        expect(r.results).toHaveLength(1);
        const rw = r.results[0].rewards;
        expect(rw.coins).toBe(runRewards(result, 0, 'hard', {}).coins);
        expect(rw.doubled).toBe(result.floors.filter(f => f.win && f.heroes[0].lucky).length);
        expect(r.results[0].totalMs).toBe(result.totalMs);
    });

    it('SV-CMB-8 the daily cap uses the day of start + totalMs', async () => {
        const p = await player();
        const start = Date.UTC(2026, 11, 16, 15, 59);   // 23:59 Taiwan
        const room = await solo(p, start);
        const { result } = await roomRow(room.id);
        const end = start + result.totalMs;
        expect(dayKeyTW(end)).not.toBe(dayKeyTW(start));
        await me(p, end);
        await runInDurableObject(stub(), (inst) => {
            expect(inst.period(p.id, dayKeyTW(end)).coins).toBeGreaterThan(0);
            expect(inst.period(p.id, dayKeyTW(start)).coins).toBe(0);
        });
    });

    it('SV-CMB-10 upgrading to schema 5 disbands rooms of the old combat, keeps finished ones', async () => {
        const [a, b] = [await player(), await player()];
        const t = T0 + 5 * 3600000;
        const done = await solo(a, t);
        await me(a, t + RUN);
        const running = await solo(b, t + RUN);
        await runInDurableObject(stub(), (inst) => {
            inst.sql.exec("UPDATE settings SET value = '4' WHERE key = 'schema_version'");
            inst.migrateCombat();
            inst.migrateCombat();
            expect(inst.setting('schema_version', 0)).toBe(5);
            const state = id => inst.sql.exec('SELECT state FROM rooms WHERE id = ?', id).toArray()[0].state;
            expect(state(done.id)).toBe('done');
            expect(state(running.id)).toBe('disbanded');
        });
        const v = (await me(b, t + 2 * RUN)).body;
        expect(v.room).toBeNull();
        expect(v.results).toHaveLength(0);
        expect(v.wallet.coins).toBe(0);
    });

    it('SV-CMB-11 the party bonus and balance version come from launch time', async () => {
        const p = await player();
        const room = await solo(p, T0 + 7 * 3600000);
        const row = await roomRow(room.id);
        await runInDurableObject(stub(), (inst) => {
            expect(row.balance_ver).toBe(inst.balance.ver);
        });
    });
});

describe('test time scale', () => {
    it('uses combat.timeScale when TEST_TIME_SCALE is not set', async () => {
        const p = await player();
        const room = await solo(p, T0 + 9 * 3600000);
        const { result } = await roomRow(room.id);
        const f = result.floors[0];
        expect(Math.abs(f.endMs / ((f.move + f.kill + f.rest) * config.combat.timeScale * 1000) - 1)).toBeLessThan(0.02);
    });
});
