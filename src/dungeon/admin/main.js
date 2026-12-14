// Admin page entry (phase 4a SD section 11). Built into server/public/admin.js by scripts/build-admin.mjs.
import { defaultsHash } from '../balance.js';
import { h, clear, api, auth, errText } from './dom.js';
import { store } from './store.js';
import { balanceTab } from './balance-tab.js';
import { simTab } from './sim-tab.js';
import { historyTab } from './history-tab.js';
import { accountsTab, roomsTab } from './accounts-tab.js';
import { rotationTab } from './rotation-tab.js';

const app = document.getElementById('app');

function login(error){
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: '管理金鑰', class: 'key' });
    const go = async () => {
        auth.key = key.value.trim();
        const r = await api('GET', '/admin/balance');
        if (!r.ok){ auth.key = ''; login(errText(r.body && r.body.error)); return; }
        start(r.body);
    };
    key.addEventListener('keydown', e => { if (e.key === 'Enter'){ go(); } });
    clear(app).append(h('div', { class: 'login' },
        h('h1', {}, '地下城管理'),
        h('div', { class: 'row' }, key, ' ', h('button', { class: 'primary', onclick: go }, '登入')),
        h('p', { class: 'muted' }, '金鑰只存在這個分頁，關閉分頁就要重新輸入。'),
        error ? h('p', { class: 'err login-error' }, error) : null));
    key.focus();
}

function start(balance){
    store.setSaved(balance);
    store.loadDraft();
    const tabs = [['balance', '平衡表'], ['sim', '模擬器'], ['history', '歷史'], ['accounts', '帳號'], ['rooms', '房間'], ['rotation', '輪替商店']];
    const panes = {};
    const ver = h('span', { class: 'ver' });
    const nav = h('nav', { class: 'tabs' }, tabs.map(([id, label]) => h('button', { 'data-tab': id, onclick: () => show(id) }, label)));
    const header = h('header', {}, h('strong', {}, '地下城管理'), nav, ver,
        h('button', { class: 'small', onclick: () => { auth.key = ''; login(); } }, '登出'));
    const warn = balance.defaultsHash && balance.defaultsHash !== defaultsHash()
        ? h('div', { class: 'warn' }, '管理網頁與伺服器版本不同，請重新整理。') : null;
    tabs.forEach(([id]) => { panes[id] = h('section', { class: 'pane', 'data-pane': id, hidden: true }); });
    clear(app).append(...[header, warn, ...Object.values(panes)].filter(Boolean));

    const bal = balanceTab(panes.balance, { goSim: () => show('sim') });
    simTab(panes.sim);
    const hist = historyTab(panes.history, { diffTable: bal.diffTable });
    const acc = accountsTab(panes.accounts);
    const rooms = roomsTab(panes.rooms);
    const rot = rotationTab(panes.rotation);
    const loaders = { history: hist.load, accounts: acc.load, rooms: rooms.load, rotation: rot.load };
    const updateVer = () => { ver.textContent = `目前 v${store.saved.ver}`; };
    store.on(updateVer);
    updateVer();

    function show(id){
        tabs.forEach(([t]) => {
            panes[t].hidden = t !== id;
            nav.querySelector(`[data-tab="${t}"]`).classList.toggle('active', t === id);
        });
        if (loaders[id]){ loaders[id](); }
    }
    show('balance');
}

(async function(){
    if (!auth.key){ login(); return; }
    const r = await api('GET', '/admin/balance');
    if (r.ok){ start(r.body); }
    else { auth.key = ''; login(r.status === 401 ? null : errText(r.body && r.body.error)); }
})();
