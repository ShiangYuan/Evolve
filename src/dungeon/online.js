// Player actions that go through the dungeon server (phase 2). The server answers first; the save only
// changes after a successful answer, so a failed or offline request never changes local data (FR-NET-3).
import { global, save } from '../vars.js';
import { loc } from '../locale.js';
import { messageQueue } from '../functions.js';
import { config } from './config.js';
import { session, api, newReqId } from './net.js';
import * as state from './state.js';
import { refreshDungeonUI } from './ui.js';

function saveNow(){
    try {
        save.setItem('evolved', LZString.compressToUTF16(JSON.stringify(global)));
    }
    catch (e){
        console.error('dungeon save failed', e);
    }
}

function account(){
    return global.dungeon.account;
}

// Applies a fresh /v1/me: reconciles the run lock and writes floor messages for newly revealed floors.
function applyMe(me){
    const prev = session.me;
    session.me = me;
    session.lastSync = Date.now();
    const run = me.run;
    if (run){
        state.markServerRun(global, run);
        const before = prev && prev.run && prev.run.id === run.id ? prev.run.revealed : (prev ? 0 : run.revealed);
        run.floors.slice(before).forEach(function(f){
            messageQueue(loc(f.win ? 'dungeon_msg_floor_win' : 'dungeon_msg_floor_lose', [f.floor]), f.win ? 'success' : 'danger', false, ['events']);
        });
        if (run.done && !(prev && prev.run && prev.run.id === run.id && prev.run.done)){
            messageQueue(loc('dungeon_msg_run_done'), 'info', false, ['events']);
        }
    }
    else if (global.dungeon.run && global.dungeon.run.server){
        state.markServerRun(global, null);
    }
}

async function action(fn){
    if (session.busy){ return false; }
    session.busy = true;
    session.error = null;
    refreshDungeonUI();
    let ok = false;
    try {
        ok = await fn();
    }
    catch (e){
        console.error('dungeon action failed', e);
        session.error = 'server_error';
    }
    session.busy = false;
    refreshDungeonUI();
    return ok;
}

function fail(r){
    session.error = r.error || 'server_error';
    return false;
}

// Creates the server account; `spendPlasmids` is true for a new unlock (FR-ACC-1), false for phase 1 saves (FR-ACC-8).
async function createAccount(spendPlasmids){
    if (!spendPlasmids){
        state.settleLocalRun(global, Date.now());
    }
    const r = await api('POST', '/v1/accounts', { body: { reqId: session.signupReq || (session.signupReq = newReqId()), migrate: state.migratePayload(global) } });
    if (!r.ok){ return fail(r); }
    session.signupReq = null;
    if (spendPlasmids && !state.unlock(global)){
        // Plasmids changed while waiting: keep the account, the player can unlock again.
        session.error = 'unlock_failed';
    }
    state.applyAccount(global, r.body.account);
    applyMe(r.body.me);
    saveNow();
    return true;
}

export function unlockOnline(){
    if (!state.canUnlock(global)){ return Promise.resolve(false); }
    if (state.hasAccount(global)){
        return Promise.resolve(state.unlock(global));
    }
    return action(() => createAccount(true));
}

// Called once per game day by hooks.js. Keeps requests rare: only when the tab is open, a floor is due, or
// every `syncMs`; retries after an offline error no more than once per `syncMs`.
export function autoSync(now, tabOpen){
    const d = global.dungeon;
    if (!d.unlocked || session.busy){ return; }
    if (session.online === false && now - session.failedAt < config.server.syncMs){ return; }
    if (!state.hasAccount(global)){
        action(() => createAccount(false));
        return;
    }
    const run = session.me && session.me.run;
    const floorDue = run && !run.done && now >= run.start + (run.revealed + 1) * run.floorMs;
    const stale = now - session.lastSync >= config.server.syncMs;
    if (!session.me || floorDue || (tabOpen && stale) || (d.run && d.run.server && stale)){
        syncNow();
    }
}

export async function syncNow(){
    if (!state.hasAccount(global)){ return false; }
    const r = await api('GET', '/v1/me', { account: account() });
    if (r.ok){
        applyMe(r.body);
        session.error = null;
    }
    else if (r.status === 401 || r.status === 403){
        session.error = r.error;
    }
    refreshDungeonUI();
    return r.ok;
}

export function retry(){
    session.online = null;
    session.failedAt = 0;
    if (!state.hasAccount(global)){
        return action(() => createAccount(false));
    }
    return action(() => syncNow());
}

export function startRunOnline(diff){
    return action(async () => {
        if (state.runActive(global)){ return false; }
        const r = await api('POST', '/v1/runs', { account: account(), body: { reqId: newReqId(), diff, snapshot: state.runSnapshot(global) } });
        if (!r.ok){ return fail(r); }
        applyMe(r.body);
        return true;
    });
}

export function claimRunOnline(){
    return action(async () => {
        const r = await api('POST', '/v1/runs/claim', { account: account(), body: { reqId: session.claimReq || (session.claimReq = newReqId()) } });
        if (!r.ok){ return fail(r); }
        session.claimReq = null;
        if (r.body.claimed){ state.pushHistory(global, r.body.claimed); }
        applyMe(r.body);
        return true;
    });
}

// kind: train | skill | promote. The local level changes only after the server took the materials.
export function spendOnline(kind, cls, idx){
    return action(async () => {
        const h = global.dungeon.hero;
        const lv = kind === 'promote' ? 1 : h.classes[cls].lv;
        const r = await api('POST', '/v1/spend', { account: account(), body: { reqId: newReqId(), kind, cls, lv, idx } });
        if (!r.ok){ return fail(r); }
        if (kind === 'train'){ state.applyLevelClass(global, cls); }
        if (kind === 'skill'){ state.applyLearnSkill(global, cls, idx); }
        if (kind === 'promote'){ state.applyPromote(global, cls); }
        applyMe(r.body);
        saveNow();
        return true;
    });
}

export function buyOnline(item){
    return action(async () => {
        const r = await api('POST', '/v1/shop/buy', { account: account(), body: { reqId: newReqId(), item } });
        if (!r.ok){ return fail(r); }
        applyMe(r.body);
        return true;
    });
}

// A repeated claim after a lost answer reuses the same reqId, so the server returns the same claimed list
// and the save adds each card once (SD 6.3).
export function claimItemsOnline(ids){
    return action(async () => {
        if (!session.itemReq || session.itemReq.ids.join() !== ids.join()){
            session.itemReq = { id: newReqId(), ids };
        }
        const r = await api('POST', '/v1/items/claim', { account: account(), body: { reqId: session.itemReq.id, ids } });
        if (!r.ok){ return fail(r); }
        session.itemReq = null;
        state.applyClaimedItems(global, r.body.claimed);
        applyMe(r.body.me);
        saveNow();
        return true;
    });
}

export function renameOnline(name){
    return action(async () => {
        const r = await api('PATCH', '/v1/me', { account: account(), body: { name } });
        if (!r.ok){ return fail(r); }
        applyMe(r.body);
        return true;
    });
}
