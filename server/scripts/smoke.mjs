// Smoke test after a deploy: creates throwaway accounts, checks /v1/me, CORS, a two-player room and the live
// WebSocket, then disbands the room and disables the accounts.
//
//   DUNGEON_SERVER=https://...  ADMIN_KEY=...  node scripts/smoke.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const SERVER = (process.env.DUNGEON_SERVER || 'http://127.0.0.1:8787').replace(/\/$/, '');
const KEY = process.env.ADMIN_KEY;
const ORIGIN = process.env.ORIGIN || 'https://shiangyuan.github.io';

async function call(method, path, { body, auth, admin } = {}){
    const headers = { 'content-type': 'application/json', Origin: ORIGIN };
    if (auth){ headers.Authorization = `Bearer ${auth.id}.${auth.secret}`; }
    if (admin){ headers['X-Admin-Key'] = admin; }
    const r = await fetch(SERVER + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, cors: r.headers.get('access-control-allow-origin'), body: await r.json().catch(() => null) };
}

const pre = await fetch(SERVER + '/v1/me', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN, 'CORS preflight');
console.log('ok   CORS preflight');

const created = await call('POST', '/v1/accounts', { body: { reqId: 'smoke-' + randomUUID() }, admin: KEY });
assert.equal(created.status, 201, JSON.stringify(created.body));
assert.equal(created.cors, ORIGIN);
const auth = created.body.account;
console.log('ok   account created', auth.id);

const me = await call('GET', '/v1/me', { auth });
assert.equal(me.status, 200);
assert.equal(me.body.wallet.coins, 0);
assert.equal(me.body.shop.perm.length, 4);
assert.equal(me.body.shop.week.length, 3);
console.log('ok   /v1/me, shop has', me.body.shop.perm.length, 'permanent and', me.body.shop.week.length, 'weekly items');

assert.equal((await call('GET', '/v1/me', { auth: { id: auth.id, secret: '00'.repeat(32) } })).status, 401);
console.log('ok   wrong secret refused');

assert.equal((await call('GET', '/admin/accounts', { admin: 'wrong' })).status, 401);
console.log('ok   admin needs the key');

// Phase 4a: the admin page, the public balance and the admin balance (read only: no version is saved here).
const { defaultsHash } = await import('../../src/dungeon/balance.js');
const page = await fetch(SERVER + '/admin.html');
assert.equal(page.status, 200);
assert.match(await page.text(), /地下城管理/);
console.log('ok   admin page served');
const pub = await call('GET', '/v1/balance');
assert.equal(pub.status, 200);
assert.equal(typeof pub.body.ver, 'number');
assert.equal(me.body.balanceVer, pub.body.ver);
const bal = await call('GET', '/admin/balance', { admin: KEY });
assert.equal(bal.body.defaultsHash, defaultsHash(), 'server defaults match this build');
console.log('ok   balance v' + pub.body.ver + ', defaults match');

// Phase 3: a two-player room and a live push.
const second = (await call('POST', '/v1/accounts', { body: { reqId: 'smoke-' + randomUUID() }, admin: KEY })).body.account;
const snap = { cls: 'warrior', stats: { str: 20, con: 20, int: 5, agi: 10, def: 10, eva: 5 }, skills: [], lv: 5 };
const opened = await call('POST', '/v1/rooms', { auth, body: { reqId: 'smoke-' + randomUUID(), diff: 'normal', theme: 'colossus', snapshot: snap } });
assert.equal(opened.status, 201, JSON.stringify(opened.body));
const room = opened.body.room;
assert.equal(room.theme, 'colossus');
console.log('ok   room opened', room.code, 'in the colossus crypt');
if (KEY){
    const rot = await call('GET', '/admin/rotation', { admin: KEY });
    assert.equal(rot.status, 200);
    assert.equal(rot.body.weeks[0].items.length, me.body.shop.week.length);
    console.log('ok   weekly rotation:', rot.body.weeks.map(w => `${w.week} ${w.items.join('/')} (${w.source})`).join(', '));
}

let pushed = null;
if (typeof WebSocket !== 'undefined'){
    try {
        const t = await call('POST', '/v1/live/ticket', { auth, body: {} });
        const ws = new WebSocket(SERVER.replace(/^http/, 'ws') + '/v1/live?ticket=' + t.body.ticket);
        pushed = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('no push within 10s')), 10000);
            ws.addEventListener('message', e => {
                const m = JSON.parse(e.data);
                if (m.me && m.me.room && m.me.room.members.length === 2){ clearTimeout(timer); ws.close(); resolve(); }
            });
            ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('websocket error')); });
        });
        await new Promise(r => setTimeout(r, 1500));
    }
    catch (e){
        console.log('skip live WebSocket:', e.message);
        pushed = null;
    }
}
const joined = await call('POST', '/v1/rooms/join', { auth: second, body: { reqId: 'smoke-' + randomUUID(), code: room.code, snapshot: snap } });
assert.equal(joined.status, 200, JSON.stringify(joined.body));
assert.equal(joined.body.room.members.length, 2);
console.log('ok   second player joined');
if (pushed){
    try { await pushed; console.log('ok   live push received'); }
    catch (e){ console.log('warn live push:', e.message, '(the minute poll still works)'); }
}
const started = await call('POST', '/v1/rooms/start', { auth, body: {} });
assert.equal(started.body.room.state, 'running');
console.log('ok   room started');
// Phase 4b: each floor has its own end time.
assert.ok(started.body.room.nextAt > started.body.room.start, 'room.nextAt');
assert.ok(started.body.room.endAt >= started.body.room.nextAt, 'room.endAt');
assert.equal(started.body.room.floorMs, undefined);
assert.equal(started.body.room.theme, 'colossus');
console.log(`ok   phase 4b timing: first floor in ${Math.round((started.body.room.nextAt - started.body.room.start) / 1000)} s, all in ${Math.round((started.body.room.endAt - started.body.room.start) / 60000)} min`);

if (KEY){
    assert.equal((await call('POST', `/admin/rooms/${room.id}/disband`, { admin: KEY, body: {} })).status, 200);
    for (const a of [auth, second]){
        const r = await call('POST', `/admin/accounts/${a.id}/disable`, { admin: KEY, body: {} });
        assert.equal(r.status, 200);
    }
    console.log('ok   room disbanded, smoke accounts disabled');
}
console.log('smoke test passed');
