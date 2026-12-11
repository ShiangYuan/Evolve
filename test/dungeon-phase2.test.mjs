// Phase 2 front-end tests (phase 2 test plan section 2.1).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config } from '../src/dungeon/config.js';
import { dayKeyTW, weekKeyTW } from '../src/dungeon/core.js';
import * as st from '../src/dungeon/state.js';
import { api, session } from '../src/dungeon/net.js';

function fakeGlobal(){
    const g = { seed: 1, race: { species: 'human', universe: 'standard' }, stats: { reset: 1, achieve: {} }, settings: {},
        prestige: { Plasmid: { count: 40 }, AntiPlasmid: { count: 0 } } };
    st.ensureDungeon(g);
    g.dungeon.unlocked = true;
    return g;
}

test('UT-TW-1 day key flips at 00:00 Taiwan time', () => {
    assert.equal(dayKeyTW(Date.UTC(2026, 11, 11, 15, 59)), '2026-12-11');
    assert.equal(dayKeyTW(Date.UTC(2026, 11, 11, 16, 0)), '2026-12-12');
});

test('UT-TW-2 week key flips on Monday 00:00 Taiwan time', () => {
    assert.notEqual(weekKeyTW(Date.UTC(2026, 11, 13, 15, 59)), weekKeyTW(Date.UTC(2026, 11, 13, 16, 0)));
    assert.equal(weekKeyTW(Date.UTC(2026, 11, 13, 16, 0)), weekKeyTW(Date.UTC(2026, 11, 19, 15, 59)));
});

test('ST-NET-1 timeout marks offline and returns an error', async () => {
    const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const r = await api('GET', '/v1/me', { fetchImpl: hang, timeoutMs: 50 });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'offline');
    assert.equal(session.online, false);
});

test('ST-NET-2 server errors keep their code', async () => {
    const f = async () => ({ status: 422, text: async () => JSON.stringify({ error: 'insufficient' }) });
    const r = await api('POST', '/v1/shop/buy', { fetchImpl: f, body: {} });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'insufficient');
    assert.equal(session.online, true);
});

test('ST-NET-3 sends the account key from the save', async () => {
    let seen;
    const f = async (url, opts) => { seen = opts.headers.Authorization; return { status: 200, text: async () => '{}' }; };
    await api('GET', '/v1/me', { fetchImpl: f, account: { id: 'a_1', secret: 'ff' } });
    assert.equal(seen, 'Bearer a_1.ff');
});

test('ST-MIG-1 first account imports and clears the local wallet', () => {
    const g = fakeGlobal();
    g.dungeon.coins = 120;
    g.dungeon.mats.train = 5;
    assert.deepEqual(st.migratePayload(g), { coins: 120, train: 5, arcane: 0, proof: 0 });
    st.applyAccount(g, { id: 'a_1', secret: 'ff' });
    assert.equal(g.dungeon.coins, 0);
    assert.equal(g.dungeon.mats.train, 0);
    assert.equal(g.dungeon.migrated, 'a_1');
    assert.ok(st.hasAccount(g));
});

test('ST-MIG-2 an imported save does not import again', () => {
    const g = fakeGlobal();
    st.applyAccount(g, { id: 'a_1', secret: 'ff' });
    g.dungeon.coins = 999;
    assert.equal(st.migratePayload(g), undefined);
});

test('ST-MIG-3 a phase 1 local run is settled before import', () => {
    const g = fakeGlobal();
    g.dungeon.hero.classes.warrior.lv = 20;
    assert.ok(st.startRun(g, 'normal', 0));
    assert.ok(st.settleLocalRun(g, 1000));
    assert.equal(g.dungeon.run, null);
    assert.ok(g.dungeon.coins > 0);
});

test('ST-ITM-1/2 claimed items add cards once', () => {
    const g = fakeGlobal();
    const claimed = [{ id: 'i_1', kind: 'card_small' }, { id: 'i_2', kind: 'card_mid' }];
    assert.equal(st.applyClaimedItems(g, claimed), 2);
    assert.equal(st.applyClaimedItems(g, claimed), 0);
    assert.deepEqual(g.dungeon.cards, { small: 1, mid: 1, large: 0 });
});

test('ST-ITM-3 the applied list is capped', () => {
    const g = fakeGlobal();
    const many = Array.from({ length: config.server.claimedItemsKeep + 5 }, (_, i) => ({ id: 'i_' + i, kind: 'card_small' }));
    st.applyClaimedItems(g, many);
    assert.equal(g.dungeon.claimedItems.length, config.server.claimedItemsKeep);
});

test('ST-SPD-1/2 local class level changes only through apply helpers', () => {
    const g = fakeGlobal();
    const wallet = { coins: 0, train: 4, arcane: 0, proof: 0 };
    assert.equal(st.canLevelClassOnline(g, 'warrior', wallet), false);
    wallet.train = 5;
    assert.ok(st.canLevelClassOnline(g, 'warrior', wallet));
    assert.ok(st.applyLevelClass(g, 'warrior'));
    assert.equal(g.dungeon.hero.classes.warrior.lv, 2);
    assert.equal(g.dungeon.mats.train, 0);
});

test('ST-RUN-1 a server run locks the hero and is ignored by the local tick', () => {
    const g = fakeGlobal();
    st.markServerRun(g, { id: 'r_1', diff: 'normal', start: 0, cls: 'warrior' });
    assert.ok(st.runActive(g));
    assert.equal(st.switchClass(g, 'mage'), false);
    assert.deepEqual(st.tickRun(g, 1e9), []);
    st.markServerRun(g, null);
    assert.equal(st.runActive(g), false);
});

test('ST-CARD-1 small card shows minutes', () => {
    assert.deepEqual(st.cardDuration('small'), { n: 15, unit: 'min' });
    assert.deepEqual(st.cardDuration('mid'), { n: 1, unit: 'hour' });
    assert.deepEqual(st.cardDuration('large'), { n: 3, unit: 'hour' });
});
