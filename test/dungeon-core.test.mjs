// Unit tests for the pure dungeon calculations (test plan section UT).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { config, STATS } from '../src/dungeon/config.js';
import { makeRng } from '../src/dungeon/rng.js';
import * as core from '../src/dungeon/core.js';
import { simulateExpedition } from '../src/dungeon/combat.js';

const RESET_ENDS = ['mad','bioseed','cataclysm','blackhole','vacuum','ascend','descension','apotheosis','terraform','ai apocalypse','matrix','retired','eden'];

test('UT-RNG-1 same seed gives same numbers', () => {
    const a = makeRng(42), b = makeRng(42);
    for (let i = 0; i < 100; i++){ assert.equal(a(), b()); }
});

test('UT-EXP-1 exp needed formula', () => {
    for (const l of [1, 2, 10]){ assert.equal(core.expNeeded(l), Math.round(100 * Math.pow(1.15, l - 1))); }
});

test('UT-EXP-2 level up three times', () => {
    const exp = core.expNeeded(1) + core.expNeeded(2) + core.expNeeded(3) + 7;
    assert.deepEqual(core.applyExp(1, exp, 20), { level: 4, exp: 7 });
});

test('UT-EXP-3 cap holds exp, raising cap levels up', () => {
    const r = core.applyExp(1, 1e6, 20);
    assert.equal(r.level, 20);
    assert.ok(r.exp > 0);
    const r2 = core.applyExp(r.level, r.exp, 40);
    assert.ok(r2.level > 20);
});

test('UT-CLS-1 warrior main stats grow faster', () => {
    const l1 = core.classStats('warrior', 1), l10 = core.classStats('warrior', 10);
    assert.equal(l10.str - l1.str, 27);
    assert.equal(l10.con - l1.con, 27);
    assert.equal(l10.int - l1.int, 9);
});

test('UT-CLS-2 switching class swaps the stat set', () => {
    const w = core.classStats('warrior', 5), m = core.classStats('mage', 5);
    assert.ok(w.str > m.str);
    assert.ok(m.int > w.int);
});

test('UT-CLS-3 train cost formula', () => {
    assert.equal(core.trainCost(1), 5);
    assert.equal(core.trainCost(10), Math.ceil(5 * Math.pow(1.25, 9)));
});

test('UT-REL-1 rarity follows reset tier', () => {
    RESET_ENDS.forEach((end, i) => {
        const tier = config.resets[end];
        const r = core.makeRelic({ id: i, race: 'human', genus: 'humanoid', tier, seed: i });
        assert.equal(r.rarity, tier);
        assert.equal(r.affixes.length, config.rarity[tier].affixes);
    });
});

test('UT-REL-2 giant main affix is strength', () => {
    for (let i = 0; i < 100; i++){
        assert.equal(core.makeRelic({ id: i, race: 'troll', genus: 'giant', tier: 3, seed: i }).affixes[0].s, 'str');
    }
});

test('UT-REL-3 humanoid main affix is any stat', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++){ seen.add(core.makeRelic({ id: i, race: 'human', genus: 'humanoid', tier: 1, seed: i }).affixes[0].s); }
    seen.forEach(s => assert.ok(STATS.includes(s)));
    assert.ok(seen.size > 1);
});

test('UT-REL-4 affix values are in range', () => {
    for (let tier = 1; tier <= 5; tier++){
        for (let i = 0; i < 50; i++){
            core.makeRelic({ id: i, race: 'x', genus: 'fey', tier, seed: i * 7 + tier }).affixes.forEach(a => {
                assert.ok(a.v >= config.rarity[tier].range[0] && a.v <= config.rarity[tier].range[1]);
            });
        }
    }
});

test('UT-REL-5 relic is deterministic', () => {
    const args = { id: 1, race: 'elven', genus: 'humanoid', tier: 4, seed: 99, time: 5 };
    assert.deepEqual(core.makeRelic(args), core.makeRelic(args));
});

test('UT-REL-6 relic slots', () => {
    assert.deepEqual([1, 9, 10, 60].map(l => core.relicSlots(l)), [1, 1, 2, 6]);
});

test('UT-ACH-1 achievement bonus steps and cap', () => {
    assert.deepEqual([0, 49, 50, 250, 5000].map(s => core.achievementBonus(s)), [0, 0, 0.01, 0.05, 0.30]);
});

test('UT-ACH-2 stars capped at 5 per achievement', () => {
    assert.equal(core.achievementStars({ a: { l: 7 }, b: { l: 2 }, c: {} }), 7);
});

test('UT-STA-1 final stats formula', () => {
    const relics = [{ affixes: [{ s: 'str', v: 4 }, { s: 'eva', v: 2 }] }, { affixes: [{ s: 'str', v: 3 }] }];
    const base = core.classStats('warrior', 3);
    const out = core.finalStats('warrior', 3, relics, 0.05);
    assert.equal(out.str, Math.floor((base.str + 7) * 1.05));
    assert.equal(out.eva, Math.floor((base.eva + 2) * 1.05));
    assert.equal(out.int, Math.floor(base.int * 1.05));
});

// Removes lucky doubling so reward totals are exact.
function noLuck(r){
    r.floors.forEach(f => (f.heroes || []).forEach(h => { h.lucky = false; }));
    return r;
}

const strong = { cls: 'warrior', stats: { str: 500, con: 500, int: 5, agi: 200, def: 200, eva: 50 }, skills: [] };
const weak = { cls: 'mage', stats: { str: 1, con: 1, int: 1, agi: 1, def: 0, eva: 0 }, skills: [] };

test('UT-SIM-1 simulation is deterministic', () => {
    const s = { cls: 'ranger', stats: core.classStats('ranger', 8), skills: ['combo'] };
    assert.deepEqual(simulateExpedition([s], 'normal', 1234), simulateExpedition([s], 'normal', 1234));
});

test('UT-SIM-2 strong hero clears normal', () => {
    const r = simulateExpedition([strong], 'normal', 1);
    assert.equal(r.floors.length, 5);
    assert.ok(r.cleared);
});

test('UT-SIM-3 weak hero fails hell on floor 1', () => {
    const r = simulateExpedition([weak], 'hell', 1);
    assert.equal(r.floors.length, 1);
    assert.equal(r.floors[0].win, false);
    assert.equal(r.cleared, false);
});

test('UT-SIM-4 simulation does not read global', () => {
    const saved = globalThis.global;
    globalThis.global = undefined;
    try {
        assert.ok(simulateExpedition([strong], 'hard', 3).floors.length > 0);
    }
    finally {
        globalThis.global = saved;
    }
});

test('UT-RWD-1 normal full clear', () => {
    const r = noLuck(simulateExpedition([strong], 'normal', 1));
    const rw = core.runRewards(r, 0, 'normal', { clearedToday: true });
    assert.equal(rw.coins, 5 * 10 + 50);
    assert.equal(rw.train, 5);
    assert.equal(rw.proof, 1);
    assert.equal(rw.arcane, 0);
});

test('UT-RWD-2 hell failing on floor 3', () => {
    const result = { cleared: false, floors: [{ win: true }, { win: true }, { win: false }] };
    const rw = core.runRewards(result, 0, 'hell', { clearedToday: true });
    assert.equal(rw.coins, 2 * 10 * 4);
    assert.equal(rw.train, 8);
    assert.equal(rw.arcane, 2);
    assert.equal(rw.proof, 0);
});

test('UT-RWD-3 daily coin cap, materials unaffected', () => {
    const result = { cleared: false, floors: [{ win: true }, { win: true }, { win: true }, { win: true }, { win: false }] };
    const rw = core.runRewards(result, 0, 'hard', { dailyCoins: 480, clearedToday: true });
    assert.equal(rw.coins, 20);
    assert.equal(rw.train, 8);
});

test('UT-RWD-4 first clear of the day bonus', () => {
    const r = noLuck(simulateExpedition([strong], 'normal', 1));
    assert.equal(core.runRewards(r, 0, 'normal', { clearedToday: false }).coins, 200);
    assert.equal(core.runRewards(r, 0, 'normal', { clearedToday: true }).coins, 100);
});

test('UT-CFG-1 every reset has a tier', () => {
    RESET_ENDS.forEach(end => assert.ok(config.resets[end] >= 1, end));
    // and the game really uses exactly these strings
    const src = readFileSync(new URL('../src/resets.js', import.meta.url), 'utf8');
    const used = [...src.matchAll(/tagEvent\('reset',\{\s*'end': '([^']+)'/g)].map(m => m[1]);
    assert.deepEqual(used.sort(), [...RESET_ENDS].sort());
});

test('UT-CFG-2 every genus maps to a stat or rolls random', () => {
    const src = readFileSync(new URL('../src/races.js', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('export const genus_def = {'));
    const genera = [...block.slice(0, block.indexOf('\n};')).matchAll(/^    ([a-z_]+): \{/gm)].map(m => m[1]);
    assert.ok(genera.length > 10);
    const random = ['humanoid', 'hybrid'];
    genera.forEach(g => assert.ok(config.genusStat[g] || random.includes(g), g));
});

test('dates: day and ISO week keys', () => {
    assert.equal(core.dayKey(new Date(2026, 11, 11)), '2026-12-11');
    assert.equal(core.weekKey(new Date(2026, 0, 1)), '2026-W01');
    assert.equal(core.weekKey(new Date(2027, 0, 1)), '2026-W53');
});
