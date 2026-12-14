// Phase 4a balance table and simulator tests (phase 4a test plan sections 2.1 and 2.2).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config } from '../src/dungeon/config.js';
import { DEFAULTS, listFields, validate, merge, diff, applyBalance, compact, fromFull, defaultsHash } from '../src/dungeon/balance.js';
import { makeRelic, classStats } from '../src/dungeon/core.js';
import { simulateExpedition, floorMonster } from '../src/dungeon/combat.js';
import { runSim, simHero, PRESETS } from '../src/dungeon/sim.js';

function restore(){
    applyBalance({}, 0);
}

test('UT-BAL-1 merge({}) equals the defaults', () => {
    assert.deepEqual(merge({}), DEFAULTS);
    assert.deepEqual(JSON.parse(JSON.stringify(config)), DEFAULTS);
});

test('UT-BAL-2 merge changes only the overridden field and leaves config alone', () => {
    const m = merge({ 'shop.card_mid.price': 150 });
    assert.equal(m.shop.card_mid.price, 150);
    assert.equal(config.shop.card_mid.price, DEFAULTS.shop.card_mid.price);
    m.shop.card_mid.price = DEFAULTS.shop.card_mid.price;
    assert.deepEqual(m, DEFAULTS);
});

test('UT-BAL-3 field list covers balance numbers and skips technical values', () => {
    const paths = listFields().map(f => f.path);
    ['shop.card_mid.price', 'dungeon.difficulty.hard', 'skills.smash.mult', 'caps.2', 'party.hpPerMember', 'rewards.arcaneFrom', 'capBreak.3.open']
        .forEach(p => assert.ok(paths.includes(p), p));
    ['server.url', 'server.timeoutMs', 'party.codeChars', 'party.codeLength', 'classes.knight.dmg', 'classes.warrior.base', 'shop.card_mid.card']
        .forEach(p => assert.ok(!paths.includes(p), p));
    listFields().forEach(f => assert.notEqual(f.label, f.path, `label for ${f.path}`));
});

test('UT-BAL-4 strict validation reports each bad field', () => {
    const errs = validate({
        'shop.card_mid.price': -5, 'shop.card_small.price': 1.5, 'party.hpPerMember': 99, 'nope.field': 1,
        'dungeon.bossHp': '3', 'capBreak.3.open': 1, 'rewards.arcaneFrom': 'trivial'
    });
    const codes = Object.fromEntries(errs.map(e => [e.path, e.code]));
    assert.deepEqual(codes, {
        'shop.card_mid.price': 'min', 'shop.card_small.price': 'int', 'party.hpPerMember': 'max', 'nope.field': 'unknown',
        'dungeon.bossHp': 'type', 'capBreak.3.open': 'type', 'rewards.arcaneFrom': 'option'
    });
    assert.deepEqual(validate({ 'shop.card_mid.price': 150, 'dungeon.difficulty.hard': 2.5, 'capBreak.3.open': true }), []);
});

test('UT-BAL-5 cross-field rules', () => {
    const code = o => validate(o).map(e => e.code);
    assert.deepEqual(code({ 'caps.1': 10 }), ['caps_order']);
    assert.deepEqual(code({ 'rarity.2.range.0': 9 }), ['range_order']);
    assert.deepEqual(code({ 'skillLevels.1': 25 }), ['skill_levels']);
    assert.deepEqual(code({ 'classMaxLevel': 8 }).sort(), ['promote_level', 'skill_levels']);
    assert.deepEqual(code({ 'party.maxMembers': 5 }), ['max']);
    assert.deepEqual(code({ 'dungeon.difficulty.hell': 0 }), ['min']);
});

test('UT-BAL-6 lenient validation keeps only valid fields', () => {
    const clean = validate({ 'shop.card_mid.price': 150, 'gone.field': 3, 'shop.card_small.price': -1 }, { strict: false });
    assert.deepEqual(clean, { 'shop.card_mid.price': 150 });
    assert.deepEqual(validate(null, { strict: false }), {});
    assert.deepEqual(validate({ 'caps.1': 10 }, { strict: false }), {});
});

test('UT-BAL-7 diff reports effective values', () => {
    const d = diff({ 'shop.card_mid.price': 180, 'dungeon.bossHp': 4 }, { 'shop.card_mid.price': 150, 'rewards.dailyCap': 600 });
    assert.deepEqual(d, [
        { path: 'shop.card_mid.price', from: 180, to: 150 },
        { path: 'rewards.dailyCap', from: 500, to: 600 },
        { path: 'dungeon.bossHp', from: 4, to: 3 }
    ].sort((a, b) => listFields().findIndex(f => f.path === a.path) - listFields().findIndex(f => f.path === b.path)));
    assert.deepEqual(diff({}, { 'shop.card_mid.price': 200 }), []);
    assert.deepEqual(compact({ 'shop.card_mid.price': 200, 'dungeon.bossHp': 4 }), { 'dungeon.bossHp': 4 });
    assert.deepEqual(fromFull(merge({ 'dungeon.bossHp': 4 })), { 'dungeon.bossHp': 4 });
});

test('UT-BAL-8 applyBalance writes in place and resets earlier overrides', () => {
    const party = config.party;
    try {
        applyBalance({ 'shop.card_mid.price': 150, 'party.hpPerMember': 0.8 }, 1);
        assert.equal(config.shop.card_mid.price, 150);
        assert.equal(party.hpPerMember, 0.8, 'sub-object identity kept');
        applyBalance({ 'dungeon.bossHp': 4 }, 2);
        assert.equal(config.shop.card_mid.price, 200);
        assert.equal(party.hpPerMember, 1);
        assert.equal(config.dungeon.bossHp, 4);
    }
    finally { restore(); }
    assert.deepEqual(JSON.parse(JSON.stringify(config)), DEFAULTS);
});

test('UT-BAL-9 scaled fields convert between minutes and stored values', () => {
    const f = listFields().find(x => x.path === 'combat.runLimitMs');
    assert.equal(f.def / f.scale, 30);
    assert.equal(30 * f.scale, 1800000);
    assert.equal(f.unit, '分鐘');
});

test('UT-BAL-10 passing cfg equals applying the balance', () => {
    const o = { 'dungeon.difficulty.hard': 2.6, 'skills.smash.mult': 2.5, 'party.hpPerMember': 0.7, 'combat.restPct': 0.04 };
    const snaps = [{ cls: 'knight', stats: classStats('knight', 15), skills: ['smash', 'taunt'] }, { cls: 'priest', stats: classStats('priest', 12), skills: ['heal', 'blessing'] }];
    for (let seed = 1; seed <= 30; seed++){
        const viaCfg = simulateExpedition(snaps, 'hard', seed, merge(o));
        applyBalance(o, 1);
        const viaApply = simulateExpedition(snaps, 'hard', seed);
        restore();
        assert.deepEqual(viaCfg, viaApply);
    }
});

test('UT-BAL-11 existing relics keep their affixes after a range change', () => {
    const old = makeRelic({ id: 'r1', race: 'human', genus: 'humanoid', tier: 3, seed: 7 });
    const kept = JSON.parse(JSON.stringify(old));
    try {
        applyBalance({ 'rarity.3.range.0': 40, 'rarity.3.range.1': 50 }, 1);
        assert.deepEqual(old, kept);
        const fresh = makeRelic({ id: 'r2', race: 'human', genus: 'humanoid', tier: 3, seed: 7 });
        fresh.affixes.forEach(a => assert.ok(a.v >= 40 && a.v <= 50));
    }
    finally { restore(); }
});

test('UT-BAL-12 defaults hash is stable', () => {
    assert.equal(defaultsHash(), defaultsHash());
    assert.match(defaultsHash(), /^[0-9a-f]+$/);
});

const input = (heroes, diff = 'hard', runs = 200) => ({ heroes, diff, runs });

test('UT-SIM-1 same input gives the same result', () => {
    const i = input(PRESETS.mixed.heroes);
    assert.deepEqual(runSim(i, merge({})), runSim(i, merge({})));
});

test('UT-SIM-2 saved and edited equal when nothing changed', () => {
    const i = input(PRESETS.vets.heroes);
    assert.deepEqual(runSim(i, merge({})), runSim(i, merge(compact({ 'shop.card_mid.price': 200 }))));
});

test('UT-SIM-3 a harder difficulty never raises the clear rate', () => {
    const i = input(PRESETS.veteran.heroes);
    const a = runSim(i, merge({}));
    const b = runSim(i, merge({ 'dungeon.difficulty.hard': 3 }));
    assert.ok(b.clearRate <= a.clearRate, `${b.clearRate} <= ${a.clearRate}`);
    assert.ok(b.avgFloors <= a.avgFloors);
});

test('UT-SIM-4 summary fields are in range', () => {
    const s = runSim(input(PRESETS.full.heroes, 'hell'), merge({}));
    assert.equal(s.runs, 200);
    [s.clearRate, ...s.floorWinRate].forEach(r => assert.ok(r >= 0 && r <= 1));
    assert.equal(s.floorWinRate.length, config.dungeon.floors);
    assert.ok(s.avgFloors >= 0 && s.avgFloors <= config.dungeon.floors);
    assert.ok(s.avgMinutes > 0);
    ['coins', 'train', 'arcane', 'proof'].forEach(k => assert.ok(s.rewards[k] >= 0));
    const h = simHero({ cls: 'knight', lv: 20, relic: 10, ach: 10 }, merge({}));
    assert.deepEqual(h.skills, ['smash', 'taunt']);
    assert.equal(h.stats.str, Math.floor((classStats('knight', 20).str + 10) * 1.1));
});

test('UT-SIM-5 200 four-hero fights take under a second', () => {
    const t = Date.now();
    runSim(input(PRESETS.full.heroes, 'hell'), merge({}));
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
});

test('UT-MIX-1 monsters depend only on floor, difficulty and party size', () => {
    for (let f = 1; f <= config.dungeon.floors; f++){
        const a = floorMonster(f, 'hard', 2);
        const b = floorMonster(f, 'hard', 2);
        assert.deepEqual(a, b);
        assert.ok(Math.abs(floorMonster(f, 'hard', 3).hp - floorMonster(f, 'hard', 1).hp * 3) < 1e-6);
        assert.equal(floorMonster(f, 'hard', 3).dps, floorMonster(f, 'hard', 1).dps);
    }
});

test('UT-MIX-2 a rookie slows a veteran down compared with two veterans', () => {
    const cfg = merge({});
    const vet = PRESETS.veteran.heroes[0];
    const mixed = runSim(input([{ cls: 'warrior', lv: 5, relic: 0, ach: 0 }, vet], 'normal'), cfg);
    const vets = runSim(input([vet, { ...vet }], 'normal'), cfg);
    assert.ok(mixed.avgMinutes > vets.avgMinutes, `${mixed.avgMinutes} > ${vets.avgMinutes}`);
});
