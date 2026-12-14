// Phase 4b combat model (SA 4b sections 4-5, SD 4b section 5): every floor is move + kill + rest time.
// Pure and deterministic: the same snapshots, difficulty, seed and config always give the same result.
import { config } from './config.js';
import { makeRng } from './rng.js';

const EPS = 1e-9;

function round1(x){ return Math.round(x * 10) / 10; }

// One hero's combat numbers from a snapshot { cls, stats, skills } (SD 5.1 and 5.2).
export function combatUnit(snapshot, slot, cfg = config){
    const c = cfg.combat, s = snapshot.stats, cls = cfg.classes[snapshot.cls];
    const atkStat = cls.dmg === 'magic' ? s.int : s.str;
    const crit = Math.min(c.critCap, s.eva / (s.eva + c.critK) || 0);
    let dps = c.kAtk * atkStat * (1 + s.agi * c.apsPerAgi) * (1 + crit * (c.critMult - 1));
    const mit = Math.min(c.defCap, s.def / (s.def + c.defK) || 0);
    let eva = Math.min(c.evaCap, s.agi / (s.agi + c.evaK) || 0);
    const u = {
        slot, maxHp: c.hpBase + c.hpPerCon * s.con, mit, eva, crit, luck: s.eva, agi: s.agi,
        dmgTaken: 1, taunt: false, burst: 0, heal: 0, shield: 0, blessing: false
    };
    (snapshot.skills || []).forEach(function(id){
        const k = cfg.skills[id];
        if (!k){ return; }
        if (k.every){ dps *= 1 + ((k.hits || 1) * (k.mult || 1) - 1) / k.every; }
        if (k.first){ u.burst = Math.max(u.burst, k.first); }
        if (k.atkMult){ dps *= 1 + (k.atkMult - 1) / 2; }
        if (id === 'taunt'){ u.taunt = true; }
        if (k.dmgTaken){ u.dmgTaken *= k.dmgTaken; }
        if (k.evaMult){ eva = Math.min(c.evaCap, eva * k.evaMult); }
        if (k.heal){ u.heal = Math.max(u.heal, k.heal); }
        if (k.shield){ u.shield = Math.max(u.shield, k.shield); }
        if (k.regen){ u.blessing = true; }
    });
    u.dps = dps;
    u.eva = eva;
    return u;
}

// Party roles (SA 7.1), shown in reports and the simulator only.
export function roles(snapshot, cfg = config){
    const skills = snapshot.skills || [], main = cfg.classes[snapshot.cls].main;
    const out = [];
    if (skills.includes('taunt') || skills.includes('block')){ out.push('tank'); }
    if (skills.includes('heal') || skills.includes('blessing')){ out.push('healer'); }
    if (main.includes('str') || main.includes('int')){ out.push('dps'); }
    if (main.includes('agi') || main.includes('eva')){ out.push('scout'); }
    return out;
}

// Monster of one floor before per-pack variance (SA 5.2). Health grows with party size, damage does not.
export function floorMonster(floor, diff, members, tilt = 'normal', cfg = config){
    const c = cfg.combat, t = cfg.tilts[tilt];
    const m = cfg.dungeon.difficulty[diff] * Math.pow(1 + cfg.dungeon.floorGrowth, floor - 1);
    const boss = floor === cfg.dungeon.floors;
    return {
        hp: c.monsterHp * m * t.hp * (1 + cfg.party.hpPerMember * (members - 1)) * (boss ? cfg.dungeon.bossHp : 1),
        dps: c.monsterDps * m * t.dmg,
        packs: boss ? 1 : Math.max(1, Math.round(c.packs)),
        len: t.len,
        boss
    };
}

// Doubling chance of one hero (SA 5.5).
export function luckyChance(luck, cfg = config){
    const c = cfg.combat;
    return Math.max(0, Math.min(c.doubleCap, c.doubleBase * (1 + luck * c.doublePerLuck)));
}

function drawTilts(rng, cfg){
    const pool = Object.keys(cfg.tilts).filter(k => (cfg.tiltPool[k] || 0) > 0);
    const total = pool.reduce((a, k) => a + cfg.tiltPool[k], 0);
    const out = [];
    for (let f = 1; f <= cfg.dungeon.floors; f++){
        if (f === cfg.dungeon.floors || !total){ out.push('normal'); continue; }
        let r = rng() * total, pick = pool[pool.length - 1];
        for (const k of pool){
            r -= cfg.tiltPool[k];
            if (r < 0){ pick = k; break; }
        }
        out.push(pick);
    }
    return out;
}

// Share of the monster's damage each living hero takes: a taunter takes tauntShare, the rest split the remainder.
function shares(alive, c){
    const tank = alive.find(u => u.taunt);
    const out = new Map();
    alive.forEach(function(u){
        if (!tank){ out.set(u, 1 / alive.length); }
        else if (alive.length === 1){ out.set(u, 1); }
        else { out.set(u, u === tank ? c.tauntShare : (1 - c.tauntShare) / (alive.length - 1)); }
    });
    return out;
}

// A hero about to fall: an unused heal on a living hero brings him back, otherwise an unused protect shields him.
function rescue(u, alive, outs){
    const healer = alive.find(h => h.heal && !h.healUsed && (h.hp > EPS || h === u));
    if (healer){
        healer.healUsed = true;
        u.hp = u.maxHp * healer.heal;
        u.sh = 0;
        outs[healer.slot].healed += u.hp;
        return true;
    }
    const guard = alive.find(h => h.shield && !h.shieldUsed && (h.hp > EPS || h === u));
    if (guard){
        guard.shieldUsed = true;
        u.hp = EPS * 10;
        u.sh = u.maxHp * guard.shield;
        outs[guard.slot].shielded += u.sh;
        return true;
    }
    return false;
}

// Fights one pack. Returns { kill, wiped } in sim seconds; updates hero health and the floor stats.
function fightPack(units, hp, dmg, c, outs){
    let left = hp, t = 0, guard = 0;
    const blessing = units.some(u => u.blessing && u.hp > EPS) ? 1 - c.blessingCut : 1;
    while (left > EPS){
        const alive = units.filter(u => u.hp > EPS);
        if (!alive.length){ return { kill: t, wiped: true }; }
        if (++guard > 1000){ return { kill: t, wiped: true }; }
        const sh = shares(alive, c);
        const rate = new Map(), out = new Map();
        let total = 0;
        alive.forEach(function(u){
            const d = u.dps * (u.burst > t ? 2 : 1);
            out.set(u, d);
            total += d;
            rate.set(u, dmg * sh.get(u) * (1 - u.mit) * (1 - u.eva) * u.dmgTaken * blessing);
        });
        let dt = total > 0 ? left / total : Infinity, falls = null;
        alive.forEach(function(u){
            if (u.burst > t){ dt = Math.min(dt, u.burst - t); }
            const r = rate.get(u);
            if (r > 0){
                const td = (u.hp + u.sh) / r;
                if (td < dt){ dt = td; falls = u; }
            }
        });
        if (falls){ dt = (falls.hp + falls.sh) / rate.get(falls); }
        if (!Number.isFinite(dt)){ return { kill: t, wiped: true }; }
        left -= total * dt;
        t += dt;
        alive.forEach(function(u){
            const d = rate.get(u) * dt;
            outs[u.slot].dealt += out.get(u) * dt;
            outs[u.slot].taken += d;
            const fromShield = Math.min(u.sh, d);
            u.sh -= fromShield;
            u.hp -= d - fromShield;
        });
        // Everyone whose health ran out at this moment falls, in slot order (ties fall together).
        if (falls){ falls.hp = 0; falls.sh = 0; }
        alive.filter(u => u.hp + u.sh <= EPS * 100).forEach(function(u){
            u.hp = 0;
            u.sh = 0;
            if (!rescue(u, alive, outs)){ outs[u.slot].down = true; }
        });
    }
    return { kill: t, wiped: false };
}

// snapshots: [{ cls, stats, skills }] in join order. opts.timeScale overrides combat.timeScale (local tests only).
export function simulateExpedition(snapshots, diff, seed, cfg = config, opts = {}){
    const c = cfg.combat;
    const custom = opts.timeScale !== undefined && opts.timeScale !== null;
    const scale = (custom ? opts.timeScale : c.timeScale) * 1000;
    // A test time scale shrinks the run limit too, so the same fights fail on the same floor.
    const limit = custom ? c.runLimitMs * opts.timeScale / c.timeScale : c.runLimitMs;
    const rng = makeRng(seed);
    const units = snapshots.map((s, i) => combatUnit(s, i, cfg));
    units.forEach(u => { u.hp = u.maxHp; u.sh = 0; });
    const tilts = drawTilts(rng, cfg);
    const floors = [];
    let elapsed = 0;
    for (let f = 1; f <= cfg.dungeon.floors; f++){
        units.forEach(function(u){
            if (u.hp <= EPS){ u.hp = u.maxHp * c.revivePct; }
            u.sh = 0;
            u.healUsed = false;
            u.shieldUsed = false;
        });
        const mon = floorMonster(f, diff, units.length, tilts[f - 1], cfg);
        const avgAgi = units.reduce((a, u) => a + u.agi, 0) / units.length;
        const move = c.moveBase * mon.len / (1 + avgAgi * c.movePerAgi);
        const outs = units.map(() => ({ dealt: 0, taken: 0, down: false, healed: 0, shielded: 0, lucky: false }));
        let kill = 0, rest = 0, wiped = false;
        for (let p = 0; p < mon.packs; p++){
            const hp = mon.hp / mon.packs * (1 + c.variance * (2 * rng() - 1));
            const dmg = mon.dps * (1 + c.variance * (2 * rng() - 1));
            const r = fightPack(units, hp, dmg, c, outs);
            kill += r.kill;
            if (r.wiped){ wiped = true; break; }
            const alive = units.filter(u => u.hp > EPS);
            const pool = alive.reduce((a, u) => a + u.maxHp, 0);
            const missing = alive.reduce((a, u) => a + Math.max(0, u.maxHp - u.hp), 0);
            const healer = alive.some(u => u.heal || u.blessing) ? c.healRest : 1;
            if (pool > 0 && missing > 0){ rest += missing / (pool * c.restPct * healer); }
            alive.forEach(u => { u.hp = u.maxHp; u.sh = 0; });
        }
        let endMs = elapsed + (move + kill + rest) * scale;
        let win = !wiped;
        if (endMs > limit){
            endMs = limit;
            win = false;
        }
        endMs = Math.round(endMs);
        if (win){
            units.forEach(u => { outs[u.slot].lucky = rng() < luckyChance(u.luck, cfg); });
        }
        floors.push({
            floor: f, tilt: tilts[f - 1], win, boss: mon.boss,
            move: round1(move), kill: round1(kill), rest: round1(rest), endMs,
            heroes: outs.map(o => ({
                dealt: Math.round(o.dealt), taken: Math.round(o.taken), down: o.down,
                healed: Math.round(o.healed), shielded: Math.round(o.shielded), lucky: o.lucky
            }))
        });
        elapsed = endMs;
        if (!win){ break; }
    }
    return {
        floors,
        totalMs: elapsed,
        cleared: floors.length === cfg.dungeon.floors && floors[floors.length - 1].win
    };
}
