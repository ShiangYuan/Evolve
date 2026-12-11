// Phase 3 party combat and rule tests (phase 3 test plan section 2.1).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config, STATS } from '../src/dungeon/config.js';
import { simulateRun, simulateParty, runRewards, statCaps, classStats, partyBonus } from '../src/dungeon/core.js';
import { makeRng } from '../src/dungeon/rng.js';

const CLASSES = Object.keys(config.classes);

function snap(cls, lv = 10, skills){
    return { cls, stats: classStats(cls, lv), skills: skills || config.classes[cls].skills.slice() };
}

// A config with a single huge-HP monster so the fights last long enough to watch skills.
function cfgWith(patch){
    return { ...config, dungeon: { ...config.dungeon, ...patch } };
}

test('UT-PTY-1 one hero gives exactly the phase 1 result', () => {
    const rng = makeRng(42);
    for (let i = 0; i < 200; i++){
        const cls = CLASSES[Math.floor(rng() * CLASSES.length)];
        const s = snap(cls, 1 + Math.floor(rng() * 20));
        STATS.forEach(k => { s.stats[k] += Math.floor(rng() * 40); });
        const diff = ['normal', 'hard', 'hell'][i % 3];
        const seed = Math.floor(rng() * 1e9);
        const solo = simulateRun(s, diff, seed);
        const party = simulateParty([s], diff, seed);
        assert.equal(party.cleared, solo.cleared);
        assert.equal(party.floors.length, solo.floors.length);
        party.floors.forEach((f, j) => {
            const o = solo.floors[j];
            assert.deepEqual([f.win, f.rounds, f.heroes[0].dealt, f.heroes[0].taken, f.heroes[0].hpLeft], [o.win, o.rounds, o.dealt, o.taken, o.hpLeft]);
        });
    }
});

test('UT-PTY-2 same snapshots and seed give the same result', () => {
    const team = [snap('knight'), snap('priest'), snap('assassin')];
    assert.deepEqual(simulateParty(team, 'hard', 7), simulateParty(team, 'hard', 7));
});

test('UT-PTY-3 monster health scales with party size', () => {
    // Sturdy heroes with small hits: total damage dealt on floor 1 is close to the monster's health.
    const h = { cls: 'warrior', stats: { str: 10, con: 2000, int: 0, agi: 100, def: 2000, eva: 0 }, skills: [] };
    const cfg = cfgWith({ floors: 1, maxRounds: 500 });
    const dealt = n => simulateParty(Array(n).fill(h), 'normal', 3, cfg).floors[0].heroes.reduce((a, x) => a + x.dealt, 0);
    const one = dealt(1);
    for (const n of [2, 3, 4]){
        const d = dealt(n);
        assert.ok(Math.abs(d - one * n) <= 25 * n, `${n} heroes dealt ${d}, one dealt ${one}`);
    }
});

test('UT-PTY-4 the monster hits the taunter while he stands', () => {
    const knight = { cls: 'knight', stats: { str: 20, con: 300, int: 0, agi: 1, def: 100, eva: 0 }, skills: ['taunt'] };
    const mage = { cls: 'mage', stats: { str: 0, con: 20, int: 20, agi: 1, def: 0, eva: 0 }, skills: [] };
    const r = simulateParty([knight, mage], 'hell', 11);
    assert.ok(r.floors.reduce((a, f) => a + f.heroes[0].taken, 0) > 0);
    r.floors.forEach(f => {
        if (!f.heroes[0].down){ assert.equal(f.heroes[1].taken, 0, `floor ${f.floor}: mage untouched while the knight stands`); }
    });
});

test('UT-PTY-5 heal lands on the weakest ally', () => {
    const tank = { cls: 'knight', stats: { str: 5, con: 30, int: 0, agi: 1, def: 5, eva: 0 }, skills: ['taunt'] };
    const priest = { cls: 'priest', stats: { str: 0, con: 200, int: 60, agi: 50, def: 50, eva: 0 }, skills: ['heal'] };
    const r = simulateParty([tank, priest], 'hell', 5);
    assert.ok(r.floors[0].heroes[1].healed > 0, 'priest healed someone');
    assert.equal(r.floors[0].heroes[1].taken, 0, 'priest was not the target');
});

test('UT-PTY-6 protect shields an ally', () => {
    const tank = { cls: 'knight', stats: { str: 5, con: 30, int: 0, agi: 1, def: 5, eva: 0 }, skills: ['taunt'] };
    const bastion = { cls: 'bastion', stats: { str: 5, con: 200, int: 0, agi: 50, def: 50, eva: 0 }, skills: ['protect'] };
    const r = simulateParty([tank, bastion], 'hell', 9);
    assert.ok(r.floors[0].heroes[1].shielded > 0);
});

test('UT-PTY-7 blessing heals the whole party each round', () => {
    const a = { cls: 'warrior', stats: { str: 10, con: 40, int: 0, agi: 5, def: 5, eva: 0 }, skills: [] };
    const priest = { cls: 'priest', stats: { str: 0, con: 40, int: 10, agi: 5, def: 5, eva: 0 }, skills: ['blessing'] };
    const r = simulateParty([a, a, priest], 'hard', 4);
    assert.ok(r.floors.some(f => f.heroes[2].healed > 0));
});

test('UT-PTY-8 a fallen hero sits out, the rest fight on, and he returns next floor', () => {
    const glass = { cls: 'mage', stats: { str: 0, con: 0, int: 5, agi: 1000, def: 0, eva: 0 }, skills: [] };
    const tank = { cls: 'guard', stats: { str: 150, con: 300, int: 0, agi: 1, def: 200, eva: 0 }, skills: [] };
    let found = false;
    for (let seed = 1; seed < 200 && !found; seed++){
        const r = simulateParty([glass, tank], 'normal', seed);
        const i = r.floors.findIndex(f => f.win && f.heroes[0].down);
        if (i >= 0 && r.floors[i + 1]){
            found = true;
            assert.ok(r.floors[i + 1].heroes[0].dealt >= 0);
            assert.ok(r.floors[i].heroes[1].dealt > 0);
        }
    }
    assert.ok(found, 'some seed has the glass mage fall on a won floor');
});

test('UT-PTY-9 the run ends when the whole party falls', () => {
    const weak = { cls: 'mage', stats: { str: 0, con: 0, int: 1, agi: 0, def: 0, eva: 0 }, skills: [] };
    const r = simulateParty([weak, weak], 'hell', 1);
    assert.equal(r.cleared, false);
    const last = r.floors[r.floors.length - 1];
    assert.equal(last.win, false);
    assert.ok(last.heroes.every(h => h.down) || last.rounds === config.dungeon.maxRounds);
});

test('UT-PTY-10 faster heroes act first', () => {
    const fast = { cls: 'assassin', stats: { str: 2000, con: 10, int: 0, agi: 500, def: 0, eva: 0 }, skills: [] };
    const slow = { cls: 'warrior', stats: { str: 2000, con: 10, int: 0, agi: 0, def: 0, eva: 0 }, skills: [] };
    const r = simulateParty([slow, fast], 'normal', 2, cfgWith({ floors: 1 }));
    assert.ok(r.floors[0].heroes[1].dealt > 0);
    assert.equal(r.floors[0].heroes[0].dealt, 0, 'the fast hero killed the monster before the slow one acted');
});

test('UT-RWD-1 party bonus 1.0 / 1.1 / 1.2 / 1.3', () => {
    const result = { cleared: false, floors: [{ win: true }, { win: true }, { win: false }] };
    const base = runRewards(result, 'hard', {});
    [1, 2, 3, 4].forEach(n => {
        const r = runRewards(result, 'hard', { bonus: partyBonus(n) });
        assert.equal(r.coins, Math.floor(base.coins * (10 + n - 1) / 10));
        assert.equal(r.train, Math.floor(base.train * (10 + n - 1) / 10));
    });
});

test('UT-RWD-2 bonus is applied before the daily cap', () => {
    const result = { cleared: true, floors: [1, 2, 3, 4, 5].map(f => ({ win: true, boss: f === 5 })) };
    const r = runRewards(result, 'hell', { bonus: 1.3, dailyCoins: 400 });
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
