// Phase 3 room tests (phase 3 test plan section 2.2).
import { describe, it, expect } from 'vitest';
import { exports } from 'cloudflare:workers';
import { runInDurableObject, env } from 'cloudflare:test';
import { config } from '../../src/dungeon/config.js';
import { runRewards, statCaps, partyBonus } from '../../src/dungeon/core.js';

const T0 = Date.UTC(2026, 11, 14, 4, 0, 0);   // 2026-12-14 12:00 Taiwan (Monday)
const MIN = 60000;
// Every expedition is over by the run time limit (phase 4b).
const RUN = config.combat.runLimitMs + 1000;
let ipSeq = 1, reqSeq = 1;

async function call(method, path, { body, auth, now = T0, admin } = {}){
    const headers = { 'X-Test-Now': String(now), 'CF-Connecting-IP': '10.9.0.1' };
    if (body !== undefined){ headers['content-type'] = 'application/json'; }
    if (auth){ headers.Authorization = `Bearer ${auth.id}.${auth.secret}`; }
    if (admin){ headers['X-Admin-Key'] = admin; }
    const res = await exports.default.fetch(new Request('https://api.test' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
}

const rid = () => `room-${reqSeq++}-${Math.random().toString(36).slice(2)}`;

async function player(){
    const r = await call('POST', '/v1/accounts', { body: { reqId: rid() }, admin: 'test-admin' });
    expect(r.status).toBe(201);
    return r.body.account;
}

const hero = (cls = 'knight', power = 300) => ({ cls, stats: { str: power, con: power, int: power, agi: power / 2, def: power, eva: 10 }, skills: [], lv: 10 });

async function openRoom(host, diff = 'normal', now = T0){
    const r = await call('POST', '/v1/rooms', { auth: host, body: { reqId: rid(), diff, snapshot: hero() }, now });
    expect(r.status).toBe(201);
    return r.body.room;
}

const join = (p, code, now = T0, snapshot = hero('priest')) => call('POST', '/v1/rooms/join', { auth: p, body: { reqId: rid(), code, snapshot }, now });
const me = (p, now = T0) => call('GET', '/v1/me', { auth: p, now });
const stub = () => env.LEDGER.get(env.LEDGER.idFromName('ledger'));

describe('rooms', () => {
    it('SV-ROOM-1/2 open a room and join with the code', async () => {
        const [a, b, c] = [await player(), await player(), await player()];
        const room = await openRoom(a);
        expect(room.state).toBe('gathering');
        expect(room.code).toMatch(new RegExp(`^[${config.party.codeChars}]{6}$`));
        expect(room.musterEnd).toBe(T0 + config.party.musterMs);
        expect((await join(b, room.code)).status).toBe(200);
        const r = await join(c, ' ' + room.code.toLowerCase().slice(0, 3) + '-' + room.code.slice(3));
        expect(r.status).toBe(200);
        expect(r.body.room.members.map(m => m.slot)).toEqual([0, 1, 2]);
        expect(r.body.room.members.find(m => m.me).id).toBe(c.id);
    });

    it('SV-ROOM-3 a fifth member is refused', async () => {
        const ps = [];
        for (let i = 0; i < 5; i++){ ps.push(await player()); }
        const room = await openRoom(ps[0]);
        for (let i = 1; i < 4; i++){ expect((await join(ps[i], room.code)).status).toBe(200); }
        expect((await join(ps[4], room.code)).body.error).toBe('room_full');
    });

    it('SV-ROOM-4 one room or run at a time', async () => {
        const [a, b] = [await player(), await player()];
        const room = await openRoom(a);
        expect((await call('POST', '/v1/rooms', { auth: a, body: { reqId: rid(), diff: 'normal', snapshot: hero() } })).body.error).toBe('busy');
        await call('POST', '/v1/runs', { auth: b, body: { reqId: rid(), diff: 'normal', snapshot: hero() } });
        expect((await join(b, room.code)).body.error).toBe('busy');
    });

    it('SV-ROOM-5 wrong codes are rate limited', async () => {
        const a = await player();
        for (let i = 0; i < config.party.joinFailsPerMinute; i++){
            expect((await join(a, 'ZZZZZ' + i)).body.error).toBe('room_not_found');
        }
        expect((await join(a, 'ZZZZZZ')).body.error).toBe('rate_limited');
    });

    it('SV-ROOM-6/7 members leave; the host leaving disbands', async () => {
        const [a, b, c] = [await player(), await player(), await player()];
        const room = await openRoom(a);
        await join(b, room.code);
        await join(c, room.code);
        let r = await call('POST', '/v1/rooms/leave', { auth: b, body: {} });
        expect(r.body.room).toBeNull();
        expect((await me(a)).body.room.members).toHaveLength(2);
        r = await call('POST', '/v1/rooms/leave', { auth: a, body: {} });
        expect(r.body.room).toBeNull();
        expect((await me(c)).body.room).toBeNull();
        expect((await join(b, room.code)).body.error).toBe('room_not_found');
    });

    it('SV-ROOM-8/9 early start needs the host and two members', async () => {
        const [a, b] = [await player(), await player()];
        const room = await openRoom(a);
        expect((await call('POST', '/v1/rooms/start', { auth: a, body: {} })).body.error).toBe('too_few');
        await join(b, room.code);
        expect((await call('POST', '/v1/rooms/start', { auth: b, body: {} })).body.error).toBe('not_host');
        const r = await call('POST', '/v1/rooms/start', { auth: a, body: {} });
        expect(r.body.room.state).toBe('running');
        expect(r.body.room.code).toBeNull();
    });

    it('SV-ROOM-10/11 muster time starts the room, even alone; the code then stops working', async () => {
        const [a, b] = [await player(), await player()];
        const t = T0 + 3600000;
        const room = await openRoom(a, 'normal', t);
        const r = await me(a, t + config.party.musterMs + 1);
        expect(r.body.room.state).toBe('running');
        expect(r.body.room.members).toHaveLength(1);
        expect((await join(b, room.code, t + config.party.musterMs + 2)).body.error).toBe('room_not_found');
    });

    it('SV-ROOM-12 snapshots can change while gathering only', async () => {
        const [a, b] = [await player(), await player()];
        const room = await openRoom(a);
        await join(b, room.code);
        let r = await call('PUT', '/v1/rooms/snapshot', { auth: b, body: { snapshot: hero('mage') } });
        expect(r.body.room.members[1].cls).toBe('mage');
        await call('POST', '/v1/rooms/start', { auth: a, body: {} });
        r = await call('PUT', '/v1/rooms/snapshot', { auth: b, body: { snapshot: hero('ranger') } });
        expect(r.body.error).toBe('room_started');
    });

    it('SV-ROOM-13 a repeated reqId opens one room', async () => {
        const a = await player();
        const reqId = rid();
        const r1 = await call('POST', '/v1/rooms', { auth: a, body: { reqId, diff: 'normal', snapshot: hero() } });
        const r2 = await call('POST', '/v1/rooms', { auth: a, body: { reqId, diff: 'normal', snapshot: hero() } });
        expect(r2.body.room.id).toBe(r1.body.room.id);
    });

    it('SV-SNAP-1 stats over the cap are refused', async () => {
        const a = await player();
        const caps = statCaps();
        const bad = hero();
        bad.stats.str = caps.str + 1;
        expect((await call('POST', '/v1/rooms', { auth: a, body: { reqId: rid(), diff: 'normal', snapshot: bad } })).body.error).toBe('snapshot_invalid');
        expect((await call('POST', '/v1/runs', { auth: a, body: { reqId: rid(), diff: 'normal', snapshot: bad } })).body.error).toBe('snapshot_invalid');
        const ok = hero();
        ok.stats.str = caps.str;
        expect((await call('POST', '/v1/runs', { auth: a, body: { reqId: rid(), diff: 'normal', snapshot: ok } })).status).toBe(200);
    });
});

describe('settlement', () => {
    async function fullRoom(n, t){
        const ps = [];
        for (let i = 0; i < n; i++){ ps.push(await player()); }
        const room = await openRoom(ps[0], 'normal', t);
        for (let i = 1; i < n; i++){ await join(ps[i], room.code, t); }
        if (n > 1){ await call('POST', '/v1/rooms/start', { auth: ps[0], body: {}, now: t }); }
        return { ps, room };
    }

    it('SV-SET-1/3/5 the alarm alone pays every member once, with the party bonus', async () => {
        const t = T0 + 2 * 3600000;
        const { ps, room } = await fullRoom(3, t);
        const end = t + RUN;
        let result;
        await runInDurableObject(stub(), (inst) => {
            result = JSON.parse(inst.sql.exec('SELECT result FROM rooms WHERE id = ?', room.id).toArray()[0].result);
            inst.tick(end);
            inst.tick(end + 1000);
            const tx = inst.sql.exec("SELECT account_id, coins FROM transactions WHERE reason = 'run' AND ref = ?", room.id).toArray();
            expect(tx).toHaveLength(3);
        });
        for (const p of ps){
            const r = await me(p, end + 2000);
            const slot = r.body.results[0].slot;
            expect(r.body.wallet.coins).toBe(runRewards(result, slot, 'normal', { bonus: partyBonus(3) }).coins);
            expect(r.body.room).toBeNull();
            expect(r.body.results).toHaveLength(1);
            expect(r.body.results[0].members).toHaveLength(3);
        }
    });

    it('SV-SET-2 later requests do not pay twice', async () => {
        const t = T0 + 3 * 3600000;
        const { ps } = await fullRoom(2, t);
        const end = t + RUN;
        const c1 = (await me(ps[0], end)).body.wallet.coins;
        const c2 = (await me(ps[0], end + MIN)).body.wallet.coins;
        expect(c2).toBe(c1);
        expect(c1).toBeGreaterThan(0);
    });

    it('SV-SET-4 each member has their own daily cap', async () => {
        const t = T0 + 4 * 3600000;
        const rich = await player();
        // Fill most of the rich player's daily cap first.
        await runInDurableObject(stub(), (inst) => {
            inst.savePeriod(rich.id, { key: '2026-12-14', coins: config.rewards.dailyCap - 10, cleared: true, buys: {} });
        });
        const poor = await player();
        const room = await openRoom(rich, 'normal', t);
        await join(poor, room.code, t);
        await call('POST', '/v1/rooms/start', { auth: rich, body: {}, now: t });
        const end = t + RUN;
        const a = (await me(rich, end)).body.results[0].rewards.coins;
        const b = (await me(poor, end)).body.results[0].rewards.coins;
        expect(a).toBe(10);
        expect(b).toBeGreaterThan(10);
    });

    it('SV-SET-6 results can be marked seen', async () => {
        const t = T0 + 5 * 3600000;
        const { ps, room } = await fullRoom(1, t);
        await call('POST', '/v1/rooms/start', { auth: ps[0], body: {}, now: t });   // too_few, starts at muster end instead
        const end = t + config.party.musterMs + RUN;
        expect((await me(ps[0], end)).body.results).toHaveLength(1);
        let r = await call('POST', '/v1/results/seen', { auth: ps[0], body: { ids: [room.id] }, now: end });
        expect(r.body.results).toHaveLength(0);
        r = await call('POST', '/v1/results/seen', { auth: ps[0], body: { ids: [room.id] }, now: end });
        expect(r.status).toBe(200);
    });
});

describe('live', () => {
    async function connect(p, now = T0){
        const t = await call('POST', '/v1/live/ticket', { auth: p, body: {}, now });
        const res = await exports.default.fetch(new Request(`https://api.test/v1/live?ticket=${t.body.ticket}`, { headers: { Upgrade: 'websocket', 'X-Test-Now': String(now) } }));
        expect(res.status).toBe(101);
        const ws = res.webSocket;
        const msgs = [];
        ws.addEventListener('message', e => msgs.push(JSON.parse(e.data)));
        ws.accept();
        return { ws, msgs, ticket: t.body.ticket };
    }
    const settle = () => new Promise(r => setTimeout(r, 50));

    it('SV-LIVE-1 tickets work once', async () => {
        const a = await player();
        const { ws, ticket } = await connect(a);
        const again = await exports.default.fetch(new Request(`https://api.test/v1/live?ticket=${ticket}`, { headers: { Upgrade: 'websocket', 'X-Test-Now': String(T0) } }));
        expect(again.status).toBe(401);
        const t = await call('POST', '/v1/live/ticket', { auth: a, body: {} });
        const late = await exports.default.fetch(new Request(`https://api.test/v1/live?ticket=${t.body.ticket}`, { headers: { Upgrade: 'websocket', 'X-Test-Now': String(T0 + 2 * MIN) } }));
        expect(late.status).toBe(401);
        ws.close();
    });

    it('SV-LIVE-2/3 members get pushes, others do not', async () => {
        const t = T0 + 6 * 3600000;
        const [a, b, outsider] = [await player(), await player(), await player()];
        const room = await openRoom(a, 'normal', t);
        const la = await connect(a, t), lo = await connect(outsider, t);
        await settle();
        la.msgs.length = 0; lo.msgs.length = 0;
        await join(b, room.code, t);
        await settle();
        expect(la.msgs.some(m => m.type === 'me' && m.me.room && m.me.room.members.length === 2)).toBe(true);
        await call('POST', '/v1/rooms/start', { auth: a, body: {}, now: t });
        await settle();
        la.msgs.length = 0;
        const first = (await me(b, t)).body.room.nextAt;
        la.msgs.length = 0;
        await me(b, first + 10);   // any request runs the tick: floor 1 revealed
        await settle();
        expect(la.msgs.some(m => m.me.room && m.me.room.revealed === 1)).toBe(true);
        expect(lo.msgs).toHaveLength(0);
        la.ws.close(); lo.ws.close();
    });
});

describe('admin and upgrade', () => {
    it('SV-ADM-5 list rooms and disband a running one without paying', async () => {
        const t = T0 + 7 * 3600000;
        const [a, b] = [await player(), await player()];
        const room = await openRoom(a, 'normal', t);
        await join(b, room.code, t);
        await call('POST', '/v1/rooms/start', { auth: a, body: {}, now: t });
        const list = await call('GET', '/admin/rooms?state=running', { admin: 'test-admin', now: t });
        expect(list.body.some(r => r.id === room.id)).toBe(true);
        expect((await call('POST', `/admin/rooms/${room.id}/disband`, { admin: 'test-admin', body: {}, now: t })).status).toBe(200);
        const r = await me(a, t + 20 * MIN);
        expect(r.body.room).toBeNull();
        expect(r.body.results).toHaveLength(0);
        expect(r.body.wallet.coins).toBe(0);
    });

    it('SV-MIG-3 an unclaimed phase 2 run becomes a result once', async () => {
        const a = await player();
        const t = T0 + 8 * 3600000;
        await runInDurableObject(stub(), (inst) => {
            const snap = hero('warrior');
            inst.sql.exec('INSERT INTO runs (id, account_id, diff, start, seed, snapshot, result) VALUES (?, ?, ?, ?, ?, ?, ?)',
                'r_00000000000000aa', a.id, 'normal', t, 77, JSON.stringify(snap), JSON.stringify({ floors: [1, 2, 3, 4, 5].map(f => ({ floor: f })), cleared: true }));
            inst.sql.exec("UPDATE settings SET value = '2' WHERE key = 'schema_version'");
            inst.migrateRuns();
            inst.migrateRuns();
            expect(inst.sql.exec('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', 'r_00000000000000aa').toArray()[0].n).toBe(1);
        });
        const r = await me(a, t + RUN);
        expect(r.body.results).toHaveLength(1);
        expect(r.body.wallet.coins).toBeGreaterThan(0);
    });
});
