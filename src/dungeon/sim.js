// Balance simulator (SD 4a section 9, SD 4b section 8): builds hero snapshots from a few inputs and runs many
// seeded expeditions with a given config. Pure; the admin page calls it in chunks so the page stays responsive.
import { STATS } from './config.js';
import { finalStats, runRewards, partyBonus } from './core.js';
import { simulateExpedition, roles } from './combat.js';

export const PRESETS = {
    rookie: { label: '新手單人', heroes: [{ cls: 'warrior', lv: 5, relic: 0, ach: 0 }] },
    veteran: { label: '老手單人', heroes: [{ cls: 'knight', lv: 20, relic: 20, ach: 10 }] },
    mixed: { label: '新手＋老手', heroes: [{ cls: 'warrior', lv: 5, relic: 0, ach: 0 }, { cls: 'knight', lv: 20, relic: 20, ach: 10 }] },
    vets: { label: '老手＋老手', heroes: [{ cls: 'knight', lv: 20, relic: 20, ach: 10 }, { cls: 'priest', lv: 20, relic: 20, ach: 10 }] },
    full: {
        label: '4 人滿級',
        heroes: ['knight', 'priest', 'elementalist', 'archer'].map(cls => ({ cls, lv: 20, relic: 40, ach: 30 }))
    },
    // Phase 4c.
    summoner: { label: '召喚師單人', heroes: [{ cls: 'summoner', lv: 20, relic: 20, ach: 10 }] },
    bard4: {
        label: '4 人含吟遊詩人',
        heroes: ['knight', 'priest', 'elementalist', 'bard'].map(cls => ({ cls, lv: 20, relic: 40, ach: 30 }))
    }
};

// h: { cls, lv, relic (flat bonus to every stat), ach (percent) }. Skills unlocked by class level are learned.
export function simHero(h, cfg){
    const lv = Math.max(1, Math.min(cfg.classMaxLevel, Math.floor(h.lv)));
    const relic = { affixes: STATS.map(s => ({ s, v: Math.max(0, Math.floor(h.relic || 0)) })) };
    const ach = Math.max(0, (h.ach || 0) / 100);
    const skills = cfg.classes[h.cls].skills.filter((id, i) => lv >= cfg.skillLevels[i]);
    return { cls: h.cls, lv, skills, stats: finalStats(h.cls, lv, [relic], ach, cfg) };
}

export function newAcc(input, cfg){
    const n = cfg.dungeon.floors;
    return {
        runs: 0, cleared: 0, floors: 0, downs: 0, ms: 0, doubled: 0, bossFights: 0, regen: 0, erupt: 0,
        floorWins: new Array(n).fill(0),
        floorTimes: Array.from({ length: n }, () => ({ n: 0, move: 0, kill: 0, rest: 0 })),
        rewards: { coins: 0, train: 0, arcane: 0, proof: 0 },
        snaps: input.heroes.map(h => simHero(h, cfg))
    };
}

// Runs seeds [from, to) into `acc`. Seeds are 1..N so two configs are compared on the same fights.
// Rewards are per member on average (lucky doubling differs per member), without the daily first clear and cap.
export function simChunk(acc, input, cfg, from, to){
    const members = acc.snaps.length;
    const bonus = partyBonus(members, cfg);
    const open = { bonus, dailyCoins: -1e12, clearedToday: true };
    for (let seed = from; seed < to; seed++){
        const r = simulateExpedition(acc.snaps, input.diff, seed, cfg, { theme: input.theme || 'random' });
        acc.runs++;
        acc.ms += r.totalMs;
        if (r.cleared){ acc.cleared++; }
        r.floors.forEach((f, i) => {
            if (f.win){ acc.floors++; acc.floorWins[i]++; }
            const t = acc.floorTimes[i];
            t.n++; t.move += f.move; t.kill += f.kill; t.rest += f.rest;
            f.heroes.forEach(h => { if (h.down){ acc.downs++; } });
            if (f.mech){
                acc.bossFights++;
                acc.regen += f.mech.regen || 0;
                acc.erupt += f.mech.erupt || 0;
            }
        });
        for (let slot = 0; slot < members; slot++){
            const rw = runRewards(r, slot, input.diff, open, cfg);
            Object.keys(acc.rewards).forEach(k => { acc.rewards[k] += rw[k] / members; });
            acc.doubled += rw.doubled / members;
        }
    }
    return acc;
}

export function simSummary(acc, cfg){
    const n = acc.runs || 1;
    const rewards = {};
    Object.keys(acc.rewards).forEach(k => { rewards[k] = acc.rewards[k] / n; });
    const avgMs = acc.ms / n;
    return {
        runs: acc.runs,
        clearRate: acc.cleared / n,
        avgFloors: acc.floors / n,
        floorWinRate: acc.floorWins.map(w => w / n),
        avgDowns: acc.downs / n,
        avgMinutes: avgMs / 60000,
        floorTimes: acc.floorTimes.map(t => t.n ? { move: t.move / t.n, kill: t.kill / t.n, rest: t.rest / t.n } : null),
        coinsPerHour: avgMs > 0 ? rewards.coins / (avgMs / 3600000) : 0,
        trainPerHour: avgMs > 0 ? rewards.train / (avgMs / 3600000) : 0,
        arcanePerHour: avgMs > 0 ? rewards.arcane / (avgMs / 3600000) : 0,
        bossFights: acc.bossFights / n,
        avgRegen: acc.bossFights ? acc.regen / acc.bossFights : 0,
        avgErupt: acc.bossFights ? acc.erupt / acc.bossFights : 0,
        avgDoubled: acc.doubled / n,
        roles: cfg ? [...new Set(acc.snaps.flatMap(s => roles(s, cfg)))] : [],
        rewards
    };
}

export function runSim(input, cfg){
    const acc = newAcc(input, cfg);
    simChunk(acc, input, cfg, 1, 1 + input.runs);
    return simSummary(acc, cfg);
}
