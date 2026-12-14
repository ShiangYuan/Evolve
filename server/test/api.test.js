// Server API tests (phase 2 test plan section 2.2). Run with `npm test` in server/ (Node 18+).
import { describe, it, expect } from 'vitest';
import { exports } from 'cloudflare:workers';
import { runInDurableObject, env } from 'cloudflare:test';
import { config } from '../../src/dungeon/config.js';
import { runRewards, classStats, trainCost } from '../../src/dungeon/core.js';
import { simulateExpedition } from '../../src/dungeon/combat.js';

const T0 = Date.UTC(2026, 11, 11, 4, 0, 0);   // 2026-12-11 12:00 Taiwan (Friday)
const MIN = 60000, DAY = 86400000;
let ipSeq = 1;
let reqSeq = 1;

async function call(method, path, { body, auth, now = T0, ip, admin, origin } = {}){
    const headers = { 'X-Test-Now': String(now), 'CF-Connecting-IP': ip || '10.0.0.1' };
    if (body !== undefined){ headers['content-type'] = 'application/json'; }
    if (auth){ headers.Authorization = `Bearer ${auth.id}.${auth.secret}`; }
    if (admin){ headers['X-Admin-Key'] = admin; }
    if (origin){ headers.Origin = origin; }
    const res = await exports.default.fetch(new Request('https://api.test' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

const rid = () => `req-${Date.now()}-${reqSeq++}`;

async function newAccount(opts = {}){
    const r = await call('POST', '/v1/accounts', { body: { reqId: rid(), migrate: opts.migrate }, ip: opts.ip || `10.1.${ipSeq++}.1`, now: opts.now });
    expect(r.status).toBe(201);
    return { auth: r.body.account, me: r.body.me };
}

async function grant(auth, extra){
    const r = await call('POST', `/admin/accounts/${auth.id}/grant`, { body: extra, admin: 'test-admin' });
    expect(r.status).toBe(200);
    return r.body;
}

const strong = { cls: 'warrior', stats: { str: 500, con: 500, int: 5, agi: 200, def: 200, eva: 50 }, skills: [] };

describe('accounts', () => {
    it('SV-ACC-1 creates an account with a default name', async () => {
        const { auth, me } = await newAccount();
        expect(auth.id).toMatch(/^a_/);
        expect(auth.secret).toHaveLength(64);
        expect(me.account.name).toMatch(/^冒險者 #\d{4}$/);
    });

    it('SV-ACC-2 limits signups per IP per Taiwan day', async () => {
        const ip = '10.2.0.1';
        for (let i = 0; i < 5; i++){ await newAccount({ ip }); }
        const r = await call('POST', '/v1/accounts', { body: { reqId: rid() }, ip });
        expect(r.status).toBe(429);
        expect(r.body.error).toBe('signup_limit');
        await newAccount({ ip, now: T0 + DAY });
    });

    it('SV-ACC-3 validates names', async () => {
        const { auth } = await newAccount();
        expect((await call('PATCH', '/v1/me', { auth, body: { name: 'a' } })).status).toBe(400);
        expect((await call('PATCH', '/v1/me', { auth, body: { name: 'x'.repeat(17) } })).status).toBe(400);
        const ok = await call('PATCH', '/v1/me', { auth, body: { name: 'Sychien' } });
        expect(ok.body.account.name).toBe('Sychien');
    });

    it('SV-ACC-4 rejects a wrong secret', async () => {
        const { auth } = await newAccount();
        const r = await call('GET', '/v1/me', { auth: { id: auth.id, secret: 'ab'.repeat(32) } });
        expect(r.status).toBe(401);
        expect(r.body.error).toBe('auth_invalid');
    });

    it('SV-ACC-5 disabled accounts are refused', async () => {
        const { auth } = await newAccount();
        await call('POST', `/admin/accounts/${auth.id}/disable`, { admin: 'test-admin', body: {} });
        const r = await call('GET', '/v1/me', { auth });
        expect(r.status).toBe(403);
    });

    it('SV-ACC-6 stores only hashes', async () => {
        const { auth } = await newAccount();
        const stub = env.LEDGER.get(env.LEDGER.idFromName('ledger'));
        await runInDurableObject(stub, (inst) => {
            const dump = JSON.stringify(inst.sql.exec('SELECT * FROM accounts').toArray());
            expect(dump).not.toContain(auth.secret);
        });
    });

    it('SV-ACC-7 total account cap, adjustable by admin', async () => {
        const list = await call('GET', '/admin/accounts', { admin: 'test-admin' });
        const n = list.body.length;
        await call('PUT', '/admin/settings', { admin: 'test-admin', body: { max_accounts: n } });
        const r = await call('POST', '/v1/accounts', { body: { reqId: rid() }, ip: '10.3.0.1' });
        expect(r.status).toBe(429);
        await call('PUT', '/admin/settings', { admin: 'test-admin', body: { max_accounts: 1000 } });
        await newAccount();
    });

    it('SV-ACC-7b per-IP signup limit is adjustable by admin', async () => {
        const set = await call('PUT', '/admin/settings', { admin: 'test-admin', body: { signups_per_ip_day: 1 } });
        expect(set.body.signups_per_ip_day).toBe(1);
        expect((await call('POST', '/v1/accounts', { body: { reqId: rid() }, ip: '10.7.0.1' })).status).toBe(201);
        expect((await call('POST', '/v1/accounts', { body: { reqId: rid() }, ip: '10.7.0.1' })).status).toBe(429);
        expect((await call('PUT', '/admin/settings', { admin: 'test-admin', body: { signups_per_ip_day: -1 } })).status).toBe(400);
        await call('PUT', '/admin/settings', { admin: 'test-admin', body: { signups_per_ip_day: 5 } });
    });

    it('SV-ACC-8 the same reqId creates one account', async () => {
        const reqId = rid();
        const a = await call('POST', '/v1/accounts', { body: { reqId }, ip: '10.4.0.1' });
        const b = await call('POST', '/v1/accounts', { body: { reqId }, ip: '10.4.0.1' });
        expect(a.body.account.id).toBe(b.body.account.id);
    });
});

describe('wallet and migration', () => {
    it('SV-MIG-1 imports local coins and materials once', async () => {
        const { auth, me } = await newAccount({ migrate: { coins: 120, train: 5 } });
        expect(me.wallet).toEqual({ coins: 120, train: 5, arcane: 0, proof: 0 });
        const tx = await call('GET', `/admin/accounts/${auth.id}/transactions`, { admin: 'test-admin' });
        expect(tx.body.map(t => t.reason)).toEqual(['migrate']);
    });

    it('SV-MIG-2 caps imported values', async () => {
        const { me } = await newAccount({ migrate: { coins: 999999, train: -5 } });
        expect(me.wallet.coins).toBe(config.server.migrateCap.coins);
        expect(me.wallet.train).toBe(0);
    });

    it('SV-WAL-1 transactions add up to the wallet', async () => {
        const { auth } = await newAccount({ migrate: { coins: 500 } });
        await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'train_pack' } });
        await call('POST', '/v1/spend', { auth, body: { reqId: rid(), kind: 'train', cls: 'warrior', lv: 1 } });
        const tx = (await call('GET', `/admin/accounts/${auth.id}/transactions`, { admin: 'test-admin' })).body;
        const me = (await call('GET', '/v1/me', { auth })).body;
        ['coins', 'train', 'arcane', 'proof'].forEach(k => {
            expect(tx.reduce((s, t) => s + t[k], 0)).toBe(me.wallet[k]);
        });
    });

    it('SV-WAL-2 a repeated reqId only charges once', async () => {
        const { auth } = await newAccount({ migrate: { coins: 500 } });
        const reqId = rid();
        const a = await call('POST', '/v1/shop/buy', { auth, body: { reqId, item: 'card_small' } });
        const b = await call('POST', '/v1/shop/buy', { auth, body: { reqId, item: 'card_small' } });
        expect(a.body).toEqual(b.body);
        expect(b.body.wallet.coins).toBe(440);
    });
});

describe('runs', () => {
    it('SV-RUN-1..6 run lifecycle', async () => {
        const { auth } = await newAccount();
        let r = await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'normal', snapshot: strong } });
        expect(r.status).toBe(200);
        expect(r.body.run.revealed).toBe(0);
        expect(r.body.run.floors).toEqual([]);
        const dup = await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'normal', snapshot: strong } });
        expect(dup.body.error).toBe('run_active');
        const first = r.body.run.nextAt;
        expect(first).toBeGreaterThan(T0);
        expect(r.body.run.endAt).toBeGreaterThan(first);
        r = await call('GET', '/v1/me', { auth, now: first });
        expect(r.body.run.revealed).toBe(1);
        expect(r.body.run.floors).toHaveLength(1);
        expect(r.body.run.floors[0].endMs).toBe(first - T0);
        expect((await call('POST', '/v1/runs/claim', { auth, body: { reqId: rid() }, now: first + 1 })).body.error).toBe('run_not_done');
        // Phase 3: the run pays out by itself when the last floor is revealed; "claim" only marks it seen.
        r = await call('GET', '/v1/me', { auth, now: T0 + 31 * MIN });
        expect(r.body.run).toBeNull();
        expect(r.body.results).toHaveLength(1);
        const res = r.body.results[0];
        const paid = runRewards(res, res.slot, 'normal', {}).coins;
        expect(paid).toBeGreaterThanOrEqual(5 * 10 + 50 + 100);
        expect(r.body.wallet.coins).toBe(paid);
        expect(res.rewards.doubled).toBe(res.floors.filter(f => f.heroes[res.slot].lucky).length);
        r = await call('POST', '/v1/runs/claim', { auth, body: { reqId: rid() }, now: T0 + 31 * MIN });
        expect(r.status).toBe(200);
        expect(r.body.wallet.coins).toBe(paid);
        expect(r.body.claimed.cleared).toBe(true);
        expect(r.body.results).toHaveLength(0);
        expect((await call('POST', '/v1/runs/claim', { auth, body: { reqId: rid() }, now: T0 + 32 * MIN })).status).toBe(409);
    });

    it('SV-RUN-7 server result equals the client simulation', async () => {
        const { auth } = await newAccount();
        const snap = { cls: 'ranger', stats: classStats('ranger', 8), skills: ['combo'] };
        await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'hard', snapshot: snap } });
        const stub = env.LEDGER.get(env.LEDGER.idFromName('ledger'));
        await runInDurableObject(stub, (inst) => {
            const row = inst.sql.exec('SELECT r.seed, r.result FROM rooms r JOIN members m ON m.room_id = r.id WHERE m.account_id = ?', auth.id).toArray()[0];
            expect(JSON.parse(row.result)).toEqual(simulateExpedition([snap], 'hard', row.seed));
        });
    });

    it('SV-RUN-8 rejects bad snapshots', async () => {
        const { auth } = await newAccount();
        const bad1 = { ...strong, stats: { ...strong.stats, str: 20000 } };
        const bad2 = { ...strong, cls: 'wizard' };
        const bad3 = { ...strong, skills: ['fireball'] };
        for (const s of [bad1, bad2, bad3]){
            const r = await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'normal', snapshot: s } });
            expect(r.body.error).toBe('snapshot_invalid');
        }
    });

    it('SV-DAY-1 daily coin cap', async () => {
        const { auth } = await newAccount();
        // Seven hell clears in one Taiwan day: 5*40 + 200 + 100 first clear = 500 on the first one, then capped.
        const hero = { cls: 'warrior', stats: { str: 800, con: 800, int: 5, agi: 800, def: 800, eva: 100 }, skills: [] };
        let t = T0;
        let total = 0;
        for (let i = 0; i < 3; i++){
            await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'hell', snapshot: hero }, now: t });
            const r = await call('POST', '/v1/runs/claim', { auth, body: { reqId: rid() }, now: t + 11 * MIN });
            total = r.body.wallet.coins;
            t += 12 * MIN;
        }
        expect(total).toBe(config.rewards.dailyCap);
    });

    it('SV-DAY-2 first clear bonus resets at 00:00 Taiwan time', async () => {
        const { auth } = await newAccount();
        const before = Date.UTC(2026, 11, 11, 15, 40);   // 23:40 Taiwan
        await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'normal', snapshot: strong }, now: before });
        let r = await call('POST', '/v1/runs/claim', { auth, body: { reqId: rid() }, now: before + 18 * MIN });   // 23:58
        expect(r.body.claimed.rewards.firstClear).toBe(true);
        const day1 = r.body.wallet.coins;
        expect(day1).toBe(r.body.claimed.rewards.coins);
        const after = Date.UTC(2026, 11, 11, 16, 1);     // 00:01 Taiwan next day
        await call('POST', '/v1/runs', { auth, body: { reqId: rid(), diff: 'normal', snapshot: strong }, now: after });
        r = await call('POST', '/v1/runs/claim', { auth, body: { reqId: rid() }, now: after + 18 * MIN });
        expect(r.body.claimed.rewards.firstClear).toBe(true);
        expect(r.body.wallet.coins).toBe(day1 + r.body.claimed.rewards.coins);
    });
});

describe('shop and items', () => {
    it('SV-SHP-1 not enough coins', async () => {
        const { auth } = await newAccount();
        const r = await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_small' } });
        expect(r.status).toBe(422);
        expect(r.body.error).toBe('insufficient');
    });

    it('SV-SHP-2 daily limit resets at 00:00 Taiwan', async () => {
        const { auth } = await newAccount({ migrate: { coins: 2000 } });
        for (let i = 0; i < 3; i++){ expect((await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_mid' } })).status).toBe(200); }
        expect((await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_mid' } })).body.error).toBe('limit');
        const midnight = Date.UTC(2026, 11, 11, 16, 0);
        expect((await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_mid' }, now: midnight })).status).toBe(200);
    });

    it('SV-SHP-3 weekly limit resets on Monday', async () => {
        const { auth } = await newAccount({ migrate: { coins: 5000 } });
        await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_large' } });
        await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_large' } });
        expect((await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_large' } })).body.error).toBe('limit');
        const sunday = Date.UTC(2026, 11, 13, 15, 59);   // Sunday 23:59 Taiwan
        expect((await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_large' }, now: sunday })).body.error).toBe('limit');
        const monday = Date.UTC(2026, 11, 13, 16, 0);
        expect((await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_large' }, now: monday })).status).toBe(200);
    });

    it('SV-SHP-4/5 cards become items, packs go to the wallet', async () => {
        const { auth } = await newAccount({ migrate: { coins: 500 } });
        let r = await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'card_small' } });
        expect(r.body.items).toHaveLength(1);
        expect(r.body.items[0].kind).toBe('card_small');
        r = await call('POST', '/v1/shop/buy', { auth, body: { reqId: rid(), item: 'train_pack' } });
        expect(r.body.items).toHaveLength(1);
        expect(r.body.wallet.train).toBe(10);
        expect(r.body.wallet.coins).toBe(500 - 60 - 120);
    });

    it('SV-ITM-1/2 items can be claimed once, only by the owner', async () => {
        const a = await newAccount({ migrate: { coins: 500 } });
        const b = await newAccount();
        const bought = await call('POST', '/v1/shop/buy', { auth: a.auth, body: { reqId: rid(), item: 'card_small' } });
        const itemId = bought.body.items[0].id;
        const stolen = await call('POST', '/v1/items/claim', { auth: b.auth, body: { reqId: rid(), ids: [itemId] } });
        expect(stolen.body.claimed).toEqual([]);
        const first = await call('POST', '/v1/items/claim', { auth: a.auth, body: { reqId: rid(), ids: [itemId] } });
        expect(first.body.claimed).toEqual([{ id: itemId, kind: 'card_small' }]);
        expect(first.body.me.items).toEqual([]);
        const again = await call('POST', '/v1/items/claim', { auth: a.auth, body: { reqId: rid(), ids: [itemId] } });
        expect(again.body.claimed).toEqual([]);
    });
});

describe('spending', () => {
    it('SV-SPD-1/2 training costs manuals, refused when short', async () => {
        const { auth } = await newAccount({ migrate: { train: 5 } });
        let r = await call('POST', '/v1/spend', { auth, body: { reqId: rid(), kind: 'train', cls: 'warrior', lv: 1 } });
        expect(r.body.wallet.train).toBe(5 - trainCost(1));
        r = await call('POST', '/v1/spend', { auth, body: { reqId: rid(), kind: 'train', cls: 'warrior', lv: 2 } });
        expect(r.status).toBe(422);
    });

    it('skills and promotion cost dust and proof', async () => {
        const { auth } = await newAccount({ migrate: { arcane: 5, proof: 1 } });
        expect((await call('POST', '/v1/spend', { auth, body: { reqId: rid(), kind: 'skill', cls: 'warrior', lv: 4, idx: 0 } })).body.error).toBe('skill_invalid');
        let r = await call('POST', '/v1/spend', { auth, body: { reqId: rid(), kind: 'skill', cls: 'warrior', lv: 5, idx: 0 } });
        expect(r.body.wallet.arcane).toBe(4);
        r = await call('POST', '/v1/spend', { auth, body: { reqId: rid(), kind: 'promote', cls: 'berserker', lv: 1 } });
        expect(r.body.wallet.proof).toBe(0);
    });
});

describe('admin and security', () => {
    it('SV-ADM-1 needs the admin key', async () => {
        expect((await call('GET', '/admin/accounts')).status).toBe(401);
        expect((await call('GET', '/admin/accounts', { admin: 'wrong' })).status).toBe(401);
    });

    it('SV-ADM-3 grants coins and items', async () => {
        const { auth } = await newAccount();
        const me = await grant(auth, { coins: 500, items: ['card_large'], note: 'test data' });
        expect(me.wallet.coins).toBe(500);
        expect(me.items.map(i => i.kind)).toEqual(['card_large']);
    });

    it('SV-ADM-4 transfers a wallet', async () => {
        const a = await newAccount({ migrate: { coins: 300, train: 4 } });
        const b = await newAccount();
        await grant(a.auth, { items: ['card_small'] });
        const r = await call('POST', `/admin/accounts/${a.auth.id}/transfer`, { admin: 'test-admin', body: { to: b.auth.id } });
        expect(r.body.wallet.coins).toBe(300);
        expect(r.body.items).toHaveLength(1);
        expect((await call('GET', '/v1/me', { auth: a.auth })).status).toBe(403);
    });

    it('SV-SEC-1 CORS only for allowed origins', async () => {
        const ok = await call('OPTIONS', '/v1/me', { origin: 'https://shiangyuan.github.io' });
        expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://shiangyuan.github.io');
        const bad = await call('OPTIONS', '/v1/me', { origin: 'https://evil.example' });
        expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });

    it('SV-SEC-2 rate limit per account', async () => {
        const { auth } = await newAccount();
        let last;
        for (let i = 0; i < 61; i++){ last = await call('GET', '/v1/me', { auth, now: T0 + 1000 }); }
        expect(last.status).toBe(429);
    });
});

describe('admin purge', () => {
    it('SV-ADM-PURGE deletes accounts created before a cutoff with their data', async () => {
        const T = T0 + 30 * DAY;
        const old1 = await newAccount({ now: T });
        const old2 = await newAccount({ now: T });
        await grant(old1.auth, { coins: 500 });
        const fresh = await newAccount({ now: T + 10 * MIN });
        const before = T + 5 * MIN;
        const dry = await call('POST', '/admin/purge-accounts', { body: { before, dry_run: true }, admin: 'test-admin', now: T + 20 * MIN });
        expect(dry.status).toBe(200);
        expect(dry.body.backup.accounts.map(a => a.id)).toEqual(expect.arrayContaining([old1.auth.id, old2.auth.id]));
        expect(dry.body.backup.accounts.map(a => a.id)).not.toContain(fresh.auth.id);
        expect((await call('GET', '/v1/me', { auth: old1.auth, now: T + 20 * MIN })).status).toBe(200);
        const r = await call('POST', '/admin/purge-accounts', { body: { before }, admin: 'test-admin', now: T + 20 * MIN });
        expect(r.status).toBe(200);
        expect(r.body.counts.accounts).toBe(dry.body.counts.accounts);
        expect(r.body.backup.wallets.some(w => w.account_id === old1.auth.id && w.coins >= 500)).toBe(true);
        expect((await call('GET', '/v1/me', { auth: old1.auth, now: T + 20 * MIN })).status).toBe(401);
        expect((await call('GET', '/v1/me', { auth: fresh.auth, now: T + 20 * MIN })).status).toBe(200);
        const list = await call('GET', '/admin/accounts', { admin: 'test-admin' });
        expect(list.body.map(a => a.id)).not.toContain(old2.auth.id);
        expect((await call('POST', '/admin/purge-accounts', { body: {}, admin: 'test-admin' })).status).toBe(400);
    });
});
