// Integration test for the phase 4a admin page (test plan section 2.4, IT-ADM).
// Drives /admin.html served by the local dungeon server, and the built game against the same server.
//
//   cd server && node scripts/build-admin.mjs && npm run dev    # .dev.vars: ADMIN_KEY=dev-admin, TEST_MODE=1
//   npm run evolve && node test/it/dungeon-admin.it.mjs
//
// Options: DUNGEON_SERVER, ADMIN_KEY, EVOLVE_CDN_DIR, IT_OUT (as in dungeon-online.it.mjs).
import { createRequire } from 'node:module';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.IT_OUT || path.join(os.tmpdir(), 'evolve-it-admin');
const SERVER = process.env.DUNGEON_SERVER || 'http://127.0.0.1:8787';
const ADMIN_KEY = process.env.ADMIN_KEY || 'dev-admin';
const PORT = 8123;
mkdirSync(OUT, { recursive: true });

const CDN_FILES = {
    'jquery@3.6.3/dist/jquery.min.js': 'jquery-3.6.3/package/dist/jquery.min.js',
    'vue@2.7.14/dist/vue.min.js': 'vue-2.7.14/package/dist/vue.min.js',
    'buefy@0.9.22/dist/buefy.min.js': 'buefy-0.9.22/package/dist/buefy.min.js',
    '@popperjs/core@2.9.2/dist/umd/popper.min.js': 'popperjs-core-2.9.2/package/dist/umd/popper.min.js',
    'sortablejs@1.10.2/Sortable.min.js': 'sortablejs-1.10.2/package/Sortable.min.js',
    'chart.js@3.8.2/dist/chart.min.js': 'chart.js-3.8.2/package/dist/chart.min.js'
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ico': 'image/x-icon' };

const web = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/'){ p = '/index.html'; }
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !existsSync(f) || statSync(f).isDirectory()){ res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    res.end(readFileSync(f));
});
await new Promise(r => web.listen(PORT, r));

async function adminApi(method, p, body){
    const r = await fetch(SERVER + p, { method, headers: { 'X-Admin-Key': ADMIN_KEY, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(r.ok, `${method} ${p} -> ${r.status}`);
    return r.json();
}
async function userApi(method, p, account, body){
    const r = await fetch(SERVER + p, { method, headers: { Authorization: `Bearer ${account.id}.${account.secret}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
}
await adminApi('PUT', '/admin/settings', { max_accounts: 5000, signups_per_ip_day: 5000 });

// Start from the default values.
let start = await adminApi('GET', '/admin/balance');
if (Object.keys(start.overrides).length){
    await adminApi('POST', '/admin/balance/0/restore', { base: start.ver, note: 'IT start' });
    start = await adminApi('GET', '/admin/balance');
}
const BASE = start.ver;

const browser = await chromium.launch();
const errors = [];

async function gamePage(){
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(u => { if (!localStorage.getItem('dungeonServer')){ localStorage.setItem('dungeonServer', u); } }, SERVER);
    const page = await context.newPage();
    await page.route(/^https:\/\/(fonts\.googleapis\.com|www\.googletagmanager\.com)\//, r => r.abort());
    if (process.env.EVOLVE_CDN_DIR){
        await page.route('https://unpkg.com/**', r => {
            const file = CDN_FILES[r.request().url().replace('https://unpkg.com/', '')];
            return file
                ? r.fulfill({ body: readFileSync(path.join(process.env.EVOLVE_CDN_DIR, file)), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } })
                : r.abort();
        });
    }
    page.on('pageerror', e => errors.push('game: ' + (e.stack || e.message)));
    await page.goto(`http://localhost:${PORT}/`);
    await ready(page);
    return page;
}

async function adminPage(){
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push('admin: ' + (e.stack || e.message)));
    await page.goto(SERVER + '/admin.html');
    return page;
}

async function login(page, key = ADMIN_KEY){
    await page.fill('input.key', key);
    await page.click('.login button.primary');
}

async function ready(page){
    await page.waitForSelector('#mainTabs > nav li', { state: 'attached', timeout: 30000 });
    await page.waitForTimeout(1500);
}

async function readSave(page){
    await page.waitForFunction(() => !!localStorage.getItem('evolved'), null, { timeout: 30000 });
    return page.evaluate(() => JSON.parse(LZString.decompressFromUTF16(localStorage.getItem('evolved'))));
}

async function waitSave(page, pred, timeout = 30000){
    const end = Date.now() + timeout;
    let s;
    while (Date.now() < end){
        s = await readSave(page);
        if (pred(s)){ return s; }
        await page.waitForTimeout(500);
    }
    throw new Error('save never matched: ' + pred.toString());
}

async function editSave(page, fn){
    await readSave(page);
    const before = await page.evaluate(() => localStorage.getItem('evolved'));
    await page.waitForFunction(b => localStorage.getItem('evolved') !== b, before, { timeout: 20000 });
    const s = await readSave(page);
    fn(s);
    const nav = page.waitForEvent('load');
    await page.evaluate(x => window.importGame(LZString.compressToBase64(JSON.stringify(x))), s);
    await nav;
    await ready(page);
}

async function openDungeon(page, sub){
    await page.click('#mainTabs > nav li:nth-child(9) a');
    await page.waitForSelector('#mTabDungeon .dungeon');
    await page.click(`#mTabDungeon nav li:nth-child(${sub + 1}) a`);
    await page.waitForTimeout(300);
}

async function cachedVer(page){
    return page.evaluate(() => { const c = JSON.parse(localStorage.getItem('dungeonBalance') || 'null'); return c ? c.ver : 0; });
}

async function waitCached(page, ver, timeout = 30000){
    const end = Date.now() + timeout;
    while (Date.now() < end){
        if (await cachedVer(page) === ver){ return; }
        await page.waitForTimeout(500);
    }
    throw new Error(`game never got balance v${ver} (has v${await cachedVer(page)})`);
}

async function setField(page, p, value){
    const el = page.locator(`[data-path="${p}"]`);
    await el.fill(String(value));
    await el.press('Tab');
}

async function verText(page){
    return page.innerText('header .ver');
}

async function saveDraft(page, note){
    await page.click('.savebar button.primary');
    await page.fill('.modal .note', note);
    await page.click('.modal .modal-actions button.primary');
}

const results = [];
async function step(name, fn, shot){
    try {
        await fn();
        results.push(['ok', name]);
        console.log(`ok   ${name}`);
    }
    catch (e){
        results.push(['FAIL', name, e.message]);
        console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
        if (shot){ await shot.screenshot({ path: path.join(OUT, `fail-${results.length}.png`) }).catch(() => {}); }
    }
}

// ---------------------------------------------------------------------------
// A game with an unlocked dungeon.

const game = await gamePage();
let account = null;
await step('setup: unlock the dungeon in the game', async () => {
    await editSave(game, s => {
        s.tech.evo = 7;
        s.evolution.final = 100;
        s.evolution.membrane = { count: 100 };
        s.evolution.eukaryotic_cell = { count: 100 };
        ['RNA', 'DNA'].forEach(r => { s.resource[r].display = true; s.resource[r].max = 1000; s.resource[r].amount = 1000; });
    });
    await game.waitForFunction(() => !document.querySelector('#evolution-sentience.cna'), null, { timeout: 15000 });
    await game.click('#evolution-sentience a.button, #evolution-sentience .button');
    await game.waitForSelector('#mTabCivil #city', { state: 'attached', timeout: 20000 });
    await editSave(game, s => { s.stats.reset = 1; s.prestige.Plasmid.count = 40; });
    await openDungeon(game, 0);
    await game.click('#mTabDungeon #dungeonHero button');
    const s = await waitSave(game, x => x.dungeon.unlocked && x.dungeon.account);
    account = s.dungeon.account;
    await adminApi('POST', `/admin/accounts/${account.id}/grant`, { coins: 1000, note: 'it' });
}, game);

const admin = await adminPage();

await step('IT-ADM-1 a wrong key is refused, the right key opens the balance table', async () => {
    await admin.waitForSelector('input.key');
    await login(admin, 'wrong-key');
    await admin.waitForSelector('.login-error');
    assert.match(await admin.innerText('.login-error'), /金鑰不正確/);
    await login(admin);
    await admin.waitForSelector('header .ver');
    assert.equal(await verText(admin), `目前 v${BASE}`);
    assert.ok(await admin.isVisible('.savebar'));
    await admin.screenshot({ path: path.join(OUT, 'admin-balance.png') });
}, admin);

await step('IT-ADM-2 search and edit a price', async () => {
    await admin.fill('input.search', '中加速卡價格');
    await admin.waitForSelector('[data-path="shop.card_mid.price"]');
    await setField(admin, 'shop.card_mid.price', 150);
    assert.match(await admin.innerText('.savebar .status'), /已修改 1 欄/);
    assert.ok(await admin.isVisible('tr.changed[data-row="shop.card_mid.price"] .dot'));
}, admin);

await step('IT-ADM-3 an invalid value is marked and blocks saving', async () => {
    await admin.fill('input.search', 'card_large.price');
    await setField(admin, 'shop.card_large.price', -5);
    assert.ok(await admin.isVisible('tr.error[data-row="shop.card_large.price"] .err'));
    assert.ok(await admin.isDisabled('.savebar button.primary'));
    await admin.screenshot({ path: path.join(OUT, 'admin-invalid.png') });
    await admin.click('tr[data-row="shop.card_large.price"] button.small');   // back to the default
    assert.ok(await admin.isEnabled('.savebar button.primary'));
}, admin);

await step('IT-ADM-6 the draft survives a reload', async () => {
    await admin.reload();
    await admin.waitForSelector('header .ver');
    await admin.fill('input.search', '中加速卡價格');
    assert.equal(await admin.inputValue('[data-path="shop.card_mid.price"]'), '150');
    assert.match(await admin.innerText('.savebar .status'), /已修改 1 欄/);
}, admin);

await step('IT-ADM-4 preview and save make a new version', async () => {
    await admin.click('.savebar button.primary');
    await admin.waitForSelector('.modal table.diff');
    assert.match(await admin.innerText('.modal table.diff'), /200[\s\S]*150/);
    await admin.screenshot({ path: path.join(OUT, 'admin-preview.png') });
    await admin.click('.modal .modal-actions button.primary');   // no note yet
    assert.match(await admin.innerText('.modal .err'), /備註/);
    await admin.fill('.modal .note', 'IT 價格調低');
    await admin.click('.modal .modal-actions button.primary');
    await admin.waitForSelector('.modal', { state: 'detached' });
    assert.equal(await verText(admin), `目前 v${BASE + 1}`);
    assert.match(await admin.innerText('.savebar .status'), /沒有修改/);
}, admin);

await step('IT-ADM-5 the game picks up the new version and the shop charges it', async () => {
    await openDungeon(game, 4);
    await waitCached(game, BASE + 1);
    await game.waitForFunction(() => /150/.test(document.querySelector('#mTabDungeon #dungeonShop').innerText), null, { timeout: 20000 });
    const r = await userApi('POST', '/v1/shop/buy', account, { reqId: 'it-adm-5-' + Date.now(), item: 'card_mid' });
    assert.equal(r.status, 200);
    const acc = (await adminApi('GET', '/admin/accounts')).find(a => a.id === account.id);
    assert.equal(acc.coins, 850);
}, game);

const admin2 = await adminPage();
await step('IT-ADM-7 a stale tab sees the conflict and keeps its edit after reloading', async () => {
    await login(admin2);
    await admin2.waitForSelector('header .ver');
    // Tab A starts editing on the current version.
    await admin.fill('input.search', 'classMaxLevel');
    await setField(admin, 'classMaxLevel', 25);
    // Tab B saves first.
    await admin2.fill('input.search', 'rewards.dailyCap');
    await setField(admin2, 'rewards.dailyCap', 600);
    await saveDraft(admin2, 'IT 每日上限');
    await admin2.waitForSelector('.modal', { state: 'detached' });
    // Tab A saves on a stale base.
    await saveDraft(admin, 'IT 職業等級上限');
    await admin.waitForSelector('.modal .err button');
    assert.match(await admin.innerText('.modal .err'), /另一個分頁/);
    await admin.click('.modal .err button');
    await admin.waitForSelector('.modal', { state: 'detached' });
    await admin.waitForFunction(v => document.querySelector('header .ver').innerText === v, `目前 v${BASE + 2}`);
    assert.match(await admin.innerText('.savebar .status'), /已修改 1 欄/);
    await saveDraft(admin, 'IT 職業等級上限');
    await admin.waitForSelector('.modal', { state: 'detached' });
    assert.equal(await verText(admin), `目前 v${BASE + 3}`);
    const b = await adminApi('GET', '/admin/balance');
    assert.deepEqual(b.overrides, { 'shop.card_mid.price': 150, 'rewards.dailyCap': 600, classMaxLevel: 25 });
}, admin);

await step('IT-ADM-12 the game shows the new class level cap, also offline from its cache', async () => {
    await waitCached(game, BASE + 3);
    await openDungeon(game, 1);
    await game.waitForFunction(() => / \/ 25/.test(document.querySelector('#mTabDungeon #dungeonClass').innerText), null, { timeout: 10000 });
    await game.evaluate(() => localStorage.setItem('dungeonServer', 'http://127.0.0.1:9'));
    await game.reload();
    await ready(game);
    await openDungeon(game, 1);
    assert.match(await game.innerText('#mTabDungeon #dungeonClass'), / \/ 25/);
    await game.evaluate(u => localStorage.setItem('dungeonServer', u), SERVER);
    await game.reload();
    await ready(game);
}, game);

await step('IT-ADM-8 the simulator compares saved and edited side by side', async () => {
    await admin.fill('input.search', 'difficulty.hard');
    await setField(admin, 'dungeon.difficulty.hard', 3);
    await admin.click('nav.tabs [data-tab="sim"]');
    await admin.click('[data-preset="mixed"]');
    await admin.click('.sim-form .run');
    await admin.waitForSelector('.sim-result', { timeout: 15000 });
    const heads = await admin.$$eval('.sim-result thead th', t => t.map(x => x.innerText));
    assert.equal(heads.length, 4, heads.join('|'));
    assert.match(heads[1], new RegExp(`v${BASE + 3}`));
    assert.match(heads[2], /編輯中/);
    const ms = Number((await admin.innerText('.sim-out p.muted')).match(/(\d+) 毫秒/)[1]);
    assert.ok(ms < 2000, `${ms} ms`);
    await admin.screenshot({ path: path.join(OUT, 'admin-sim.png') });
    await admin.click('nav.tabs [data-tab="balance"]');
}, admin);

await step('IT-CMB-7 the simulator shows time, rewards per hour and floor times', async () => {
    await admin.click('nav.tabs [data-tab="sim"]');
    await admin.click('[data-preset="vets"]');
    await admin.click('.sim-form .run');
    await admin.waitForSelector('.sim-result', { timeout: 15000 });
    const text = await admin.innerText('.sim-result');
    ['平均副本時間', '每小時獎勵', '每人平均加倍層數', '每層時間', '隊伍角色'].forEach(l => assert.match(text, new RegExp(l)));
    assert.match(text, /坦克/);
    await admin.screenshot({ path: path.join(OUT, 'admin-sim-4b.png'), fullPage: true });
    await admin.click('nav.tabs [data-tab="balance"]');
}, admin);

await step('IT-CMB-8 the balance table has combat and floor tilt groups, no floor time', async () => {
    await admin.fill('input.search', '');
    const groupsText = await admin.innerText('nav.groups');
    assert.match(groupsText, /戰鬥/);
    assert.match(groupsText, /層傾向/);
    await admin.click('nav.groups button:has-text("戰鬥")');
    await admin.waitForSelector('[data-path="combat.timeScale"]');
    await admin.screenshot({ path: path.join(OUT, 'admin-combat.png'), fullPage: true });
    await admin.fill('input.search', '每層時間');
    await admin.waitForTimeout(300);
    assert.equal(await admin.$$eval('[data-path="dungeon.floorMs"]', e => e.length), 0);
    await admin.fill('input.search', '');
}, admin);

await step('IT-ADM-10 export then import gives the same draft', async () => {
    await admin.click('nav.tabs [data-tab="balance"]');
    const [dl] = await Promise.all([admin.waitForEvent('download', { timeout: 10000 }), admin.click('.savebar button:has-text("匯出")')]);
    const file = path.join(OUT, 'balance-export.json');
    await dl.saveAs(file);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(data.format, 'evolve-dungeon-balance');
    assert.equal(data.overrides['dungeon.difficulty.hard'], 3);
    await admin.click('.savebar button:has-text("捨棄修改")');
    assert.match(await admin.innerText('.savebar .status'), /沒有修改/);
    await admin.setInputFiles('.savebar input[type=file]', file);
    await admin.waitForFunction(() => /已修改 1 欄/.test(document.querySelector('.savebar .status').innerText));
    // A file with an unknown field is imported without it.
    data.overrides['gone.field'] = 1;
    writeFileSync(file, JSON.stringify(data));
    await admin.setInputFiles('.savebar input[type=file]', file);
    await admin.waitForSelector('.modal li');
    assert.match(await admin.innerText('.modal'), /gone\.field/);
    await admin.click('.modal .modal-actions button');
    await admin.click('.savebar button:has-text("捨棄修改")');
}, admin);

await step('IT-ADM-9 history shows changes and restores an old version', async () => {
    await admin.click('nav.tabs [data-tab="history"]');
    await admin.waitForSelector(`tr[data-ver="${BASE + 3}"]`);
    await admin.click(`tr[data-ver="${BASE + 1}"] button:has-text("查看")`);
    await admin.waitForSelector('table.history tr.detail:not([hidden]) table.diff');
    await admin.screenshot({ path: path.join(OUT, 'admin-history.png') });
    await admin.click(`tr[data-ver="${BASE}"] button:has-text("還原到此版")`);
    await admin.waitForSelector('.modal table.diff');
    await admin.click('.modal .modal-actions button.primary');
    await admin.waitForSelector('.modal', { state: 'detached' });
    assert.equal(await verText(admin), `目前 v${BASE + 4}`);
    const b = await adminApi('GET', '/admin/balance');
    assert.deepEqual(b.overrides, start.overrides);
    await waitCached(game, BASE + 4);
}, admin);

await step('IT-ADM-11 grant from the accounts tab and disband from the rooms tab', async () => {
    await admin.click('nav.tabs [data-tab="accounts"]');
    await admin.waitForSelector(`tr[data-account="${account.id}"]`);
    await admin.click(`tr[data-account="${account.id}"] button:has-text("發放")`);
    await admin.fill('.modal input[name=coins]', '100');
    await admin.click('.modal .modal-actions button.primary');
    await admin.waitForSelector('.modal', { state: 'detached' });
    const acc = (await adminApi('GET', '/admin/accounts')).find(a => a.id === account.id);
    assert.equal(acc.coins, 950);
    // A gathering room of another player.
    const host = (await (await fetch(SERVER + '/v1/accounts', { method: 'POST', headers: { 'X-Admin-Key': ADMIN_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ reqId: 'it-adm-11-' + Date.now() }) })).json()).account;
    const snap = { cls: 'warrior', stats: { str: 20, con: 20, int: 5, agi: 10, def: 10, eva: 5 }, skills: [], lv: 3 };
    const room = (await userApi('POST', '/v1/rooms', host, { reqId: 'it-adm-11r-' + Date.now(), diff: 'normal', snapshot: snap })).body.room;
    await admin.click('nav.tabs [data-tab="rooms"]');
    await admin.waitForSelector(`tr[data-room="${room.id}"]`);
    await admin.click(`tr[data-room="${room.id}"] button`);
    assert.match(await admin.innerText(`tr[data-room="${room.id}"] button`), /確認/);
    await admin.click(`tr[data-room="${room.id}"] button`);
    await admin.waitForSelector(`tr[data-room="${room.id}"]`, { state: 'detached' });
    const rooms = await adminApi('GET', '/admin/rooms?state=disbanded');
    assert.ok(rooms.some(r => r.id === room.id));
    await admin.screenshot({ path: path.join(OUT, 'admin-rooms.png') });
}, admin);

await step('IT-ADM-4C-1/2 the rotation tab lists four weeks; pin and unpin next week', async () => {
    await admin.click('nav.tabs [data-tab="rotation"]');
    await admin.waitForSelector('table.rotation tbody tr');
    assert.equal(await admin.$$eval('table.rotation tbody tr', e => e.length), 4);
    assert.match(await admin.innerText('table.rotation tbody tr >> nth=0'), /本週/);
    const row = 'table.rotation tbody tr >> nth=1';
    await admin.click(`${row} >> button.pin`);
    await admin.waitForSelector('.modal select');
    const pool = ['proof_one', 'class_book', 'train_pack_big'];
    for (let i = 0; i < 3; i++){ await admin.selectOption(`.modal select[name=item${i}]`, pool[i]); }
    await admin.screenshot({ path: path.join(OUT, 'admin-rotation-pin.png') });
    await admin.click('.modal .modal-actions button.primary');
    await admin.waitForSelector('.modal', { state: 'detached' });
    assert.match(await admin.innerText(`${row} >> td.source`), /指定/);
    assert.match(await admin.innerText(row), /勇氣之證、職業經驗書、大訓練手冊包/);
    await admin.screenshot({ path: path.join(OUT, 'admin-rotation.png') });
    await admin.click(`${row} >> button.unpin`);
    await admin.waitForFunction(() => /^隨機$/.test(document.querySelectorAll('table.rotation tbody tr')[1].querySelector('td.source').innerText.trim()));
}, admin);

await step('IT-ADM-4C-3 the theme group saves a new version', async () => {
    const before = await adminApi('GET', '/admin/balance');
    await admin.click('nav.tabs [data-tab="balance"]');
    await admin.fill('input.search', '');
    assert.match(await admin.innerText('nav.groups'), /副本主題/);
    assert.match(await admin.innerText('nav.groups'), /輪替商店/);
    await admin.click('nav.groups button:has-text("副本主題")');
    await admin.waitForSelector('[data-path="themes.colossus.regenPct"]');
    assert.equal(await admin.$$eval('select[data-path="themes.forge.floors.0"] option', o => o.length), 4);
    await admin.screenshot({ path: path.join(OUT, 'admin-themes.png'), fullPage: true });
    await setField(admin, 'themes.colossus.regenPct', 0.02);
    await saveDraft(admin, 'IT 巨像再生');
    await admin.waitForSelector('.modal', { state: 'detached' });
    assert.equal(await verText(admin), `目前 v${before.ver + 1}`);
    await admin.click('nav.tabs [data-tab="history"]');
    await admin.waitForSelector(`tr[data-ver="${before.ver + 1}"]`);
    // Put the server back for the other integration tests.
    await adminApi('POST', `/admin/balance/${before.ver}/restore`, { base: before.ver + 1, note: 'IT reset' });
}, admin);

await step('IT-ADM-4C-4 the simulator runs a theme', async () => {
    await admin.click('nav.tabs [data-tab="sim"]');
    await admin.click('[data-preset="vets"]');
    await admin.check('.sim-form input[name=simtheme][value=forge]');
    await admin.click('.sim-form .run');
    await admin.waitForSelector('.sim-result', { timeout: 15000 });
    const text = await admin.innerText('.sim-result');
    assert.match(text, /噴發 [\d.]+ 次/);
    assert.match(text, /每小時奧術粉塵/);
    await admin.screenshot({ path: path.join(OUT, 'admin-sim-forge.png'), fullPage: true });
}, admin);

await step('no page errors', async () => {
    assert.deepEqual(errors, []);
});

await browser.close();
web.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed. Screenshots in ${OUT}`);
process.exitCode = failed.length ? 1 : 0;
