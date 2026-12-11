import { config, STATS } from '../../src/dungeon/config.js';
import { statCaps } from '../../src/dungeon/core.js';
import { ApiError } from './util.js';

// Caps follow the balance table, so they are recomputed when it changes (phase 4a SV-BAL-19).
let capsFor = null, caps = null;
function currentCaps(){
    const key = JSON.stringify([config.classes, config.classBase, config.classMaxLevel, config.rarity, config.relicSlots, config.achievement]);
    if (key !== capsFor){ capsFor = key; caps = statCaps(); }
    return caps;
}

// Sanity checks on the hero snapshot: class, skills and per-stat caps (phase 3 SD section 7).
export function validateSnapshot(s){
    if (!s || typeof s !== 'object'){ throw new ApiError(400, 'snapshot_invalid'); }
    const cls = config.classes[s.cls];
    if (!cls){ throw new ApiError(400, 'snapshot_invalid'); }
    const skills = Array.isArray(s.skills) ? s.skills : [];
    if (skills.length > cls.skills.length || skills.some(k => !cls.skills.includes(k))){ throw new ApiError(400, 'snapshot_invalid'); }
    const stats = {};
    const CAPS = currentCaps();
    for (const k of STATS){
        const v = s.stats && s.stats[k];
        if (!Number.isInteger(v) || v < 0 || v > CAPS[k]){ throw new ApiError(400, 'snapshot_invalid'); }
        stats[k] = v;
    }
    const out = { cls: s.cls, stats, skills: [...new Set(skills)] };
    if (s.lv !== undefined){
        if (!Number.isInteger(s.lv) || s.lv < 1 || s.lv > config.classMaxLevel){ throw new ApiError(400, 'snapshot_invalid'); }
        out.lv = s.lv;
    }
    return out;
}

export function validateName(name){
    if (typeof name !== 'string'){ throw new ApiError(400, 'name_invalid'); }
    const n = name.trim();
    const len = [...n].length;
    if (len < 2 || len > 16){ throw new ApiError(400, 'name_invalid'); }
    return n;
}
