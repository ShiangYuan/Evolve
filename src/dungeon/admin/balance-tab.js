// Balance table tab: grouped form, live validation, diff preview, save, import and export (SD 4a 11.1).
import { listFields, groups, merge, diff, fromFull, validate } from '../balance.js';
import { h, clear, api, errText, fmtNum, modal } from './dom.js';
import { store } from './store.js';

const fields = listFields();
const byPath = Object.fromEntries(fields.map(f => [f.path, f]));
let current = 'shop';
let query = '';

function shown(f, v){
    if (typeof v !== 'number'){ return String(v); }
    return fmtNum(v / f.scale);
}

function effective(overrides, f){
    return Object.prototype.hasOwnProperty.call(overrides, f.path) ? overrides[f.path] : f.def;
}

function parse(f, el){
    if (f.type === 'bool'){ return el.checked; }
    if (f.type === 'enum'){ return el.value; }
    const raw = el.value.trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n)){ return raw; }
    const v = n * f.scale;
    return f.scale !== 1 && f.int ? Math.round(v) : Math.round(v * 1e9) / 1e9;
}

function inputFor(f){
    const v = effective(store.draft, f);
    const onchange = e => store.set(f.path, parse(f, e.target), f.def);
    if (f.type === 'bool'){
        return h('input', { type: 'checkbox', checked: v, onchange, 'data-path': f.path });
    }
    if (f.type === 'enum'){
        return h('select', { onchange, 'data-path': f.path }, f.options.map(o => h('option', { value: o, selected: o === v }, o)));
    }
    return h('input', { type: 'text', inputmode: 'decimal', value: typeof v === 'number' ? shown(f, v) : v, onchange, 'data-path': f.path, size: 8 });
}

export function balanceTab(root, { goSim }){
    const nav = h('nav', { class: 'groups' });
    const table = h('div', { class: 'fields' });
    const bar = h('div', { class: 'savebar' });
    const search = h('input', { type: 'search', placeholder: '搜尋欄位（名稱或路徑）', class: 'search', oninput: e => { query = e.target.value.trim(); render(); } });
    root.append(h('div', { class: 'balance' }, search, h('div', { class: 'balance-body' }, nav, table)), bar);

    function render(){
        const changed = new Set(store.changes().map(c => c.path));
        const errs = Object.fromEntries(store.errors().map(e => [e.path, e.code]));
        // groups with change counts
        clear(nav);
        groups().forEach(g => {
            const n = fields.filter(f => f.group === g.id && changed.has(f.path)).length;
            const count = fields.filter(f => f.group === g.id).length;
            if (!count){ return; }
            nav.append(h('button', { class: g.id === current && !query ? 'active' : '', onclick: () => { current = g.id; query = ''; search.value = ''; render(); } },
                g.label, n ? h('span', { class: 'badge' }, n) : null));
        });
        // fields
        clear(table);
        const q = query.toLowerCase();
        const list = q ? fields.filter(f => f.label.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)) : fields.filter(f => f.group === current);
        table.append(h('table', {},
            h('thead', {}, h('tr', {}, h('th', {}, '欄位'), h('th', {}, '預設'), h('th', {}, '已存檔'), h('th', {}, '新值'), h('th', {}, ''))),
            h('tbody', {}, list.map(f => {
                const saved = effective(store.saved.overrides, f);
                const err = errs[f.path];
                return h('tr', { class: [changed.has(f.path) ? 'changed' : '', err ? 'error' : ''].join(' '), 'data-row': f.path },
                    h('td', {}, h('div', {}, f.label), h('div', { class: 'path' }, f.path)),
                    h('td', {}, shown(f, f.def), ' ', f.unit),
                    h('td', { class: saved !== f.def ? 'bold' : '' }, shown(f, saved), ' ', f.unit),
                    h('td', {}, inputFor(f), ' ', changed.has(f.path) ? h('span', { class: 'dot', title: '已修改' }, '●') : null,
                        err ? h('span', { class: 'err' }, '✕ ', errText(err)) : null),
                    h('td', {}, effective(store.draft, f) !== f.def ? h('button', { class: 'small', title: '改回預設值', onclick: () => store.set(f.path, f.def, f.def) }, '↺') : null));
            }))));
        if (!list.length){ table.append(h('p', { class: 'muted' }, '沒有符合的欄位。')); }
        // save bar
        clear(bar);
        const nErr = Object.keys(errs).length;
        bar.append(
            h('span', { class: 'status' }, changed.size ? `已修改 ${changed.size} 欄` : '沒有修改', nErr ? h('span', { class: 'err' }, `，${nErr} 欄有錯`) : null),
            h('button', { onclick: exportFile }, '匯出'),
            h('label', { class: 'button' }, '匯入', h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: importFile })),
            h('button', { disabled: !changed.size && !nErr, onclick: () => store.resetDraft() }, '捨棄修改'),
            h('button', { onclick: goSim }, '模擬比較'),
            h('button', { class: 'primary', disabled: !changed.size || nErr > 0, onclick: preview }, '預覽並存檔'));
    }

    function exportFile(){
        const data = { format: 'evolve-dungeon-balance', ver: store.saved.ver, overrides: store.cleanDraft() };
        const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: `dungeon-balance-v${store.saved.ver}.json` });
        document.body.append(a);
        a.click();
        a.remove();
    }

    async function importFile(e){
        const file = e.target.files[0];
        e.target.value = '';
        if (!file){ return; }
        let data;
        try { data = JSON.parse(await file.text()); }
        catch (err){ modal('匯入失敗', h('p', {}, '檔案不是 JSON。'), [{ label: '關閉', onclick: c => c() }]); return; }
        const overrides = data && data.format === 'evolve-dungeon-balance' ? data.overrides : fromFull(data || {});
        const unknown = Object.keys(overrides || {}).filter(p => !byPath[p]);
        const known = {};
        Object.keys(overrides || {}).filter(p => byPath[p]).forEach(p => { known[p] = overrides[p]; });
        store.replaceDraft(known);
        if (unknown.length){
            modal('已匯入，略過部分欄位', h('div', {}, h('p', {}, '這些欄位在目前版本不存在，已略過：'), h('ul', {}, unknown.map(p => h('li', {}, p)))),
                [{ label: '知道了', primary: true, onclick: c => c() }]);
        }
    }

    function diffTable(rows){
        return h('table', { class: 'diff' }, h('thead', {}, h('tr', {}, h('th', {}, '欄位'), h('th', {}, '舊值'), h('th', {}, ''), h('th', {}, '新值'))),
            h('tbody', {}, rows.map(c => {
                const f = byPath[c.path] || { label: c.path, scale: 1, unit: '' };
                return h('tr', {}, h('td', {}, f.label), h('td', {}, shown(f, c.from), ' ', f.unit), h('td', {}, '→'), h('td', {}, shown(f, c.to), ' ', f.unit));
            })));
    }

    function preview(){
        const changes = store.changes();
        const note = h('input', { type: 'text', class: 'note', maxlength: 200, placeholder: '例如：困難太簡單，倍率調高' });
        const msg = h('p', { class: 'err' });
        const body = h('div', {}, h('p', {}, `將從 v${store.saved.ver} 存成 v${store.saved.ver + 1}，下一場副本立即生效。`), diffTable(changes),
            h('label', { class: 'note-label' }, '備註（必填）', note), msg);
        const m = modal('確認存檔', body, [
            { label: '取消', onclick: c => c() },
            { label: '存檔', primary: true, onclick: async (close) => {
                if (!note.value.trim()){ msg.textContent = errText('note_required'); return; }
                const btns = m.el.querySelectorAll('button');
                btns.forEach(b => { b.disabled = true; });
                const r = await api('PUT', '/admin/balance', { base: store.saved.ver, overrides: store.cleanDraft(), note: note.value.trim() });
                btns.forEach(b => { b.disabled = false; });
                if (r.ok){
                    store.setSaved({ ver: r.body.ver, overrides: store.cleanDraft() });
                    store.resetDraft();
                    close();
                    return;
                }
                if (r.body && r.body.error === 'balance_conflict'){
                    clear(msg).append(`另一個分頁已經存了 v${r.body.ver}。`, h('button', { onclick: async () => { close(); await reloadSaved(); } }, '重新載入'));
                    return;
                }
                msg.textContent = errText(r.body && r.body.error) + (r.body && r.body.errors ? '：' + r.body.errors.map(e => `${e.path} ${errText(e.code)}`).join('、') : '');
            } }
        ]);
        note.focus();
    }

    store.on(render);
    render();
    return { render, diffTable };
}

// Fetches the saved version again and keeps the draft (SD 11.2, conflict flow).
export async function reloadSaved(){
    const r = await api('GET', '/admin/balance');
    if (r.ok){
        // Rebase: keep only this page's own edits on top of the newer saved version.
        const mine = diff(store.saved.overrides, store.draft);
        const draft = { ...(r.body.overrides || {}) };
        mine.forEach(c => { draft[c.path] = c.to; });
        store.setSaved(r.body);
        store.draft = draft;
        store.saveDraft();
        store.emit();
    }
    return r;
}

export { diff, merge, validate };
