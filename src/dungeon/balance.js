// Phase 4a balance table (SD 4a section 4): the server stores sparse overrides ({ path: value }) over the
// defaults in config.js. Pure functions shared by the game, the server and the admin page.
import { config } from './config.js';
import { FIELDS, GROUPS, ENUMS, EXCLUDE, NAMES } from './balance-meta.js';

function clone(v){
    return JSON.parse(JSON.stringify(v));
}

export const DEFAULTS = clone(config);

export function matchPath(pattern, path){
    const p = pattern.split('.'), s = path.split('.');
    if (p[p.length - 1] === '**'){
        return s.length >= p.length - 1 && p.slice(0, -1).every((seg, i) => seg === '*' || seg === s[i]);
    }
    return p.length === s.length && p.every((seg, i) => seg === '*' || seg === s[i]);
}

function wildcards(pattern, path){
    const p = pattern.split('.'), s = path.split('.');
    return p.map((seg, i) => (seg === '*' ? s[i] : null)).filter(v => v !== null);
}

function getPath(obj, path){
    return path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
}

function setPath(obj, path, value){
    const keys = path.split('.');
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++){ o = o[keys[i]]; }
    o[keys[keys.length - 1]] = value;
}

function metaFor(path){
    let found = null, groupId = null;
    Object.keys(FIELDS).forEach(pattern => {
        if (!found && matchPath(pattern, path)){ found = { pattern, ...FIELDS[pattern] }; }
    });
    for (const g of GROUPS){
        if (g.paths.some(p => matchPath(p, path))){ groupId = g.id; break; }
    }
    return { found, groupId };
}

let fieldCache = null;

// Every tunable field: numbers and booleans in the defaults, plus strings that have options (SD 4.1).
export function listFields(){
    if (fieldCache){ return fieldCache; }
    const out = [];
    (function walk(v, path){
        if (path && EXCLUDE.some(p => matchPath(p, path))){ return; }
        if (v !== null && typeof v === 'object'){
            Object.keys(v).forEach(k => walk(v[k], path ? `${path}.${k}` : k));
            return;
        }
        const enumKey = Object.keys(ENUMS).find(p => matchPath(p, path));
        let type;
        if (typeof v === 'number'){ type = 'number'; }
        else if (typeof v === 'boolean'){ type = 'bool'; }
        else if (typeof v === 'string' && enumKey){ type = 'enum'; }
        else { return; }
        const { found, groupId } = metaFor(path);
        const m = found || {};
        let label = m.label || path;
        const args = found ? wildcards(found.pattern, path) : [];
        args.forEach((a, i) => { label = label.replace(`{${i + 1}}`, nameOf(a)); });
        out.push({
            path, type, def: v, group: groupId || 'other', label,
            unit: m.unit || '', scale: m.scale || 1, int: !!m.int,
            min: m.min !== undefined ? m.min : 0, max: m.max !== undefined ? m.max : 1000000,
            options: type === 'enum' ? ENUMS[enumKey]() : null
        });
    })(DEFAULTS, '');
    fieldCache = out;
    return out;
}

export function fieldMap(){
    const m = {};
    listFields().forEach(f => { m[f.path] = f; });
    return m;
}

function nameOf(id){
    return NAMES[id] || id;
}

function checkValue(f, v){
    if (f.type === 'bool'){ return typeof v === 'boolean' ? null : 'type'; }
    if (f.type === 'enum'){ return f.options.includes(v) ? null : 'option'; }
    if (typeof v !== 'number' || !Number.isFinite(v)){ return 'type'; }
    if (f.int && !Number.isInteger(v)){ return 'int'; }
    if (v < f.min){ return 'min'; }
    if (v > f.max){ return 'max'; }
    return null;
}

// Rules that span several fields (SD 4.3). `cfg` is a merged config.
function crossErrors(cfg){
    const errs = [];
    for (let i = 1; i < cfg.caps.length; i++){
        if (cfg.caps[i] <= cfg.caps[i - 1]){ errs.push({ path: `caps.${i}`, code: 'caps_order' }); }
    }
    Object.keys(cfg.rarity).forEach(k => {
        if (cfg.rarity[k].range[0] > cfg.rarity[k].range[1]){ errs.push({ path: `rarity.${k}.range.0`, code: 'range_order' }); }
    });
    cfg.skillLevels.forEach((lv, i) => {
        if ((i > 0 && lv <= cfg.skillLevels[i - 1]) || lv > cfg.classMaxLevel){ errs.push({ path: `skillLevels.${i}`, code: 'skill_levels' }); }
    });
    if (cfg.promote.classLevel > cfg.classMaxLevel){ errs.push({ path: 'promote.classLevel', code: 'promote_level' }); }
    if (!Number.isInteger(cfg.party.maxMembers) || cfg.party.maxMembers < 1 || cfg.party.maxMembers > 4){
        errs.push({ path: 'party.maxMembers', code: 'max_members' });
    }
    Object.keys(cfg.dungeon.difficulty).forEach(k => {
        if (!(cfg.dungeon.difficulty[k] > 0)){ errs.push({ path: `dungeon.difficulty.${k}`, code: 'difficulty_zero' }); }
    });
    return errs;
}

// Strict: returns [{ path, code }] (empty when valid). Lenient: returns the overrides with every unknown or
// invalid field dropped, and never throws (NFR-3).
export function validate(overrides, { strict = true } = {}){
    const fields = fieldMap();
    const errs = [];
    const clean = {};
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)){
        return strict ? [{ path: '', code: 'type' }] : {};
    }
    Object.keys(overrides).forEach(path => {
        const f = fields[path];
        if (!f){ errs.push({ path, code: 'unknown' }); return; }
        const code = checkValue(f, overrides[path]);
        if (code){ errs.push({ path, code }); return; }
        clean[path] = overrides[path];
    });
    let cross = [];
    try { cross = crossErrors(merge(clean)); }
    catch (e){ cross = [{ path: '', code: 'type' }]; }
    if (strict){ return errs.concat(cross); }
    cross.forEach(e => { delete clean[e.path]; });
    return crossErrors(merge(clean)).length ? {} : clean;
}

// A new full config: defaults plus overrides. Does not touch the shared `config`.
export function merge(overrides){
    const out = clone(DEFAULTS);
    Object.keys(overrides || {}).forEach(path => {
        if (getPath(out, path) !== undefined){ setPath(out, path, overrides[path]); }
    });
    return out;
}

function valueOf(overrides, path){
    return overrides && Object.prototype.hasOwnProperty.call(overrides, path) ? overrides[path] : getPath(DEFAULTS, path);
}

// [{ path, from, to }] with effective (merged) values, in field order.
export function diff(fromOverrides, toOverrides){
    const paths = new Set(Object.keys(fromOverrides || {}).concat(Object.keys(toOverrides || {})));
    const order = listFields().map(f => f.path);
    return [...paths].sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .map(path => ({ path, from: valueOf(fromOverrides, path), to: valueOf(toOverrides, path) }))
        .filter(d => d.from !== d.to);
}

// Drops overrides equal to the default, so stored versions stay minimal.
export function compact(overrides){
    const out = {};
    Object.keys(overrides || {}).forEach(p => {
        if (overrides[p] !== getPath(DEFAULTS, p)){ out[p] = overrides[p]; }
    });
    return out;
}

// Converts a full config (e.g. an imported file) into overrides against the defaults.
export function fromFull(full){
    const out = {};
    listFields().forEach(f => {
        const v = getPath(full, f.path);
        if (v !== undefined && v !== f.def){ out[f.path] = v; }
    });
    return out;
}

function writeInto(target, src){
    Object.keys(src).forEach(k => {
        if (src[k] !== null && typeof src[k] === 'object' && target[k] !== null && typeof target[k] === 'object'){
            writeInto(target[k], src[k]);
        }
        else {
            target[k] = src[k];
        }
    });
}

let applied = { ver: 0, overrides: {} };

// Writes defaults + overrides into the shared `config` in place. Sub-objects keep their identity, because
// modules hold references such as `const P = config.party`.
export function applyBalance(overrides, ver = 0){
    writeInto(config, merge(overrides));
    applied = { ver, overrides: { ...(overrides || {}) } };
    return applied;
}

export function appliedBalance(){
    return applied;
}

function hashString(s){
    let h = 2166136261;
    for (let i = 0; i < s.length; i++){
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
}

export function defaultsHash(){
    return hashString(JSON.stringify(DEFAULTS));
}

export function groups(){
    return GROUPS.concat([{ id: 'other', label: '其他', paths: [] }]);
}
