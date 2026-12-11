// Game side of the phase 4a balance table (SD 4a section 8): the last downloaded version is cached in
// localStorage (server state, so it is not part of the save) and applied before anything reads `config`.
import { validate, applyBalance, appliedBalance } from './balance.js';

const KEY = 'dungeonBalance';

function storage(){
    try { return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null; }
    catch (e){ return null; }
}

// Applies the cached version. A broken cache falls back to the defaults (NFR-3).
export function loadCachedBalance(){
    try {
        const s = storage();
        const raw = s && s.getItem(KEY);
        if (!raw){ return appliedBalance(); }
        const c = JSON.parse(raw);
        return applyBalance(validate(c.overrides, { strict: false }), Number(c.ver) || 0);
    }
    catch (e){
        console.error('dungeon balance cache', e);
        return applyBalance({}, 0);
    }
}

// Stores and applies a version downloaded from the server.
export function storeBalance(ver, overrides){
    const clean = validate(overrides, { strict: false });
    try {
        const s = storage();
        if (s){ s.setItem(KEY, JSON.stringify({ ver, overrides: clean })); }
    }
    catch (e){ /* private mode: keep it in memory only */ }
    return applyBalance(clean, ver);
}

loadCachedBalance();
