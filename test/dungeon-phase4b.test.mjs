// Phase 4b combat model tests (phase 4b test plan sections 2.1 to 2.3).
import { test } from './harness.mjs';
import assert from 'node:assert/strict';
import { config } from '../src/dungeon/config.js';
import { merge, listFields, validate } from '../src/dungeon/balance.js';
import { runRewards, partyBonus } from '../src/dungeon/core.js';
import { combatUnit, roles, floorMonster, luckyChance, simulateExpedition } from '../src/dungeon/combat.js';
import { runSim, PRESETS } from '../src/dungeon/sim.js';

const ONLY_NORMAL = { 'tiltPool.thick': 0, 'tiltPool.fierce': 0, 'tiltPool.maze': 0 };
const FLAT = merge({ ...ONLY_NORMAL, 'combat.variance': 0 });

// SA 8.1: knight level 20 with +20 on every stat from relics.
const KNIGHT = { cls: 'knight', stats: { str: 105, con: 45, int: 45, agi: 45, def: 105, eva: 45 }, skills: [] };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const hero = (cls, stats, skills = []) => ({ cls, stats: { str: 0, con: 0, int: 0, agi: 0, def: 0, eva: 0, ...stats }, skills });

// ---- 2.1 hero numbers and skills ----

test('UT-CMB-1 SA 8.1 knight numbers', () => {
    const u = combatUnit(KNIGHT, 0);
    near(u.dps, 281, 281 * 0.01, 'dps');
    assert.equal(u.maxHp, 500);
    near(u.mit, 0.51, 0.01, 'mitigation');
    near(u.eva, 0.23, 0.01, 'evasion');
    near(u.crit, 0.18, 0.01, 'crit');
});

test('UT-CMB-2 mitigation, evasion and crit caps', () => {
    const u = combatUnit(hero('warrior', { str: 1e5, con: 1e5, int: 1e5, agi: 1e5, def: 1e5, eva: 1e5 }), 0);
    assert.equal(u.mit, 0.75);
    assert.equal(u.eva, 0.5);
    assert.equal(u.crit, 0.5);
});

test('UT-CMB-3 evasion comes from agility, crit from luck', () => {
    const base = combatUnit(KNIGHT, 0);
    const lucky = combatUnit({ ...KNIGHT, stats: { ...KNIGHT.stats, eva: 500 } }, 0);
    const quick = combatUnit({ ...KNIGHT, stats: { ...KNIGHT.stats, agi: 500 } }, 0);
    assert.equal(lucky.eva, base.eva);
    assert.ok(lucky.crit > base.crit);
    assert.equal(quick.crit, base.crit);
    assert.ok(quick.eva > base.eva);
});

test('UT-CMB-4 periodic skills become average output multipliers', () => {
    const cases = { smash: ['warrior', 4 / 3], fireball: ['mage', 1.4], combo: ['ranger', 1.2], volley: ['archer', 2.4 / 3 + 2 / 3], storm: ['elementalist', 1.5] };
    Object.entries(cases).forEach(([skill, [cls, mult]]) => {
        const s = hero(cls, { str: 100, int: 100 });
        near(combatUnit({ ...s, skills: [skill] }, 0).dps / combatUnit(s, 0).dps, mult, 0.005, skill);
    });
    near(cases.volley[1], 1.467, 0.001);
});

test('UT-CMB-5 taunt, block, dodge, rage and blessing', () => {
    const s = hero('knight', { str: 100, agi: 60 });
    const plain = combatUnit(s, 0);
    const taunt = combatUnit({ ...s, skills: ['taunt'] }, 0);
    assert.ok(taunt.taunt && !plain.taunt);
    assert.equal(taunt.dmgTaken, config.skills.taunt.dmgTaken);
    assert.equal(combatUnit({ ...s, skills: ['block'] }, 0).dmgTaken, config.skills.block.dmgTaken);
    near(combatUnit({ ...s, skills: ['dodge'] }, 0).eva, plain.eva * config.skills.dodge.evaMult, 1e-9);
    near(combatUnit({ ...s, skills: ['rage'] }, 0).dps, plain.dps * 1.25, 1e-9);
    assert.ok(combatUnit({ ...s, skills: ['blessing'] }, 0).blessing);
    assert.equal(combatUnit({ ...s, skills: ['backstab'] }, 0).burst, config.skills.backstab.first);
});

test('UT-CMB-6 party roles', () => {
    assert.deepEqual(roles({ cls: 'knight', skills: ['smash', 'taunt'] }), ['tank', 'dps']);
    assert.deepEqual(roles({ cls: 'priest', skills: ['heal', 'blessing'] }), ['healer', 'dps']);
    // Archer's main stats are agility and luck, so by SA 7.1 it is a scout only.
    assert.deepEqual(roles({ cls: 'archer', skills: ['combo', 'volley'] }), ['scout']);
    assert.deepEqual(roles({ cls: 'assassin', skills: [] }), ['dps', 'scout']);
});

// ---- 2.2 expedition ----

test('UT-CMB-10 same input gives the same result', () => {
    const team = [KNIGHT, { cls: 'priest', stats: KNIGHT.stats, skills: ['heal', 'blessing'] }];
    assert.deepEqual(simulateExpedition(team, 'hard', 99), simulateExpedition(team, 'hard', 99));
});

test('UT-CMB-11 SA 8.1 knight, normal floor 1 without variance', () => {
    const f = simulateExpedition([KNIGHT], 'normal', 1, FLAT).floors[0];
    assert.equal(f.tilt, 'normal');
    near(f.move, 13.8, 0.2, 'move');
    near(f.kill, 7.1, 0.2, 'kill');
    near(f.rest, 4.0, 0.2, 'rest');
});

test('UT-CMB-12 per-pack variance stays within ±10%', () => {
    const cfg = merge(ONLY_NORMAL);
    const flat = simulateExpedition([KNIGHT], 'normal', 1, FLAT).floors[0].kill;
    let sum = 0;
    for (let seed = 1; seed <= 200; seed++){
        const k = simulateExpedition([KNIGHT], 'normal', seed, cfg).floors[0].kill;
        assert.ok(k >= flat * 0.9 - 0.1 && k <= flat * 1.1 + 0.1, `seed ${seed}: ${k}`);
        sum += k;
    }
    near(sum / 200, flat, flat * 0.03, 'average kill');
});

const GLASS = hero('mage', { int: 50 });
const WALL = hero('guard', { str: 150, con: 300, def: 200 });

test('UT-CMB-13 a fallen hero sits out, the other finishes the floor, he returns next floor', () => {
    const r = simulateExpedition([GLASS, WALL], 'hard', 1, FLAT);
    const f1 = r.floors[0];
    assert.ok(f1.win && f1.heroes[0].down && !f1.heroes[1].down);
    assert.ok(r.floors.length > 1);
    assert.ok(r.floors[1].heroes[0].dealt > 0, 'he fights again on floor 2');
});

test('UT-CMB-14 the run ends when the whole party falls', () => {
    const r = simulateExpedition([GLASS, GLASS], 'hell', 1);
    const last = r.floors[r.floors.length - 1];
    assert.equal(r.cleared, false);
    assert.equal(last.win, false);
    assert.ok(last.heroes.every(h => h.down));
    assert.equal(r.totalMs, last.endMs);
});

test('UT-CMB-15 a taunter takes 70% of the damage', () => {
    const s = { str: 50, con: 5000, def: 50 };
    const r = simulateExpedition([hero('knight', s, ['taunt']), hero('knight', s)], 'normal', 1, FLAT);
    const f = r.floors[0];
    near(f.heroes[0].taken / f.heroes[1].taken, 0.7 / 0.3 * config.skills.taunt.dmgTaken, 0.02);
});

test('UT-CMB-16 heal saves an ally once per floor', () => {
    const priest = hero('priest', { int: 20, con: 2000, def: 2000 }, ['heal']);
    const glass = hero('mage', { int: 20 });
    const f = simulateExpedition([glass, priest], 'hard', 1, FLAT).floors[0];
    assert.equal(f.heroes[1].healed, Math.round(50 * config.skills.heal.heal), 'healed once for 30%');
    assert.ok(f.heroes[0].down, 'falls the second time');
});

test('UT-CMB-17 protect shields an ally once per floor', () => {
    const guard = hero('bastion', { str: 20, con: 2000, def: 2000 }, ['protect']);
    const glass = hero('mage', { int: 20 });
    const f = simulateExpedition([glass, guard], 'hard', 1, FLAT).floors[0];
    assert.equal(f.heroes[1].shielded, Math.round(50 * config.skills.protect.shield));
});

test('UT-CMB-18 a healer doubles the rest speed', () => {
    const knight = hero('knight', { str: 100, con: 100, def: 50 });
    const a = simulateExpedition([knight, hero('priest', { int: 100, con: 100, def: 50 })], 'normal', 1, FLAT).floors[0];
    const b = simulateExpedition([knight, hero('priest', { int: 100, con: 100, def: 50 }, ['blessing'])], 'normal', 1, merge({ ...ONLY_NORMAL, 'combat.variance': 0, 'combat.blessingCut': 0 })).floors[0];
    assert.ok(a.rest > 0);
    near(a.rest / b.rest, config.combat.healRest, 0.05);
});

test('UT-CMB-19 floor tilts: boss floor normal, others from the weighted pool', () => {
    const seen = new Set();
    const noMaze = merge({ 'tiltPool.maze': 0 });
    for (let seed = 1; seed <= 1000; seed++){
        const strong = hero('warrior', { str: 5000, con: 5000, def: 5000, agi: 100 });
        const r = simulateExpedition([strong], 'normal', seed, noMaze);
        r.floors.forEach(f => {
            seen.add(f.tilt);
            if (f.boss){ assert.equal(f.tilt, 'normal'); }
        });
    }
    assert.ok(!seen.has('maze'));
    ['normal', 'thick', 'fierce'].forEach(t => assert.ok(seen.has(t), t));
});

test('UT-CMB-20 real time is cumulative sim seconds × timeScale', () => {
    const r = simulateExpedition([KNIGHT], 'normal', 5);
    let prev = 0;
    r.floors.forEach(f => {
        assert.ok(f.endMs > prev);
        near(f.endMs - prev, (f.move + f.kill + f.rest) * config.combat.timeScale * 1000, 0.15 * config.combat.timeScale * 1000);
        prev = f.endMs;
    });
    assert.equal(r.totalMs, prev);
    const fast = simulateExpedition([KNIGHT], 'normal', 5, config, { timeScale: 0.05 });
    near(fast.totalMs, r.totalMs * 0.05 / config.combat.timeScale, 5);
});

test('UT-CMB-21 the run time limit fails the floor that crosses it', () => {
    const r = simulateExpedition([KNIGHT], 'normal', 1, merge({ 'combat.runLimitMs': 100000 }));
    const last = r.floors[r.floors.length - 1];
    assert.equal(last.win, false);
    assert.equal(last.endMs, 100000);
    assert.ok(last.heroes.every(h => !h.down));
});

test('UT-CMB-22 lucky doubling chance follows luck', () => {
    near(luckyChance(45), 0.145, 1e-9);
    assert.equal(luckyChance(1e6), config.combat.doubleCap);
    const strong = hero('warrior', { str: 5000, con: 5000, def: 5000, eva: 45 });
    let n = 0, lucky = 0;
    for (let seed = 1; seed <= 400; seed++){
        simulateExpedition([strong], 'normal', seed).floors.forEach(f => { n++; if (f.heroes[0].lucky){ lucky++; } });
    }
    assert.equal(n, 2000);
    near(lucky / n, 0.145, 0.02);
});

test('UT-CMB-23 a fallen hero still rolls for luck when the floor is won', () => {
    const glass = hero('mage', { int: 50, eva: 1e6 });
    let found = false;
    for (let seed = 1; seed <= 50 && !found; seed++){
        const f = simulateExpedition([glass, WALL], 'hard', seed, FLAT).floors[0];
        if (f.win && f.heroes[0].down && f.heroes[0].lucky){ found = true; }
    }
    assert.ok(found);
});

test('UT-CMB-24 monster health scales with party size, damage does not', () => {
    const cfg = merge({ 'party.hpPerMember': 0.7 });
    [1, 2, 3, 4].forEach(n => {
        near(floorMonster(2, 'hard', n, 'normal', cfg).hp, floorMonster(2, 'hard', 1, 'normal', cfg).hp * (1 + 0.7 * (n - 1)), 1e-6);
        assert.equal(floorMonster(2, 'hard', n, 'normal', cfg).dps, floorMonster(2, 'hard', 1, 'normal', cfg).dps);
    });
    const boss = floorMonster(config.dungeon.floors, 'normal', 1);
    assert.equal(boss.packs, 1);
    assert.ok(boss.boss);
});

// ---- 2.3 rewards and simulator ----

const floors = (n, lucky = [], boss = true) => Array.from({ length: n }, (_, i) => ({
    floor: i + 1, win: true, boss: boss && i === n - 1, heroes: [{ lucky: lucky.includes(i + 1) }, { lucky: false }]
}));
const R = config.rewards;

test('UT-RW2-1 without doubling, the phase 3 formula', () => {
    const rw = runRewards({ cleared: true, floors: floors(5) }, 0, 'hard', { clearedToday: true });
    assert.equal(rw.coins, (5 * R.floorCoins + R.bossCoins) * 2);
    assert.equal(rw.train, 5 * R.floorTrain * 2);
    assert.equal(rw.arcane, 5);
    assert.equal(rw.proof, R.bossProof);
    assert.equal(rw.doubled, 0);
});

test('UT-RW2-2 a lucky floor pays double', () => {
    const rw = runRewards({ cleared: false, floors: floors(3, [2], false) }, 0, 'normal', { clearedToday: true });
    assert.equal(rw.coins, 4 * R.floorCoins);
    assert.equal(rw.train, 4 * R.floorTrain);
    assert.equal(rw.doubled, 1);
});

test('UT-RW2-3 a lucky boss floor doubles the proof too', () => {
    const rw = runRewards({ cleared: true, floors: floors(5, [5]) }, 0, 'normal', { clearedToday: true });
    assert.equal(rw.proof, 2 * R.bossProof);
    assert.equal(rw.coins, 6 * R.floorCoins + 2 * R.bossCoins);
});

test('UT-RW2-4 the daily first clear is not doubled', () => {
    const rw = runRewards({ cleared: true, floors: floors(5, [1, 2, 3, 4, 5]) }, 0, 'normal', { clearedToday: false });
    assert.equal(rw.coins, 2 * (5 * R.floorCoins + R.bossCoins) + R.firstClear);
});

test('UT-RW2-5 doubling, then party bonus, then the daily cap', () => {
    const result = { cleared: false, floors: floors(2, [1], false) };
    const rw = runRewards(result, 0, 'hard', { clearedToday: true, bonus: partyBonus(3) });
    assert.equal(rw.coins, Math.floor(3 * R.floorCoins * 2 * 1.2));
    const capped = runRewards(result, 0, 'hard', { clearedToday: true, bonus: partyBonus(3), dailyCoins: R.dailyCap - 5 });
    assert.equal(capped.coins, 5);
});

test('UT-RW2-6 members of one room get different rewards by their own luck', () => {
    const result = { cleared: false, floors: floors(3, [1, 3], false) };
    assert.notEqual(runRewards(result, 0, 'normal', {}).coins, runRewards(result, 1, 'normal', {}).coins);
});

const input = (heroes, diff = 'hard', runs = 200) => ({ heroes, diff, runs });

test('UT-SIM-6 simulator reports time, rewards per hour, doubling and roles', () => {
    const s = runSim(input(PRESETS.vets.heroes), merge({}));
    assert.ok(s.avgMinutes > 0 && s.avgMinutes <= config.combat.runLimitMs / 60000);
    assert.ok(s.coinsPerHour > 0);
    near(s.coinsPerHour, s.rewards.coins / (s.avgMinutes / 60), 1e-6);
    assert.ok(s.avgDoubled > 0);
    assert.equal(s.floorTimes.length, config.dungeon.floors);
    assert.ok(s.floorTimes[0].move > 0 && s.floorTimes[0].kill > 0);
    assert.deepEqual(s.roles.sort(), ['dps', 'healer', 'tank']);
});

test('UT-SIM-7 a tank and a healer rest less than two damage dealers', () => {
    const vet = { lv: 20, relic: 20, ach: 0 };
    const a = runSim(input([{ cls: 'knight', ...vet }, { cls: 'priest', ...vet }], 'hard', 50), FLAT);
    const b = runSim(input([{ cls: 'elementalist', ...vet }, { cls: 'elementalist', ...vet }], 'hard', 50), FLAT);
    const rest = s => s.floorTimes.slice(0, 4).reduce((x, t) => x + t.rest, 0);
    assert.ok(rest(a) < rest(b) * 0.7, `${rest(a)} < ${rest(b)}`);
});

test('UT-SIM-8 a rookie lowers the veteran\'s rewards per hour', () => {
    const vet = PRESETS.veteran.heroes[0];
    const mixed = runSim(input([{ cls: 'warrior', lv: 5, relic: 0, ach: 0 }, vet], 'normal'), merge({}));
    const vets = runSim(input([vet, { ...vet }], 'normal'), merge({}));
    assert.ok(mixed.coinsPerHour < vets.coinsPerHour, `${mixed.coinsPerHour} < ${vets.coinsPerHour}`);
});

test('UT-SIM-9 200 four-hero expeditions take under a second', () => {
    const t = Date.now();
    runSim(input(PRESETS.full.heroes, 'hell'), merge({}));
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
});

test('UT-BAL-13 combat fields are tunable; the old floor time is gone', () => {
    const paths = listFields().map(f => f.path);
    ['combat.kAtk', 'combat.timeScale', 'combat.runLimitMs', 'combat.doubleCap', 'tilts.thick.hp', 'tilts.maze.len', 'tiltPool.fierce']
        .forEach(p => assert.ok(paths.includes(p), p));
    ['dungeon.floorMs', 'dungeon.maxRounds', 'dungeon.floorHeal', 'skills.heal.once'].forEach(p => assert.ok(!paths.includes(p), p));
    assert.deepEqual(validate({ 'dungeon.floorMs': 60000, 'combat.packs': 4 }, { strict: false }), { 'combat.packs': 4 });
    assert.ok(validate({ 'combat.packs': 0 }).length > 0);
});
