// Dungeon tab (phase 1 FR-UI, phase 2 SD section 8). Numbers about money come from the server view
// (net.js session); hero, classes and relics stay local.
import { global } from '../vars.js';
import { loc } from '../locale.js';
import { vBind, clearElement, gameLoop } from '../functions.js';
import { races } from '../races.js';
import { config, STATS } from './config.js';
import { expNeeded, trainCost, relicSlots, wholeAmount } from './core.js';
import { themeIds, combatUnit } from './combat.js';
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

// The lobby's difficulty choice is remembered the same way (UI redesign, SD 4c-UI 3.1).
function savedDiff(){
    let v = 'normal';
    try { v = localStorage.getItem('dungeonDiff') || 'normal'; } catch (e) { /* storage blocked */ }
    return config.dungeon.difficulty[v] !== undefined ? v : 'normal';
}

// Local UI state (room code input, copy feedback, theme, difficulty, collapsed reports); made reactive by vBind.
const ui = { code: '', copied: false, theme: savedTheme(), diff: savedDiff(), rerolled: null, closed: {} };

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
            <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_mats' | t }}</h3>
            <div v-if="wallet()" class="dungeonGrid dungeonMats">
                <span class="has-text-advanced">{{ 'dungeon_res_train' | t }}</span><span>{{ wallet().train | whole }}</span>
                <span class="has-text-advanced">{{ 'dungeon_res_arcane' | t }}</span><span>{{ wallet().arcane | whole }}</span>
                <span class="has-text-advanced">{{ 'dungeon_res_proof' | t }}</span><span>{{ wallet().proof | whole }}</span>
                <span class="has-text-advanced">{{ 'dungeon_res_book' | t }}</span><span>{{ books() }}</span>
            </div>
            <p v-else class="has-text-grey">{{ 'dungeon_net_loading' | t }}</p>
            <p v-if="locked()" class="has-text-warning">{{ 'dungeon_locked_run' | t }}</p>

            <div class="dungeonClass dungeonCurrent" :key="'c' + d.hero.cls">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_current' | t }} <small class="has-text-grey">{{ mainText(d.hero.cls) }}</small></h3>
                <p><span class="has-text-success">{{ clsName(d.hero.cls) }}</span> Lv {{ d.hero.classes[d.hero.cls].lv }} <span class="has-text-grey">/ {{ maxClassLevel() }}</span></p>
                <div class="dungeonBar has-text-info" role="progressbar" :aria-valuenow="d.hero.classes[d.hero.cls].lv" :aria-valuemax="maxClassLevel()"><i :style="{ width: pct(d.hero.classes[d.hero.cls].lv, maxClassLevel()) }"></i></div>
                <div class="dungeonActs">
                    <div class="action"><button class="button is-dark" :disabled="!canLevel(d.hero.cls)" @click="levelClass(d.hero.cls)"><span class="aTitle">{{ trainTitle(d.hero.cls) }}</span><span v-if="trainCount(d.hero.cls)" class="count">{{ trainCount(d.hero.cls) }}</span></button></div>
                    <div v-if="books()" class="action"><button class="button is-dark dungeonUseBook" :disabled="!canUseBook(d.hero.cls)" @click="useBook(d.hero.cls)"><span class="aTitle">{{ 'dungeon_use_book_lv' | t }}</span><span class="count">{{ leftText(books()) }}</span></button></div>
                    <div v-for="(sk, i) in classSkills(d.hero.cls)" class="action" :class="{ cnam: !owns(d.hero.cls, sk) && !canLearn(d.hero.cls, i) }">
                        <button v-if="owns(d.hero.cls, sk)" class="button is-dark dungeonSkill" disabled><span class="aTitle has-text-success">{{ skillName(sk) }} ✓</span></button>
                        <button v-else class="button is-dark dungeonSkill" :disabled="!canLearn(d.hero.cls, i)" @click="learn(d.hero.cls, i)"><span class="aTitle">{{ 'dungeon_learn_short' | t(skillName(sk)) }}</span><span class="dungeonSubLine">{{ skillCostText(i) }}</span></button>
                    </div>
                </div>
            </div>

            <template v-if="otherClasses().length">
            <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_other' | t }} <small class="has-text-grey">{{ 'dungeon_other_hint' | t }}</small></h3>
            <div v-for="id in otherClasses()" class="dungeonClass dungeonRow" :key="id">
                <span class="dungeonRowName"><b>{{ clsName(id) }}</b> Lv {{ d.hero.classes[id].lv }}</span>
                <span class="dungeonRowSkills">
                    <span v-for="(sk, i) in classSkills(id)">
                        <span v-if="owns(id, sk)" class="has-text-success">{{ skillName(sk) }} ✓</span>
                        <button v-else class="button is-small" :title="learnText(sk, i)" :aria-label="learnText(sk, i)" :disabled="!canLearn(id, i)" @click="learn(id, i)">{{ 'dungeon_learn_short' | t(skillName(sk)) }}</button>
                    </span>
                </span>
                <span class="dungeonRowBtns">
                    <button class="button is-small" :disabled="locked()" @click="switchClass(id)">{{ 'dungeon_switch' | t }}</button>
                    <button class="button is-small" :disabled="!canLevel(id)" @click="levelClass(id)">{{ levelText(id) }}</button>
                    <button v-if="books()" class="button is-small dungeonUseBook" :disabled="!canUseBook(id)" @click="useBook(id)">{{ 'dungeon_use_book' | t }}</button>
                </span>
            </div>
            </template>

            <template v-if="promotable().length">
            <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_promote' | t }} <small class="has-text-grey">{{ promoteReq() }}</small></h3>
            <div v-for="base in promoteBases()" class="dungeonPromote" :key="'pb' + base">
                <span class="dungeonPromoteFrom has-text-grey">{{ clsName(base) }} →</span>
                <div class="dungeonActs">
                    <div v-for="id in promotable().filter(x => fromOf(x) === base)" class="action dungeonPromoteItem" :class="{ cnam: !canPromote(id) }" :key="'p' + id">
                        <b-tooltip :label="promoteTip(id)" position="is-bottom" multilined animated>
                            <button class="button is-dark" :disabled="!canPromote(id)" @click="promote(id)"><span class="aTitle" :class="{ 'has-text-success': canPromote(id) }">{{ clsName(id) }}</span><span class="dungeonSubLine">{{ promoteNeed(id) }}</span></button>
                        </b-tooltip>
                    </div>
                </div>
            </div>
            </template>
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
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_result' | t }} <small class="has-text-grey">{{ resultSub(r) }}</small></h3>
                <p :class="r.cleared ? 'has-text-success' : 'has-text-danger'">{{ resultHead(r) }}</p>
                <div class="dungeonGrid dungeonRewards">
                    <span class="has-text-advanced">{{ 'dungeon_coins' | t }}</span><span class="has-text-warning">+{{ r.rewards.coins | whole }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_res_train' | t }}</span><span>+{{ r.rewards.train | whole }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_res_arcane' | t }}</span><span>+{{ r.rewards.arcane | whole }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_res_proof' | t }}</span><span>+{{ r.rewards.proof | whole }}</span>
                </div>
                <p class="has-text-grey">{{ 'dungeon_paid' | t }}<span v-if="r.members.length > 1"> · {{ bonusText(r.members.length) }}</span><span v-if="r.rewards.doubled" class="has-text-warning"> · {{ doubledText(r.rewards.doubled) }}</span></p>
                <div v-show="!ui.closed[r.id]">
                    <div v-for="(f, i) in r.floors" class="dungeonFloor">
                        <p class="dungeonFloorHead" :class="f.win ? '' : 'has-text-danger'">{{ floorHead(f, r.floors, i, r.theme) }}</p>
                        <table class="dungeonHeroes">
                            <tr class="has-text-grey dungeonHeroHead"><td>{{ 'dungeon_col_hero' | t }}</td><td class="num">{{ 'dungeon_col_dealt' | t }}</td><td class="num">{{ 'dungeon_col_taken' | t }}</td><td></td></tr>
                            <tr v-for="h in partyLines(f, r.members)" class="dungeonHeroLine" :class="h.cls"><td>{{ h.name }}</td><td class="num">{{ h.dealt }}</td><td class="num">{{ h.taken }}</td><td class="has-text-grey">{{ h.extra }}</td></tr>
                        </table>
                    </div>
                </div>
                <div class="dungeonActs">
                    <div class="action"><button class="button is-dark dungeonSeen" :disabled="busy()" @click="seen([r.id])"><span class="aTitle">{{ 'dungeon_seen' | t }}</span></button></div>
                    <div class="action"><button class="button is-dark dungeonFloorsToggle" @click="toggle(r.id)"><span class="aTitle">{{ (ui.closed[r.id] ? 'dungeon_show_floors' : 'dungeon_hide_floors') | t }}</span></button></div>
                </div>
            </div>
            <div v-if="!room()" class="dungeonLobby">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_theme_pick' | t }} <small class="has-text-grey">{{ 'dungeon_theme_hint' | t }}</small></h3>
                <div class="dungeonActs dungeonThemes" role="radiogroup">
                    <div v-for="th in themes()" class="action" :key="th">
                        <button class="button is-dark dungeonTheme" role="radio" :aria-checked="String(theme() === th)" :data-theme="th" :class="{ 'is-selected': theme() === th }" @click="pickTheme(th)">
                            <span class="aTitle" :class="{ 'has-text-success': theme() === th }">{{ themeName(th) }}</span>
                            <span class="dungeonSubLine">{{ themeShort(th) }}</span>
                            <span v-if="theme() === th" class="count has-text-success">✓</span>
                        </button>
                    </div>
                </div>
                <p class="has-text-grey">{{ themeDesc(theme()) }}</p>

                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_diff' | t }} <small class="has-text-grey">{{ 'dungeon_diff_hint' | t }}</small></h3>
                <div class="dungeonActs dungeonDiffs" role="radiogroup">
                    <div v-for="diff in diffs" class="action dungeonNarrow" :key="diff">
                        <button class="button is-dark dungeonDiff" role="radio" :aria-checked="String(pickedDiff() === diff)" :data-diff="diff" :class="{ 'is-selected': pickedDiff() === diff }" @click="pickDiff(diff)">
                            <span class="aTitle" :class="{ 'has-text-success': pickedDiff() === diff }">{{ diffName(diff) }}</span>
                            <span v-if="diffNote(diff)" class="dungeonSubLine">{{ diffNote(diff) }}</span>
                            <span class="count">×{{ diffMult(diff) }}</span>
                        </button>
                    </div>
                </div>

                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_hero' | t }} <small><a href="#" @click.prevent="s.dungeonTabs = 1">{{ 'dungeon_change_class' | t }}</a></small></h3>
                <div class="dungeonGrid dungeonHeroCard">
                    <span class="has-text-advanced">{{ 'dungeon_lbl_class' | t }}</span><span>{{ clsName(d.hero.cls) }} Lv {{ d.hero.classes[d.hero.cls].lv }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_lbl_skills' | t }}</span><span>{{ heroSkills() }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_lbl_dps' | t }}</span><span>{{ heroUnit().dps }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_lbl_hp' | t }}</span><span>{{ heroUnit().hp }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_lbl_mit' | t }}</span><span>{{ heroUnit().mit }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_stat_eva' | t }}</span><span>{{ heroUnit().luck }}</span>
                </div>

                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_go' | t }}</h3>
                <div class="dungeonActs">
                    <div class="action"><button class="button is-dark dungeonSoloStart" :disabled="!ready() || locked()" @click="start(pickedDiff())"><span class="aTitle">{{ 'dungeon_solo_go' | t }}</span><span class="dungeonSubLine">{{ 'dungeon_solo_go_d' | t }}</span></button></div>
                    <div class="action"><button class="button is-dark dungeonOpenRoom" :disabled="!ready() || locked()" @click="openRoom(pickedDiff())"><span class="aTitle">{{ 'dungeon_room_go' | t }}</span><span class="dungeonSubLine">{{ musterShort() }}</span></button></div>
                </div>
                <p class="dungeonJoinRow">{{ 'dungeon_have_code' | t }}
                    <input class="input is-small dungeonCode" v-model="ui.code" maxlength="10" placeholder="KWK8HK" @keyup.enter="joinRoom()" />
                    <button class="button is-small dungeonJoin" :disabled="!ready() || locked() || !ui.code" @click="joinRoom()">{{ 'dungeon_join' | t }}</button></p>
                <p class="has-text-grey">{{ 'dungeon_lobby_hint' | t(bonusPct(), runLimitMin()) }}</p>
            </div>
            <div v-else-if="room().state === 'gathering'" class="dungeonGather">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_room' | t }} <small class="has-text-grey">{{ themeName(room().theme) }} · {{ diffName(room().diff) }} · {{ musterText() }}</small></h3>
                <p><span class="dungeonRoomCode">{{ room().code }}</span>
                    <button class="button is-small dungeonCopy" @click="copyCode()">{{ (ui.copied ? 'dungeon_copied' : 'dungeon_copy') | t }}</button></p>
                <table class="dungeonMembers">
                    <tr v-for="i in maxMembers" :key="i">
                        <td class="has-text-grey">{{ i }}</td>
                        <template v-if="room().members[i - 1]">
                            <td><b>{{ room().members[i - 1].name }}</b><span v-if="room().members[i - 1].id === room().host" class="has-text-warning"> {{ 'dungeon_host' | t }}</span></td>
                            <td>{{ clsName(room().members[i - 1].cls) }}<span v-if="room().members[i - 1].lv"> Lv {{ room().members[i - 1].lv }}</span></td>
                        </template>
                        <td v-else colspan="2" class="has-text-grey">{{ 'dungeon_waiting' | t }}</td>
                    </tr>
                </table>
                <p>{{ bonusText(room().members.length) }}</p>
                <div class="dungeonActs">
                    <template v-if="isHost()">
                        <div class="action"><button class="button is-dark dungeonStartRoom" :disabled="busy() || room().members.length < earlyMin" @click="startRoom()"><span class="aTitle">{{ 'dungeon_start_now' | t }}</span></button></div>
                        <div class="action"><button class="button is-dark dungeonLeave" :disabled="busy()" @click="leaveRoom()"><span class="aTitle">{{ 'dungeon_disband' | t }}</span></button></div>
                    </template>
                    <div v-else class="action"><button class="button is-dark dungeonLeave" :disabled="busy()" @click="leaveRoom()"><span class="aTitle">{{ 'dungeon_leave' | t }}</span></button></div>
                </div>
                <p class="has-text-grey">{{ 'dungeon_gather_hint' | t }}</p>
            </div>
            <div v-else class="dungeonRunning">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_running' | t }} <small class="has-text-grey">{{ timeText(room().start) }}<span v-if="room().members.length > 1"> · {{ bonusText(room().members.length) }}</span></small></h3>
                <p class="dungeonRunTitle"><span>{{ runHeader() }}</span><span v-if="room().endAt" class="has-text-warning">{{ etaText() }}</span></p>
                <div class="dungeonBar dungeonRunBar has-text-info" role="progressbar" :aria-valuenow="Math.round(runProgress())" aria-valuemax="100"><i :style="{ width: runProgress() + '%' }"></i></div>
                <div class="dungeonFloorStrip">
                    <span v-for="n in room().total" :class="stripClass(n)">{{ stripText(n) }}</span>
                </div>
                <div v-for="(f, i) in room().floors" class="dungeonFloor" :key="'f' + i">
                    <p class="dungeonFloorHead" :class="f.win ? '' : 'has-text-danger'">{{ floorHead(f, room().floors, i, room().theme) }}</p>
                    <table class="dungeonHeroes">
                        <tr class="has-text-grey dungeonHeroHead"><td>{{ 'dungeon_col_hero' | t }}</td><td class="num">{{ 'dungeon_col_dealt' | t }}</td><td class="num">{{ 'dungeon_col_taken' | t }}</td><td></td></tr>
                        <tr v-for="h in partyLines(f, room().members)" class="dungeonHeroLine" :class="h.cls"><td>{{ h.name }}</td><td class="num">{{ h.dealt }}</td><td class="num">{{ h.taken }}</td><td class="has-text-grey">{{ h.extra }}</td></tr>
                    </table>
                </div>
                <p class="has-text-grey">{{ 'dungeon_run_away_auto' | t }}</p>
            </div>
            <template v-if="d.history.length">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_history' | t }}</h3>
                <div class="dungeonHistory">
                    <template v-for="(h, i) in d.history">
                        <span class="has-text-grey" :key="'t' + i">{{ timeText(h.t) }}</span>
                        <span :key="'w' + i">{{ historyWhat(h) }}</span>
                        <span :key="'r' + i" :class="historyCleared(h) ? 'has-text-success' : 'has-text-danger'">{{ historyResult(h) }}</span>
                        <span :key="'c' + i" class="has-text-warning num">+{{ h.rewards.coins | whole }}</span>
                    </template>
                </div>
            </template>
            </template>
        </div>
    </b-tab-item>
    <b-tab-item id="dungeonShop">
        <template slot="header">{{ 'dungeon_tab_shop' | t }}<span v-if="items().length" class="tag is-danger dungeonBadge">{{ items().length }}</span></template>
        <div class="dungeonBox">
            <template v-if="me()">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_wallet' | t }} <small class="has-text-grey">{{ 'dungeon_reset_short' | t }}</small></h3>
                <div class="dungeonGrid dungeonWallet">
                    <span class="has-text-advanced">{{ 'dungeon_coins' | t }}</span><span class="has-text-warning">{{ me().wallet.coins | whole }}</span>
                    <span class="has-text-advanced">{{ 'dungeon_today_earned' | t }}</span><span>{{ me().today.coins }} / {{ dailyCap }}</span>
                </div>
                <div class="dungeonBar dungeonDaily has-text-warning" role="progressbar" :aria-valuenow="me().today.coins" :aria-valuemax="dailyCap"><i :style="{ width: pct(me().today.coins, dailyCap) }"></i></div>

                <template v-if="items().length">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_pending' | t }} {{ items().length }}
                    <button class="button is-small dungeonClaimAll" :disabled="busy()" @click="claimItems(items().map(i => i.id))">{{ 'dungeon_claim_all' | t }}</button></h3>
                <div v-for="it in items()" class="dungeonShopItem dungeonPending dungeonRow">
                    <span class="dungeonRowName">{{ itemName(it.kind) }}</span>
                    <span class="has-text-grey">{{ timeText(it.t) }}</span>
                    <button class="button is-small" :disabled="busy()" @click="claimItems([it.id])">{{ 'dungeon_claim_item' | t }}</button>
                </div>
                </template>

                <template v-if="shopWeek().length">
                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_week' | t }} <small class="has-text-grey">{{ weekHead() }}</small></h3>
                <div class="dungeonActs">
                    <div v-for="item in shopWeek()" class="action dungeonShopItem dungeonWeekItem" :class="{ cnam: !soldOut(item) && !canAfford(item) }" :key="'w' + item.id">
                        <b-tooltip :label="itemTip(item)" position="is-bottom" multilined animated>
                            <button class="button is-dark" :disabled="!canBuy(item)" @click="buy(item.id)">
                                <span class="aTitle">{{ itemName(item.id) }}</span>
                                <span class="dungeonSubLine"><span v-if="soldOut(item)">{{ loc('dungeon_sold_out') }}</span><template v-else><span class="has-text-warning">{{ priceText(item) }}</span><span v-if="item.left !== null && item.left !== undefined"> · {{ leftText(item.left) }}</span></template></span>
                            </button>
                        </b-tooltip>
                    </div>
                </div>
                </template>

                <h3 class="dungeonHead has-text-warning">{{ 'dungeon_sec_perm' | t }}</h3>
                <div class="dungeonActs">
                    <div v-for="item in shopPerm()" class="action dungeonShopItem" :class="{ cnam: !soldOut(item) && !canAfford(item) }" :key="item.id">
                        <b-tooltip :label="itemTip(item)" position="is-bottom" multilined animated>
                            <button class="button is-dark" :disabled="!canBuy(item)" @click="buy(item.id)">
                                <span class="aTitle">{{ itemName(item.id) }}</span>
                                <span class="dungeonSubLine"><span v-if="soldOut(item)">{{ loc('dungeon_sold_out') }}</span><template v-else><span class="has-text-warning">{{ priceText(item) }}</span><span v-if="item.left !== null && item.left !== undefined"> · {{ leftText(item.left) }}</span></template></span>
                            </button>
                        </b-tooltip>
                    </div>
                </div>
            </template>
            <p v-else>{{ 'dungeon_net_loading' | t }}</p>

            <h3 class="dungeonHead has-text-warning">{{ 'dungeon_cards' | t }} <small class="has-text-grey">{{ 'dungeon_pool_hint' | t }}</small></h3>
            <div class="dungeonActs">
                <div v-for="c in cardTypes" class="action dungeonShopItem dungeonCard" :key="'c' + c">
                    <button class="button is-dark" :disabled="!canUseCard(c)" @click="useCard(c)"><span class="aTitle">{{ cardName(c) }}</span><span class="dungeonSubLine">{{ 'dungeon_use' | t }}</span><span class="count">×{{ d.cards[c] }}</span></button>
                </div>
            </div>
            <p class="dungeonRunTitle"><span class="has-text-advanced">{{ 'dungeon_pool_label' | t }}</span><span>{{ poolText() }}</span></p>
            <div class="dungeonBar has-text-info" role="progressbar" :aria-valuenow="Math.round(d.cardAt)" :aria-valuemax="poolMax"><i :style="{ width: pct(d.cardAt, poolMax) }"></i></div>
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
            cardTypes: Object.keys(config.cards),
            dailyCap: config.rewards.dailyCap,
            poolMax: config.cardPoolMax
        },
        methods: {
            me(){ return session.me; },
            loc(key, args){ return loc(key, args); },
            // ---- Class tab ----
            owns(id, sk){ return global.dungeon.hero.classes[id].skills.includes(sk); },
            mainText(id){ return loc('dungeon_class_main', [config.classes[id].main.map(x => loc(`dungeon_stat_${x}`)).join('、')]); },
            trainTitle(id){ return global.dungeon.hero.classes[id].lv >= config.classMaxLevel ? loc('dungeon_max') : loc('dungeon_train_short'); },
            trainCount(id){ const c = global.dungeon.hero.classes[id]; return c.lv >= config.classMaxLevel ? '' : loc('dungeon_books_n', [trainCost(c.lv)]); },
            leftText(n){ return loc('dungeon_left', [n]); },
            pct(v, max){ return `${max > 0 ? Math.min(100, Math.max(0, v * 100 / max)) : 0}%`; },
            skillCostText(i){ return loc('dungeon_skill_cost', [config.skillLevels[i], config.skillCost[i]]); },
            otherClasses(){ return this.ownedClasses().filter(id => id !== global.dungeon.hero.cls); },
            promoteBases(){
                const out = [];
                this.promotable().forEach(id => { const f = this.fromOf(id); if (!out.includes(f)){ out.push(f); } });
                return out;
            },
            promoteReq(){ const p = config.promote; return loc('dungeon_promote_req', [p.heroLevel, p.classLevel, p.proof]); },
            promoteNeed(id){
                if (this.canPromote(id)){ return loc('dungeon_promote_ok'); }
                const base = global.dungeon.hero.classes[this.fromOf(id)];
                return `${this.clsName(this.fromOf(id))} Lv ${base ? base.lv : 0} / ${config.promote.classLevel}`;
            },
            promoteTip(id){
                const p = config.promote, h = global.dungeon.hero, base = h.classes[this.fromOf(id)], w = this.wallet();
                return loc('dungeon_promote_tip', [h.level, p.heroLevel, this.clsName(this.fromOf(id)), base ? base.lv : 0, p.classLevel, w ? w.proof : 0, p.proof]);
            },
            // ---- Dungeon tab ----
            toggle(id){ this.$set(ui.closed, id, !ui.closed[id]); },
            themeShort(th){
                const t = config.themes[th];
                if (!t){ return loc('dungeon_theme_short_random'); }
                const b = t.bonus || {};
                return loc(`dungeon_theme_short_${th}`, [b.train || b.arcane || 1]);
            },
            pickedDiff(){ return config.dungeon.difficulty[ui.diff] !== undefined ? ui.diff : 'normal'; },
            pickDiff(diff){
                ui.diff = diff;
                try { localStorage.setItem('dungeonDiff', diff); } catch (e) { /* storage blocked */ }
            },
            diffMult(diff){ return config.dungeon.difficulty[diff]; },
            diffNote(diff){
                const order = Object.keys(config.dungeon.difficulty);
                return order.indexOf(diff) === order.indexOf(config.rewards.arcaneFrom) ? loc('dungeon_diff_arcane') : '';
            },
            heroSkills(){
                const sk = global.dungeon.hero.classes[global.dungeon.hero.cls].skills;
                return sk.length ? sk.map(x => this.skillName(x)).join('、') : loc('dungeon_none');
            },
            heroUnit(){
                const snap = state.heroSnapshot(global);
                const u = combatUnit(snap, 0);
                return { dps: loc('dungeon_per_sec', [Math.round(u.dps)]), hp: Math.round(u.maxHp), mit: `${Math.round(u.mit * 100)}%`, luck: snap.stats.eva };
            },
            musterShort(){ return loc('dungeon_room_go_d', [Math.round(config.party.musterMs / 60000)]); },
            bonusPct(){ return Math.round(config.party.bonusPerMember * 100); },
            runLimitMin(){ return Math.round(config.combat.runLimitMs / 60000); },
            etaText(){ const r = this.room(); return loc('dungeon_eta', [this.mmss(r.endAt - (Date.now() + this.skew()))]); },
            stripClass(n){
                const r = this.room(), f = r.floors[n - 1];
                if (f){ return f.win ? 'has-text-success' : 'has-text-danger'; }
                return n === r.revealed + 1 ? 'has-text-warning' : 'has-text-grey';
            },
            stripText(n){
                const r = this.room(), f = r.floors[n - 1];
                if (f){ return `${n} ${loc(`dungeon_tilt_${f.tilt || 'normal'}`)} ${f.win ? '✓' : '✗'}`; }
                if (n === r.revealed + 1){
                    const left = (r.nextAt || r.start) - (Date.now() + this.skew());
                    return `${n} · ${this.mmss(left)}`;
                }
                return n === r.total ? `${n} ${loc('dungeon_boss_short')}` : `${n}`;
            },
            resultSub(r){
                let txt = this.themeName(r.theme) + ' · ' + loc('dungeon_room_header', [this.diffName(r.diff), r.members.length]);
                if (r.totalMs){ txt += ' · ' + loc('dungeon_total_time', [this.mmss(r.totalMs)]); }
                return txt;
            },
            historyWhat(h){
                const n = h.party ? h.party.length : 1;
                let txt = this.themeName(h.theme) + ' · ' + loc('dungeon_room_header', [this.diffName(h.diff), n]) + ' · ' + this.clsName(h.cls);
                if (h.totalMs){ txt += ' · ' + loc('dungeon_total_time', [this.mmss(h.totalMs)]); }
                return txt;
            },
            historyCleared(h){ return !!h.cleared; },
            historyResult(h){
                if (h.cleared){ return loc('dungeon_hist_cleared'); }
                return loc('dungeon_hist_failed', [h.floors.filter(f => f.win).length]);
            },
            // ---- Shop tab ----
            soldOut(item){ return item.left !== null && item.left !== undefined && item.left <= 0; },
            canAfford(item){ return !!session.me && session.me.wallet.coins >= item.price; },
            itemLeft(item){
                if (item.daily){ return loc('dungeon_today_left', [item.left]); }
                if (item.weekly){ return loc('dungeon_week_left', [item.left]); }
                return loc('dungeon_left', [item.left]);
            },
            itemTip(item){
                const parts = [this.itemName(item.id)];
                const desc = this.itemDesc(item);
                if (desc){ parts.push(desc.replace(/^[（(]|[）)]$/g, '')); }
                parts.push(loc('dungeon_price', [item.price]));
                if (item.left !== null && item.left !== undefined){ parts.push(this.itemLeft(item)); }
                return parts.join(' · ');
            },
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
                return loc('dungeon_wallet', [w.coins, w.train, w.arcane, w.proof].map(wholeAmount));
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
                return loc('dungeon_week_next', [when]);
            },
            itemDesc(item){
                if (item.mats){
                    return loc('dungeon_item_contains', [Object.keys(item.mats).map(k => loc(`dungeon_mat_${k}`, [item.mats[k]])).join('、')]);
                }
                const key = `dungeon_item_desc_${item.id}`;
                const txt = loc(key);
                return txt === key ? '' : txt;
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
            musterText(){ return loc('dungeon_muster_left', [this.mmss(this.room().musterEnd - (Date.now() + this.skew()))]); },
            bonusText(n){ return loc('dungeon_bonus', [Math.round((n - 1) * config.party.bonusPerMember * 100)]); },
            runHeader(){
                const r = this.room();
                const n = r.members.length;
                return this.themeName(r.theme) + ' · ' + loc('dungeon_room_header', [this.diffName(r.diff), n]);
            },
            resultHead(r){
                return r.cleared ? loc('dungeon_run_cleared') : loc('dungeon_run_failed', [r.floors.filter(f => f.win).length]);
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
            runProgress(){
                const r = this.room();
                if (!r.endAt || r.endAt <= r.start){ return 0; }
                return Math.min(100, Math.max(0, (Date.now() + this.skew() - r.start) * 100 / (r.endAt - r.start)));
            },
            partyLines(f, members){
                return members.map(m => {
                    const h = f.heroes[m.slot];
                    const extra = [];
                    if (h.healed){ extra.push(loc('dungeon_hero_healed', [h.healed])); }
                    if (h.shielded){ extra.push(loc('dungeon_hero_shielded', [h.shielded])); }
                    if (h.minionTaken){ extra.push(loc('dungeon_hero_minion', [h.minionTaken])); }
                    if (h.siphon){ extra.push(loc('dungeon_hero_siphon', [h.siphon])); }
                    if (h.lucky){ extra.push(loc('dungeon_hero_lucky')); }
                    if (h.down){ extra.push(loc('dungeon_hero_down')); }
                    return {
                        name: `${m.name} ${this.clsName(m.cls)}`, dealt: h.dealt, taken: h.taken, extra: extra.join(' '),
                        cls: h.down ? 'has-text-danger' : (m.me ? 'has-text-warning' : '')
                    };
                });
            },
            timeText(t){ return new Date(t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); },
            itemName(item){ return loc(`dungeon_item_${item}`); },
            priceText(item){
                return loc('dungeon_price', [item.price]);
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
                return loc('dungeon_pool_value', [hours, max]);
            }
        },
        filters: {
            t(key, ...args){ return loc(key, args); },
            whole(v){ return wholeAmount(v); }
        }
    });
}
