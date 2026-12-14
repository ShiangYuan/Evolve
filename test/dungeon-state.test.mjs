// State tests with a fake `global` (test plan section ST).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config } from '../src/dungeon/config.js';
import * as st from '../src/dungeon/state.js';

const T0 = new Date(2026, 11, 11, 12, 0, 0).getTime();
const DAY = 86400000;

function fakeGlobal({ reset = 1, plasmid = 40, anti = 0, universe = 'standard', extra = {} } = {}){
    const g = {
        seed: 1234,
        race: { species: 'human', universe },
        stats: { reset, achieve: {} },
        settings: {},
        prestige: {
            Plasmid: { count: plasmid }, AntiPlasmid: { count: anti }, Phage: { count: 0 }, Dark: { count: 0 },
            Harmony: { count: 0 }, AICore: { count: 0 }, Artifact: { count: 0 }, Blood_Stone: { count: 0 }, Supercoiled: { count: 0 }
        },
        ...extra
    };
    st.ensureDungeon(g);
    return g;
}

function unlocked(opts){
    const g = fakeGlobal(opts);
    assert.ok(st.unlock(g));
    return g;
}

test('ST-SAV-1 ensureDungeon fills defaults only', () => {
    const g = { stats: { reset: 0 }, settings: { theme: 'dark' }, other: { a: 1 } };
    st.ensureDungeon(g);
    assert.deepEqual(g.dungeon, st.defaultDungeon());
    assert.deepEqual(g.other, { a: 1 });
    assert.equal(g.settings.theme, 'dark');
    assert.equal(g.settings.dungeonTabs, 0);
});

test('ST-SAV-2 ensureDungeon keeps existing data', () => {
    const g = unlocked();
    g.dungeon.coins = 77;
    const before = JSON.stringify(g.dungeon);
    st.ensureDungeon(g);
    assert.equal(JSON.stringify(g.dungeon), before);
});

test('ST-UNL-1 hidden before first reset', () => {
    const g = fakeGlobal({ reset: 0 });
    assert.equal(g.settings.showDungeon, false);
    assert.equal(st.unlock(g), false);
    assert.equal(fakeGlobal({ reset: 1 }).settings.showDungeon, true);
});

test('ST-UNL-2 not enough plasmids', () => {
    const g = fakeGlobal({ plasmid: 14 });
    assert.equal(st.unlock(g), false);
    assert.equal(g.prestige.Plasmid.count, 14);
    assert.equal(g.dungeon.unlocked, false);
});

test('ST-UNL-3 unlock spends 15 plasmids', () => {
    const g = unlocked({ plasmid: 40 });
    assert.equal(g.prestige.Plasmid.count, 25);
    assert.equal(g.dungeon.hero.cls, 'warrior');
    assert.equal(g.dungeon.hero.level, 1);
    assert.equal(st.unlock(g), false);
});

test('ST-UNL-4 antimatter universe spends anti-plasmids', () => {
    const g = unlocked({ plasmid: 40, anti: 20, universe: 'antimatter' });
    assert.equal(g.prestige.Plasmid.count, 40);
    assert.equal(g.prestige.AntiPlasmid.count, 5);
});

const RACE = { species: 'troll', genus: 'giant', now: T0 };

test('ST-RST-1 locked dungeon ignores resets', () => {
    const g = fakeGlobal();
    const before = JSON.stringify(g.dungeon);
    assert.equal(st.onReset(g, 'mad', RACE), null);
    assert.equal(JSON.stringify(g.dungeon), before);
});

test('ST-RST-2 MAD gives exp and a relic', () => {
    const g = unlocked();
    const r = st.onReset(g, 'mad', RACE);
    assert.equal(r.exp, 100);
    assert.equal(g.dungeon.hero.level, 2);
    assert.equal(g.dungeon.relics.length, 1);
    assert.equal(g.dungeon.relics[0].race, 'troll');
    assert.equal(g.dungeon.relics[0].affixes[0].s, 'str');
    assert.equal(g.dungeon.lastGain.exp, 100);
});

test('ST-RST-3 simulation resets are ignored', () => {
    const g = unlocked();
    g.sim = true;
    assert.equal(st.onReset(g, 'mad', RACE), null);
    assert.equal(g.dungeon.relics.length, 0);
});

test('ST-RST unknown reset falls back to tier 1', () => {
    const g = unlocked();
    const r = st.onReset(g, 'something_new', RACE);
    assert.equal(r.tier, 1);
    assert.equal(r.known, false);
});

test('ST-CAP-1..4 level cap breaks', () => {
    const g = unlocked();
    st.gainExp(g, 1e6);
    assert.equal(g.dungeon.hero.level, 20);
    assert.equal(st.breakCap(g), false);                  // CAP-1 no phage
    g.prestige.Phage.count = 25;
    assert.ok(st.breakCap(g));                            // CAP-2
    assert.equal(g.prestige.Phage.count, 5);
    assert.equal(g.dungeon.capTier, 1);
    assert.equal(g.dungeon.hero.level, 40);               // stored exp levels up at once
    assert.equal(st.breakCap(g), false);                  // CAP-3 next tier needs Dark
    assert.equal(g.prestige.Phage.count, 5);
    g.prestige.Dark.count = 5;
    assert.ok(st.breakCap(g));
    g.prestige.Harmony.count = 5;
    assert.equal(st.breakCap(g), false);                  // CAP-4 tier 3 not open yet
    assert.equal(g.prestige.Harmony.count, 5);
});

test('ST-CLS-1 not enough training manuals', () => {
    const g = unlocked();
    assert.equal(st.levelClass(g, 'warrior'), false);
    g.dungeon.mats.train = 5;
    assert.ok(st.levelClass(g, 'warrior'));
    assert.equal(g.dungeon.hero.classes.warrior.lv, 2);
    assert.equal(g.dungeon.mats.train, 0);
});

test('ST-CLS-2 skill needs class level', () => {
    const g = unlocked();
    g.dungeon.mats.arcane = 10;
    g.dungeon.hero.classes.warrior.lv = 4;
    assert.equal(st.learnSkill(g, 'warrior', 0), false);
    g.dungeon.hero.classes.warrior.lv = 5;
    assert.ok(st.learnSkill(g, 'warrior', 0));
    assert.deepEqual(g.dungeon.hero.classes.warrior.skills, ['smash']);
    assert.equal(st.learnSkill(g, 'warrior', 0), false);
    assert.equal(st.learnSkill(g, 'warrior', 1), false);  // needs level 10
});

test('ST-CLS-3/4 promotion gates and switching back', () => {
    const g = unlocked();
    g.dungeon.mats.proof = 1;
    g.dungeon.hero.classes.warrior.lv = 10;
    st.gainExp(g, 1e6);
    g.dungeon.hero.level = 19;
    assert.equal(st.promote(g, 'berserker'), false);
    g.dungeon.hero.level = 20;
    assert.equal(st.promote(g, 'elementalist'), false);   // wrong base class level
    assert.ok(st.promote(g, 'berserker'));
    assert.equal(g.dungeon.mats.proof, 0);
    assert.ok(st.switchClass(g, 'berserker'));
    const stats = st.heroStats(g);
    assert.ok(st.switchClass(g, 'warrior'));
    assert.notDeepEqual(st.heroStats(g), stats);
});

test('ST-CLS-5 / ST-DGN-1 / ST-DGN-2 run locks the hero', () => {
    const g = unlocked();
    st.onReset(g, 'mad', RACE);
    st.onReset(g, 'mad', RACE);
    const [a, b] = g.dungeon.relics.map(r => r.id);
    assert.ok(st.equipRelic(g, a));
    assert.ok(st.startRun(g, 'normal', T0));
    const snap = JSON.stringify(g.dungeon.run.snapshot);
    assert.equal(st.startRun(g, 'normal', T0), false);
    assert.equal(st.switchClass(g, 'mage'), false);
    assert.equal(st.unequipRelic(g, a), false);
    assert.equal(st.equipRelic(g, b), false);
    assert.equal(JSON.stringify(g.dungeon.run.snapshot), snap);
});

test('ST-REL-1/2/3 slots, equipped and decompose', () => {
    const g = unlocked();
    st.onReset(g, 'mad', RACE);
    st.onReset(g, 'blackhole', RACE);
    const [a, b] = g.dungeon.relics.map(r => r.id);
    assert.ok(st.equipRelic(g, a));
    assert.equal(st.equipRelic(g, b), false);             // level < 10: one slot
    assert.equal(st.decomposeRelic(g, a), false);
    const { level, exp } = g.dungeon.hero;
    const coins = g.dungeon.coins;
    assert.ok(st.decomposeRelic(g, b));
    assert.equal(g.dungeon.relics.length, 1);
    assert.equal(g.dungeon.coins, coins);
    assert.ok(g.dungeon.hero.level > level || g.dungeon.hero.exp === exp + config.rarity[3].decomposeExp);
});

test('ST-DGN-3/4 floors reveal over time, then claim', () => {
    const g = unlocked();
    g.dungeon.hero.classes.warrior.lv = 20;
    assert.ok(st.startRun(g, 'normal', T0));
    const total = g.dungeon.run.result.floors.length;
    assert.equal(st.tickRun(g, T0).length, 0);
    const first = g.dungeon.run.result.floors[0].endMs;
    assert.equal(st.tickRun(g, T0 + first - 1).length, 0);
    assert.equal(st.tickRun(g, T0 + first).length, 1);
    if (total > 1){ assert.equal(st.claimRun(g, T0 + first), false); }
    st.tickRun(g, T0 + 60 * 60000);
    assert.equal(g.dungeon.run.revealed, total);
    assert.ok(g.dungeon.run.done);
    const rw = g.dungeon.run.rewards;
    assert.ok(st.claimRun(g, T0 + 60 * 60000));
    assert.equal(g.dungeon.run, null);
    assert.equal(g.dungeon.coins, rw.coins);
    assert.equal(g.dungeon.mats.train, rw.train);
    assert.equal(g.dungeon.history.length, 1);
});

test('ST-DGN-5 history keeps the latest 10', () => {
    const g = unlocked();
    for (let i = 0; i < 12; i++){
        const t = T0 + i * DAY;
        assert.ok(st.startRun(g, 'normal', t));
        st.tickRun(g, t + 60 * 60000);
        assert.ok(st.claimRun(g, t + 60 * 60000));
    }
    assert.equal(g.dungeon.history.length, 10);
    assert.equal(g.dungeon.history[0].t, T0 + 11 * DAY);
});

test('ST-SHP-1 not enough coins', () => {
    const g = unlocked();
    assert.equal(st.buy(g, 'card_small', T0), false);
});

test('ST-SHP-2 daily limit resets next day', () => {
    const g = unlocked();
    g.dungeon.coins = 10000;
    for (let i = 0; i < 3; i++){ assert.ok(st.buy(g, 'card_mid', T0)); }
    assert.equal(st.buy(g, 'card_mid', T0), false);
    assert.ok(st.buy(g, 'card_mid', T0 + DAY));
    assert.equal(g.dungeon.cards.mid, 4);
});

test('ST-SHP-3 weekly limit resets next week', () => {
    const g = unlocked();
    g.dungeon.coins = 10000;
    assert.ok(st.buy(g, 'card_large', T0));
    assert.ok(st.buy(g, 'card_large', T0));
    assert.equal(st.buy(g, 'card_large', T0), false);
    assert.ok(st.buy(g, 'card_large', T0 + 7 * DAY));
});

test('ST-SHP train pack adds manuals', () => {
    const g = unlocked();
    g.dungeon.coins = 120;
    assert.ok(st.buy(g, 'train_pack', T0));
    assert.equal(g.dungeon.mats.train, 10);
    assert.equal(g.dungeon.coins, 0);
});

test('ST-ACC-1/2/3 card pool cap, native accel untouched', () => {
    const g = unlocked();
    g.settings.at = 500;
    g.dungeon.cards.mid = 2;
    g.dungeon.cardAt = 100000;
    assert.ok(st.useCard(g, 'mid'));
    assert.equal(g.dungeon.cardAt, 101440);
    g.dungeon.cardAt = 103000;
    assert.equal(st.useCard(g, 'mid'), false);
    assert.equal(g.dungeon.cards.mid, 1);
    assert.equal(g.settings.at, 500);
});

test('ST-ACC pool is spent one day at a time', () => {
    const g = unlocked();
    assert.equal(st.consumeCardPool(g), false);
    g.dungeon.cardAt = 2;
    assert.ok(st.cardPoolActive(g));
    assert.ok(st.consumeCardPool(g));
    assert.ok(st.consumeCardPool(g));
    assert.equal(st.cardPoolActive(g), false);
});
