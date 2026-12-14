// Phase 3 party combat and rule tests (phase 3 test plan section 2.1).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config, STATS } from '../src/dungeon/config.js';
import { runRewards, statCaps, classStats, partyBonus } from '../src/dungeon/core.js';
import { simulateExpedition } from '../src/dungeon/combat.js';

const CLASSES = Object.keys(config.classes);

function snap(cls, lv = 10, skills){
    return { cls, stats: classStats(cls, lv), skills: skills || config.classes[cls].skills.slice() };
}

test('UT-PTY-2 same snapshots and seed give the same result', () => {
    const team = [snap('knight'), snap('priest'), snap('assassin')];
    assert.deepEqual(simulateExpedition(team, 'hard', 7), simulateExpedition(team, 'hard', 7));
});

test('UT-RWD-1 party bonus 1.0 / 1.1 / 1.2 / 1.3', () => {
    const result = { cleared: false, floors: [{ win: true }, { win: true }, { win: false }] };
    const base = runRewards(result, 0, 'hard', {});
    [1, 2, 3, 4].forEach(n => {
        const r = runRewards(result, 0, 'hard', { bonus: partyBonus(n) });
        assert.equal(r.coins, Math.floor(base.coins * (10 + n - 1) / 10));
        assert.equal(r.train, Math.floor(base.train * (10 + n - 1) / 10));
    });
});

test('UT-RWD-2 bonus is applied before the daily cap', () => {
    const result = { cleared: true, floors: [1, 2, 3, 4, 5].map(f => ({ win: true, boss: f === 5 })) };
    const r = runRewards(result, 0, 'hell', { bonus: 1.3, dailyCoins: 400 });
    assert.equal(r.coins, config.rewards.dailyCap - 400);
});

test('UT-CAP-1 stat caps follow the SD formula', () => {
    const caps = statCaps();
    const relic = config.relicSlots.max * config.rarity[5].affixes * config.rarity[5].range[1];
    STATS.forEach(s => {
        const best = Math.max(...CLASSES.map(c => classStats(c, config.classMaxLevel)[s]));
        assert.equal(caps[s], Math.floor((best + relic) * (1 + config.achievement.cap)));
    });
});

test('UT-CAP-2 the strongest legal hero fits under the caps', () => {
    const caps = statCaps();
    CLASSES.forEach(c => {
        const st = classStats(c, config.classMaxLevel);
        STATS.forEach(s => {
            const v = Math.floor((st[s] + config.relicSlots.max * config.rarity[5].affixes * config.rarity[5].range[1]) * (1 + config.achievement.cap));
            assert.ok(v <= caps[s]);
        });
    });
});

// ---- front-end state (UT-ST) ----
import * as st from '../src/dungeon/state.js';

function fakeGlobal(){
    const g = { seed: 1, race: { species: 'human', universe: 'standard' }, stats: { reset: 1, achieve: {} }, settings: {},
        prestige: { Plasmid: { count: 40 }, AntiPlasmid: { count: 0 } } };
    st.ensureDungeon(g);
    g.dungeon.unlocked = true;
    return g;
}
const room = (state) => ({ id: 'r_1', diff: 'hard', state, start: 5, members: [{ id: 'a', name: 'A', cls: 'knight', slot: 0, me: false }, { id: 'b', name: 'B', cls: 'priest', slot: 1, me: true }] });

test('UT-ST-1 a gathering room leaves the hero free', () => {
    const g = fakeGlobal();
    st.applyRoomLock(g, room('gathering'));
    assert.equal(st.runActive(g), false);
    assert.equal(st.switchClass(g, 'warrior'), true);
});

test('UT-ST-2 a running room locks classes and relics, and unlocks when it ends', () => {
    const g = fakeGlobal();
    st.applyRoomLock(g, room('running'));
    assert.equal(st.runActive(g), true);
    assert.equal(g.dungeon.run.snapshot.cls, 'priest');
    st.applyRoomLock(g, null);
    assert.equal(st.runActive(g), false);
});

test('UT-ST-3 seen results go to history with teammates, once, ten at most', () => {
    const g = fakeGlobal();
    const r = { id: 'r_9', diff: 'hard', start: 1, cleared: true, slot: 1, rewards: { coins: 50, train: 2, arcane: 1, proof: 0 },
        members: [{ name: 'A', cls: 'knight', slot: 0 }, { name: 'B', cls: 'priest', slot: 1 }],
        floors: [{ floor: 1, win: true, rounds: 3, heroes: [{ dealt: 10, taken: 5 }, { dealt: 2, taken: 0 }] }] };
    st.pushHistory(g, st.resultHistory(r));
    st.pushHistory(g, st.resultHistory(r));
    assert.equal(g.dungeon.history.length, 1);
    assert.equal(g.dungeon.history[0].cls, 'priest');
    assert.equal(g.dungeon.history[0].floors[0].dealt, 2);
    assert.deepEqual(g.dungeon.history[0].party.map(p => p.name), ['A', 'B']);
    for (let i = 0; i < 15; i++){ st.pushHistory(g, st.resultHistory({ ...r, id: 'r_' + i })); }
    assert.equal(g.dungeon.history.length, config.dungeon.historyMax);
});

test('UT-ST-4 room codes are normalised', () => {
    assert.equal(st.normalizeCode(' k7m-pq2 '), 'K7MPQ2');
});
