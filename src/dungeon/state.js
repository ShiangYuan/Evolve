// Dungeon state and player actions. Every function takes the game's global object `g` as a parameter
// so it can be tested with a fake object. Actions return false (and change nothing) when not allowed.
import { config } from './config.js';
import { hashSeed } from './rng.js';
import { simulateExpedition } from './combat.js';
import {
    applyExp, levelCap, trainCost, relicSlots, achievementStars, achievementBonus, finalStats,
    makeRelic, runRewards, dayKey, weekKey, rerollRelic
} from './core.js';

export const DUNGEON_VERSION = 1;

export function defaultDungeon(){
    const classes = {};
    Object.keys(config.classes).forEach(function(id){
        if (config.classes[id].base){ classes[id] = { lv: 1, skills: [] }; }
    });
    return {
        v: DUNGEON_VERSION,
        unlocked: false,
        hero: { exp: 0, level: 1, cls: 'warrior', classes, relics: [] },
        capTier: 0,
        relics: [],
        nextRelicId: 1,
        mats: { train: 0, arcane: 0, proof: 0 },
        coins: 0,
        cards: { small: 0, mid: 0, large: 0 },
        cardAt: 0,
        daily: { key: '', coins: 0, cleared: false, buys: {} },
        weekly: { key: '', buys: {} },
        run: null,
        history: [],
        // Phase 2: the server account bound to this save, and server item IDs already applied.
        account: null,
        migrated: false,
        claimedItems: [],
        // Phase 4c: claimed class books and relic reroll tickets not used yet ({ id, kind }).
        tickets: []
    };
}

// Creates or upgrades g.dungeon without touching anything else (FR-SAV-2).
export function ensureDungeon(g){
    const def = defaultDungeon();
    if (!g.dungeon || typeof g.dungeon !== 'object'){
        g.dungeon = def;
    }
    else {
        Object.keys(def).forEach(function(k){
            if (g.dungeon[k] === undefined){ g.dungeon[k] = def[k]; }
        });
        g.dungeon.v = DUNGEON_VERSION;
    }
    if (g.settings){
        g.settings.showDungeon = dungeonVisible(g);
        if (g.settings.dungeonTabs === undefined){ g.settings.dungeonTabs = 0; }
    }
    return g.dungeon;
}

export function dungeonVisible(g){
    return !!(g.stats && g.stats.reset && g.stats.reset >= 1);
}

function plasmidKey(g){
    return g.race && g.race.universe === 'antimatter' ? 'AntiPlasmid' : 'Plasmid';
}

export function unlockCost(g){
    return { res: plasmidKey(g), amount: config.unlockCost };
}

export function canUnlock(g){
    const d = g.dungeon;
    const c = unlockCost(g);
    return !d.unlocked && dungeonVisible(g) && g.prestige[c.res] && g.prestige[c.res].count >= c.amount;
}

export function unlock(g){
    if (!canUnlock(g)){ return false; }
    const c = unlockCost(g);
    g.prestige[c.res].count -= c.amount;
    g.dungeon.unlocked = true;
    return true;
}

// ---- Level ----

export function heroCap(g){
    return levelCap(g.dungeon.capTier);
}

export function gainExp(g, amount){
    const h = g.dungeon.hero;
    const before = h.level;
    const r = applyExp(h.level, h.exp + amount, heroCap(g));
    h.level = r.level;
    h.exp = r.exp;
    return h.level - before;
}

export function nextCapBreak(g){
    const tier = g.dungeon.capTier + 1;
    return config.capBreak[tier] ? { tier, ...config.capBreak[tier] } : null;
}

// Returns the [resource, amount] the player can pay with, or null.
export function capBreakPayment(g){
    const next = nextCapBreak(g);
    if (!next || !next.open){ return null; }
    for (const [res, amt] of next.any){
        if (g.prestige[res] && g.prestige[res].count >= amt){ return [res, amt]; }
    }
    return null;
}

export function breakCap(g){
    if (!g.dungeon.unlocked){ return false; }
    const pay = capBreakPayment(g);
    if (!pay){ return false; }
    g.prestige[pay[0]].count -= pay[1];
    g.dungeon.capTier++;
    gainExp(g, 0);
    return true;
}

// ---- Classes ----

// A run locks the hero (class, relics) from departure until its rewards are claimed.
export function runActive(g){
    return !!g.dungeon.run;
}

export function canLevelClass(g, cls){
    const c = g.dungeon.hero.classes[cls];
    return !!c && c.lv < config.classMaxLevel && g.dungeon.mats.train >= trainCost(c.lv);
}

export function levelClass(g, cls){
    if (!canLevelClass(g, cls)){ return false; }
    const c = g.dungeon.hero.classes[cls];
    g.dungeon.mats.train -= trainCost(c.lv);
    c.lv++;
    return true;
}

export function canLearnSkill(g, cls, idx){
    const c = g.dungeon.hero.classes[cls];
    if (!c){ return false; }
    const skill = config.classes[cls].skills[idx];
    return !!skill && !c.skills.includes(skill) && c.lv >= config.skillLevels[idx] && g.dungeon.mats.arcane >= config.skillCost[idx];
}

export function learnSkill(g, cls, idx){
    if (!canLearnSkill(g, cls, idx)){ return false; }
    g.dungeon.mats.arcane -= config.skillCost[idx];
    g.dungeon.hero.classes[cls].skills.push(config.classes[cls].skills[idx]);
    return true;
}

export function canPromote(g, adv){
    const def = config.classes[adv];
    const h = g.dungeon.hero;
    if (!def || !def.from || h.classes[adv]){ return false; }
    const base = h.classes[def.from];
    return h.level >= config.promote.heroLevel && !!base && base.lv >= config.promote.classLevel && g.dungeon.mats.proof >= config.promote.proof;
}

export function promote(g, adv){
    if (!canPromote(g, adv)){ return false; }
    g.dungeon.mats.proof -= config.promote.proof;
    g.dungeon.hero.classes[adv] = { lv: 1, skills: [] };
    return true;
}

export function switchClass(g, cls){
    if (runActive(g) || !g.dungeon.hero.classes[cls]){ return false; }
    g.dungeon.hero.cls = cls;
    return true;
}

// ---- Relics ----

export function findRelic(g, id){
    return g.dungeon.relics.find(r => r.id === id);
}

export function equipRelic(g, id){
    const h = g.dungeon.hero;
    if (runActive(g) || !findRelic(g, id) || h.relics.includes(id) || h.relics.length >= relicSlots(h.level)){ return false; }
    h.relics.push(id);
    return true;
}

export function unequipRelic(g, id){
    const h = g.dungeon.hero;
    if (runActive(g) || !h.relics.includes(id)){ return false; }
    h.relics = h.relics.filter(r => r !== id);
    return true;
}

export function decomposeRelic(g, id){
    const relic = findRelic(g, id);
    if (!relic || g.dungeon.hero.relics.includes(id)){ return false; }
    g.dungeon.relics = g.dungeon.relics.filter(r => r.id !== id);
    gainExp(g, config.rarity[relic.rarity].decomposeExp);
    return true;
}

// ---- Stats ----

export function achBonus(g){
    return achievementBonus(achievementStars(g.stats && g.stats.achieve));
}

export function heroStats(g, cls){
    const h = g.dungeon.hero;
    cls = cls || h.cls;
    const relics = h.relics.map(id => findRelic(g, id)).filter(Boolean);
    return finalStats(cls, h.classes[cls].lv, relics, achBonus(g));
}

export function heroSnapshot(g){
    const h = g.dungeon.hero;
    return {
        cls: h.cls,
        lv: h.classes[h.cls].lv,
        level: h.level,
        skills: h.classes[h.cls].skills.slice(),
        stats: heroStats(g)
    };
}

// ---- Reset hook ----

// Called before the game wipes the current race. Returns what was granted, or null.
export function onReset(g, end, { species, genus, now }){
    const d = g.dungeon;
    if (!d || !d.unlocked || g.sim){ return null; }
    const tier = config.resets[end] || 1;
    const exp = config.tierExp[tier];
    const levels = gainExp(g, exp);
    const relic = makeRelic({
        id: d.nextRelicId++,
        race: species, genus, tier,
        seed: hashSeed(g.seed, g.stats ? g.stats.reset : 0, end, d.nextRelicId),
        time: now
    });
    d.relics.push(relic);
    d.lastGain = { end, tier, exp, levels, relic: relic.id, t: now };
    return { tier, exp, levels, relic, known: !!config.resets[end] };
}

// ---- Daily / weekly ----

export function todayKey(now){
    return dayKey(new Date(now));
}

function refreshPeriods(g, now){
    const d = g.dungeon;
    const date = new Date(now);
    const dk = dayKey(date), wk = weekKey(date);
    if (d.daily.key !== dk){ d.daily = { key: dk, coins: 0, cleared: false, buys: {} }; }
    if (d.weekly.key !== wk){ d.weekly = { key: wk, buys: {} }; }
}

// ---- Dungeon runs ----

export function canStartRun(g, diff){
    return g.dungeon.unlocked && !g.dungeon.run && config.dungeon.difficulty[diff] !== undefined;
}

export function startRun(g, diff, now){
    if (!canStartRun(g, diff)){ return false; }
    const snapshot = heroSnapshot(g);
    const seed = hashSeed(now, g.seed, g.dungeon.history.length);
    const result = simulateExpedition([snapshot], diff, seed);
    g.dungeon.run = { diff, start: now, seed, snapshot, result, revealed: 0, done: false, rewards: null };
    return true;
}

// Advances the run by real time. Returns the floors newly revealed (for messages).
export function tickRun(g, now){
    const run = g.dungeon.run;
    if (!run || run.done || run.server){ return []; }
    const total = run.result.floors.length;
    const target = run.result.floors.filter(f => f.endMs <= now - run.start).length;
    const revealed = [];
    while (run.revealed < target){
        revealed.push(run.result.floors[run.revealed]);
        run.revealed++;
    }
    if (run.revealed >= total){
        refreshPeriods(g, now);
        run.rewards = runRewards(run.result, 0, run.diff, { dailyCoins: g.dungeon.daily.coins, clearedToday: g.dungeon.daily.cleared });
        run.done = true;
    }
    return revealed;
}

export function claimRun(g, now){
    const d = g.dungeon;
    const run = d.run;
    if (!run || !run.done){ return false; }
    refreshPeriods(g, now);
    const r = run.rewards;
    d.coins += r.coins;
    d.daily.coins += r.coins;
    if (r.firstClear){ d.daily.cleared = true; }
    d.mats.train += r.train;
    d.mats.arcane += r.arcane;
    d.mats.proof += r.proof;
    d.history.unshift({ t: run.start, diff: run.diff, cls: run.snapshot.cls, floors: run.result.floors, cleared: run.result.cleared, rewards: r });
    if (d.history.length > config.dungeon.historyMax){ d.history.length = config.dungeon.historyMax; }
    d.run = null;
    return true;
}

// ---- Shop and cards ----

export function shopRemaining(g, item, now){
    refreshPeriods(g, now);
    const def = config.shop[item];
    if (def.daily){ return def.daily - (g.dungeon.daily.buys[item] || 0); }
    if (def.weekly){ return def.weekly - (g.dungeon.weekly.buys[item] || 0); }
    return Infinity;
}

export function canBuy(g, item, now){
    const def = config.shop[item];
    return !!def && g.dungeon.unlocked && g.dungeon.coins >= def.price && shopRemaining(g, item, now) > 0;
}

export function buy(g, item, now){
    if (!canBuy(g, item, now)){ return false; }
    const d = g.dungeon, def = config.shop[item];
    d.coins -= def.price;
    if (def.daily){ d.daily.buys[item] = (d.daily.buys[item] || 0) + 1; }
    if (def.weekly){ d.weekly.buys[item] = (d.weekly.buys[item] || 0) + 1; }
    if (def.card){ d.cards[def.card]++; }
    if (def.mats){ Object.keys(def.mats).forEach(k => { d.mats[k] += def.mats[k]; }); }
    return true;
}

export function canUseCard(g, type){
    const d = g.dungeon;
    return d.cards[type] > 0 && d.cardAt + config.cards[type] <= config.cardPoolMax;
}

export function useCard(g, type){
    if (!canUseCard(g, type)){ return false; }
    g.dungeon.cards[type]--;
    g.dungeon.cardAt += config.cards[type];
    return true;
}

export function cardPoolActive(g){
    return !!(g.dungeon && g.dungeon.cardAt > 0);
}

// Spends one game day from the card pool. Returns true if a day was spent.
export function consumeCardPool(g){
    if (!cardPoolActive(g)){ return false; }
    g.dungeon.cardAt--;
    return true;
}

// ---- Phase 2: server-backed helpers (pure; the network calls live in online.js) ----

export function hasAccount(g){
    return !!(g.dungeon && g.dungeon.account && g.dungeon.account.id);
}

// Local coins and materials to import once when the account is created (FR-MIG-1).
export function migratePayload(g){
    const d = g.dungeon;
    if (d.migrated){ return undefined; }
    return { coins: d.coins || 0, train: d.mats.train || 0, arcane: d.mats.arcane || 0, proof: d.mats.proof || 0 };
}

// Stores the new account in the save and clears the local wallet, which the server now owns.
export function applyAccount(g, account){
    const d = g.dungeon;
    d.account = { id: account.id, secret: account.secret };
    d.migrated = account.id;
    d.coins = 0;
    d.mats = { train: 0, arcane: 0, proof: 0 };
    d.daily = { key: '', coins: 0, cleared: false, buys: {} };
    d.weekly = { key: '', buys: {} };
}

// Finishes a phase 1 local run at once so its rewards are part of the import.
export function settleLocalRun(g, now){
    const run = g.dungeon.run;
    if (!run || run.server){ return false; }
    tickRun(g, run.start + (run.result.totalMs || 0));
    return claimRun(g, now);
}

const CARD_OF_ITEM = { card_small: 'small', card_mid: 'mid', card_large: 'large' };
const TICKET_KINDS = ['class_book', 'relic_reroll'];

// ---- Phase 4c tickets (SD 4c section 7) ----

export function ticketCount(g, kind){
    return (g.dungeon.tickets || []).filter(t => t.kind === kind).length;
}

function takeTicket(g, kind){
    const d = g.dungeon;
    const i = (d.tickets || []).findIndex(t => t.kind === kind);
    return i < 0 ? null : d.tickets.splice(i, 1)[0];
}

export function canUseClassBook(g, cls){
    const c = g.dungeon.hero.classes[cls];
    return !runActive(g) && !!c && c.lv < config.classMaxLevel && ticketCount(g, 'class_book') > 0;
}

// A class book raises any owned class by one level, without switching to it.
export function useClassBook(g, cls){
    if (!canUseClassBook(g, cls)){ return false; }
    takeTicket(g, 'class_book');
    g.dungeon.hero.classes[cls].lv++;
    return true;
}

export function canReroll(g, relicId){
    return !runActive(g) && !!findRelic(g, relicId) && ticketCount(g, 'relic_reroll') > 0;
}

// The new values come from the ticket and the relic, so reloading the page cannot pick another result.
export function rerollPreview(g, relicId){
    const t = (g.dungeon.tickets || []).find(x => x.kind === 'relic_reroll');
    const r = findRelic(g, relicId);
    return t && r ? rerollRelic(r, hashSeed(t.id, r.id)) : null;
}

export function useReroll(g, relicId){
    if (!canReroll(g, relicId)){ return false; }
    const next = rerollPreview(g, relicId);
    takeTicket(g, 'relic_reroll');
    const r = findRelic(g, relicId);
    r.affixes = next.affixes;
    return true;
}

// Adds claimed server items to the local card bag once each (FR-SHP-3). Returns how many were added.
export function applyClaimedItems(g, claimed){
    const d = g.dungeon;
    let added = 0;
    (claimed || []).forEach(function(it){
        const card = CARD_OF_ITEM[it.kind];
        const ticket = TICKET_KINDS.includes(it.kind);
        if ((!card && !ticket) || d.claimedItems.includes(it.id)){ return; }
        if (card){ d.cards[card]++; }
        else { d.tickets.push({ id: it.id, kind: it.kind }); }
        d.claimedItems.push(it.id);
        added++;
    });
    if (d.claimedItems.length > config.server.claimedItemsKeep){
        d.claimedItems = d.claimedItems.slice(-config.server.claimedItemsKeep);
    }
    return added;
}

// Server-paid class changes: the server already took the materials, so only the local level changes.
export function applyLevelClass(g, cls){
    const c = g.dungeon.hero.classes[cls];
    if (!c || c.lv >= config.classMaxLevel){ return false; }
    c.lv++;
    return true;
}

export function applyLearnSkill(g, cls, idx){
    const c = g.dungeon.hero.classes[cls];
    const skill = config.classes[cls].skills[idx];
    if (!c || !skill || c.skills.includes(skill)){ return false; }
    c.skills.push(skill);
    return true;
}

export function applyPromote(g, adv){
    if (g.dungeon.hero.classes[adv] || !config.classes[adv]){ return false; }
    g.dungeon.hero.classes[adv] = { lv: 1, skills: [] };
    return true;
}

// Requirement checks without the material cost (the server checks the cost).
export function canLevelClassOnline(g, cls, wallet){
    const c = g.dungeon.hero.classes[cls];
    return !!c && c.lv < config.classMaxLevel && !!wallet && wallet.train >= trainCost(c.lv);
}

export function canLearnSkillOnline(g, cls, idx, wallet){
    const c = g.dungeon.hero.classes[cls];
    const skill = c && config.classes[cls].skills[idx];
    return !!skill && !c.skills.includes(skill) && c.lv >= config.skillLevels[idx] && !!wallet && wallet.arcane >= config.skillCost[idx];
}

export function canPromoteOnline(g, adv, wallet){
    const def = config.classes[adv];
    const h = g.dungeon.hero;
    if (!def || !def.from || h.classes[adv]){ return false; }
    const base = h.classes[def.from];
    return h.level >= config.promote.heroLevel && !!base && base.lv >= config.promote.classLevel && !!wallet && wallet.proof >= config.promote.proof;
}

// The snapshot sent to the server: only what the simulation needs.
export function runSnapshot(g){
    const s = heroSnapshot(g);
    return { cls: s.cls, stats: s.stats, skills: s.skills, lv: s.lv };
}

// Marks the hero as away while the server run is open (keeps the phase 1 lock).
export function markServerRun(g, run){
    g.dungeon.run = run ? { server: true, id: run.id, diff: run.diff, start: run.start, snapshot: { cls: run.cls } } : null;
}

// Phase 3: the hero is locked only while a room is running; gathering leaves classes and relics free (SD 10).
export function applyRoomLock(g, room){
    if (room && room.state === 'running'){
        const mine = room.members.find(m => m.me) || room.members[0];
        markServerRun(g, { id: room.id, diff: room.diff, start: room.start, cls: mine.cls });
    }
    else if (g.dungeon.run && g.dungeon.run.server){
        markServerRun(g, null);
    }
}

export function pushHistory(g, claimed){
    const d = g.dungeon;
    if (claimed.id && d.history.some(h => h.id === claimed.id)){ return; }
    d.history.unshift({ id: claimed.id, t: claimed.start, diff: claimed.diff, theme: claimed.theme || 'random', cls: claimed.cls, floors: claimed.floors, cleared: claimed.cleared, rewards: claimed.rewards, party: claimed.party || null, totalMs: claimed.totalMs || 0 });
    if (d.history.length > config.dungeon.historyMax){ d.history.length = config.dungeon.historyMax; }
}

// A settled room from /v1/me `results`, in the history format (own hero's numbers, teammates listed).
export function resultHistory(r){
    const mine = r.members.find(m => m.slot === r.slot) || r.members[0];
    return {
        id: r.id, start: r.start, diff: r.diff, theme: r.theme || 'random', cls: mine.cls, cleared: r.cleared, rewards: r.rewards, totalMs: r.totalMs || 0,
        floors: r.floors.map(f => ({
            floor: f.floor, tilt: f.tilt, win: f.win, move: f.move, kill: f.kill, rest: f.rest,
            dealt: f.heroes[r.slot].dealt, taken: f.heroes[r.slot].taken, down: f.heroes[r.slot].down, lucky: f.heroes[r.slot].lucky,
            boss: !!f.boss, mech: f.mech || null,
            minionTaken: f.heroes[r.slot].minionTaken, siphon: f.heroes[r.slot].siphon
        })),
        party: r.members.length > 1 ? r.members.map(m => ({ name: m.name, cls: m.cls })) : null
    };
}

// Room codes: upper case, no spaces or dashes (SD 11.3).
export function normalizeCode(code){
    return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}

// Card names: under one hour show minutes (phase 1 showed "0 hours" for the small card).
export function cardDuration(type){
    const seconds = config.cards[type] * 2.5;
    return seconds < 3600 ? { n: Math.round(seconds / 60), unit: 'min' } : { n: Math.round(seconds / 3600), unit: 'hour' };
}
