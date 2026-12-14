// Dungeon tab (phase 1 FR-UI, phase 2 SD section 8). Numbers about money come from the server view
// (net.js session); hero, classes and relics stay local.
import { global } from '../vars.js';
import { loc } from '../locale.js';
import { vBind, clearElement, gameLoop } from '../functions.js';
import { races } from '../races.js';
import { config, STATS } from './config.js';
import { expNeeded, trainCost, relicSlots } from './core.js';
import { themeIds } from './combat.js';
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

// Phase 4c: the lobby's theme choice is remembered in the browser, not in the save (SD 4c 9.1).
function savedTheme(){
    let t = 'random';
    try { t = localStorage.getItem('dungeonTheme') || 'random'; } catch (e) { /* storage blocked */ }
    return themeIds(config).includes(t) ? t : 'random';
}

// Local UI state (room code input, copy feedback, theme); made reactive by vBind.
const ui = { code: '', copied: false, theme: savedTheme(), rerolled: null };

// While a room is gathering, a hero change is sent to the server so the member list stays right (FR-ROOM-7).
function resync(ok){
    if (ok){ online.updateSnapshotOnline(); }
    return ok;
}

function act(fn, sync){
    return function(...args){
        const ok = fn(global, ...args);
        refreshDungeonUI();
        return sync ? resync(ok) : ok;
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
                <tr v-for="s in stats"><td>{{ statName(s) }}<span v-if="s === 'eva'" class="has-text-grey is-size-7"> {{ 'dungeon_luck_hint' | t }}</span></td><td>{{ heroStats()[s] }}</td></tr>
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
            <p v-if="books()" class="dungeonBooks">{{ booksText() }}</p>
            <div v-for="id in ownedClasses()" class="dungeonClass" :key="id">
                <h3><b>{{ clsName(id) }}</b> Lv {{ d.hero.classes[id].lv }} / {{ maxClassLevel() }}
                    <span v-if="id === d.hero.cls" class="has-text-success">({{ 'dungeon_equipped' | t }})</span></h3>
                <button class="button is-small" :disabled="!canLevel(id)" @click="levelClass(id)">{{ levelText(id) }}</button>
                <button class="button is-small" :disabled="locked() || id === d.hero.cls" @click="switchClass(id)">{{ 'dungeon_switch' | t }}</button>
                <button v-if="books()" class="button is-small dungeonUseBook" :disabled="!canUseBook(id)" @click="useBook(id)">{{ 'dungeon_use_book' | t }}</button>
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
            <p v-if="rerolls()" class="dungeonRerolls">{{ rerollsText() }}</p>
            <p v-if="ui.rerolled" class="has-text-success">{{ ui.rerolled }}</p>
            <div v-for="r in d.relics" class="dungeonRelic" :key="r.id">
                <span :class="'rarity' + r.rarity">{{ relicName(r) }}</span>
                <span>{{ affixText(r) }}</span>
                <button v-if="!equipped(r.id)" class="button is-small" :disabled="locked() || d.hero.relics.length >= slots()" @click="equip(r.id)">{{ 'dungeon_equip' | t }}</button>
                <button v-else class="button is-small" :disabled="locked()" @click="unequip(r.id)">{{ 'dungeon_unequip' | t }}</button>
                <button class="button is-small" :disabled="equipped(r.id)" @click="decompose(r.id)">{{ decomposeText(r) }}</button>
                <button v-if="rerolls()" class="button is-small dungeonReroll" :disabled="!canReroll(r.id)" @click="reroll(r)">{{ 'dungeon_reroll' | t }}</button>
            </div>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonRun">
        <template slot="header">{{ 'dungeon_tab_run' | t }}<span v-if="results().length" class="tag is-danger dungeonBadge">!</span><span v-else-if="room() && room().state === 'gathering'" class="tag is-info dungeonBadge">{{ room().members.length }}/{{ maxMembers }}</span></template>
        <div class="dungeonBox">
            <p v-if="!d.unlocked">{{ 'dungeon_locked' | t }}</p>
            <template v-else>
            <div v-for="r in results()" class="dungeonResult" :key="r.id">
                <p><span class="tag is-warning">{{ 'dungeon_new' | t }}</span> <b>{{ resultHead(r) }}</b></p>
                <p>{{ rewardText(r.rewards) }} {{ 'dungeon_paid' | t }}<span v-if="r.members.length > 1"> · {{ bonusText(r.members.length) }}</span><span v-if="r.rewards.doubled"> · {{ doubledText(r.rewards.doubled) }}</span></p>
                <div v-for="(f, i) in r.floors" class="dungeonFloor">
                    <p>{{ floorHead(f, r.floors, i, r.theme) }}</p>
                    <p v-for="h in partyLines(f, r.members)" class="dungeonHeroLine" :class="h.cls">{{ h.text }}</p>
                </div>
                <button class="button is-small dungeonSeen" :disabled="busy()" @click="seen([r.id])">{{ 'dungeon_seen' | t }}</button>
            </div>
            <div v-if="!room()" class="dungeonLobby">
                <h3>{{ 'dungeon_theme_pick' | t }}</h3>
                <div class="dungeonThemes">
                    <div v-for="th in themes()" class="dungeonTheme" :key="th"><label class="radio">
                        <input type="radio" name="dungeonTheme" :value="th" :checked="ui.theme === th" @change="pickTheme(th)" />
                        <b>{{ themeName(th) }}</b> <span class="has-text-grey">{{ themeDesc(th) }}</span>
                    </label></div>
                </div>
                <h3>{{ 'dungeon_solo' | t }}</h3>
                <p>{{ 'dungeon_pick_diff' | t }}</p>
                <button v-for="diff in diffs" class="button dungeonSoloStart" :disabled="!ready() || locked()" @click="start(diff)">{{ diffName(diff) }}</button>
                <h3>{{ 'dungeon_party' | t }}</h3>
                <p>{{ 'dungeon_open_room' | t }}
                    <button v-for="diff in diffs" class="button is-small dungeonOpenRoom" :disabled="!ready() || locked()" @click="openRoom(diff)">{{ diffName(diff) }}</button></p>
                <p>{{ 'dungeon_join_room' | t }}
                    <input class="input is-small dungeonCode" v-model="ui.code" maxlength="10" @keyup.enter="joinRoom()" />
                    <button class="button is-small dungeonJoin" :disabled="!ready() || locked() || !ui.code" @click="joinRoom()">{{ 'dungeon_join' | t }}</button></p>
                <p class="has-text-grey">{{ musterHint() }}</p>
                <p class="has-text-grey">{{ timeHint() }}</p>
            </div>
            <div v-else-if="room().state === 'gathering'" class="dungeonGather">
                <p><b>{{ 'dungeon_room' | t }} <span class="dungeonRoomCode">{{ room().code }}</span></b>
                    <button class="button is-small dungeonCopy" @click="copyCode()">{{ (ui.copied ? 'dungeon_copied' : 'dungeon_copy') | t }}</button>
                    · {{ themeName(room().theme) }} · {{ diffName(room().diff) }} · {{ musterText() }}</p>
                <table class="dungeonMembers">
                    <tr v-for="i in maxMembers" :key="i">
                        <td>{{ i }}</td>
                        <template v-if="room().members[i - 1]">
                            <td><b>{{ room().members[i - 1].name }}</b><span v-if="room().members[i - 1].id === room().host"> {{ 'dungeon_host' | t }}</span></td>
                            <td>{{ clsName(room().members[i - 1].cls) }}<span v-if="room().members[i - 1].lv"> Lv {{ room().members[i - 1].lv }}</span></td>
                        </template>
                        <td v-else colspan="2" class="has-text-grey">{{ 'dungeon_waiting' | t }}</td>
                    </tr>
                </table>
                <p>{{ bonusText(room().members.length) }}</p>
                <template v-if="isHost()">
                    <button class="button dungeonStartRoom" :disabled="busy() || room().members.length < earlyMin" @click="startRoom()">{{ 'dungeon_start_now' | t }}</button>
                    <button class="button dungeonLeave" :disabled="busy()" @click="leaveRoom()">{{ 'dungeon_disband' | t }}</button>
                </template>
                <button v-else class="button dungeonLeave" :disabled="busy()" @click="leaveRoom()">{{ 'dungeon_leave' | t }}</button>
                <p class="has-text-grey">{{ 'dungeon_gather_hint' | t }}</p>
            </div>
            <div v-else class="dungeonRunning">
                <p>{{ runHeader() }}</p>
                <div v-for="(f, i) in room().floors" class="dungeonFloor">
                    <p>{{ floorHead(f, room().floors, i, room().theme) }}</p>
                    <p v-for="h in partyLines(f, room().members)" class="dungeonHeroLine" :class="h.cls">{{ h.text }}</p>
                </div>
                <div v-if="room().revealed < room().total">
                    <p>{{ nextFloorText() }}</p>
                    <progress class="progress is-small is-info" :value="runProgress()" max="100"></progress>
                </div>
                <p class="has-text-grey">{{ 'dungeon_run_away_auto' | t }}</p>
            </div>
            <h3 v-if="d.history.length">{{ 'dungeon_history' | t }}</h3>
            <p v-for="h in d.history" class="has-text-grey">{{ historyText(h) }}</p>
            </template>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonShop">
        <template slot="header">{{ 'dungeon_tab_shop' | t }}<span v-if="items().length" class="tag is-danger dungeonBadge">{{ items().length }}</span></template>
        <div class="dungeonBox">
            <template v-if="me()">
                <p>{{ 'dungeon_coins' | t }}: <b>{{ me().wallet.coins }}</b> ({{ dailyText() }})</p>
                <p class="has-text-grey">{{ 'dungeon_reset_time' | t }}</p>
                <h3>{{ 'dungeon_shop_perm' | t }}</h3>
                <div v-for="item in shopPerm()" class="dungeonShopItem" :key="item.id">
                    <span>{{ itemName(item.id) }}</span>
                    <span>{{ priceText(item) }}</span>
                    <button class="button is-small" :disabled="!canBuy(item)" @click="buy(item.id)">{{ 'dungeon_buy' | t }}</button>
                </div>
                <template v-if="shopWeek().length">
                <h3>{{ weekHead() }}</h3>
                <div v-for="item in shopWeek()" class="dungeonShopItem dungeonWeekItem" :key="'w' + item.id">
                    <span>{{ itemName(item.id) }} <span class="has-text-grey">{{ itemDesc(item) }}</span></span>
                    <span>{{ priceText(item) }}</span>
                    <button class="button is-small" :disabled="!canBuy(item)" @click="buy(item.id)">{{ 'dungeon_buy' | t }}</button>
                </div>
                </template>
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
            maxMembers: config.party.maxMembers,
            earlyMin: config.party.earlyStartMin,
            ui,
            cardTypes: Object.keys(config.cards)
        },
        methods: {
            me(){ return session.me; },
            wallet(){ return session.me ? session.me.wallet : null; },
            items(){ return session.me ? session.me.items : []; },
            room(){ return session.me ? session.me.room : null; },
            results(){ return session.me ? (session.me.results || []) : []; },
            isHost(){ const r = this.room(); return !!r && r.members.some(m => m.me && m.id === r.host); },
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
            maxClassLevel(){ return config.classMaxLevel; },
            skillName(id){ return loc(`dungeon_skill_${id}`); },
            matsText(){
                const w = this.wallet();
                return w ? loc('dungeon_mats', [w.train, w.arcane, w.proof]) : loc('dungeon_net_loading');
            },
            ownedClasses(){ return Object.keys(global.dungeon.hero.classes); },
            classSkills(id){ return config.classes[id].skills; },
            canLevel(id){ return this.ready() && state.canLevelClassOnline(global, id, this.wallet()); },
            levelClass(id){ return online.spendOnline('train', id).then(resync); },
            levelText(id){
                const c = global.dungeon.hero.classes[id];
                return c.lv >= config.classMaxLevel ? loc('dungeon_max') : loc('dungeon_train', [trainCost(c.lv)]);
            },
            switchClass: act(state.switchClass, true),
            canLearn(id, i){ return this.ready() && state.canLearnSkillOnline(global, id, i, this.wallet()); },
            learn(id, i){ return online.spendOnline('skill', id, i).then(resync); },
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
            equip: act(state.equipRelic, true),
            unequip: act(state.unequipRelic, true),
            decompose: act(state.decomposeRelic),
            decomposeText(r){ return loc('dungeon_decompose', [config.rarity[r.rarity].decomposeExp]); },
            diffName(diff){ return loc(`dungeon_diff_${diff}`); },
            start(diff){ return online.startRunOnline(diff, this.theme()); },
            openRoom(diff){ return online.createRoomOnline(diff, this.theme()); },
            themes(){ return themeIds(config); },
            theme(){ return this.themes().includes(ui.theme) ? ui.theme : 'random'; },
            pickTheme(th){
                ui.theme = th;
                try { localStorage.setItem('dungeonTheme', th); } catch (e) { /* storage blocked */ }
            },
            themeName(th){ return loc(`dungeon_theme_${th || 'random'}`); },
            themeDesc(th){
                const t = config.themes[th];
                if (!t){ return loc('dungeon_theme_desc_random'); }
                const b = t.bonus || {};
                if (th === 'forge'){ return loc('dungeon_theme_desc_forge', [b.arcane || 1, this.diffName(t.arcaneFrom || config.rewards.arcaneFrom)]); }
                return loc(`dungeon_theme_desc_${th}`, [b.train || 1]);
            },
            books(){ return state.ticketCount(global, 'class_book'); },
            booksText(){ return loc('dungeon_book_count', [this.books()]); },
            canUseBook(id){ return state.canUseClassBook(global, id); },
            useBook(id){ return resync(act(state.useClassBook)(id)); },
            rerolls(){ return state.ticketCount(global, 'relic_reroll'); },
            rerollsText(){ return loc('dungeon_reroll_count', [this.rerolls()]); },
            canReroll(id){ return state.canReroll(global, id); },
            reroll(r){
                if (!window.confirm(loc('dungeon_reroll_confirm', [this.affixText(r)]))){ return false; }
                const ok = state.useReroll(global, r.id);
                if (ok){
                    ui.rerolled = loc('dungeon_reroll_done', [this.relicName(r) + ' ' + this.affixText(state.findRelic(global, r.id))]);
                    if (this.equipped(r.id)){ resync(true); }
                }
                refreshDungeonUI();
                return ok;
            },
            shopPerm(){ const sh = session.me && session.me.shop; return sh ? (Array.isArray(sh) ? sh : sh.perm) : []; },
            shopWeek(){ const sh = session.me && session.me.shop; return sh && !Array.isArray(sh) ? (sh.week || []) : []; },
            weekHead(){
                const t = session.me.shop.nextRotation;
                const when = t ? new Date(t).toLocaleString([], { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '-';
                return loc('dungeon_shop_week', [when]);
            },
            itemDesc(item){
                if (item.mats){
                    return loc('dungeon_item_contains', [Object.keys(item.mats).map(k => loc(`dungeon_mat_${k}`, [item.mats[k]])).join('、')]);
                }
                return loc(`dungeon_item_desc_${item.id}`);
            },
            joinRoom(){ return online.joinRoomOnline(ui.code).then(ok => { if (ok){ ui.code = ''; } }); },
            leaveRoom(){ return online.leaveRoomOnline(); },
            startRoom(){ return online.startRoomOnline(); },
            seen(ids){ return online.seeResultsOnline(ids); },
            copyCode(){
                const code = this.room().code;
                const done = () => { ui.copied = true; setTimeout(() => { ui.copied = false; }, 1500); };
                if (navigator.clipboard){ navigator.clipboard.writeText(code).then(done, () => {}); }
            },
            skew(){ return session.me ? session.me.serverTime - session.lastSync : 0; },
            mmss(ms){
                const t = Math.max(0, Math.ceil(ms / 1000));
                return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
            },
            musterHint(){ return loc('dungeon_muster_hint', [Math.round(config.party.musterMs / 60000)]); },
            musterText(){ return loc('dungeon_muster_left', [this.mmss(this.room().musterEnd - (Date.now() + this.skew()))]); },
            bonusText(n){ return loc('dungeon_bonus', [Math.round((n - 1) * config.party.bonusPerMember * 100)]); },
            runHeader(){
                const r = this.room();
                const n = r.members.length;
                let txt = this.themeName(r.theme) + ' · ' + loc('dungeon_room_header', [this.diffName(r.diff), n]) + ' · ' + this.timeText(r.start);
                if (r.endAt){ txt += ' · ' + loc('dungeon_eta', [this.mmss(r.endAt - (Date.now() + this.skew()))]); }
                return txt;
            },
            resultHead(r){
                const head = this.themeName(r.theme) + ' · ' + loc('dungeon_room_header', [this.diffName(r.diff), r.members.length]);
                let txt = head + ' · ' + (r.cleared ? loc('dungeon_run_cleared') : loc('dungeon_run_failed', [r.floors.filter(f => f.win).length]));
                if (r.totalMs){ txt += ' · ' + loc('dungeon_total_time', [this.mmss(r.totalMs)]); }
                return txt;
            },
            // Real time of each part of a floor: the floor's real duration split in proportion to its sim seconds.
            floorHead(f, floors, i, theme){
                let tilt = loc(`dungeon_tilt_${f.tilt || 'normal'}`);
                if (f.boss && theme && theme !== 'random'){ tilt += ' · ' + loc(`dungeon_boss_${theme}`); }
                if (f.mech){
                    tilt += ' · ' + (f.mech.regen !== undefined ? loc('dungeon_mech_regen', [f.mech.regen]) : loc('dungeon_mech_erupt', [f.mech.erupt]));
                }
                const real = f.endMs - (i > 0 ? floors[i - 1].endMs : 0);
                const sim = (f.move || 0) + (f.kill || 0) + (f.rest || 0);
                const part = x => this.mmss(sim > 0 ? real * x / sim : 0);
                if (!f.win){ return loc('dungeon_floor_head_lose', [f.floor, tilt, this.mmss(real || 0)]); }
                return loc('dungeon_floor_head_win', [f.floor, tilt, part(f.move), part(f.kill), part(f.rest)]);
            },
            doubledText(n){ return loc('dungeon_doubled', [n]); },
            timeHint(){ return loc('dungeon_time_hint', [Math.round(config.combat.runLimitMs / 60000)]); },
            runProgress(){
                const r = this.room();
                if (!r.endAt || r.endAt <= r.start){ return 0; }
                return Math.min(100, Math.max(0, (Date.now() + this.skew() - r.start) * 100 / (r.endAt - r.start)));
            },
            partyLines(f, members){
                return members.map(m => {
                    const h = f.heroes[m.slot];
                    let text = loc('dungeon_hero_line', [m.name, this.clsName(m.cls), h.dealt, h.taken]);
                    if (h.healed){ text += ' ' + loc('dungeon_hero_healed', [h.healed]); }
                    if (h.shielded){ text += ' ' + loc('dungeon_hero_shielded', [h.shielded]); }
                    if (h.minionTaken){ text += ' ' + loc('dungeon_hero_minion', [h.minionTaken]); }
                    if (h.siphon){ text += ' ' + loc('dungeon_hero_siphon', [h.siphon]); }
                    if (h.lucky){ text += ' ' + loc('dungeon_hero_lucky'); }
                    text += h.down ? ' ' + loc('dungeon_hero_down') : '';
                    return { text, cls: h.down ? 'has-text-danger' : (m.me ? 'has-text-warning' : '') };
                });
            },
            nextFloorText(){
                const r = this.room();
                const left = (r.nextAt || r.start) - (Date.now() + this.skew());
                return loc('dungeon_next_floor', [r.revealed + 1, Math.max(0, Math.ceil(left / 1000))]);
            },
            rewardText(rw){ return loc('dungeon_rewards', [rw.coins, rw.train, rw.arcane, rw.proof]); },
            historyText(h){
                const floors = h.floors.filter(f => f.win).length;
                let txt = loc('dungeon_history_row', [new Date(h.t).toLocaleString(), this.themeName(h.theme) + ' · ' + this.diffName(h.diff), this.clsName(h.cls), floors, h.rewards.coins]);
                if (h.totalMs){ txt += ' · ' + loc('dungeon_total_time', [this.mmss(h.totalMs)]); }
                if (h.party){ txt += ' · ' + h.party.map(p => `${p.name}（${this.clsName(p.cls)}）`).join('、'); }
                return txt;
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
