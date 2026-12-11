// Phase 4a simulator (SD 4a section 9): builds hero snapshots from a few inputs and runs many seeded party
// fights with a given config. Pure; the admin page calls it in chunks so the page stays responsive.
import { STATS } from './config.js';
import { finalStats, simulateParty, runRewards, partyBonus } from './core.js';

export const PRESETS = {
    rookie: { label: '新手單人', heroes: [{ cls: 'warrior', lv: 5, relic: 0, ach: 0 }] },
    veteran: { label: '老手單人', heroes: [{ cls: 'knight', lv: 20, relic: 20, ach: 10 }] },
    mixed: { label: '新手＋老手', heroes: [{ cls: 'warrior', lv: 5, relic: 0, ach: 0 }, { cls: 'knight', lv: 20, relic: 20, ach: 10 }] },
    vets: { label: '老手＋老手', heroes: [{ cls: 'knight', lv: 20, relic: 20, ach: 10 }, { cls: 'priest', lv: 20, relic: 20, ach: 10 }] },
    full: {
        label: '4 人滿級',
        heroes: ['knight', 'priest', 'elementalist', 'archer'].map(cls => ({ cls, lv: 20, relic: 40, ach: 30 }))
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
    return {
        runs: 0, cleared: 0, floors: 0, rounds: 0, downs: 0,
        floorWins: new Array(cfg.dungeon.floors).fill(0),
        rewards: { coins: 0, train: 0, arcane: 0, proof: 0 },
        snaps: input.heroes.map(h => simHero(h, cfg))
    };
}

// Runs seeds [from, to) into `acc`. Seeds are 1..N so two configs are compared on the same fights.
export function simChunk(acc, input, cfg, from, to){
    const bonus = partyBonus(acc.snaps.length, cfg);
    for (let seed = from; seed < to; seed++){
        const r = simulateParty(acc.snaps, input.diff, seed, cfg);
        acc.runs++;
        if (r.cleared){ acc.cleared++; }
        r.floors.forEach((f, i) => {
            acc.rounds += f.rounds;
            if (f.win){ acc.floors++; acc.floorWins[i]++; }
            f.heroes.forEach(h => { if (h.down){ acc.downs++; } });
        });
        const rw = runRewards(r, input.diff, { bonus, dailyCoins: 0, clearedToday: true }, cfg);
        Object.keys(acc.rewards).forEach(k => { acc.rewards[k] += rw[k]; });
    }
    return acc;
}

export function simSummary(acc){
    const n = acc.runs || 1;
    const rewards = {};
    Object.keys(acc.rewards).forEach(k => { rewards[k] = acc.rewards[k] / n; });
    return {
        runs: acc.runs,
        clearRate: acc.cleared / n,
        avgFloors: acc.floors / n,
        avgRounds: acc.rounds / n,
        floorWinRate: acc.floorWins.map(w => w / n),
        avgDowns: acc.downs / n,
        rewards
    };
}

export function runSim(input, cfg){
    const acc = newAcc(input, cfg);
    simChunk(acc, input, cfg, 1, 1 + input.runs);
    return simSummary(acc);
}
