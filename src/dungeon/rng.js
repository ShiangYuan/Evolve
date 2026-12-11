// Small deterministic PRNG for the dungeon system. Never use Math.random here (SA NFR-5).

export function hashSeed(...parts){
    let h = 2166136261 >>> 0;
    const str = parts.map(p => String(p)).join('|');
    for (let i = 0; i < str.length; i++){
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
}

export function makeRng(seed){
    let a = (seed >>> 0) || 0x9e3779b9;
    return function(){
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function rangeInt(rng, min, max){
    return min + Math.floor(rng() * (max - min + 1));
}

export function pick(rng, list){
    return list[Math.floor(rng() * list.length)];
}
