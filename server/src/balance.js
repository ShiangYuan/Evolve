// Balance table versions (phase 4a SD sections 5 to 7). Mixed into the Ledger class.
import { validate, merge, diff, compact, applyBalance, defaultsHash } from '../../src/dungeon/balance.js';
import { ApiError, json } from './util.js';

export const BALANCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS balance_versions (
  ver INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, note TEXT NOT NULL, overrides TEXT NOT NULL,
  changes TEXT NOT NULL, restored_from INTEGER);
`;

const MAX_BYTES = 65536;
const MAX_NOTE = 200;
const CACHE = 8;

export const balanceMethods = {
    // schema_version 3 -> 4: rooms remember the balance version and floor time they launched with.
    migrateBalance(){
        if (this.setting('schema_version', 2) >= 4){ return; }
        this.ctx.storage.transactionSync(() => {
            const cols = this.rows('PRAGMA table_info(rooms)').map(c => c.name);
            if (!cols.includes('balance_ver')){ this.sql.exec('ALTER TABLE rooms ADD COLUMN balance_ver INTEGER NOT NULL DEFAULT 0'); }
            if (!cols.includes('floor_ms')){ this.sql.exec('ALTER TABLE rooms ADD COLUMN floor_ms INTEGER'); }
            this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', '4') ON CONFLICT (key) DO UPDATE SET value = '4'");
        });
    },

    // The Ledger is the only instance, so the version kept in memory is authoritative (SD 6.1).
    loadBalance(){
        const r = this.row('SELECT ver, overrides, created_at FROM balance_versions ORDER BY ver DESC LIMIT 1');
        this.useBalance(r ? r.ver : 0, r ? JSON.parse(r.overrides) : {}, r ? r.created_at : null);
    },

    useBalance(ver, overrides, updatedAt){
        const clean = validate(overrides, { strict: false });
        if (Object.keys(clean).length !== Object.keys(overrides).length){
            console.warn('balance', ver, 'has fields this build does not accept; they are ignored');
        }
        applyBalance(clean, ver);
        this.balance = { ver, overrides: clean, updatedAt };
        this.balanceCache = new Map([[ver, merge(clean)]]);
    },

    // The full config of a stored version, for settling rooms that launched with it (SD 6.2).
    cfgFor(ver){
        ver = ver || 0;
        if (!this.balanceCache){ this.balanceCache = new Map(); }
        if (this.balanceCache.has(ver)){ return this.balanceCache.get(ver); }
        let overrides = {};
        if (ver > 0){
            const r = this.row('SELECT overrides FROM balance_versions WHERE ver = ?', ver);
            overrides = r ? validate(JSON.parse(r.overrides), { strict: false }) : {};
        }
        const cfg = merge(overrides);
        if (this.balanceCache.size >= CACHE){ this.balanceCache.delete(this.balanceCache.keys().next().value); }
        this.balanceCache.set(ver, cfg);
        return cfg;
    },

    versionOverrides(ver){
        if (ver === 0){ return {}; }
        const r = this.row('SELECT overrides FROM balance_versions WHERE ver = ?', ver);
        if (!r){ throw new ApiError(404, 'version_not_found'); }
        return JSON.parse(r.overrides);
    },

    publicBalance(url){
        const have = url.searchParams.get('have');
        if (have !== null && Number(have) === this.balance.ver){ return { ver: this.balance.ver }; }
        return { ver: this.balance.ver, overrides: this.balance.overrides };
    },

    writeVersion(overrides, note, now, restoredFrom){
        if (typeof note !== 'string' || !note.trim()){ throw new ApiError(400, 'note_required'); }
        if (note.length > MAX_NOTE){ throw new ApiError(400, 'note_too_long'); }
        if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)){ throw new ApiError(400, 'balance_invalid'); }
        if (JSON.stringify(overrides).length > MAX_BYTES){ throw new ApiError(400, 'balance_too_large'); }
        const errors = validate(overrides);
        if (errors.length){
            const e = new ApiError(400, 'balance_invalid');
            e.extra = { errors };
            throw e;
        }
        const clean = compact(overrides);
        const changes = diff(this.balance.overrides, clean);
        if (!changes.length){ throw new ApiError(400, 'balance_unchanged'); }
        const ver = this.balance.ver + 1;
        this.sql.exec('INSERT INTO balance_versions (ver, created_at, note, overrides, changes, restored_from) VALUES (?, ?, ?, ?, ?, ?)',
            ver, now, note.trim(), JSON.stringify(clean), JSON.stringify(changes), restoredFrom === undefined ? null : restoredFrom);
        this.useBalance(ver, clean, now);
        this.pushBalance();
        return { ver, changes };
    },

    checkBase(base){
        if (Number(base) !== this.balance.ver){
            const e = new ApiError(409, 'balance_conflict');
            e.extra = { ver: this.balance.ver };
            throw e;
        }
    },

    // Every open socket learns the new version and fetches it (SD 6.3).
    pushBalance(){
        const msg = JSON.stringify({ type: 'balance', ver: this.balance.ver });
        this.ctx.getWebSockets().forEach(ws => { try { ws.send(msg); } catch (e) { /* closed */ } });
    },

    adminBalance(method, path, url, body, now){
        if (method === 'GET' && path === '/admin/balance'){
            return json({ ...this.balance, defaultsHash: defaultsHash() });
        }
        if (method === 'PUT' && path === '/admin/balance'){
            this.checkBase(body.base);
            return json(this.writeVersion(body.overrides, body.note, now));
        }
        if (method === 'GET' && path === '/admin/balance/history'){
            const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
            const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
            const list = this.rows('SELECT ver, created_at, note, changes, restored_from FROM balance_versions WHERE ver < ? ORDER BY ver DESC LIMIT ?', before, limit)
                .map(r => ({ ver: r.ver, created_at: r.created_at, note: r.note, changed: JSON.parse(r.changes).length, restored_from: r.restored_from }));
            return json({ ver: this.balance.ver, versions: list });
        }
        const vm = /^\/admin\/balance\/(\d+)(\/restore)?$/.exec(path);
        if (vm){
            const ver = Number(vm[1]);
            if (method === 'GET' && !vm[2]){
                if (ver === 0){ return json({ ver: 0, created_at: null, note: '程式預設值', overrides: {}, changes: [], restored_from: null }); }
                const r = this.row('SELECT * FROM balance_versions WHERE ver = ?', ver);
                if (!r){ throw new ApiError(404, 'version_not_found'); }
                return json({ ...r, overrides: JSON.parse(r.overrides), changes: JSON.parse(r.changes) });
            }
            if (method === 'POST' && vm[2]){
                this.checkBase(body.base);
                const target = this.versionOverrides(ver);
                return json(this.writeVersion(validate(target, { strict: false }), body.note || `還原到 v${ver}`, now, ver));
            }
        }
        return null;
    }
};
