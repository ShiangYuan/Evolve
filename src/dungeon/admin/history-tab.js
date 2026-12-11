// History tab: versions newest first, view a version's changes, restore any version (SD 4a 11.1).
import { diff } from '../balance.js';
import { h, clear, api, errText, fmtTime, modal } from './dom.js';
import { store } from './store.js';
import { reloadSaved } from './balance-tab.js';

export function historyTab(root, { diffTable }){
    const list = h('div', {});
    root.append(list);
    let versions = [];
    let more = false;

    async function load(reset){
        if (reset){ versions = []; }
        const before = versions.length ? versions[versions.length - 1].ver : '';
        const r = await api('GET', `/admin/balance/history?limit=50${before ? '&before=' + before : ''}`);
        if (!r.ok){ clear(list).append(h('p', { class: 'err' }, errText(r.body && r.body.error))); return; }
        versions = versions.concat(r.body.versions);
        more = r.body.versions.length === 50;
        render();
    }

    function render(){
        clear(list);
        const rows = versions.concat(more ? [] : [{ ver: 0, created_at: null, note: '程式預設值', changed: null }]);
        list.append(...[h('table', { class: 'history' },
            h('thead', {}, h('tr', {}, h('th', {}, '版本'), h('th', {}, '時間'), h('th', {}, '備註'), h('th', {}, '修改'), h('th', {}, '動作'))),
            h('tbody', {}, rows.map(v => {
                const detail = h('tr', { class: 'detail', hidden: true }, h('td', { colspan: 5 }));
                return [h('tr', { 'data-ver': v.ver },
                    h('td', {}, `v${v.ver}`),
                    h('td', {}, fmtTime(v.created_at)),
                    h('td', {}, v.note, v.restored_from !== null && v.restored_from !== undefined ? h('span', { class: 'muted' }, `（來自 v${v.restored_from}）`) : null),
                    h('td', {}, v.changed === null ? '—' : `${v.changed} 欄`),
                    h('td', {},
                        v.ver ? h('button', { class: 'small', onclick: () => toggle(v, detail) }, '查看') : null,
                        v.ver === store.saved.ver ? h('span', { class: 'muted' }, ' （目前）') : h('button', { class: 'small', onclick: () => restore(v) }, '還原到此版'))),
                detail];
            }))),
            more ? h('button', { onclick: () => load(false) }, '載入更多') : null].filter(Boolean));
    }

    async function toggle(v, detail){
        if (!detail.hidden){ detail.hidden = true; return; }
        const r = await api('GET', `/admin/balance/${v.ver}`);
        const cell = clear(detail.firstChild);
        cell.append(r.ok ? (r.body.changes.length ? diffTable(r.body.changes) : h('p', { class: 'muted' }, '沒有差異。')) : h('p', { class: 'err' }, errText(r.body && r.body.error)));
        detail.hidden = false;
    }

    async function restore(v){
        const r = await api('GET', `/admin/balance/${v.ver}`);
        if (!r.ok){ return; }
        const changes = diff(store.saved.overrides, r.body.overrides);
        const note = h('input', { type: 'text', class: 'note', maxlength: 200, value: `還原到 v${v.ver}` });
        const msg = h('p', { class: 'err' });
        modal(`還原到 v${v.ver}`, h('div', {}, h('p', {}, `會產生新版本 v${store.saved.ver + 1}，內容與 v${v.ver} 相同。`),
            changes.length ? diffTable(changes) : h('p', { class: 'muted' }, '與目前版本沒有差異。'),
            h('label', { class: 'note-label' }, '備註', note), msg), [
            { label: '取消', onclick: c => c() },
            { label: '確認還原', primary: true, onclick: async (close) => {
                const res = await api('POST', `/admin/balance/${v.ver}/restore`, { base: store.saved.ver, note: note.value.trim() || `還原到 v${v.ver}` });
                if (!res.ok){ msg.textContent = errText(res.body && res.body.error); return; }
                const hadDraft = store.changes().length > 0;
                await reloadSaved();
                if (!hadDraft){ store.resetDraft(); }
                close();
                load(true);
            } }
        ]);
    }

    return { load: () => load(true) };
}
