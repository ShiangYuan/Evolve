// Smoke test after a deploy: creates one throwaway account, checks /v1/me and CORS, then disables it.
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

const created = await call('POST', '/v1/accounts', { body: { reqId: 'smoke-' + randomUUID() } });
assert.equal(created.status, 201, JSON.stringify(created.body));
assert.equal(created.cors, ORIGIN);
const auth = created.body.account;
console.log('ok   account created', auth.id);

const me = await call('GET', '/v1/me', { auth });
assert.equal(me.status, 200);
assert.equal(me.body.wallet.coins, 0);
assert.equal(me.body.shop.length, 4);
console.log('ok   /v1/me, shop has', me.body.shop.length, 'items');

assert.equal((await call('GET', '/v1/me', { auth: { id: auth.id, secret: '00'.repeat(32) } })).status, 401);
console.log('ok   wrong secret refused');

assert.equal((await call('GET', '/admin/accounts', { admin: 'wrong' })).status, 401);
console.log('ok   admin needs the key');

if (KEY){
    const r = await call('POST', `/admin/accounts/${auth.id}/disable`, { admin: KEY, body: {} });
    assert.equal(r.status, 200);
    console.log('ok   smoke account disabled');
}
console.log('smoke test passed');
