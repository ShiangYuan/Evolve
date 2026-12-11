import { config, STATS } from '../../src/dungeon/config.js';
import { ApiError } from './util.js';

// Simple sanity checks on the hero snapshot (SD section 10). Full stat caps come in phase 3.
export function validateSnapshot(s){
    if (!s || typeof s !== 'object'){ throw new ApiError(400, 'snapshot_invalid'); }
    const cls = config.classes[s.cls];
    if (!cls){ throw new ApiError(400, 'snapshot_invalid'); }
    const skills = Array.isArray(s.skills) ? s.skills : [];
    if (skills.length > cls.skills.length || skills.some(k => !cls.skills.includes(k))){ throw new ApiError(400, 'snapshot_invalid'); }
    const stats = {};
    for (const k of STATS){
        const v = s.stats && s.stats[k];
        if (!Number.isInteger(v) || v < 0 || v > config.server.snapshotStatMax){ throw new ApiError(400, 'snapshot_invalid'); }
        stats[k] = v;
    }
    return { cls: s.cls, stats, skills: [...new Set(skills)] };
}

export function validateName(name){
    if (typeof name !== 'string'){ throw new ApiError(400, 'name_invalid'); }
    const n = name.trim();
    const len = [...n].length;
    if (len < 2 || len > 16){ throw new ApiError(400, 'name_invalid'); }
    return n;
}
