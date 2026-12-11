// Glue between the game and the dungeon module. Every hook catches its own errors so a dungeon bug
// can never stop a reset or the game loop (SA NFR-2).
import { global } from '../vars.js';
import { loc } from '../locale.js';
import { messageQueue } from '../functions.js';
import { races } from '../races.js';
import * as state from './state.js';
import { refreshDungeonUI } from './ui.js';
import { autoSync } from './online.js';

function safe(name, fn, fallback){
    try {
        return fn();
    }
    catch (e){
        console.error(`dungeon ${name} failed`, e);
        return fallback;
    }
}

export function dungeonOnReset(end){
    return safe('reset', function(){
        const species = global.race.species;
        let genus = races[species] ? races[species].type : 'humanoid';
        if (genus === 'hybrid' && global.race.maintype){
            genus = global.race.maintype;
        }
        return state.onReset(global, end, { species, genus, now: Date.now() });
    }, null);
}

export function cardPoolActive(){
    return safe('cardPoolActive', () => state.cardPoolActive(global), false);
}

export function consumeCardPool(){
    return safe('consumeCardPool', () => state.consumeCardPool(global), false);
}

// Runs once per game day (longLoop).
export function dungeonTick(now){
    safe('tick', function(){
        global.settings.showDungeon = state.dungeonVisible(global);
        // The game reloads after a reset and clears the log, so announce the reset reward on the next day.
        const gain = global.dungeon.lastGain;
        if (gain && !gain.shown){
            gain.shown = true;
            messageQueue(loc('dungeon_msg_reset_gain', [gain.exp, gain.levels]), 'info', false, ['events']);
        }
        // Phase 2: everything goes through the server. A phase 1 local run is settled when the account is created.
        if (global.dungeon.unlocked){
            autoSync(now, global.settings.civTabs === 8);
        }
        if (global.settings.civTabs === 8){
            refreshDungeonUI();
        }
    });
}
