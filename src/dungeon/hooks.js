// Glue between the game and the dungeon module. Every hook catches its own errors so a dungeon bug
// can never stop a reset or the game loop (SA NFR-2).
import { global } from '../vars.js';
import { loc } from '../locale.js';
import { messageQueue } from '../functions.js';
import { races } from '../races.js';
import * as state from './state.js';
import { refreshDungeonUI } from './ui.js';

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
        const run = global.dungeon.run;
        if (!run || run.done){ return; }
        const floors = state.tickRun(global, now);
        floors.forEach(function(f){
            const key = f.win ? 'dungeon_msg_floor_win' : 'dungeon_msg_floor_lose';
            messageQueue(loc(key, [f.floor]), f.win ? 'success' : 'danger', false, ['events']);
        });
        if (global.dungeon.run.done){
            messageQueue(loc('dungeon_msg_run_done'), 'info', false, ['events']);
        }
        if (floors.length > 0){
            refreshDungeonUI();
        }
    });
}
