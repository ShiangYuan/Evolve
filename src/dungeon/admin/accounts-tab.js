// Accounts and rooms tabs: the phase 2 and 3 command line admin tools as tables (FR-ADMUI-6).
import { h, clear, api, errText, fmtTime, modal } from './dom.js';

const MATS = [['coins', '幣'], ['train', '訓練手冊'], ['arcane', '奧術粉塵'], ['proof', '勇氣之證']];
const CARDS = [['card_small', '小加速卡'], ['card_mid', '中加速卡'], ['card_large', '大加速卡'], ['class_book', '職業經驗書'], ['relic_reroll', '遺物重骰券']];

export function accountsTab(root){
    const settings = h('div', { class: 'settings' });
    const list = h('div', {});
    root.append(settings, list);
    let accounts = [];

    async function load(){
        const [a, s] = await Promise.all([api('GET', '/admin/accounts'), api('GET', '/admin/settings')]);
        if (!a.ok){ clear(list).append(h('p', { class: 'err' }, errText(a.body && a.body.error))); return; }
        accounts = a.body;
        renderSettings(s.ok ? s.body : {});
        render();
    }

    function renderSettings(s){
        const max = h('input', { type: 'number', min: 0, value: s.max_accounts, size: 5 });
        const ip = h('input', { type: 'number', min: 0, value: s.signups_per_ip_day, size: 5 });
        const msg = h('span', { class: 'muted' });
        clear(settings).append(h('div', { class: 'row' }, '帳號上限 ', max, '　每 IP 每日註冊數 ', ip, ' ',
            h('button', { onclick: async () => {
                const r = await api('PUT', '/admin/settings', { max_accounts: Number(max.value), signups_per_ip_day: Number(ip.value) });
                msg.textContent = r.ok ? '已儲存' : errText(r.body && r.body.error);
            } }, '儲存'), ' ', msg));
    }

    function render(){
        clear(list).append(h('table', { class: 'accounts' },
            h('thead', {}, h('tr', {}, h('th', {}, '名稱'), h('th', {}, 'ID'), MATS.map(m => h('th', {}, m[1])), h('th', {}, '狀態'), h('th', {}, '動作'))),
            h('tbody', {}, accounts.map(a => h('tr', { 'data-account': a.id },
                h('td', {}, a.name), h('td', { class: 'path' }, a.id),
                MATS.map(m => h('td', {}, a[m[0]])),
                h('td', {}, a.disabled ? '停用' : '正常'),
                h('td', {},
                    h('button', { class: 'small', onclick: () => grant(a) }, '發放'),
                    h('button', { class: 'small', onclick: () => history(a) }, '交易紀錄'),
                    h('button', { class: 'small', onclick: () => toggle(a) }, a.disabled ? '啟用' : '停用'),
                    h('button', { class: 'small', onclick: () => transfer(a) }, '轉移'))))),
            h('p', { class: 'muted' }, `共 ${accounts.length} 個帳號`)));
    }

    function grant(a){
        const inputs = {};
        const body = h('div', { class: 'grant' },
            MATS.map(([k, label]) => h('label', {}, label, ' ', inputs[k] = h('input', { type: 'number', value: 0, size: 6, name: k }))),
            CARDS.map(([k, label]) => h('label', {}, label, ' ', inputs[k] = h('input', { type: 'number', min: 0, value: 0, size: 3, name: k }))),
            h('label', {}, '備註 ', inputs.note = h('input', { type: 'text', size: 20 })));
        const msg = h('p', { class: 'err' });
        body.append(msg);
        modal(`發放給 ${a.name}`, body, [
            { label: '取消', onclick: c => c() },
            { label: '發放', primary: true, onclick: async (close) => {
                const req = { note: inputs.note.value || null, items: [] };
                MATS.forEach(([k]) => { req[k] = Math.floor(Number(inputs[k].value) || 0); });
                CARDS.forEach(([k]) => { for (let i = 0; i < Math.min(50, Number(inputs[k].value) || 0); i++){ req.items.push(k); } });
                const r = await api('POST', `/admin/accounts/${a.id}/grant`, req);
                if (!r.ok){ msg.textContent = errText(r.body && r.body.error); return; }
                close();
                load();
            } }
        ]);
    }

    async function history(a){
        const r = await api('GET', `/admin/accounts/${a.id}/transactions`);
        const rows = r.ok ? r.body.slice(-50).reverse() : [];
        modal(`${a.name} 的交易紀錄（最近 50 筆）`, h('div', { class: 'scroll' }, h('table', {},
            h('thead', {}, h('tr', {}, h('th', {}, '時間'), h('th', {}, '原因'), MATS.map(m => h('th', {}, m[1])), h('th', {}, '備註'))),
            h('tbody', {}, rows.map(t => h('tr', {}, h('td', {}, fmtTime(t.t)), h('td', {}, t.reason), MATS.map(m => h('td', {}, t[m[0]])), h('td', {}, t.ref || '')))))),
        [{ label: '關閉', primary: true, onclick: c => c() }]);
    }

    async function toggle(a){
        await api('POST', `/admin/accounts/${a.id}/${a.disabled ? 'enable' : 'disable'}`, {});
        load();
    }

    function transfer(a){
        const sel = h('select', {}, accounts.filter(x => x.id !== a.id).map(x => h('option', { value: x.id }, `${x.name}（${x.id}）`)));
        const msg = h('p', { class: 'err' });
        modal(`轉移 ${a.name}`, h('div', {}, h('p', {}, '把錢包與未領取的物品全部轉到另一個帳號，原帳號會被停用。'), sel, msg), [
            { label: '取消', onclick: c => c() },
            { label: '轉移', primary: true, onclick: async (close) => {
                const r = await api('POST', `/admin/accounts/${a.id}/transfer`, { to: sel.value });
                if (!r.ok){ msg.textContent = errText(r.body && r.body.error); return; }
                close();
                load();
            } }
        ]);
    }

    return { load };
}

const STATES = [['', '全部'], ['gathering', '集結中'], ['running', '進行中'], ['done', '已結束'], ['disbanded', '已解散']];

export function roomsTab(root){
    let filter = 'gathering';
    const bar = h('div', { class: 'row' });
    const list = h('div', {});
    root.append(bar, list);

    async function load(){
        clear(bar).append('狀態 ', h('select', { onchange: e => { filter = e.target.value; load(); } }, STATES.map(([v, l]) => h('option', { value: v, selected: v === filter }, l))),
            ' ', h('button', { onclick: load }, '重新整理'));
        const r = await api('GET', '/admin/rooms' + (filter ? `?state=${filter}` : ''));
        if (!r.ok){ clear(list).append(h('p', { class: 'err' }, errText(r.body && r.body.error))); return; }
        clear(list).append(...[h('table', { class: 'rooms' },
            h('thead', {}, h('tr', {}, h('th', {}, '房間'), h('th', {}, '房間碼'), h('th', {}, '主題'), h('th', {}, '難度'), h('th', {}, '狀態'), h('th', {}, '建立'), h('th', {}, '出發'), h('th', {}, ''))),
            h('tbody', {}, r.body.map(room => h('tr', { 'data-room': room.id },
                h('td', { class: 'path' }, room.id), h('td', {}, room.code || '—'), h('td', {}, room.theme || 'random'), h('td', {}, room.diff),
                h('td', {}, (STATES.find(s => s[0] === room.state) || [0, room.state])[1]),
                h('td', {}, fmtTime(room.created_at)), h('td', {}, fmtTime(room.start)),
                h('td', {}, room.state === 'gathering' || room.state === 'running' ? disband(room) : null))))),
        r.body.length ? null : h('p', { class: 'muted' }, '沒有房間。')].filter(Boolean));
    }

    function disband(room){
        const btn = h('button', { class: 'small', onclick: async () => {
            if (!btn.dataset.armed){
                btn.dataset.armed = '1';
                btn.textContent = '再按一次確認解散';
                return;
            }
            btn.disabled = true;
            await api('POST', `/admin/rooms/${room.id}/disband`, {});
            load();
        } }, '解散');
        return btn;
    }

    return { load };
}
