// Phase 4c tests: dungeon themes, boss mechanics, the bard and summoner, theme rewards, the weekly rotating
// shop and its tickets (phase 4c test plan section 2).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config } from '../src/dungeon/config.js';
import { merge, listFields, validate } from '../src/dungeon/balance.js';
import { runRewards, weekRotation, nextWeekStartTW, rerollRelic, weekKeyTW, classStats } from '../src/dungeon/core.js';
import { combatUnit, roles, simulateExpedition, themeIds } from '../src/dungeon/combat.js';
import { hashSeed } from '../src/dungeon/rng.js';
import * as st from '../src/dungeon/state.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const hero = (cls, stats, skills = []) => ({ cls, stats: { str: 0, con: 0, int: 0, agi: 0, def: 0, eva: 0, ...stats }, skills });
const KNIGHT = { cls: 'knight', stats: { str: 105, con: 45, int: 45, agi: 45, def: 105, eva: 45 }, skills: ['smash', 'taunt'] };
const PRIEST = { cls: 'priest', stats: { str: 45, con: 105, int: 105, agi: 45, def: 45, eva: 45 }, skills: ['heal', 'blessing'] };
const SUMMONER = hero('summoner', { int: 100, con: 60, def: 20 }, ['skeleton', 'siphon']);

// One boss floor, no variance, no monster damage unless a test sets it.
const BOSS_ONLY = { 'dungeon.floors': 1, 'combat.variance': 0, 'combat.monsterDps': 0 };
const bossCfg = (extra = {}) => merge({ ...BOSS_ONLY, ...extra });
// Monster health so that a party with this total output kills the (normal tilt) boss in `secs` seconds.
const hpFor = (secs, dps, cfg, members = 1) => secs * dps / cfg.dungeon.bossHp / (1 + cfg.party.hpPerMember * (members - 1));

// ---- 2.1 themes ----

test('UT-THM-1 the plain dungeon matches phase 4b', () => {
    // Hashes of the phase 4b results (computed with the 4b combat code) for knight + priest on hard, seeds 1..5.
    const want = [3554686612, 1071831200, 2173961241, 3822194358, 248437622];
    const got = [1, 2, 3, 4, 5].map(s => {
        const r = simulateExpedition([KNIGHT, PRIEST], 'hard', s);
        assert.equal(r.theme, 'random');
        delete r.theme;
        return hashSeed(JSON.stringify(r));
    });
    assert.deepEqual(got, want);
    assert.deepEqual(simulateExpedition([KNIGHT], 'normal', 9, config, { theme: 'random' }), simulateExpedition([KNIGHT], 'normal', 9));
});

test('UT-THM-2/3 theme floors follow their sequence', () => {
    const c = simulateExpedition([KNIGHT, PRIEST], 'easy', 3, config, { theme: 'colossus' });
    assert.equal(c.theme, 'colossus');
    assert.deepEqual(c.floors.map(f => f.tilt), ['thick', 'normal', 'thick', 'maze', 'thick']);
    const f = simulateExpedition([KNIGHT, PRIEST], 'easy', 3, config, { theme: 'forge' });
    assert.deepEqual(f.floors.map(x => x.tilt), ['fierce', 'normal', 'fierce', 'maze', 'fierce']);
    assert.deepEqual(themeIds(), ['random', 'colossus', 'forge']);
});

test('UT-THM-4 more floors pad with normal, the boss keeps the last entry', () => {
    const cfg = merge({ 'dungeon.floors': 7 });
    const r = simulateExpedition([KNIGHT, PRIEST], 'easy', 3, cfg, { theme: 'colossus' });
    assert.deepEqual(r.floors.map(f => f.tilt), ['thick', 'normal', 'thick', 'maze', 'normal', 'normal', 'thick']);
});

test('UT-THM-5 an unknown theme throws', () => {
    assert.throws(() => simulateExpedition([KNIGHT], 'normal', 1, config, { theme: 'moon' }));
});

test('UT-THM-6 the sequence comes from the balance table', () => {
    const cfg = merge({ 'themes.colossus.floors.1': 'fierce' });
    assert.equal(simulateExpedition([KNIGHT, PRIEST], 'easy', 3, cfg, { theme: 'colossus' }).floors[1].tilt, 'fierce');
});

// ---- 2.2 boss mechanics ----

test('UT-BOSS-1 regeneration slows the kill', () => {
    const dps = combatUnit(KNIGHT, 0).dps;
    const base = { 'themes.colossus.floors.4': 'normal' };
    const cfg0 = bossCfg({ ...base, 'themes.colossus.regenPct': 0 });
    const hp = hpFor(60, dps, cfg0);
    const a = simulateExpedition([KNIGHT], 'normal', 1, bossCfg({ ...base, 'themes.colossus.regenPct': 0, 'combat.monsterHp': hp }), { theme: 'colossus' });
    const b = simulateExpedition([KNIGHT], 'normal', 1, bossCfg({ ...base, 'combat.monsterHp': hp }), { theme: 'colossus' });
    near(a.floors[0].kill, 60, 0.1);
    assert.ok(b.floors[0].win && b.floors[0].kill > a.floors[0].kill, `${b.floors[0].kill}`);
    assert.ok(b.floors[0].mech.regen > 0);
    assert.equal(a.floors[0].mech, undefined, 'regenPct 0 means no mechanic');
});

test('UT-BOSS-2 a party that cannot outdamage the regeneration fails at the time limit', () => {
    const cfg = bossCfg({ 'themes.colossus.regenPct': 1 });
    const r = simulateExpedition([hero('warrior', { str: 5 })], 'normal', 1, cfg, { theme: 'colossus' });
    assert.equal(r.floors[0].win, false);
    assert.equal(r.floors[0].endMs, cfg.combat.runLimitMs);
    assert.equal(r.cleared, false);
});

test('UT-BOSS-3 only the boss floor has a mechanic', () => {
    const r = simulateExpedition([KNIGHT, PRIEST], 'easy', 2, config, { theme: 'colossus' });
    assert.ok(r.cleared);
    r.floors.slice(0, 4).forEach(f => assert.equal(f.mech, undefined));
    assert.ok(r.floors[4].mech);
});

function forge(secs, extra = {}, party = [KNIGHT]){
    const base = { 'themes.forge.floors.4': 'normal', ...extra };
    const dps = party.reduce((a, s, i) => a + combatUnit(s, i).dps, 0);
    const cfg = bossCfg({ ...base, 'combat.monsterHp': hpFor(secs, dps, bossCfg(base), party.length) });
    return simulateExpedition(party, 'normal', 1, cfg, { theme: 'forge' });
}

test('UT-BOSS-4 lava erupts every 15 seconds', () => {
    const r = forge(40, { 'themes.forge.eruptPct': 0.01 });
    assert.ok(r.floors[0].win);
    assert.equal(r.floors[0].mech.erupt, 2);
});

test('UT-BOSS-5 eruptions ignore the tank and mitigation', () => {
    const party = [KNIGHT, hero('mage', { int: 50, con: 20 })];
    const r = forge(20, { 'themes.forge.eruptPct': 0.2 }, party);
    assert.equal(r.floors[0].mech.erupt, 1);
    party.forEach((s, i) => near(r.floors[0].heroes[i].taken, combatUnit(s, i).maxHp * 0.2, 1, `hero ${i}`));
});

test('UT-BOSS-6 a healer rescues once per floor', () => {
    const healer = hero('priest', { int: 80, con: 40 }, ['heal']);
    const r = forge(40, { 'themes.forge.eruptPct': 1 }, [healer]);
    const f = r.floors[0];
    assert.equal(f.win, false);
    assert.ok(f.heroes[0].healed > 0);
    assert.ok(f.heroes[0].down);
    assert.equal(f.mech.erupt, 2);
});

test('UT-BOSS-7 shields absorb eruptions first', () => {
    const guard = hero('guard', { str: 80, con: 40, def: 40 }, ['protect']);
    const r = forge(70, { 'themes.forge.eruptPct': 0.4 }, [guard]);
    const f = r.floors[0];
    assert.equal(f.mech.erupt, 4);
    assert.ok(f.heroes[0].shielded > 0);
    assert.ok(f.win && !f.heroes[0].down);
});

test('UT-BOSS-8 no eruption when the interval or damage is 0', () => {
    assert.equal(forge(40, { 'themes.forge.eruptEvery': 0 }).floors[0].mech, undefined);
    assert.equal(forge(40, { 'themes.forge.eruptPct': 0 }).floors[0].mech, undefined);
});

// ---- 2.3 classes ----

test('UT-CLS-1/2/3 new advanced classes and the bastion', () => {
    assert.ok(config.classes.ranger.adv.includes('bard'));
    assert.ok(config.classes.mage.adv.includes('summoner'));
    assert.equal(config.classes.bard.from, 'ranger');
    assert.equal(config.classes.summoner.from, 'mage');
    assert.deepEqual(config.classes.bard.main, ['agi', 'eva']);
    assert.deepEqual(config.classes.summoner.main, ['int', 'con']);
    assert.deepEqual(config.classes.bastion.main, ['def', 'agi']);
    const s = classStats('bastion', 10);
    assert.equal(s.agi, 45);
    assert.equal(s.eva, 15);
});

const killTime = (party, cfg) => simulateExpedition(party, 'normal', 1, cfg).floors[0].kill;

test('UT-CLS-4 war song multiplies party output and does not stack', () => {
    const cfg = bossCfg({ 'combat.monsterHp': 1e6 });
    const mage = hero('mage', { int: 100 });
    const plain = killTime([mage, hero('bard', { agi: 50, str: 50 })], cfg);
    const song = killTime([mage, hero('bard', { agi: 50, str: 50 }, ['warsong'])], cfg);
    near(plain / song, 1.10, 0.001);
    const two = killTime([mage, hero('bard', { agi: 50, str: 50 }, ['warsong']), hero('bard', { agi: 50, str: 50 }, ['warsong'])], cfg);
    const twoPlain = killTime([mage, hero('bard', { agi: 50, str: 50 }), hero('bard', { agi: 50, str: 50 })], cfg);
    near(twoPlain / two, 1.10, 0.001);
});

test('UT-CLS-5 song of fortune adds doubling chance, still capped', () => {
    const cfg = bossCfg();
    const rate = (party, slot) => {
        let n = 0;
        for (let s = 1; s <= 2000; s++){ if (simulateExpedition(party, 'easy', s, cfg).floors[0].heroes[slot].lucky){ n++; } }
        return n / 2000;
    };
    const mage = hero('mage', { int: 100 });
    near(rate([mage, hero('bard', { agi: 50 })], 0), 0.10, 0.025, 'base');
    near(rate([mage, hero('bard', { agi: 50 }, ['fortune'])], 0), 0.15, 0.025, 'fortune');
    near(rate([hero('mage', { int: 100, eva: 10000 }), hero('bard', { agi: 50 }, ['fortune'])], 0), 0.5, 0.04, 'cap');
});

test('UT-CLS-6 the skeleton shares damage and adds output for its master', () => {
    const plain = hero('summoner', { int: 100, con: 60, def: 20 });
    const cfg = bossCfg({ 'combat.monsterHp': 1e6 });
    near(killTime([plain], cfg) / killTime([SUMMONER], cfg), 1.3, 0.001, 'output');
    const cfg2 = bossCfg({ 'combat.monsterDps': 3 });
    const a = simulateExpedition([plain], 'easy', 1, cfg2).floors[0].heroes[0];
    const b = simulateExpedition([SUMMONER], 'easy', 1, cfg2).floors[0].heroes[0];
    assert.ok(b.minionTaken > 0);
    assert.equal(a.minionTaken, undefined);
    assert.ok(b.taken < a.taken, `${b.taken} < ${a.taken}`);
});

test('UT-CLS-7/9 a fallen skeleton is no hero down, and comes back every pack', () => {
    const owner = hero('summoner', { int: 30, con: 200, def: 300 }, ['skeleton']);
    const cfg = merge({ 'dungeon.floors': 2, 'combat.variance': 0, 'tiltPool.thick': 0, 'tiltPool.fierce': 0, 'tiltPool.maze': 0, 'combat.monsterDps': 600, 'combat.monsterHp': 40000 });
    const r = simulateExpedition([owner, hero('priest', { int: 30, con: 200, def: 300 }, ['heal'])], 'easy', 1, cfg);
    const f = r.floors[0];
    const minionHp = combatUnit(owner, 0).maxHp * config.skills.skeleton.minionHp;
    // Three packs, a fresh skeleton in each: more damage than one skeleton can hold.
    assert.ok(f.heroes[0].minionTaken > minionHp * 1.5, `${f.heroes[0].minionTaken} vs ${minionHp}`);
    assert.equal(f.heroes[0].down, false);
    assert.equal(f.heroes[1].healed, 0);
});

test('UT-CLS-8 a party with only skeletons standing is wiped', () => {
    const r = forge(40, { 'themes.forge.eruptPct': 1 }, [SUMMONER]);
    assert.equal(r.floors[0].win, false);
    assert.ok(r.floors[0].heroes[0].down);
});

test('UT-CLS-10 life siphon heals the most hurt hero', () => {
    const cfg = merge({ 'dungeon.floors': 1, 'combat.variance': 0 });
    const r = simulateExpedition([KNIGHT, SUMMONER], 'normal', 1, cfg);
    const f = r.floors[0];
    assert.ok(f.heroes[1].siphon > 0);
    const noSiphon = simulateExpedition([KNIGHT, { ...SUMMONER, skills: ['skeleton'] }], 'normal', 1, cfg).floors[0];
    assert.equal(noSiphon.heroes[1].siphon, undefined);
    assert.ok(f.rest <= noSiphon.rest, `${f.rest} <= ${noSiphon.rest}`);
});

test('UT-CLS-11 roles', () => {
    assert.ok(roles(hero('bard', {}, ['warsong'])).includes('support'));
    assert.ok(roles(hero('bard', {}, ['fortune'])).includes('support'));
    assert.ok(roles(SUMMONER).includes('tank'));
    assert.ok(!roles(hero('summoner', {}, ['siphon'])).includes('tank'));
});

// ---- 2.4 rewards ----

const fakeRun = (theme, lucky = []) => ({
    theme, cleared: true, totalMs: 1,
    floors: [1, 2, 3, 4, 5].map(f => ({ floor: f, win: true, boss: f === 5, heroes: [{ lucky: lucky.includes(f) }] }))
});

test('UT-RWD-1 colossus multiplies training manuals', () => {
    const a = runRewards(fakeRun('random'), 0, 'normal', { clearedToday: true });
    const b = runRewards(fakeRun('colossus'), 0, 'normal', { clearedToday: true });
    assert.equal(a.train, 5);
    assert.equal(b.train, 7);
    assert.equal(b.arcane, 0);
});

test('UT-RWD-2 forge drops more arcane dust, from normal', () => {
    assert.equal(runRewards(fakeRun('random'), 0, 'normal', { clearedToday: true }).arcane, 0);
    assert.equal(runRewards(fakeRun('forge'), 0, 'normal', { clearedToday: true }).arcane, 7);
    assert.equal(runRewards(fakeRun('forge'), 0, 'easy', { clearedToday: true }).arcane, 0);
    assert.equal(runRewards(fakeRun('random'), 0, 'hard', { clearedToday: true }).arcane, 5);
    assert.equal(runRewards(fakeRun('forge'), 0, 'hard', { clearedToday: true }).arcane, 7);
});

test('UT-RWD-3 theme, luck and party bonus multiply, then round once', () => {
    const r = runRewards(fakeRun('colossus', [2]), 0, 'normal', { clearedToday: true, bonus: 1.1 });
    assert.equal(r.train, Math.floor(6 * 1.5 * 1.1));
    assert.equal(r.doubled, 1);
});

test('UT-RWD-4 coins and proof ignore the theme', () => {
    ['colossus', 'forge'].forEach(t => {
        const a = runRewards(fakeRun('random'), 0, 'hard', {});
        const b = runRewards(fakeRun(t), 0, 'hard', {});
        assert.equal(b.coins, a.coins);
        assert.equal(b.proof, a.proof);
    });
});

// ---- 2.5 rotating shop and tickets ----

const week = i => weekKeyTW(Date.UTC(2027, 0, 4) + i * 7 * 86400000);

test('UT-ROT-1/3 a week always gets the same distinct items', () => {
    const a = weekRotation(week(0));
    assert.deepEqual(a, weekRotation(week(0)));
    assert.equal(a.length, 3);
    assert.equal(new Set(a).size, 3);
    a.forEach(id => assert.ok(config.rotation.pool[id]));
});

test('UT-ROT-2 weeks differ', () => {
    const lists = Array.from({ length: 52 }, (_, i) => weekRotation(week(i)).slice().sort().join());
    const same = lists.filter((l, i) => i > 0 && l === lists[i - 1]).length;
    assert.ok(same < 26, `${same}`);
    assert.ok(new Set(lists).size >= 5);
});

test('UT-ROT-4 weight 0 never shows up', () => {
    const cfg = merge({ 'rotation.pool.proof_one.weight': 0 });
    for (let i = 0; i < 52; i++){ assert.ok(!weekRotation(week(i), cfg).includes('proof_one')); }
    const few = merge({ 'rotation.pool.proof_one.weight': 0, 'rotation.pool.class_book.weight': 0, 'rotation.pool.relic_reroll.weight': 0 });
    assert.equal(weekRotation(week(0), few).length, 2);
});

test('UT-ROT-5 a pinned week wins while its items exist', () => {
    const pin = ['class_book', 'relic_reroll', 'proof_one'];
    assert.deepEqual(weekRotation(week(0), config, pin), pin);
    assert.deepEqual(weekRotation(week(0), config, ['gone', 'proof_one', 'class_book']), weekRotation(week(0)));
});

test('UT-ROT next rotation is Monday 00:00 Taipei', () => {
    const t = Date.UTC(2026, 11, 16, 3, 0);  // Wednesday 11:00 Taipei
    assert.equal(nextWeekStartTW(t), Date.UTC(2026, 11, 20, 16, 0));
    assert.equal(nextWeekStartTW(Date.UTC(2026, 11, 20, 16, 0)), Date.UTC(2026, 11, 27, 16, 0));
});

function fakeGlobal(){
    const g = { seed: 1, race: { species: 'human', universe: 'standard' }, stats: { reset: 1, achieve: {} }, settings: {},
        prestige: { Plasmid: { count: 40 }, AntiPlasmid: { count: 0 } } };
    st.ensureDungeon(g);
    g.dungeon.unlocked = true;
    return g;
}

test('UT-ROT-6 claimed tickets go to the save once', () => {
    const g = fakeGlobal();
    const claimed = [{ id: 'i_1', kind: 'class_book' }, { id: 'i_2', kind: 'relic_reroll' }, { id: 'i_3', kind: 'card_small' }];
    assert.equal(st.applyClaimedItems(g, claimed), 3);
    assert.equal(st.applyClaimedItems(g, claimed), 0);
    assert.deepEqual(g.dungeon.tickets, [{ id: 'i_1', kind: 'class_book' }, { id: 'i_2', kind: 'relic_reroll' }]);
    assert.equal(g.dungeon.cards.small, 1);
});

test('UT-ROT-7 a class book raises any owned class', () => {
    const g = fakeGlobal();
    st.applyClaimedItems(g, [{ id: 'i_1', kind: 'class_book' }, { id: 'i_2', kind: 'class_book' }]);
    assert.equal(g.dungeon.hero.cls, 'warrior');
    assert.ok(st.useClassBook(g, 'ranger'));
    assert.equal(g.dungeon.hero.classes.ranger.lv, 2);
    assert.equal(g.dungeon.hero.cls, 'warrior');
    assert.equal(st.ticketCount(g, 'class_book'), 1);
    assert.equal(st.useClassBook(g, 'bard'), false, 'not owned');
    g.dungeon.hero.classes.mage.lv = config.classMaxLevel;
    assert.equal(st.useClassBook(g, 'mage'), false, 'capped');
    g.dungeon.run = { server: true };
    assert.equal(st.useClassBook(g, 'ranger'), false, 'locked');
    g.dungeon.run = null;
    assert.ok(st.useClassBook(g, 'ranger'));
    assert.equal(st.useClassBook(g, 'ranger'), false, 'no books left');
});

test('UT-ROT-8 a reroll keeps the stats and is fixed by the ticket', () => {
    const relic = { id: 7, race: 'human', genus: 'humanoid', rarity: 3, affixes: [{ s: 'str', v: 4 }, { s: 'agi', v: 4 }, { s: 'eva', v: 4 }], t: 0 };
    const a = rerollRelic(relic, 123);
    assert.deepEqual(a.affixes.map(x => x.s), ['str', 'agi', 'eva']);
    a.affixes.forEach(x => assert.ok(x.v >= 4 && x.v <= 8));
    assert.deepEqual(rerollRelic(relic, 123), a);
    const g = fakeGlobal();
    g.dungeon.relics.push(JSON.parse(JSON.stringify(relic)));
    assert.equal(st.useReroll(g, 7), false, 'no ticket');
    st.applyClaimedItems(g, [{ id: 'i_9', kind: 'relic_reroll' }]);
    const preview = st.rerollPreview(g, 7);
    assert.deepEqual(preview.affixes, rerollRelic(relic, hashSeed('i_9', 7)).affixes);
    g.dungeon.run = { server: true };
    assert.equal(st.useReroll(g, 7), false, 'locked');
    g.dungeon.run = null;
    assert.ok(st.useReroll(g, 7));
    assert.deepEqual(st.findRelic(g, 7).affixes, preview.affixes);
    assert.equal(st.ticketCount(g, 'relic_reroll'), 0);
});

test('UT-ROT-9 old saves get an empty ticket list', () => {
    const g = fakeGlobal();
    delete g.dungeon.tickets;
    st.ensureDungeon(g);
    assert.deepEqual(g.dungeon.tickets, []);
});

// ---- 2.6 balance table ----

test('UT-BAL-1 new fields have labels and groups', () => {
    const fields = listFields().filter(f => /^(themes|rotation)\.|skills\.(warsong|fortune|skeleton|siphon)\./.test(f.path));
    assert.ok(fields.length >= 30);
    fields.forEach(f => {
        assert.notEqual(f.label, f.path, `label for ${f.path}`);
        assert.notEqual(f.group, 'other', `group for ${f.path}`);
    });
    assert.ok(!fields.some(f => f.path.endsWith('.item')));
});

test('UT-BAL-2 theme tilts must be known tilts', () => {
    assert.deepEqual(validate({ 'themes.colossus.floors.0': 'lava' }).map(e => e.code), ['option']);
    assert.deepEqual(validate({ 'themes.colossus.floors.0': 'maze' }), []);
});

test('UT-BAL-3 rotation prices are tunable', () => {
    assert.deepEqual(validate({ 'rotation.pool.class_book.price': 100 }), []);
    assert.equal(merge({ 'rotation.pool.class_book.price': 100 }).rotation.pool.class_book.price, 100);
});

test('UT-MAT-1 amounts shown to the player are whole numbers', async () => {
    const { wholeAmount } = await import('../src/dungeon/core.js');
    assert.equal(wholeAmount(13.899999999999999), 14);
    assert.equal(wholeAmount(0.3 * 3), 1);
    assert.equal(wholeAmount(undefined), 0);
    assert.equal(wholeAmount(8924), 8924);
});

test('UT-MAT-2 easy-run rewards are whole numbers', () => {
    const floors = Array.from({ length: 7 }, (_, i) => ({ win: true, boss: i === 6, heroes: [{ lucky: i % 2 === 0 }] }));
    const r = runRewards({ floors, cleared: true }, 0, 'easy', {});
    ['coins', 'train', 'arcane', 'proof'].forEach(k => assert.ok(Number.isInteger(r[k]), `${k} = ${r[k]}`));
});
