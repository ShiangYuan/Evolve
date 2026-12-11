// Pure dungeon calculations. Nothing in this file may read or write the game's `global` object (SA NFR-3).
import { config, STATS } from './config.js';
import { makeRng, rangeInt, pick } from './rng.js';

// ---- Hero experience and level ----

export function expNeeded(level, cfg = config){
    return Math.round(cfg.exp.base * Math.pow(cfg.exp.growth, level - 1));
}

export function levelCap(capTier, cfg = config){
    return cfg.caps[Math.min(capTier, cfg.caps.length - 1)];
}

// Returns { level, exp } after spending exp on level ups up to the cap.
export function applyExp(level, exp, cap, cfg = config){
    while (level < cap && exp >= expNeeded(level, cfg)){
        exp -= expNeeded(level, cfg);
        level++;
    }
    return { level, exp };
}

// ---- Classes and stats ----

export function classStats(clsId, clsLevel, cfg = config){
    const c = cfg.classes[clsId];
    const out = {};
    STATS.forEach(function(s){
        const growth = c.main.includes(s) ? c.growth[0] : c.growth[1];
        out[s] = cfg.classBase + clsLevel * growth;
    });
    return out;
}

export function trainCost(level, cfg = config){
    return Math.ceil(cfg.trainCost.base * Math.pow(cfg.trainCost.growth, level - 1));
}

export function relicSlots(level, cfg = config){
    const r = cfg.relicSlots;
    return Math.min(r.max, r.base + Math.floor(level / r.every));
}

export function achievementStars(achieve){
    let stars = 0;
    Object.keys(achieve || {}).forEach(function(k){
        const l = achieve[k] && achieve[k].l ? achieve[k].l : 0;
        stars += Math.min(5, l);
    });
    return stars;
}

export function achievementBonus(stars, cfg = config){
    return Math.min(cfg.achievement.cap, Math.floor(stars / cfg.achievement.starsPerPercent) * 0.01);
}

// relics: array of relic objects that are equipped.
export function finalStats(clsId, clsLevel, relics, achBonus, cfg = config){
    const base = classStats(clsId, clsLevel, cfg);
    relics.forEach(function(r){
        r.affixes.forEach(function(a){ base[a.s] += a.v; });
    });
    const out = {};
    STATS.forEach(function(s){ out[s] = Math.floor(base[s] * (1 + achBonus)); });
    return out;
}

// ---- Relics ----

export function makeRelic({ id, race, genus, tier, seed, time }, cfg = config){
    const rng = makeRng(seed);
    const rar = cfg.rarity[tier];
    const affixes = [];
    for (let i = 0; i < rar.affixes; i++){
        let stat;
        if (i === 0 && cfg.genusStat[genus]){
            stat = cfg.genusStat[genus];
        }
        else {
            stat = pick(rng, STATS);
        }
        affixes.push({ s: stat, v: rangeInt(rng, rar.range[0], rar.range[1]) });
    }
    return { id, race, genus, rarity: tier, affixes, t: time || 0 };
}

// ---- Combat ----

export function deriveUnit(stats, dmg, skills, cfg = config){
    const maxHp = 50 + stats.con * 10;
    return {
        maxHp, hp: maxHp,
        atk: (dmg === 'magic' ? stats.int : stats.str) * 2,
        agi: stats.agi, def: stats.def, eva: stats.eva,
        skills: (skills || []).map(id => ({ id, ...cfg.skills[id], used: false }))
    };
}

function hitChance(attackerAgi, defenderEva){
    const p = 0.95 - defenderEva / (defenderEva + attackerAgi * 2 + 20);
    return Math.min(0.95, Math.max(0.30, p));
}

function monsterFor(floor, diff, cfg){
    const m = cfg.dungeon.monster;
    const mult = cfg.dungeon.difficulty[diff] * (1 + cfg.dungeon.floorGrowth * (floor - 1));
    const stats = {};
    STATS.forEach(function(s){ stats[s] = Math.round(m[s] * mult); });
    const unit = deriveUnit(stats, m.dmg, [], cfg);
    if (floor === cfg.dungeon.floors){
        unit.maxHp *= cfg.dungeon.bossHp;
        unit.hp = unit.maxHp;
    }
    return unit;
}

function attack(rng, att, def, mult, round, stats){
    let total = 0;
    const hits = mult.hits || 1;
    for (let h = 0; h < hits; h++){
        if (rng() < hitChance(att.agi, def.eva * (def.evaMult || 1))){
            let dmg = att.atk * (mult.mult || 1) * (att.atkMult || 1) * (0.9 + rng() * 0.2) - def.def * 0.5;
            dmg = Math.max(1, dmg) * (def.dmgTaken || 1);
            if (def.shield){
                const absorbed = Math.min(def.shield, dmg);
                def.shield -= absorbed;
                dmg -= absorbed;
            }
            dmg = Math.round(dmg);
            def.hp -= dmg;
            total += dmg;
        }
    }
    return total;
}

function heroTurn(rng, hero, mon, round){
    // passive and triggered skills
    let mult = { mult: 1, hits: 1 };
    hero.atkMult = 1;
    hero.skills.forEach(function(s){
        if (s.every && round % s.every === 0){ mult = { mult: s.mult || 1, hits: s.hits || 1 }; }
        if (s.first && round <= s.first){ mult = { mult: 2, hits: 1 }; }
        if (s.atkMult && s.hpBelow && hero.hp < hero.maxHp * s.hpBelow){ hero.atkMult = s.atkMult; }
        if (s.heal && s.hpBelow && hero.hp < hero.maxHp * s.hpBelow && !(s.once && s.used)){
            hero.hp = Math.min(hero.maxHp, hero.hp + Math.round(hero.maxHp * s.heal));
            s.used = true;
        }
        if (s.shield && s.hpBelow && hero.hp < hero.maxHp * s.hpBelow && !(s.once && s.used)){
            hero.shield = Math.round(hero.maxHp * s.shield);
            s.used = true;
        }
        if (s.regen){ hero.hp = Math.min(hero.maxHp, hero.hp + Math.round(hero.maxHp * s.regen)); }
    });
    return attack(rng, hero, mon, mult, round);
}

// snapshot: { cls, stats, skills }. Returns { floors: [...], cleared }.
export function simulateRun(snapshot, diff, seed, cfg = config){
    const rng = makeRng(seed);
    const cls = cfg.classes[snapshot.cls];
    const hero = deriveUnit(snapshot.stats, cls.dmg, snapshot.skills, cfg);
    hero.skills.forEach(function(s){
        if (s.dmgTaken){ hero.dmgTaken = (hero.dmgTaken || 1) * s.dmgTaken; }
        if (s.evaMult){ hero.evaMult = s.evaMult; }
    });
    const floors = [];
    for (let f = 1; f <= cfg.dungeon.floors; f++){
        if (f > 1){
            hero.hp = Math.min(hero.maxHp, hero.hp + Math.round(hero.maxHp * cfg.dungeon.floorHeal));
        }
        hero.skills.forEach(s => { s.used = false; });
        const mon = monsterFor(f, diff, cfg);
        let dealt = 0, taken = 0, round = 0;
        while (round < cfg.dungeon.maxRounds && hero.hp > 0 && mon.hp > 0){
            round++;
            const heroFirst = hero.agi >= mon.agi;
            if (heroFirst){
                dealt += heroTurn(rng, hero, mon, round);
                if (mon.hp > 0){ taken += attack(rng, mon, hero, {}, round); }
            }
            else {
                taken += attack(rng, mon, hero, {}, round);
                if (hero.hp > 0){ dealt += heroTurn(rng, hero, mon, round); }
            }
        }
        const win = mon.hp <= 0 && hero.hp > 0;
        floors.push({ floor: f, win, rounds: round, dealt, taken, hpLeft: Math.max(0, hero.hp), boss: f === cfg.dungeon.floors });
        if (!win){ break; }
    }
    return { floors, cleared: floors.length === cfg.dungeon.floors && floors[floors.length - 1].win };
}

// ---- Rewards ----

// Returns the rewards for floors that were won. `dailyCoins` is what was already earned today.
export function runRewards(result, diff, { dailyCoins = 0, clearedToday = false } = {}, cfg = config){
    const m = cfg.dungeon.difficulty[diff];
    const r = cfg.rewards;
    const out = { coins: 0, train: 0, arcane: 0, proof: 0, firstClear: false };
    result.floors.forEach(function(f){
        if (!f.win){ return; }
        out.coins += r.floorCoins * m;
        out.train += r.floorTrain * m;
        if (m >= cfg.dungeon.difficulty[r.arcaneFrom]){ out.arcane += 1; }
        if (f.boss){
            out.coins += r.bossCoins * m;
            out.proof += r.bossProof;
        }
    });
    if (result.cleared && !clearedToday){
        out.coins += r.firstClear;
        out.firstClear = true;
    }
    out.coins = Math.max(0, Math.min(out.coins, r.dailyCap - dailyCoins));
    return out;
}

// ---- Dates for daily / weekly limits ----

export function dayKey(date){
    const y = date.getFullYear(), m = date.getMonth() + 1, d = date.getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function weekKey(date){
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
    return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// Taiwan time (UTC+8) keys shared by the server and the client: days start 00:00, weeks start Monday.
const TW_OFFSET = 8 * 3600000;

export function dayKeyTW(t){
    const d = new Date(t + TW_OFFSET);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function weekKeyTW(t){
    const s = new Date(t + TW_OFFSET);
    return weekKey(new Date(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()));
}
