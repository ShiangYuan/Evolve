// Weekly rotating shop tab (phase 4c SD 9.6): this week and the next three, and pinning a week's items.
import { h, clear, api, errText, fmtTime, modal } from './dom.js';
import { NAMES } from '../balance-meta.js';

const SOURCE = { admin: '指定', auto: '隨機（已釘住）', random: '隨機' };
const name = id => NAMES[id] || id;

export function rotationTab(root){
    const list = h('div', {});
    root.append(list);

    async function load(){
        const r = await api('GET', '/admin/rotation');
        if (!r.ok){ clear(list).append(h('p', { class: 'err' }, errText(r.body && r.body.error))); return; }
        render(r.body);
    }

    function render(data){
        clear(list).append(
            h('table', { class: 'rotation' },
                h('thead', {}, h('tr', {}, h('th', {}, '週'), h('th', {}, '開始'), h('th', {}, '商品'), h('th', {}, '來源'), h('th', {}, ''))),
                h('tbody', {}, data.weeks.map(w => h('tr', { 'data-week': w.week },
                    h('td', {}, w.current ? `本週 ${w.week}` : w.week),
                    h('td', {}, fmtTime(w.start)),
                    h('td', {}, w.items.map(name).join('、')),
                    h('td', { class: 'source' }, SOURCE[w.source] || w.source),
                    h('td', {},
                        h('button', { class: 'small pin', onclick: () => pin(w, data) }, '指定'),
                        w.source === 'admin' ? h('button', { class: 'small unpin', onclick: () => unpin(w) }, '取消指定') : null))))),
            h('p', { class: 'muted' }, '本週的商品在第一次有人打開商店時固定，之後改平衡表的權重只影響下週以後。指定的商品如果從商品池移除，那週會改回隨機。'));
    }

    function pin(w, data){
        const selects = [];
        for (let i = 0; i < data.count; i++){
            selects.push(h('select', { name: `item${i}` }, data.pool.map(id => h('option', { value: id, selected: w.items[i] === id }, name(id)))));
        }
        const msg = h('p', { class: 'err' });
        modal(`指定 ${w.week} 的商品`, h('div', { class: 'pin-form' }, selects, msg), [
            { label: '取消', onclick: c => c() },
            { label: '儲存', primary: true, onclick: async (close) => {
                const items = selects.map(s => s.value);
                const r = await api('PUT', `/admin/rotation/${encodeURIComponent(w.week)}`, { items });
                if (!r.ok){ msg.textContent = r.body && r.body.error === 'items_invalid' ? '商品不能重複，數量要剛好' : errText(r.body && r.body.error); return; }
                close();
                render(r.body);
            } }
        ]);
    }

    async function unpin(w){
        const r = await api('DELETE', `/admin/rotation/${encodeURIComponent(w.week)}`);
        if (r.ok){ render(r.body); }
    }

    return { load };
}
