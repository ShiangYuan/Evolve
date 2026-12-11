// Dungeon tab (phase 1 FR-UI, phase 2 SD section 8). Numbers about money come from the server view
// (net.js session); hero, classes and relics stay local.
import { global } from '../vars.js';
import { loc } from '../locale.js';
import { vBind, clearElement, gameLoop } from '../functions.js';
import { races } from '../races.js';
import { config, STATS } from './config.js';
import { expNeeded, trainCost, relicSlots } from './core.js';
import * as state from './state.js';
import { session } from './net.js';
import * as online from './online.js';

const EL = '#mTabDungeon';

// Seconds of real time one accelerated game day saves (a game day is 5s, accel runs it at 2x).
const SECONDS_PER_ACCEL_DAY = 2.5;

export function refreshDungeonUI(){
    const el = $(EL);
    if (el.length > 0 && el[0].__vue__){
        el[0].__vue__.$forceUpdate();
    }
}

function raceName(species){
    return races[species] && races[species].name ? races[species].name : species;
}

function act(fn){
    return function(...args){
        const ok = fn(global, ...args);
        refreshDungeonUI();
        return ok;
    };
}

const template = `
<div class="dungeon">
<div v-if="offline()" class="notification is-warning dungeonOffline">
    {{ 'dungeon_net_offline' | t }} <button class="button is-small" :disabled="busy()" @click="retry()">{{ 'dungeon_net_retry' | t }}</button>
</div>
<p v-if="errorText()" class="has-text-danger dungeonError">{{ errorText() }}</p>
<b-tabs class="resTabs" v-model="s.dungeonTabs" :animated="s.animated">
    <b-tab-item id="dungeonHero">
        <template slot="header">{{ 'dungeon_tab_hero' | t }}</template>
        <div v-if="!d.unlocked" class="dungeonBox">
            <p>{{ 'dungeon_locked' | t }}</p>
            <p>{{ unlockText() }}</p>
            <p class="has-text-grey">{{ 'dungeon_unlock_online' | t }}</p>
            <button class="button" :disabled="!canUnlock() || busy()" @click="unlock()">{{ 'dungeon_unlock' | t }}</button>
        </div>
        <div v-else class="dungeonBox">
            <div class="dungeonAccount">
                <template v-if="me()">
                    <b>{{ me().account.name }}</b>
                    <span :class="session.online === false ? 'has-text-danger' : 'has-text-success'">● {{ (session.online === false ? 'dungeon_net_off' : 'dungeon_net_on') | t }}</span>
                    <button class="button is-small" :disabled="busy()" @click="rename()">{{ 'dungeon_acc_rename' | t }}</button>
                    <p>{{ walletText() }}</p>
                </template>
                <p v-else>{{ (hasAccount() ? 'dungeon_net_loading' : 'dungeon_acc_creating') | t }}</p>
            </div>
            <p v-if="d.lastGain" class="has-text-success">{{ lastGainText() }}</p>
            <p>{{ 'dungeon_hero_level' | t }}: <b>{{ d.hero.level }}</b> / {{ cap() }}</p>
            <p>{{ 'dungeon_hero_exp' | t }}: {{ expText() }}</p>
            <p>{{ capBreakText() }}
                <button v-if="nextBreak()" class="button is-small" :disabled="!capPay()" @click="breakCap()">{{ 'dungeon_cap_break' | t }}</button>
            </p>
            <p>{{ 'dungeon_current_class' | t }}: <b>{{ clsName(d.hero.cls) }}</b> Lv {{ d.hero.classes[d.hero.cls].lv }}</p>
            <table class="dungeonStats">
                <tr v-for="s in stats"><td>{{ statName(s) }}</td><td>{{ heroStats()[s] }}</td></tr>
            </table>
            <p>{{ achText() }}</p>
            <p>{{ 'dungeon_relic_slots' | t }}: {{ d.hero.relics.length }} / {{ slots() }}</p>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonClass">
        <template slot="header">{{ 'dungeon_tab_class' | t }}</template>
        <div class="dungeonBox">
            <p>{{ matsText() }}</p>
            <p v-if="locked()" class="has-text-warning">{{ 'dungeon_locked_run' | t }}</p>
            <div v-for="id in ownedClasses()" class="dungeonClass" :key="id">
                <h3><b>{{ clsName(id) }}</b> Lv {{ d.hero.classes[id].lv }} / ${config.classMaxLevel}
                    <span v-if="id === d.hero.cls" class="has-text-success">({{ 'dungeon_equipped' | t }})</span></h3>
                <button class="button is-small" :disabled="!canLevel(id)" @click="levelClass(id)">{{ levelText(id) }}</button>
                <button class="button is-small" :disabled="locked() || id === d.hero.cls" @click="switchClass(id)">{{ 'dungeon_switch' | t }}</button>
                <span v-for="(sk, i) in classSkills(id)">
                    <button v-if="!d.hero.classes[id].skills.includes(sk)" class="button is-small" :disabled="!canLearn(id, i)" @click="learn(id, i)">{{ learnText(sk, i) }}</button>
                    <span v-else class="tag is-info">{{ skillName(sk) }}</span>
                </span>
            </div>
            <div v-for="id in promotable()" class="dungeonClass" :key="'p' + id">
                <h3>{{ clsName(id) }} <span class="has-text-grey">({{ 'dungeon_promote_from' | t }} {{ clsName(fromOf(id)) }})</span></h3>
                <button class="button is-small" :disabled="!canPromote(id)" @click="promote(id)">{{ promoteText() }}</button>
            </div>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonRelics">
        <template slot="header">{{ 'dungeon_tab_relics' | t }}</template>
        <div class="dungeonBox">
            <p>{{ 'dungeon_relic_slots' | t }}: {{ d.hero.relics.length }} / {{ slots() }}</p>
            <p v-if="d.relics.length === 0">{{ 'dungeon_no_relics' | t }}</p>
            <div v-for="r in d.relics" class="dungeonRelic" :key="r.id">
                <span :class="'rarity' + r.rarity">{{ relicName(r) }}</span>
                <span>{{ affixText(r) }}</span>
                <button v-if="!equipped(r.id)" class="button is-small" :disabled="locked() || d.hero.relics.length >= slots()" @click="equip(r.id)">{{ 'dungeon_equip' | t }}</button>
                <button v-else class="button is-small" :disabled="locked()" @click="unequip(r.id)">{{ 'dungeon_unequip' | t }}</button>
                <button class="button is-small" :disabled="equipped(r.id)" @click="decompose(r.id)">{{ decomposeText(r) }}</button>
            </div>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonRun">
        <template slot="header">{{ 'dungeon_tab_run' | t }}<span v-if="runDone()" class="tag is-danger dungeonBadge">!</span></template>
        <div class="dungeonBox">
            <p v-if="!d.unlocked">{{ 'dungeon_locked' | t }}</p>
            <div v-else-if="!run()">
                <p>{{ 'dungeon_pick_diff' | t }}</p>
                <button v-for="diff in diffs" class="button" :disabled="!ready() || locked()" @click="start(diff)">{{ diffName(diff) }}</button>
            </div>
            <div v-else>
                <p>{{ runHeader() }}</p>
                <p v-for="f in run().floors">{{ floorText(f) }}</p>
                <div v-if="!run().done">
                    <p>{{ nextFloorText() }}</p>
                    <progress class="progress is-small is-info" :value="run().revealed" :max="run().total"></progress>
                    <p class="has-text-grey">{{ 'dungeon_run_away' | t }}</p>
                </div>
                <div v-else>
                    <p><b>{{ runResultText() }}</b></p>
                    <p>{{ rewardText(run().rewards) }}</p>
                    <button class="button" :disabled="busy()" @click="claim()">{{ 'dungeon_claim' | t }}</button>
                </div>
            </div>
            <h3 v-if="d.history.length">{{ 'dungeon_history' | t }}</h3>
            <p v-for="h in d.history" class="has-text-grey">{{ historyText(h) }}</p>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonShop">
        <template slot="header">{{ 'dungeon_tab_shop' | t }}<span v-if="items().length" class="tag is-danger dungeonBadge">{{ items().length }}</span></template>
        <div class="dungeonBox">
            <template v-if="me()">
                <p>{{ 'dungeon_coins' | t }}: <b>{{ me().wallet.coins }}</b> ({{ dailyText() }})</p>
                <p class="has-text-grey">{{ 'dungeon_reset_time' | t }}</p>
                <div v-for="item in me().shop" class="dungeonShopItem">
                    <span>{{ itemName(item.id) }}</span>
                    <span>{{ priceText(item) }}</span>
                    <button class="button is-small" :disabled="!canBuy(item)" @click="buy(item.id)">{{ 'dungeon_buy' | t }}</button>
                </div>
                <h3>{{ 'dungeon_pending' | t }} ({{ items().length }})
                    <button v-if="items().length" class="button is-small dungeonClaimAll" :disabled="busy()" @click="claimItems(items().map(i => i.id))">{{ 'dungeon_claim_all' | t }}</button></h3>
                <div v-for="it in items()" class="dungeonShopItem dungeonPending">
                    <span>{{ itemName(it.kind) }}</span>
                    <span class="has-text-grey">{{ timeText(it.t) }}</span>
                    <button class="button is-small" :disabled="busy()" @click="claimItems([it.id])">{{ 'dungeon_claim_item' | t }}</button>
                </div>
            </template>
            <p v-else>{{ 'dungeon_net_loading' | t }}</p>
            <h3>{{ 'dungeon_cards' | t }}</h3>
            <div v-for="c in cardTypes" class="dungeonShopItem dungeonCard">
                <span>{{ cardName(c) }} x{{ d.cards[c] }}</span>
                <button class="button is-small" :disabled="!canUseCard(c)" @click="useCard(c)">{{ 'dungeon_use' | t }}</button>
            </div>
            <p>{{ poolText() }}</p>
        </div>
    </b-tab-item>
</b-tabs>
</div>`;

export function drawDungeon(){
    clearElement($(EL));
    $(EL).append(template);
    vBind({
        el: EL,
        data: {
            s: global.settings,
            d: global.dungeon,
            session,
            stats: STATS,
            diffs: Object.keys(config.dungeon.difficulty),
            cardTypes: Object.keys(config.cards)
        },
        methods: {
            me(){ return session.me; },
            wallet(){ return session.me ? session.me.wallet : null; },
            items(){ return session.me ? session.me.items : []; },
            run(){ return session.me ? session.me.run : null; },
            runDone(){ const r = this.run(); return !!(r && r.done); },
            hasAccount(){ return state.hasAccount(global); },
            busy(){ return session.busy; },
            ready(){ return !!session.me && !session.busy && session.online !== false; },
            offline(){ return session.online === false; },
            locked(){ return state.runActive(global); },
            errorText(){
                const e = session.error;
                if (!e || e === 'offline'){ return ''; }
                const key = `dungeon_err_${e}`;
                const txt = loc(key);
                return txt === key ? loc('dungeon_err_server_error') : txt;
            },
            retry(){ return online.retry(); },
            canUnlock(){ return state.canUnlock(global); },
            unlock(){ return online.unlockOnline(); },
            unlockText(){
                const c = state.unlockCost(global);
                return loc('dungeon_unlock_cost', [c.amount, loc(`resource_${c.res}_name`)]);
            },
            rename(){
                const name = window.prompt(loc('dungeon_acc_rename_prompt'), session.me ? session.me.account.name : '');
                if (name){ online.renameOnline(name); }
            },
            walletText(){
                const w = this.wallet();
                return loc('dungeon_wallet', [w.coins, w.train, w.arcane, w.proof]);
            },
            cap(){ return state.heroCap(global); },
            expText(){
                const h = global.dungeon.hero;
                return h.level >= state.heroCap(global) ? loc('dungeon_exp_capped', [h.exp]) : `${h.exp} / ${expNeeded(h.level)}`;
            },
            nextBreak(){ return state.nextCapBreak(global); },
            capPay(){ return state.capBreakPayment(global); },
            breakCap: act(state.breakCap),
            capBreakText(){
                const next = state.nextCapBreak(global);
                if (!next){ return loc('dungeon_cap_max'); }
                if (!next.open){ return loc('dungeon_cap_closed'); }
                const cost = next.any.map(([res, amt]) => `${amt} ${loc(`resource_${res}_name`)}`).join(' / ');
                return loc('dungeon_cap_next', [config.caps[next.tier], cost]);
            },
            lastGainText(){
                const g = global.dungeon.lastGain;
                const r = state.findRelic(global, g.relic);
                return loc('dungeon_last_gain', [g.exp, r ? this.relicName(r) : '-']);
            },
            heroStats(){ return state.heroStats(global); },
            statName(s){ return loc(`dungeon_stat_${s}`); },
            achText(){ return loc('dungeon_ach_bonus', [Math.round(state.achBonus(global) * 100)]); },
            slots(){ return relicSlots(global.dungeon.hero.level); },
            clsName(id){ return loc(`dungeon_class_${id}`); },
            skillName(id){ return loc(`dungeon_skill_${id}`); },
            matsText(){
                const w = this.wallet();
                return w ? loc('dungeon_mats', [w.train, w.arcane, w.proof]) : loc('dungeon_net_loading');
            },
            ownedClasses(){ return Object.keys(global.dungeon.hero.classes); },
            classSkills(id){ return config.classes[id].skills; },
            canLevel(id){ return this.ready() && state.canLevelClassOnline(global, id, this.wallet()); },
            levelClass(id){ return online.spendOnline('train', id); },
            levelText(id){
                const c = global.dungeon.hero.classes[id];
                return c.lv >= config.classMaxLevel ? loc('dungeon_max') : loc('dungeon_train', [trainCost(c.lv)]);
            },
            switchClass: act(state.switchClass),
            canLearn(id, i){ return this.ready() && state.canLearnSkillOnline(global, id, i, this.wallet()); },
            learn(id, i){ return online.spendOnline('skill', id, i); },
            learnText(sk, i){ return loc('dungeon_learn', [loc(`dungeon_skill_${sk}`), config.skillLevels[i], config.skillCost[i]]); },
            promotable(){
                return Object.keys(config.classes).filter(id => config.classes[id].from && !global.dungeon.hero.classes[id]);
            },
            fromOf(id){ return config.classes[id].from; },
            canPromote(id){ return this.ready() && state.canPromoteOnline(global, id, this.wallet()); },
            promote(id){ return online.spendOnline('promote', id); },
            promoteText(){
                const p = config.promote;
                return loc('dungeon_promote', [p.heroLevel, p.classLevel, p.proof]);
            },
            relicName(r){ return loc('dungeon_relic_name', [raceName(r.race), loc(`dungeon_rarity_${r.rarity}`)]); },
            affixText(r){ return r.affixes.map(a => `${loc(`dungeon_stat_${a.s}`)} +${a.v}`).join(', '); },
            equipped(id){ return global.dungeon.hero.relics.includes(id); },
            equip: act(state.equipRelic),
            unequip: act(state.unequipRelic),
            decompose: act(state.decomposeRelic),
            decomposeText(r){ return loc('dungeon_decompose', [config.rarity[r.rarity].decomposeExp]); },
            diffName(diff){ return loc(`dungeon_diff_${diff}`); },
            start(diff){ return online.startRunOnline(diff); },
            runHeader(){
                const r = this.run();
                return loc('dungeon_run_header', [this.diffName(r.diff), this.clsName(r.cls)]) + ' · ' + this.timeText(r.start);
            },
            floorText(f){
                return loc(f.win ? 'dungeon_floor_win' : 'dungeon_floor_lose', [f.floor, f.rounds, f.dealt, f.taken]);
            },
            nextFloorText(){
                const r = this.run();
                const skew = session.me.serverTime - session.lastSync;
                const left = Math.max(0, r.start + (r.revealed + 1) * r.floorMs - (Date.now() + skew));
                return loc('dungeon_next_floor', [r.revealed + 1, Math.ceil(left / 1000)]);
            },
            runResultText(){
                const r = this.run();
                return r.cleared ? loc('dungeon_run_cleared') : loc('dungeon_run_failed', [r.floors.length]);
            },
            rewardText(rw){ return loc('dungeon_rewards', [rw.coins, rw.train, rw.arcane, rw.proof]); },
            claim(){ return online.claimRunOnline(); },
            historyText(h){
                const floors = h.floors.filter(f => f.win).length;
                return loc('dungeon_history_row', [new Date(h.t).toLocaleString(), this.diffName(h.diff), this.clsName(h.cls), floors, h.rewards.coins]);
            },
            timeText(t){ return new Date(t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); },
            dailyText(){ return loc('dungeon_daily', [session.me.today.coins, config.rewards.dailyCap]); },
            itemName(item){ return loc(`dungeon_item_${item}`); },
            priceText(item){
                let txt = loc('dungeon_price', [item.price]);
                if (item.daily){ txt += ' ' + loc('dungeon_daily_left', [item.left]); }
                if (item.weekly){ txt += ' ' + loc('dungeon_weekly_left', [item.left]); }
                return txt;
            },
            canBuy(item){ return this.ready() && session.me.wallet.coins >= item.price && (item.left === null || item.left > 0); },
            buy(id){ return online.buyOnline(id); },
            claimItems(ids){ return online.claimItemsOnline(ids); },
            cardName(c){
                const dur = state.cardDuration(c);
                return loc(`dungeon_card_${c}`) + loc(dur.unit === 'min' ? 'dungeon_card_minutes' : 'dungeon_card_hours', [dur.n]);
            },
            canUseCard(c){ return state.canUseCard(global, c); },
            useCard(c){
                const wasActive = state.cardPoolActive(global);
                const ok = state.useCard(global, c);
                // Restart the loop so it picks up the faster interval (same as native accelerated time).
                if (ok && !wasActive && !global.settings.pause){
                    gameLoop('stop');
                    gameLoop('start');
                }
                refreshDungeonUI();
                return ok;
            },
            poolText(){
                const d = global.dungeon;
                const hours = (d.cardAt * SECONDS_PER_ACCEL_DAY / 3600).toFixed(1);
                const max = Math.round(config.cardPoolMax * SECONDS_PER_ACCEL_DAY / 3600);
                return loc('dungeon_pool', [hours, max]);
            }
        },
        filters: {
            t(key){ return loc(key); }
        }
    });
}
