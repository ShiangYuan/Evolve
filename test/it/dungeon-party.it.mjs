// Integration test for phase 3 party rooms (phase 3 test plan section 2.3).
// Runs the built game in headless Chromium against a local dungeon server (wrangler dev).
//
//   cd server && npm run dev   # .dev.vars: ADMIN_KEY=dev-admin, TEST_MODE=1, TEST_TIME_SCALE=0.2, TEST_MUSTER_MS=20000
//   npm run build && node test/it/dungeon-party.it.mjs
//
// Options (environment variables):
//   DUNGEON_SERVER  local server URL (default http://127.0.0.1:8787)
//   ADMIN_KEY       admin key of that server (default dev-admin)
//   EVOLVE_CDN_DIR  folder with the unpkg libraries when unpkg.com is not reachable
//   IT_OUT          folder for screenshots (default: system temp folder)
import { createRequire } from 'node:module';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from '../../src/dungeon/config.js';
import { defaultDungeon } from '../../src/dungeon/state.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.IT_OUT || path.join(os.tmpdir(), 'evolve-it-party');
const SERVER = process.env.DUNGEON_SERVER || 'http://127.0.0.1:8787';
const ADMIN_KEY = process.env.ADMIN_KEY || 'dev-admin';
const PORT = 8123;   // must be in the server's ALLOWED_ORIGINS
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
const URL_BASE = `http://localhost:${PORT}/`;

async function adminApi(method, p, body){
    const r = await fetch(SERVER + p, { method, headers: { 'X-Admin-Key': ADMIN_KEY, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(r.ok, `${method} ${p} -> ${r.status}`);
    return r.json();
}
await adminApi('PUT', '/admin/settings', { max_accounts: 1000, signups_per_ip_day: 1000 });

const browser = await chromium.launch();
const errors = [];
const serverCalls = [];

async function newPage(serverUrl = SERVER, { noSocket = false, context: ctx } = {}){
    const context = ctx || await browser.newContext({ viewport: { width: 1400, height: 900 } });
    if (noSocket && !ctx){ await context.addInitScript(() => { delete window.WebSocket; }); }
    if (!ctx){ await context.addInitScript(u => { if (!localStorage.getItem('dungeonServer')){ localStorage.setItem('dungeonServer', u); } }, serverUrl); }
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
    page.on('pageerror', e => errors.push(e.stack || e.message));
    page.on('request', r => { if (r.url().startsWith(SERVER)){ serverCalls.push(r.method() + ' ' + r.url().slice(SERVER.length)); } });
    await page.goto(URL_BASE);
    await ready(page);
    return page;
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

async function importSave(page, s){
    const nav = page.waitForEvent('load');
    await page.evaluate(x => window.importGame(LZString.compressToBase64(JSON.stringify(x))), s);
    await nav;
    await ready(page);
}

// Waits for the game's own autosave so the save reflects the live state.
async function freshSave(page){
    await readSave(page);
    const before = await page.evaluate(() => localStorage.getItem('evolved'));
    await page.waitForFunction(b => localStorage.getItem('evolved') !== b, before, { timeout: 20000 });
    return readSave(page);
}

async function editSave(page, fn){
    const s = await freshSave(page);
    fn(s);
    await importSave(page, s);
}

async function evolveToCivilization(page){
    await editSave(page, s => {
        s.tech.evo = 7;
        s.evolution.final = 100;
        s.evolution.membrane = { count: 100 };
        s.evolution.eukaryotic_cell = { count: 100 };
        ['RNA', 'DNA'].forEach(r => { s.resource[r].display = true; s.resource[r].max = 1000; s.resource[r].amount = 1000; });
    });
    await page.waitForFunction(() => !document.querySelector('#evolution-sentience.cna'), null, { timeout: 15000 });
    await page.click('#evolution-sentience a.button, #evolution-sentience .button');
    await page.waitForSelector('#mTabCivil #city', { state: 'attached', timeout: 20000 });
    await page.waitForTimeout(1000);
}

async function openDungeon(page, sub){
    await page.click('#mainTabs > nav li:nth-child(9) a');
    await page.waitForSelector('#mTabDungeon .dungeon');
    if (sub !== undefined){
        await page.click(`#mTabDungeon nav li:nth-child(${sub + 1}) a`);
        await page.waitForTimeout(300);
    }
}

async function walletOnScreen(page){
    await openDungeon(page, 0);
    await page.waitForSelector('#mTabDungeon .dungeonAccount b');
    return page.innerText('#mTabDungeon .dungeonAccount');
}

const results = [];
let shotPage = null;
async function step(name, fn){
    try {
        await fn();
        results.push(['ok', name]);
        console.log(`ok   ${name}`);
    }
    catch (e){
        results.push(['FAIL', name, e.message]);
        console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
        if (shotPage){ await shotPage.screenshot({ path: path.join(OUT, `fail-${results.length}.png`) }).catch(() => {}); }
    }
}

// A player whose save already has an unlocked dungeon and a server account (created through the admin key).
let nameSeq = 1;
async function player(name, { locale, noSocket } = {}){
    const r = await fetch(SERVER + '/v1/accounts', { method: 'POST', headers: { 'X-Admin-Key': ADMIN_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ reqId: 'it-party-' + Date.now() + '-' + nameSeq++ }) });
    const account = (await r.json()).account;
    await fetch(SERVER + '/v1/me', { method: 'PATCH', headers: { Authorization: `Bearer ${account.id}.${account.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    const page = await newPage(SERVER, { noSocket });
    await editSave(page, s => {
        s.stats.reset = 3;
        if (locale){ s.settings.locale = locale; }
        const d = defaultDungeon();
        d.unlocked = true;
        d.migrated = true;
        d.account = account;
        Object.keys(d.hero.classes).forEach(c => { d.hero.classes[c].lv = 15; });
        d.hero.level = 20;
        s.dungeon = d;
    });
    return { name, page, account, context: page.context() };
}

async function code(p){
    await p.waitForSelector('#mTabDungeon .dungeonRoomCode', { timeout: 15000 });
    return (await p.innerText('#mTabDungeon .dungeonRoomCode')).trim();
}

async function joinWith(p, c){
    await openDungeon(p.page, 3);
    await p.page.fill('#mTabDungeon .dungeonCode', c);
    await p.page.click('#mTabDungeon .dungeonJoin');
}

const memberRows = p => p.page.$$eval('#mTabDungeon .dungeonMembers tr', trs => trs.map(t => t.innerText.trim()).filter(t => !/…$/.test(t)));
async function wallet(id){
    const list = await adminApi('GET', '/admin/accounts');
    return list.find(a => a.id === id);
}

// ---------------------------------------------------------------------------

const A = await player('Alice', { locale: 'zh-TW' });
shotPage = A.page;
const B = await player('Bob');
const C = await player('Cara');

await step('IT-PTY-1 open a room, friends join by code, lists update live', async () => {
    await openDungeon(A.page, 3);
    await A.page.click('#mTabDungeon .dungeonDiff[data-diff=easy]');
    await A.page.click('#mTabDungeon .dungeonOpenRoom');
    const c = await code(A.page);
    assert.match(c, /^[A-Z2-9]{6}$/);
    await joinWith(B, c.toLowerCase());
    await joinWith(C, c.slice(0, 3) + '-' + c.slice(3));
    // A does nothing: the list must update by push (or the minute poll, which is too slow for this timeout).
    await A.page.waitForFunction(() => document.querySelectorAll('#mTabDungeon .dungeonMembers tr b').length === 3, null, { timeout: 15000 });
    await A.page.screenshot({ path: path.join(OUT, 'party-gather-zh.png') });
});

await step('IT-PTY-7 a class change while gathering shows up for the host', async () => {
    await openDungeon(B.page, 1);
    await B.page.locator('#mTabDungeon #dungeonClass .dungeonClass', { hasText: 'Mage' }).locator('.button', { hasText: 'Switch' }).click();
    await A.page.waitForFunction(() => /法師/.test(document.querySelector('#mTabDungeon .dungeonMembers').innerText), null, { timeout: 15000 });
});

let partyRoom;
await step('IT-PTY-2 early start: everyone sees the same floors as they are revealed', async () => {
    await openDungeon(B.page, 3);
    await A.page.click('#mTabDungeon .dungeonStartRoom');
    for (const p of [A, B, C]){
        await p.page.waitForSelector('#mTabDungeon .dungeonRunning .dungeonFloor', { timeout: 20000 });
    }
    const floorsOf = p => p.page.$$eval('#mTabDungeon .dungeonRunning .dungeonFloor .dungeonHeroLine', ls => ls.slice(0, 3).map(l => l.innerText.replace(/^\S+ \S+[:：]/, '').trim()));
    const [fb, fc] = [await floorsOf(B), await floorsOf(C)];
    assert.deepEqual(fb, fc);
    partyRoom = (await adminApi('GET', '/admin/rooms?state=running')).find(r => r.members.includes(A.account.id));
    assert.ok(partyRoom, 'room running on the server');
    await A.page.screenshot({ path: path.join(OUT, 'party-running-zh.png') });
});

await step('IT-CMB-2/4/6 floor heads show tilt and three times; countdown and reload work', async () => {
    const head = await A.page.innerText('#mTabDungeon .dungeonRunning .dungeonFloor p >> nth=0');
    assert.match(head, /第 1 層（(普通|厚血|高攻|迷宮)）(通過 · 移動 \d+:\d\d、擊殺 \d+:\d\d、休息 \d+:\d\d|失敗)/);
    assert.match(await A.page.innerText('#mTabDungeon .dungeonRunning'), /預計 \d+:\d\d 後打完/);
    const before = await C.page.$$eval('#mTabDungeon .dungeonRunning .dungeonFloor', e => e.length);
    await C.page.reload();
    await ready(C.page);
    await openDungeon(C.page, 3);
    await C.page.waitForSelector('#mTabDungeon .dungeonRunning .dungeonFloor', { timeout: 15000 });
    assert.ok(await C.page.$$eval('#mTabDungeon .dungeonRunning .dungeonFloor', e => e.length) >= before);
});

await step('IT-PTY-4 everyone closes the game: the server still pays', async () => {
    const before = await wallet(A.account.id);
    for (const p of [A, B, C]){ await p.page.close(); }
    const end = Date.now() + 120000;   // the 30-minute run limit is 90 s at TEST_TIME_SCALE=0.2
    let rooms;
    do {
        await new Promise(r => setTimeout(r, 2000));
        rooms = await adminApi('GET', '/admin/rooms?state=done');
    } while (!rooms.some(r => r.id === partyRoom.id) && Date.now() < end);
    assert.ok(rooms.some(r => r.id === partyRoom.id), 'room settled with nobody online');
    const after = await wallet(A.account.id);
    assert.ok(after.coins >= before.coins);
});

await step('IT-PTY-3 coming back shows the result and the paid amount', async () => {
    B.page = await newPage(SERVER, { context: B.context });
    shotPage = B.page;
    await openDungeon(B.page, 3);
    await B.page.waitForSelector('#mTabDungeon .dungeonResult', { timeout: 15000 });
    const text = await B.page.innerText('#mTabDungeon .dungeonResult');
    assert.match(text, /paid automatically/);
    assert.match(text, /\+20%/);
    assert.match(text, /\d+:\d\d in total/);
    assert.match(text, /Floor 1 \((normal|thick-skinned|fierce|maze)\)/);
    await B.page.click('#mTabDungeon .dungeonSeen');
    await B.page.waitForSelector('#mTabDungeon .dungeonResult', { state: 'detached', timeout: 10000 });
    const s = await waitSave(B.page, x => x.dungeon.history.length === 1);
    assert.equal(s.dungeon.history[0].party.length, 3);
    assert.ok(s.dungeon.history[0].totalMs > 0);
    assert.match(await B.page.innerText('#mTabDungeon #dungeonRun'), /in total/);
    A.page = await newPage(SERVER, { context: A.context });
    await openDungeon(A.page, 3);
    await A.page.waitForSelector('#mTabDungeon .dungeonResult', { timeout: 15000 });
    await A.page.screenshot({ path: path.join(OUT, 'party-result-zh.png') });
});

await step('IT-PTY-5/8 alone at muster time, without WebSocket: runs solo by polling and pays', async () => {
    const D = await player('Dan', { noSocket: true });
    shotPage = D.page;
    await openDungeon(D.page, 3);
    await D.page.click('#mTabDungeon .dungeonDiff[data-diff=easy]');
    await D.page.click('#mTabDungeon .dungeonOpenRoom');
    await code(D.page);
    // muster 20s + 5 floors x 3s; the page polls once a minute, so allow two polls.
    await D.page.waitForSelector('#mTabDungeon .dungeonResult', { timeout: 150000 });
    assert.match(await D.page.innerText('#mTabDungeon .dungeonResult'), /1 heroes/);
    await D.context.close();
});

await step('IT-PTY-6 a fifth player cannot join a full room', async () => {
    shotPage = A.page;
    B.page = B.page.isClosed() ? await newPage(SERVER, { context: B.context }) : B.page;
    C.page = await newPage(SERVER, { context: C.context });
    const E = await player('Eve');
    const F = await player('Fay');
    await openDungeon(A.page, 3);
    await A.page.click('#mTabDungeon .dungeonDiff[data-diff=easy]');
    await A.page.click('#mTabDungeon .dungeonOpenRoom');
    const c = await code(A.page);
    for (const p of [B, C, E]){ await joinWith(p, c); await p.page.waitForSelector('#mTabDungeon .dungeonGather', { timeout: 10000 }); }
    await joinWith(F, c);
    await F.page.waitForSelector('#mTabDungeon .dungeonError', { timeout: 10000 });
    assert.match(await F.page.innerText('#mTabDungeon .dungeonError'), /full/);
    await F.page.screenshot({ path: path.join(OUT, 'party-full-en.png') });
    await A.page.click('#mTabDungeon .dungeonLeave');
    await B.page.waitForSelector('#mTabDungeon .dungeonLobby', { timeout: 15000 });
});

await step('IT-THM-3 / IT-CLS-2 a colossus room with a summoner', async () => {
    await editSave(B.page, s => {
        s.dungeon.hero.classes.summoner = { lv: 15, skills: ['skeleton', 'siphon'] };
        s.dungeon.hero.cls = 'summoner';
    });
    await openDungeon(A.page, 3);
    await A.page.waitForSelector('#mTabDungeon .dungeonLobby');
    await A.page.click('#mTabDungeon .dungeonTheme[data-theme=colossus]');
    await A.page.click('#mTabDungeon .dungeonDiff[data-diff=easy]');
    await A.page.click('#mTabDungeon .dungeonOpenRoom');
    const c = await code(A.page);
    assert.match(await A.page.innerText('#mTabDungeon .dungeonGather'), /巨像墓穴/);
    await joinWith(B, c);
    await B.page.waitForSelector('#mTabDungeon .dungeonGather', { timeout: 10000 });
    assert.match(await B.page.innerText('#mTabDungeon .dungeonGather'), /Colossus crypt/);
    await A.page.waitForFunction(() => document.querySelectorAll('#mTabDungeon .dungeonMembers tr b').length === 2, null, { timeout: 15000 });
    await A.page.click('#mTabDungeon .dungeonStartRoom');
    await B.page.waitForSelector('#mTabDungeon .dungeonResult', { timeout: 150000 });
    const text = await B.page.innerText('#mTabDungeon .dungeonResult');
    assert.match(text, /Colossus crypt/);
    assert.match(text, /Floor 1 \(thick-skinned\)/);
    assert.match(text, /skeleton took \d+/);
    if (/Floor 5/.test(text)){ assert.match(text, /Sleeping Colossus · regenerated \d+/); }
    await B.page.screenshot({ path: path.join(OUT, 'theme-result-en.png'), fullPage: true });
    await A.page.waitForSelector('#mTabDungeon .dungeonResult', { timeout: 15000 });
    await A.page.screenshot({ path: path.join(OUT, 'theme-result-zh.png'), fullPage: true });
    for (const p of [A, B]){
        while (await p.page.$$eval('#mTabDungeon .dungeonSeen', e => e.length)){
            const n = await p.page.$$eval('#mTabDungeon .dungeonSeen', e => e.length);
            await p.page.click('#mTabDungeon .dungeonSeen >> nth=0');
            await p.page.waitForFunction(k => document.querySelectorAll('#mTabDungeon .dungeonSeen').length < k, n, { timeout: 10000 });
        }
    }
    const s = await waitSave(A.page, x => x.dungeon.history.length >= 1 && x.dungeon.history[0].theme === 'colossus');
    assert.match(await A.page.innerText('#mTabDungeon #dungeonRun'), /巨像墓穴 · 簡單/);
    assert.ok(s);
});

await step('IT-CMB-1 the hero page says luck, not evasion', async () => {
    await openDungeon(A.page, 0);
    const text = await A.page.innerText('#mTabDungeon');
    assert.match(text, /運氣/);
    assert.match(text, /爆擊、獎勵加倍/);
    assert.doesNotMatch(text, /閃避/);
    await A.page.screenshot({ path: path.join(OUT, 'hero-luck-zh.png') });
});

await step('IT-PTY-9 lobby screenshot (zh-TW)', async () => {
    await openDungeon(A.page, 3);
    await A.page.waitForSelector('#mTabDungeon .dungeonLobby');
    await A.page.screenshot({ path: path.join(OUT, 'party-lobby-zh.png') });
});

console.log(`\n${results.filter(r => r[0] === 'ok').length}/${results.length} steps passed. Screenshots: ${OUT}`);
if (errors.length){
    console.log('Page errors:\n' + errors.join('\n'));
}
await browser.close();
web.close();
process.exit(results.every(r => r[0] === 'ok') && errors.length === 0 ? 0 : 1);
