// Small DOM and API helpers for the admin page (phase 4a SD section 11).

export function h(tag, attrs, ...children){
    const el = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
        if (v === undefined || v === null || v === false){ return; }
        if (k.startsWith('on')){ el.addEventListener(k.slice(2), v); }
        else if (k === 'class'){ el.className = v; }
        else if (k === 'value'){ el.value = v; }
        else if (k === 'checked'){ el.checked = !!v; }
        else { el.setAttribute(k, v === true ? '' : v); }
    });
    children.flat(Infinity).forEach(c => {
        if (c === null || c === undefined || c === false){ return; }
        el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    });
    return el;
}

export function clear(el){
    while (el.firstChild){ el.removeChild(el.firstChild); }
    return el;
}

const KEY = 'dungeonAdminKey';

export const auth = {
    get key(){ return sessionStorage.getItem(KEY) || ''; },
    set key(v){ if (v){ sessionStorage.setItem(KEY, v); } else { sessionStorage.removeItem(KEY); } }
};

// Returns { ok, status, body }. Never throws.
export async function api(method, path, body){
    try {
        const headers = { 'X-Admin-Key': auth.key };
        if (body !== undefined){ headers['content-type'] = 'application/json'; }
        const res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
        const text = await res.text();
        const data = text ? JSON.parse(text) : null;
        return { ok: res.ok, status: res.status, body: data };
    }
    catch (e){
        return { ok: false, status: 0, body: { error: 'network' } };
    }
}

export const ERRORS = {
    min: '太小', max: '太大', int: '必須是整數', type: '格式不對', option: '不是可選的值', unknown: '這個版本沒有此欄位',
    caps_order: '等級上限必須逐段遞增', range_order: '最小值不能大於最大值', skill_levels: '技能等級必須遞增且不超過職業等級上限',
    promote_level: '轉職所需等級不能超過職業等級上限', max_members: '房間人數必須是 1 到 4', difficulty_zero: '難度倍率必須大於 0',
    admin_invalid: '金鑰不正確', balance_conflict: '另一個分頁已經存了新版本', balance_invalid: '有欄位不合法',
    balance_unchanged: '沒有任何修改', note_required: '請填寫備註', note_too_long: '備註太長（最多 200 字）',
    balance_too_large: '平衡表太大', version_not_found: '找不到這個版本', network: '連不上伺服器', server_error: '伺服器錯誤',
    target_invalid: '轉移對象不正確', setting_invalid: '設定值不正確', item_invalid: '物品不正確', room_not_found: '找不到房間',
    week_invalid: '不能修改已過去的週', items_invalid: '商品不正確'
};

export function errText(code){
    return ERRORS[code] || code || '未知錯誤';
}

export function fmtTime(t){
    if (!t){ return '—'; }
    const d = new Date(t);
    const p = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtNum(v){
    if (typeof v !== 'number'){ return String(v); }
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000);
}

// A modal dialog. `body` is a node; `actions` are [{ label, primary, onclick }]. Returns { close, el }.
export function modal(title, body, actions){
    const back = h('div', { class: 'modal-back' });
    const close = () => back.remove();
    const box = h('div', { class: 'modal', role: 'dialog' },
        h('h3', {}, title), body,
        h('div', { class: 'modal-actions' }, actions.map(a => h('button', { class: a.primary ? 'primary' : '', onclick: () => a.onclick(close) }, a.label))));
    back.appendChild(box);
    document.body.appendChild(back);
    return { close, el: box };
}
