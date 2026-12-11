// Live updates over WebSocket (phase 3 SD 8.2). Only a speed-up: /v1/me stays the source of truth and the
// minute poll in online.js keeps working when the socket is down or blocked.
import { global } from '../vars.js';
import { session, api, serverUrl } from './net.js';
import { applyMe, syncBalance } from './online.js';
import { refreshDungeonUI } from './ui.js';

let ws = null;
let open = false;
let retryAt = 0;
let backoff = 2000;
let closedTabAt = 0;
let connecting = false;

export function connected(){
    return open;
}

// Called once per game day from autoSync: connect while the dungeon tab is open, drop the socket a minute
// after it closes.
export function ensure(tabOpen){
    if (typeof WebSocket === 'undefined'){ return; }
    const now = Date.now();
    if (tabOpen){
        closedTabAt = 0;
        if (!ws && !connecting && now >= retryAt && global.dungeon.account){ connect(); }
    }
    else if (ws){
        if (!closedTabAt){ closedTabAt = now; }
        else if (now - closedTabAt > 60000){ stop(); }
    }
}

export function stop(){
    if (ws){
        const s = ws;
        ws = null;
        open = false;
        try { s.close(1000, 'tab closed'); } catch (e) { /* ignore */ }
    }
}

async function connect(){
    connecting = true;
    const r = await api('POST', '/v1/live/ticket', { account: global.dungeon.account, body: {} });
    connecting = false;
    if (!r.ok){ return failed(); }
    let s;
    try {
        s = new WebSocket(serverUrl().replace(/^http/, 'ws') + '/v1/live?ticket=' + encodeURIComponent(r.body.ticket));
    }
    catch (e){
        return failed();
    }
    ws = s;
    s.onopen = function(){
        open = true;
        backoff = 2000;
    };
    s.onmessage = function(e){
        try {
            const msg = JSON.parse(e.data);
            if (msg.type === 'me' && msg.me){
                applyMe(msg.me);
                refreshDungeonUI();
            }
            else if (msg.type === 'balance'){
                syncBalance(msg.ver);
            }
        }
        catch (err){
            console.error('dungeon live message', err);
        }
    };
    s.onclose = function(){
        if (ws === s){
            ws = null;
            open = false;
            failed();
        }
    };
    s.onerror = function(){ /* onclose follows */ };
}

function failed(){
    retryAt = Date.now() + backoff;
    backoff = Math.min(backoff * 2, 60000);
}

// For tests: whether the socket is connected and the session it feeds.
export const liveState = { connected, session };
