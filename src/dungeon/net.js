// Connection layer to the dungeon server (phase 2 SD section 7). Holds the server view in memory only:
// nothing here is written to the save, so editing the save cannot change coins or materials.
import { config } from './config.js';

export const session = {
    me: null,          // last /v1/me response
    online: null,      // null = not tried yet, true / false after a request
    busy: false,       // a player action is in flight
    error: null,       // last error code shown in the UI
    lastSync: 0,
    failedAt: 0,
    announced: {}     // result ids already announced in the message log
};

export function serverUrl(){
    try {
        const o = window.localStorage.getItem('dungeonServer');
        if (o){ return o.replace(/\/$/, ''); }
    }
    catch (e){}
    return config.server.url.replace(/\/$/, '');
}

export function newReqId(){
    if (typeof crypto !== 'undefined' && crypto.randomUUID){ return crypto.randomUUID(); }
    return `r${Date.now()}${Math.random().toString(16).slice(2)}`;
}

// Returns { ok, status, body, error }. Never throws. `fetchImpl` and `account` are injectable for tests.
export async function api(method, path, { body, account, fetchImpl, timeoutMs } = {}){
    const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    const headers = {};
    if (body !== undefined){ headers['content-type'] = 'application/json'; }
    if (account){ headers.Authorization = `Bearer ${account.id}.${account.secret}`; }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), timeoutMs || config.server.timeoutMs);
    try {
        const res = await f(serverUrl() + path, {
            method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctrl ? ctrl.signal : undefined
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e){ data = null; }
        session.online = true;
        if (res.status >= 200 && res.status < 300){
            return { ok: true, status: res.status, body: data };
        }
        return { ok: false, status: res.status, body: data, error: (data && data.error) || 'server_error' };
    }
    catch (e){
        session.online = false;
        session.failedAt = Date.now();
        return { ok: false, status: 0, body: null, error: 'offline' };
    }
    finally {
        clearTimeout(timer);
    }
}
