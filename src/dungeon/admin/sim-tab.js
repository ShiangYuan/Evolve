// Simulator tab: same seeds against the saved and the edited balance, side by side (SD 4a section 9).
import { merge } from '../balance.js';
import { newAcc, simChunk, simSummary, PRESETS } from '../sim.js';
import { h, clear, fmtNum } from './dom.js';
import { store } from './store.js';
import { NAMES } from '../balance-meta.js';

const CHUNK = 50;
const pct = v => `${Math.round(v * 100)}%`;
const num = v => fmtNum(Math.round(v * 100) / 100);
const ROLE = { tank: '坦克', healer: '治療', dps: '輸出', scout: '斥候', support: '輔助' };
const secs = v => String(Math.round(v));

async function runOne(input, cfg){
    const acc = newAcc(input, cfg);
    for (let s = 1; s <= input.runs; s += CHUNK){
        simChunk(acc, input, cfg, s, Math.min(input.runs + 1, s + CHUNK));
        await new Promise(r => setTimeout(r, 0));
    }
    return simSummary(acc, cfg);
}

export function simTab(root){
    const state = { diff: 'hard', theme: 'random', runs: 200, heroes: PRESETS.mixed.heroes.map(x => ({ ...x })) };
    const form = h('div', { class: 'sim-form' });
    const out = h('div', { class: 'sim-out' });
    root.append(form, out);

    function renderForm(){
        clear(form);
        const cfg = merge(store.saved.overrides);
        const classes = Object.keys(cfg.classes);
        form.append(
            h('div', { class: 'presets' }, '預設隊伍：', Object.keys(PRESETS).map(id => h('button', { 'data-preset': id, onclick: () => { state.heroes = PRESETS[id].heroes.map(x => ({ ...x })); renderForm(); } }, PRESETS[id].label))),
            h('div', { class: 'row themes' }, '主題 ', ['random'].concat(Object.keys(cfg.themes || {})).map(t => h('label', {}, h('input', { type: 'radio', name: 'simtheme', value: t, checked: state.theme === t, onchange: () => { state.theme = t; } }), NAMES[t] || t))),
            h('div', { class: 'row' }, '難度 ', Object.keys(cfg.dungeon.difficulty).map(d => h('label', {}, h('input', { type: 'radio', name: 'simdiff', value: d, checked: state.diff === d, onchange: () => { state.diff = d; } }), NAMES[d] || d)),
                '　場數 ', h('input', { type: 'number', min: 1, max: 2000, value: state.runs, class: 'runs', onchange: e => { state.runs = Math.max(1, Math.min(2000, Math.floor(Number(e.target.value) || 200))); e.target.value = state.runs; } })),
            h('table', { class: 'heroes' },
                h('thead', {}, h('tr', {}, h('th', {}, '英雄'), h('th', {}, '職業'), h('th', {}, '職業等級'), h('th', {}, '遺物 +N'), h('th', {}, '成就 %'), h('th', {}, ''))),
                h('tbody', {}, state.heroes.map((hero, i) => h('tr', {},
                    h('td', {}, i + 1),
                    h('td', {}, h('select', { onchange: e => { hero.cls = e.target.value; } }, classes.map(c => h('option', { value: c, selected: c === hero.cls }, NAMES[c] || c)))),
                    ['lv', 'relic', 'ach'].map(k => h('td', {}, h('input', { type: 'number', min: k === 'lv' ? 1 : 0, value: hero[k], size: 4, onchange: e => { hero[k] = Math.max(0, Number(e.target.value) || 0); } }))),
                    h('td', {}, state.heroes.length > 1 ? h('button', { class: 'small', onclick: () => { state.heroes.splice(i, 1); renderForm(); } }, '移除') : null))))),
            h('div', { class: 'row' },
                state.heroes.length < 4 ? h('button', { onclick: () => { state.heroes.push({ cls: 'warrior', lv: 10, relic: 0, ach: 0 }); renderForm(); } }, '＋ 加入英雄') : null,
                h('button', { class: 'primary run', onclick: run }, '執行模擬')));
    }

    async function run(){
        const btn = form.querySelector('.run');
        btn.disabled = true;
        clear(out).append(h('p', { class: 'muted' }, '模擬中…'));
        const input = { diff: state.diff, theme: state.theme, runs: state.runs, heroes: state.heroes.map(x => ({ ...x })) };
        const t0 = performance.now();
        const changes = store.changes();
        const usable = changes.length && !store.errors().length;
        const cols = [{ label: `已存檔 v${store.saved.ver}`, cfg: merge(store.saved.overrides) }];
        if (usable){ cols.push({ label: `編輯中（${changes.length} 欄修改）`, cfg: merge(store.cleanDraft()) }); }
        const res = [];
        for (const c of cols){ res.push(await runOne(input, c.cfg)); }
        const ms = Math.round(performance.now() - t0);
        btn.disabled = false;
        clear(out);
        const rows = [
            ['通關率', s => pct(s.clearRate), (a, b) => `${b.clearRate >= a.clearRate ? '+' : ''}${Math.round((b.clearRate - a.clearRate) * 100)}%`],
            ['平均通過層數', s => num(s.avgFloors), (a, b) => sign(b.avgFloors - a.avgFloors)],
            ['隊伍角色', s => s.roles.map(x => ROLE[x] || x).join('、'), null],
            ['平均副本時間（分鐘）', s => num(s.avgMinutes), (a, b) => sign(b.avgMinutes - a.avgMinutes)],
            ['每小時獎勵（幣，每人）', s => num(s.coinsPerHour), (a, b) => sign(b.coinsPerHour - a.coinsPerHour)],
            ['每小時訓練手冊（每人）', s => num(s.trainPerHour), (a, b) => sign(b.trainPerHour - a.trainPerHour)],
            ['每小時奧術粉塵（每人）', s => num(s.arcanePerHour), (a, b) => sign(b.arcanePerHour - a.arcanePerHour)],
            ['首領機制（每場首領戰平均）', s => !s.bossFights ? '—' : (s.avgErupt ? `噴發 ${num(s.avgErupt)} 次` : `回復 ${fmtNum(Math.round(s.avgRegen))}`), null],
            ['每人平均加倍層數', s => num(s.avgDoubled), (a, b) => sign(b.avgDoubled - a.avgDoubled)],
            ['每層時間（移動/擊殺/休息，模擬秒）', s => s.floorTimes.map((t, i) => t ? `${i + 1}: ${secs(t.move)}/${secs(t.kill)}/${secs(t.rest)}` : `${i + 1}: —`).join('　'), null],
            ['平均倒下人次', s => num(s.avgDowns), (a, b) => sign(b.avgDowns - a.avgDowns)],
            ['每層勝率', s => s.floorWinRate.map((r, i) => `${i + 1}:${pct(r)}`).join(' '), null],
            ['每人平均幣', s => num(s.rewards.coins), (a, b) => sign(b.rewards.coins - a.rewards.coins)],
            ['每人平均訓練手冊', s => num(s.rewards.train), (a, b) => sign(b.rewards.train - a.rewards.train)],
            ['每人平均奧術粉塵', s => num(s.rewards.arcane), (a, b) => sign(b.rewards.arcane - a.rewards.arcane)],
            ['每人平均勇氣之證', s => num(s.rewards.proof), (a, b) => sign(b.rewards.proof - a.rewards.proof)]
        ];
        out.append(h('table', { class: 'sim-result' },
            h('thead', {}, h('tr', {}, h('th', {}, ''), cols.map(c => h('th', {}, c.label)), res.length > 1 ? h('th', {}, '差異') : null)),
            h('tbody', {}, rows.map(([label, f, d]) => h('tr', {}, h('td', {}, label), res.map(s => h('td', {}, f(s))), res.length > 1 ? h('td', {}, d ? d(res[0], res[1]) : '') : null)))),
            h('p', { class: 'muted' }, `${input.runs} 場 × ${cols.length} 個版本，${ms} 毫秒。獎勵含幸運加倍與多人加成，不含每日首次通關與每日上限。真實時間 = 模擬秒 × 時間倍率。`,
                changes.length && !usable ? ' 編輯中有錯誤欄位，只模擬已存檔版本。' : ''));
    }

    function sign(v){
        return `${v >= 0 ? '+' : ''}${num(v)}`;
    }

    store.on(() => { /* the form keeps its values; results are rerun on demand */ });
    renderForm();
    return { renderForm };
}
