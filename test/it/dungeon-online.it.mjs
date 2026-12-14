// Integration test for the phase 2 online dungeon (test plan section IT-ON).
// Runs the built game in headless Chromium against a local dungeon server (wrangler dev).
//
//   cd server && npm run dev            # needs .dev.vars with ADMIN_KEY=dev-admin, TEST_MODE=1, TEST_TIME_SCALE=0.2
//   npm run build && node test/it/dungeon-online.it.mjs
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
const OUT = process.env.IT_OUT || path.join(os.tmpdir(), 'evolve-it-online');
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
await adminApi('PUT', '/admin/settings', { max_accounts: 5000, signups_per_ip_day: 5000 });

const browser = await chromium.launch();
const errors = [];
const serverCalls = [];

async function newPage(serverUrl = SERVER){
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(u => { if (!localStorage.getItem('dungeonServer')){ localStorage.setItem('dungeonServer', u); } }, serverUrl);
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

// ---------------------------------------------------------------------------

const page = shotPage = await newPage();
let account = null;
const BUY_SMALL = '#mTabDungeon #dungeonShop .dungeonShopItem:not(.dungeonCard):not(.dungeonPending):not(.dungeonWeekItem) >> nth=0 >> .button';

await step('IT-ON-7 no server request before the dungeon is unlocked', async () => {
    await evolveToCivilization(page);
    await editSave(page, s => { s.stats.reset = 1; s.prestige.Plasmid.count = 40; });
    await page.waitForTimeout(6000);   // at least one game day of dungeon ticks
    assert.deepEqual(serverCalls, []);
});

await step('IT-ON-10 unlocking while offline is blocked and keeps plasmids', async () => {
    await page.evaluate(() => localStorage.setItem('dungeonServer', 'http://127.0.0.1:9'));
    await page.reload();
    await ready(page);
    await openDungeon(page, 0);
    await page.click('#mTabDungeon #dungeonHero button');
    await page.waitForSelector('#mTabDungeon .dungeonOffline', { timeout: 15000 });
    const s = await readSave(page);
    assert.equal(s.dungeon.unlocked, false);
    assert.equal(s.dungeon.account, null);
    assert.equal(s.prestige.Plasmid.count, 40);
    await page.screenshot({ path: path.join(OUT, 'unlock-offline-en.png') });
    await page.evaluate(u => localStorage.setItem('dungeonServer', u), SERVER);
    await page.reload();
    await ready(page);
});

await step('IT-ON-1 unlocking creates the server account and spends plasmids after it', async () => {
    await openDungeon(page, 0);
    await page.click('#mTabDungeon #dungeonHero button');
    const s = await waitSave(page, x => x.dungeon.unlocked && x.dungeon.account);
    account = s.dungeon.account;
    assert.match(account.id, /^a_/);
    assert.ok(account.secret);
    assert.equal(s.prestige.Plasmid.count, 40 - config.unlockCost);
    const list = await adminApi('GET', '/admin/accounts');
    assert.ok(list.some(a => a.id === account.id), 'account on the server');
    assert.match(await walletOnScreen(page), /冒險者|Adventurer|#\d+/);
    await page.screenshot({ path: path.join(OUT, 'unlocked-online-en.png') });
});

await step('IT-ON-2 editing coins in the save does not change the wallet', async () => {
    await editSave(page, s => { s.dungeon.coins = 99999; });
    const text = await walletOnScreen(page);
    assert.doesNotMatch(text, /99999/);
});

await step('IT-ON-3 a run is resolved on the server and pays into the wallet', async () => {
    await openDungeon(page, 3);
    await page.click('#mTabDungeon .dungeonDiff[data-diff=easy]');
    await page.click('#mTabDungeon #dungeonRun .dungeonSoloStart');
    await page.waitForSelector('#mTabDungeon #dungeonRun .dungeonRunBar', { timeout: 10000 });
    let s = await waitSave(page, x => x.dungeon.run && x.dungeon.run.server);
    // TEST_TIME_SCALE shortens floors; the tab syncs when a floor is due.
    // Phase 3: the run pays out by itself; the result waits for "Got it".
    await page.waitForSelector('#mTabDungeon #dungeonRun .dungeonResult', { timeout: 90000 });
    await page.screenshot({ path: path.join(OUT, 'run-done-en.png') });
    await page.click('#mTabDungeon #dungeonRun .dungeonSeen');
    s = await waitSave(page, x => x.dungeon.history.length === 1 && !x.dungeon.run, 15000);
    // A level 1 hero may lose floor 1 in the phase 4b combat model, so the payment can be zero.
    const h = s.dungeon.history[0];
    assert.ok(h.floors.length >= 1 && h.totalMs > 0, 'result in the history');
    const list = await adminApi('GET', '/admin/accounts');
    const a = list.find(x => x.id === account.id);
    assert.ok(a.coins >= h.rewards.coins && a.train >= h.rewards.train, 'wallet paid');
});

await step('IT-ON-4 buying a card makes a pending item, claiming adds it to the save', async () => {
    await adminApi('POST', `/admin/accounts/${account.id}/grant`, { coins: 2000, note: 'it' });
    await page.reload();
    await ready(page);
    await openDungeon(page, 4);
    await page.waitForSelector('#mTabDungeon #dungeonShop .dungeonShopItem .button');
    const before = (await readSave(page)).dungeon.cards.small;
    await page.click(BUY_SMALL);
    await page.waitForSelector('#mTabDungeon #dungeonShop .dungeonPending', { timeout: 10000 });
    await page.click('#mTabDungeon #dungeonShop .dungeonClaimAll');
    const s = await waitSave(page, x => x.dungeon.cards.small === before + 1, 10000);
    assert.equal(s.dungeon.claimedItems.length, 1);
    assert.equal(await page.$$eval('#mTabDungeon #dungeonShop .dungeonPending', e => e.length), 0);
});

await step('IT-ON-12 using a card shows the pool timer in the top bar', async () => {
    await page.locator('#mTabDungeon #dungeonShop .dungeonCard').first().locator('.button').click();
    await page.waitForSelector('.dungeonPool', { state: 'visible', timeout: 10000 });
    assert.match(await page.innerText('.dungeonPool'), /\d/);
    await page.screenshot({ path: path.join(OUT, 'topbar-pool-en.png') });
});

await step('IT-ON-8 export shows the account warning', async () => {
    await page.click('#mainTabs > nav li:nth-child(8) a');
    await page.waitForTimeout(500);
    const warn = page.locator('.dungeonExportWarn');
    assert.ok(await warn.isVisible(), 'warning visible');
});

await step('IT-ON-6 the exported save carries the account to another browser', async () => {
    const data = await page.evaluate(() => window.exportGame());
    const other = await newPage();
    const nav = other.waitForEvent('load');
    await other.evaluate(x => window.importGame(x), data);
    await nav;
    await ready(other);
    const s = await readSave(other);
    assert.equal(s.dungeon.account.id, account.id);
    const mine = await walletOnScreen(page);
    const theirs = await walletOnScreen(other);
    assert.equal(theirs.split('\n').pop(), mine.split('\n').pop());
    await other.context().close();
});

await step('IT-ON-5 a server failure shows the offline banner, retry recovers', async () => {
    await page.route(SERVER + '/**', r => r.abort());
    await openDungeon(page, 4);
    await page.click(BUY_SMALL);
    await page.waitForSelector('#mTabDungeon .dungeonOffline', { timeout: 15000 });
    await page.screenshot({ path: path.join(OUT, 'offline-en.png') });
    await page.unroute(SERVER + '/**');
    await page.click('#mTabDungeon .dungeonOffline .button');
    await page.waitForSelector('#mTabDungeon .dungeonOffline', { state: 'detached', timeout: 15000 });
});

// ---- phase 4c ----

await step('IT-THM-1/2 pick the forge, it is remembered, the run shows it', async () => {
    await openDungeon(page, 3);
    await page.waitForSelector('#mTabDungeon .dungeonLobby');
    await page.click('#mTabDungeon .dungeonTheme[data-theme=forge]');
    await page.reload();
    await ready(page);
    await openDungeon(page, 3);
    assert.equal(await page.getAttribute('#mTabDungeon .dungeonTheme[data-theme=forge]', 'aria-checked'), 'true', 'theme remembered');
    await page.screenshot({ path: path.join(OUT, 'lobby-themes-en.png') });
    await page.click('#mTabDungeon .dungeonDiff[data-diff=easy]');
    await page.click('#mTabDungeon #dungeonRun .dungeonSoloStart');
    await page.waitForSelector('#mTabDungeon .dungeonRunning', { timeout: 10000 });
    assert.match(await page.innerText('#mTabDungeon .dungeonRunning'), /Forge pit/);
    await page.waitForSelector('#mTabDungeon #dungeonRun .dungeonResult', { timeout: 120000 });
    const text = await page.innerText('#mTabDungeon .dungeonResult');
    assert.match(text, /Forge pit/);
    if (/Floor 5/.test(text)){ assert.match(text, /Lava Lord · \d+ lava eruptions/); }
    await page.click('#mTabDungeon #dungeonRun .dungeonSeen');
    const s = await waitSave(page, x => x.dungeon.history.length === 2, 15000);
    assert.equal(s.dungeon.history[0].theme, 'forge');
});

await step('IT-ROT-1 the shop has permanent and weekly sections', async () => {
    await openDungeon(page, 4);
    await page.waitForSelector('#mTabDungeon .dungeonWeekItem');
    assert.equal(await page.$$eval('#mTabDungeon .dungeonWeekItem', e => e.length), 3);
    const text = await page.innerText('#mTabDungeon #dungeonShop');
    assert.match(text, /Always available/);
    assert.match(text, /This week\s+Next rotation /);
});

await step('IT-ROT-2 buy and claim a class manual and a reroll ticket', async () => {
    const now = Date.now();
    const tw = new Date(now + 8 * 3600000);
    const { weekKey } = await import('../../src/dungeon/core.js');
    const wk = weekKey(new Date(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate()));
    await adminApi('PUT', `/admin/rotation/${wk}`, { items: ['class_book', 'relic_reroll', 'arcane_pack'] });
    await adminApi('POST', `/admin/accounts/${account.id}/grant`, { coins: 2000, note: 'it 4c' });
    await page.reload();
    await ready(page);
    await openDungeon(page, 4);
    await page.waitForSelector('#mTabDungeon .dungeonWeekItem');
    await page.locator('#mTabDungeon .dungeonWeekItem', { hasText: 'Class manual' }).locator('.button').click();
    await page.waitForSelector('#mTabDungeon #dungeonShop .dungeonPending', { timeout: 10000 });
    await page.locator('#mTabDungeon .dungeonWeekItem', { hasText: 'Relic reroll ticket' }).locator('.button').click();
    await page.waitForFunction(() => document.querySelectorAll('#mTabDungeon #dungeonShop .dungeonPending').length === 2, null, { timeout: 10000 });
    await page.screenshot({ path: path.join(OUT, 'shop-week-en.png') });
    await page.click('#mTabDungeon #dungeonShop .dungeonClaimAll');
    const s = await waitSave(page, x => (x.dungeon.tickets || []).length === 2, 10000);
    assert.deepEqual(s.dungeon.tickets.map(t => t.kind).sort(), ['class_book', 'relic_reroll']);
});

await step('IT-ROT-3 a class manual raises the ranger without switching', async () => {
    await openDungeon(page, 1);
    await page.waitForSelector('#mTabDungeon .dungeonUseBook');
    assert.match(await page.innerText('#mTabDungeon .dungeonMats'), /Class manuals\s+1/);
    const before = (await readSave(page)).dungeon.hero;
    await page.locator('#mTabDungeon #dungeonClass .dungeonClass', { hasText: 'Ranger' }).locator('.dungeonUseBook').click();
    const s = await waitSave(page, x => x.dungeon.hero.classes.ranger.lv === before.classes.ranger.lv + 1, 20000);
    assert.equal(s.dungeon.hero.cls, before.cls);
    assert.equal(s.dungeon.tickets.filter(t => t.kind === 'class_book').length, 0);
});

await step('IT-ROT-4 a reroll ticket rerolls a relic, fixed by the ticket', async () => {
    const { rerollRelic } = await import('../../src/dungeon/core.js');
    const { hashSeed } = await import('../../src/dungeon/rng.js');
    const relic = { id: 1, race: 'human', genus: 'humanoid', rarity: 3, affixes: [{ s: 'str', v: 4 }, { s: 'agi', v: 4 }, { s: 'eva', v: 4 }], t: 0 };
    await editSave(page, s => { s.dungeon.relics = [relic]; s.dungeon.nextRelicId = 2; });
    const ticket = (await readSave(page)).dungeon.tickets.find(t => t.kind === 'relic_reroll');
    const want = rerollRelic(relic, hashSeed(ticket.id, 1)).affixes;
    await openDungeon(page, 2);
    page.once('dialog', d => d.accept());
    await page.click('#mTabDungeon .dungeonReroll');
    const s = await waitSave(page, x => x.dungeon.tickets.length === 0, 20000);
    assert.deepEqual(s.dungeon.relics[0].affixes, want);
    assert.match(await page.innerText('#mTabDungeon #dungeonRelics'), /Rerolled:/);
    await page.screenshot({ path: path.join(OUT, 'relic-reroll-en.png') });
});

await step('IT-CLS-1 a level 20 hero promotes a ranger to bard', async () => {
    await adminApi('POST', `/admin/accounts/${account.id}/grant`, { proof: 1, note: 'it 4c' });
    await editSave(page, s => { s.dungeon.hero.level = 20; s.dungeon.hero.classes.ranger.lv = 10; });
    await openDungeon(page, 1);
    const row = page.locator('#mTabDungeon #dungeonClass .dungeonPromoteItem', { hasText: 'Bard' });
    await row.locator('.button').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('#mTabDungeon #dungeonClass .dungeonPromoteItem')].some(d => /Bard/.test(d.innerText) && !d.querySelector('.button').disabled), null, { timeout: 15000 });
    await row.locator('.button').click();
    const s = await waitSave(page, x => !!x.dungeon.hero.classes.bard, 15000);
    assert.equal(s.dungeon.hero.classes.bard.lv, 1);
    assert.match(await page.innerText('#mTabDungeon #dungeonClass'), /War song/);
});

await step('IT-ON-11 a phase 1 save gets an account and imports its coins once', async () => {
    const p1 = await newPage();
    shotPage = p1;
    await evolveToCivilization(p1);
    await editSave(p1, s => {
        s.settings.locale = 'zh-TW';
        s.stats.reset = 5;
        const d = defaultDungeon();
        d.unlocked = true;
        d.coins = 1500;
        d.mats = { train: 60, arcane: 6, proof: 1 };
        d.cards = { small: 1, mid: 0, large: 0 };
        s.dungeon = d;
    });
    const s = await waitSave(p1, x => x.dungeon.account && x.dungeon.migrated, 20000);
    const list = await adminApi('GET', '/admin/accounts');
    const a = list.find(x => x.id === s.dungeon.account.id);
    assert.equal(a.coins, 1500);
    assert.equal(a.train, 60);
    for (const [i, name] of ['hero', 'class', 'relics', 'run', 'shop'].entries()){
        await openDungeon(p1, i);
        await p1.waitForTimeout(300);
        await p1.screenshot({ path: path.join(OUT, `online-${name}-zh.png`) });
    }
    assert.match(await p1.innerText('#mTabDungeon #dungeonShop'), /1500/);
    await p1.context().close();
    shotPage = page;
});

console.log(`\n${results.filter(r => r[0] === 'ok').length}/${results.length} steps passed. Screenshots: ${OUT}`);
if (errors.length){
    console.log('Page errors:\n' + errors.join('\n'));
}
await browser.close();
web.close();
process.exit(results.every(r => r[0] === 'ok') && errors.length === 0 ? 0 : 1);
