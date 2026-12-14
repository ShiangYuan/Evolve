// Pure dungeon calculations. Nothing in this file may read or write the game's `global` object (SA NFR-3).
import { config, STATS } from './config.js';
import { makeRng, rangeInt, pick, hashSeed } from './rng.js';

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

export function partyBonus(members, cfg = config){
    return 1 + cfg.party.bonusPerMember * (members - 1);
}

// Upper bound for each snapshot stat (SD section 7): best class at max level, every relic slot full of
// top-rarity affixes on the same stat, and the full achievement bonus.
export function statCaps(cfg = config){
    const top = cfg.rarity[Math.max(...Object.keys(cfg.rarity).map(Number))];
    const relic = cfg.relicSlots.max * top.affixes * top.range[1];
    const out = {};
    STATS.forEach(function(s){
        let best = 0;
        Object.keys(cfg.classes).forEach(function(c){ best = Math.max(best, classStats(c, cfg.classMaxLevel, cfg)[s]); });
        out[s] = Math.floor((best + relic) * (1 + cfg.achievement.cap));
    });
    return out;
}

// ---- Rewards ----

// Materials and coins are whole numbers; old saves and runs may still hold float drift such as
// 13.899999999999999, so anything shown to the player goes through this.
export function wholeAmount(v){
    return Math.round(Number(v) || 0);
}

// Rewards of one member for the floors that were won (SD 4b section 6, SD 4c section 5). A floor where this
// member was lucky pays double; the daily first clear never doubles. A theme multiplies training manuals and
// arcane dust and may drop dust from an easier difficulty. `bonus` is the party bonus, applied after doubling
// and before the daily coin cap. Fractions are rounded down once, at the end. `dailyCoins` is what was
// already earned today.
export function runRewards(result, slot, diff, { dailyCoins = 0, clearedToday = false, bonus = 1 } = {}, cfg = config){
    const m = cfg.dungeon.difficulty[diff];
    const r = cfg.rewards;
    const theme = result.theme && cfg.themes ? cfg.themes[result.theme] : null;
    const tb = theme && theme.bonus ? theme.bonus : {};
    const trainX = tb.train !== undefined ? tb.train : 1, arcaneX = tb.arcane !== undefined ? tb.arcane : 1;
    const arcaneFrom = theme && theme.arcaneFrom ? theme.arcaneFrom : r.arcaneFrom;
    const fromM = cfg.dungeon.difficulty[arcaneFrom] !== undefined ? cfg.dungeon.difficulty[arcaneFrom] : cfg.dungeon.difficulty[r.arcaneFrom];
    const out = { coins: 0, train: 0, arcane: 0, proof: 0, firstClear: false, doubled: 0 };
    result.floors.forEach(function(f){
        if (!f.win){ return; }
        const hero = f.heroes && f.heroes[slot];
        const x = hero && hero.lucky ? 2 : 1;
        if (x > 1){ out.doubled++; }
        out.coins += r.floorCoins * m * x;
        out.train += r.floorTrain * m * trainX * x;
        if (m >= fromM){ out.arcane += arcaneX * x; }
        if (f.boss){
            out.coins += r.bossCoins * m * x;
            out.proof += r.bossProof * x;
        }
    });
    if (result.cleared && !clearedToday){
        out.coins += r.firstClear;
        out.firstClear = true;
    }
    const pct = Math.round(bonus * 100);
    ['coins', 'train', 'arcane', 'proof'].forEach(k => { out[k] = Math.floor(out[k] * pct / 100 + 1e-9); });
    out.coins = Math.max(0, Math.min(out.coins, r.dailyCap - dailyCoins));
    return out;
}

// ---- Weekly rotating shop (SD 4c section 6.3) ----

// The items on sale in a week: the pinned list when every item of it is still in the pool, otherwise
// `rotation.count` items drawn by weight without repeats from a seed made of the week.
export function weekRotation(week, cfg = config, pinned = null){
    const pool = (cfg.rotation && cfg.rotation.pool) || {};
    if (Array.isArray(pinned) && pinned.length && pinned.every(id => pool[id])){ return pinned.slice(); }
    const rng = makeRng(hashSeed('rotation', week));
    const left = Object.keys(pool).filter(id => (pool[id].weight || 0) > 0);
    const out = [];
    const count = Math.max(0, Math.floor(cfg.rotation ? cfg.rotation.count : 0));
    while (out.length < count && left.length){
        const total = left.reduce((a, id) => a + pool[id].weight, 0);
        let x = rng() * total, idx = left.length - 1;
        for (let i = 0; i < left.length; i++){
            x -= pool[left[i]].weight;
            if (x < 0){ idx = i; break; }
        }
        out.push(left.splice(idx, 1)[0]);
    }
    return out;
}

// Monday 00:00 Taipei time after `t` (when the next rotation happens).
export function nextWeekStartTW(t){
    const s = new Date(t + TW_OFFSET);
    const day = s.getUTCDay() || 7;
    const monday = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + 8 - day);
    return monday - TW_OFFSET;
}

// Relic reroll ticket (SD 4c section 7.2): every affix keeps its stat and gets a new value in its rarity range.
export function rerollRelic(relic, seed, cfg = config){
    const rng = makeRng(seed);
    const rar = cfg.rarity[relic.rarity];
    return {
        ...relic,
        affixes: relic.affixes.map(a => ({ s: a.s, v: rangeInt(rng, rar.range[0], rar.range[1]) }))
    };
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
