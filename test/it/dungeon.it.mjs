// Integration test for the phase 1 dungeon (test plan section IT).
// Runs the built game (evolve/main.js) in headless Chromium, plays real resets and writes the test saves.
//
//   npm run build && node test/it/dungeon.it.mjs
//
// Options (environment variables):
//   EVOLVE_CDN_DIR  folder with the unpkg libraries (jquery, vue, buefy, ...) when unpkg.com is not reachable
//   IT_OUT          folder for screenshots (default: system temp folder)
//   IT_FIXTURES=1   rewrite test/fixtures/*.txt with the saves made during the run
import { createRequire } from 'node:module';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from '../../src/dungeon/config.js';
import { makeRelic } from '../../src/dungeon/core.js';
import { defaultDungeon } from '../../src/dungeon/state.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.IT_OUT || path.join(os.tmpdir(), 'evolve-it');
const FIXTURES = path.join(ROOT, 'test/fixtures');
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

const server = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/'){ p = '/index.html'; }
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !existsSync(f) || statSync(f).isDirectory()){ res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    res.end(readFileSync(f));
});
await new Promise(r => server.listen(0, r));
const URL_BASE = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const errors = [];

async function routes(page){
    await page.route(/^https:\/\/(fonts\.googleapis\.com|www\.googletagmanager\.com)\//, r => r.abort());
    if (process.env.EVOLVE_CDN_DIR){
        await page.route('https://unpkg.com/**', r => {
            const file = CDN_FILES[r.request().url().replace('https://unpkg.com/', '')];
            return file
                ? r.fulfill({ body: readFileSync(path.join(process.env.EVOLVE_CDN_DIR, file)), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } })
                : r.abort();
        });
    }
}

const page = await context.newPage();
await routes(page);
page.on('pageerror', e => errors.push(e.stack || e.message));
await page.clock.install();

async function ready(){
    await page.waitForSelector('#mainTabs > nav li', { state: 'attached', timeout: 30000 });
    await page.waitForTimeout(1500);
}

async function readSave(){
    return page.evaluate(() => JSON.parse(LZString.decompressFromUTF16(localStorage.getItem('evolved'))));
}

// Waits for the game's own autosave (once per game day) so the save reflects the live state.
async function freshSave(){
    const before = await page.evaluate(() => localStorage.getItem('evolved'));
    await page.waitForFunction(b => localStorage.getItem('evolved') !== b, before, { timeout: 20000 });
    return readSave();
}

// Polls the autosave until `pred(save)` holds.
async function waitSave(pred, timeout = 30000){
    const end = Date.now() + timeout;
    let s;
    while (Date.now() < end){
        s = await readSave();
        if (pred(s)){ return s; }
        await page.waitForTimeout(500);
    }
    throw new Error('save never matched: ' + pred.toString());
}

async function importSave(state){
    const nav = page.waitForEvent('load');
    await page.evaluate(s => window.importGame(LZString.compressToBase64(JSON.stringify(s))), state);
    await nav;
    await ready();
}

async function exportSave(name){
    const data = await page.evaluate(() => window.exportGame());
    if (process.env.IT_FIXTURES){
        mkdirSync(FIXTURES, { recursive: true });
        writeFileSync(path.join(FIXTURES, `${name}.txt`), data + '\n');
    }
    return data;
}

async function editSave(fn){
    const s = await freshSave();
    fn(s);
    await importSave(s);
}

async function mainTabs(){
    return page.$$eval('#mainTabs > nav li', lis => lis.map(li => ({ text: li.innerText.trim(), visible: li.offsetParent !== null })));
}

async function evolveToCivilization(){
    await editSave(s => {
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

async function launchMad(){
    await editSave(s => {
        s.civic.mad = { display: true, armed: false };
        s.settings.showCivic = true;
        s.settings.showMil = true;
        s.settings.civTabs = 2;
        s.settings.govTabs = 3;
    });
    await page.click('#mad .mdlaunch button');
    await page.waitForEvent('load', { timeout: 30000 });
    await ready();
}

async function openDungeon(sub){
    await page.click('#mainTabs > nav li:nth-child(9) a');
    await page.waitForSelector('#mTabDungeon .dungeon');
    if (sub !== undefined){
        await page.click(`#mTabDungeon nav li:nth-child(${sub + 1}) a`);
        await page.waitForTimeout(300);
    }
}

const results = [];
async function step(name, fn){
    try {
        await fn();
        results.push(['ok', name]);
        console.log(`ok   ${name}`);
    }
    catch (e){
        results.push(['FAIL', name, e.message]);
        console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
        await page.screenshot({ path: path.join(OUT, `fail-${results.length}.png`) }).catch(() => {});
    }
}

// ---------------------------------------------------------------------------

await page.goto(URL_BASE);
await ready();

await step('IT-UI-1 a new game has no dungeon tab', async () => {
    await evolveToCivilization();
    const s = await freshSave();
    assert.equal(s.stats.reset || 0, 0);
    assert.ok(s.dungeon, 'dungeon state created');
    assert.equal(s.dungeon.unlocked, false);
    const tabs = await mainTabs();
    assert.equal(tabs[8].visible, false, 'tab 9 hidden');
    await exportSave('never-reset');
});

await step('IT-RST-0 first MAD before unlocking gives nothing', async () => {
    await launchMad();
    const s = await readSave();
    assert.equal(s.stats.reset, 1);
    assert.equal(s.dungeon.relics.length, 0);
    assert.equal(s.dungeon.hero.exp, 0);
});

await step('IT-UI-2 dungeon tab shows right of settings after a reset', async () => {
    await evolveToCivilization();
    await editSave(s => { s.prestige.Plasmid.count = 40; });
    const tabs = await mainTabs();
    assert.equal(tabs[8].visible, true);
    assert.equal(tabs[8].text, 'Dungeon');
    assert.match(tabs[7].text, /Settings/);
    await exportSave('post-first-mad');
});

await step('IT-UNL-1 unlock with plasmids in the UI', async () => {
    await openDungeon(0);
    await page.click('#mTabDungeon #dungeonHero button');
    const s = await freshSave();
    assert.equal(s.dungeon.unlocked, true);
    assert.equal(s.prestige.Plasmid.count, 25);
    await page.screenshot({ path: path.join(OUT, 'unlocked-en.png') });
});

await step('IT-RST-1 MAD after unlocking grants exp and a relic', async () => {
    const species = (await readSave()).race.species;
    await launchMad();
    let s = await readSave();
    assert.equal(s.stats.reset, 2);
    assert.equal(s.dungeon.relics.length, 1);
    assert.equal(s.dungeon.relics[0].race, species);
    assert.equal(s.dungeon.relics[0].rarity, config.resets.mad);
    assert.equal(s.dungeon.hero.level, 2);
    await waitSave(x => /last reset gave your hero 100 EXP/.test(JSON.stringify(x.lastMsg)));
});

await step('IT-DGN-1 run reveals floors over time and pays out', async () => {
    await evolveToCivilization();
    await openDungeon(3);
    await page.click('#mTabDungeon #dungeonRun .button');
    let s = await freshSave();
    assert.ok(s.dungeon.run, 'run started');
    const total = s.dungeon.run.result.floors.length;
    await page.clock.fastForward('02:10');
    s = await waitSave(x => x.dungeon.run.revealed >= 1);
    assert.equal(s.dungeon.run.revealed, 1);
    await page.clock.fastForward('20:00');
    s = await waitSave(x => x.dungeon.run.done);
    assert.equal(s.dungeon.run.revealed, total);
    const rewards = s.dungeon.run.rewards;
    await page.click('#mTabDungeon #dungeonRun .dungeonBox > div .button');
    s = await waitSave(x => x.dungeon.run === null);
    assert.equal(s.dungeon.run, null);
    assert.equal(s.dungeon.coins, rewards.coins);
    assert.equal(s.dungeon.history.length, 1);
    await page.screenshot({ path: path.join(OUT, 'run-claimed-en.png') });
});

// Late-game save: made from the live game plus a generated dungeon state.
function lateDungeon(){
    const d = defaultDungeon();
    d.unlocked = true;
    d.capTier = 1;
    d.hero.level = 35;
    d.hero.exp = 120;
    d.hero.classes.warrior = { lv: 14, skills: ['smash', 'taunt'] };
    d.hero.classes.mage = { lv: 8, skills: ['fireball'] };
    d.hero.classes.ranger = { lv: 3, skills: [] };
    d.hero.classes.berserker = { lv: 4, skills: [] };
    d.hero.cls = 'warrior';
    const races = [['human', 'humanoid'], ['troll', 'giant'], ['entish', 'plant'], ['sharkin', 'aquatic'], ['balorg', 'demonic'], ['seraph', 'angelic']];
    const ends = ['mad', 'mad', 'bioseed', 'blackhole', 'ascend', 'apotheosis'];
    ends.forEach((end, i) => {
        d.relics.push(makeRelic({ id: i + 1, race: races[i][0], genus: races[i][1], tier: config.resets[end], seed: 1000 + i, time: Date.UTC(2026, 10, i + 1) }));
    });
    d.nextRelicId = ends.length + 1;
    d.hero.relics = [4, 6, 5];
    d.mats = { train: 60, arcane: 6, proof: 1 };
    d.coins = 1500;
    d.cards = { small: 2, mid: 1, large: 0 };
    return d;
}

function achieveKeys(){
    const strings = JSON.parse(readFileSync(path.join(ROOT, 'strings/strings.json'), 'utf8'));
    return Object.keys(strings).filter(k => /^achieve_.+_name$/.test(k)).map(k => k.slice(8, -5));
}

await step('IT-LATE-1 late-game save loads in Traditional Chinese', async () => {
    await editSave(s => {
        s.settings.locale = 'zh-TW';
        s.stats.reset = 40;
        Object.assign(s.prestige.Plasmid, { count: 5000 });
        Object.assign(s.prestige.Phage, { count: 300 });
        Object.assign(s.prestige.Dark, { count: 25 });
        Object.assign(s.prestige.Harmony, { count: 5 });
        Object.assign(s.prestige.AICore, { count: 2 });
        achieveKeys().slice(0, 60).forEach(k => { s.stats.achieve[k] = { l: 5, a: 5, h: 0, e: 5, m: 0, mg: 0 }; });
        s.dungeon = lateDungeon();
    });
    const tabs = await mainTabs();
    assert.equal(tabs[8].text, '地下城');
    await exportSave('late-game');
    for (const [i, name] of ['hero', 'class', 'relics', 'run', 'shop'].entries()){
        await openDungeon(i);
        await page.screenshot({ path: path.join(OUT, `late-${name}-zh.png`) });
    }
    await openDungeon(0);
    const text = await page.innerText('#mTabDungeon #dungeonHero');
    assert.match(text, /成就加成：全能力 \+6%/);
    assert.match(text, /35/);
});

await step('IT-ACC-1 speed card fills the pool, which drains when no native accel time is left', async () => {
    await openDungeon(4);
    await page.click('#mTabDungeon #dungeonShop .dungeonShopItem:nth-of-type(1) .button');   // buy small card
    let s = await freshSave();
    assert.equal(s.dungeon.coins, 1500 - config.shop.card_small.price);
    assert.equal(s.dungeon.cards.small, 3);
    const at = s.settings.at;
    await page.locator('#mTabDungeon #dungeonShop .dungeonShopItem', { hasText: '小加速卡（' }).locator('.button').click();
    s = await freshSave();
    const pool = s.dungeon.cardAt;
    assert.ok(pool > 0 && pool <= config.cards.small);
    s = await freshSave();
    s = await freshSave();
    if (at <= 0){
        assert.ok(s.dungeon.cardAt < pool, 'pool drains when there is no native accel time');
    }
    else {
        assert.equal(s.dungeon.cardAt, pool, 'native accel time is spent first');
    }
    await page.screenshot({ path: path.join(OUT, 'late-shop-card-zh.png') });
});

console.log(`\n${results.filter(r => r[0] === 'ok').length}/${results.length} steps passed. Screenshots: ${OUT}`);
if (errors.length){
    console.log('Page errors:\n' + errors.join('\n'));
}
await browser.close();
server.close();
process.exit(results.every(r => r[0] === 'ok') && errors.length === 0 ? 0 : 1);
