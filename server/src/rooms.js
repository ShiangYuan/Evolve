// Phase 3 rooms: party runs (and solo runs, which are one-person rooms), the alarm that starts, reveals and
// settles them, and WebSocket pushes (phase 3 SD sections 5, 8 and 9). Mixed into the Ledger class.
import { config } from '../../src/dungeon/config.js';
import { runRewards, partyBonus, dayKeyTW } from '../../src/dungeon/core.js';
import { simulateExpedition, themeIds } from '../../src/dungeon/combat.js';
import { ApiError, randomHex } from './util.js';
import { validateSnapshot } from './validate.js';

const P = config.party;
const MATS = ['coins', 'train', 'arcane', 'proof'];
const ACTIVE = "('gathering', 'running')";

export const ROOM_SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, code TEXT UNIQUE, host TEXT NOT NULL, diff TEXT NOT NULL, state TEXT NOT NULL,
  created_at INTEGER NOT NULL, muster_end INTEGER, start INTEGER, seed INTEGER, result TEXT,
  pushed INTEGER NOT NULL DEFAULT 0, settled_at INTEGER);
CREATE INDEX IF NOT EXISTS rooms_state ON rooms (state);
CREATE TABLE IF NOT EXISTS members (
  room_id TEXT NOT NULL, account_id TEXT NOT NULL, slot INTEGER NOT NULL, snapshot TEXT NOT NULL,
  joined_at INTEGER NOT NULL, rewards TEXT, seen_at INTEGER, PRIMARY KEY (room_id, account_id));
CREATE INDEX IF NOT EXISTS members_account ON members (account_id, seen_at);
CREATE TABLE IF NOT EXISTS rotation_pins (week TEXT PRIMARY KEY, items TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS live_tickets (ticket TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires INTEGER NOT NULL);
`;

export function normalizeCode(code){
    return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}

export const roomMethods = {
    musterMs(){
        return this.env.TEST_MODE === '1' && this.env.TEST_MUSTER_MS ? Number(this.env.TEST_MUSTER_MS) : P.musterMs;
    },

    // Converts unclaimed phase 2 runs into one-person rooms once; finished ones settle on the next tick (SD 14).
    migrateRuns(){
        if (this.setting('schema_version', 2) >= 3){ return; }
        this.ctx.storage.transactionSync(() => {
            this.rows('SELECT * FROM runs WHERE claimed_at IS NULL').forEach(r => {
                const result = simulateExpedition([JSON.parse(r.snapshot)], r.diff, r.seed);
                this.sql.exec("INSERT OR IGNORE INTO rooms (id, code, host, diff, state, created_at, start, seed, result) VALUES (?, NULL, ?, ?, 'running', ?, ?, ?, ?)",
                    r.id, r.account_id, r.diff, r.start, r.start, r.seed, JSON.stringify(result));
                this.sql.exec('INSERT OR IGNORE INTO members (room_id, account_id, slot, snapshot, joined_at) VALUES (?, ?, 0, ?, ?)',
                    r.id, r.account_id, r.snapshot, r.start);
                this.sql.exec('UPDATE runs SET claimed_at = ? WHERE id = ?', r.start, r.id);
            });
            this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', '3') ON CONFLICT (key) DO UPDATE SET value = '3'");
        });
    },

    // schema_version 4 -> 5 (phase 4b SD 7.1): results of the old turn-based combat cannot be revealed or
    // settled by the new model, so rooms still gathering or running are disbanded without rewards.
    migrateCombat(){
        if (this.setting('schema_version', 2) >= 5){ return; }
        this.ctx.storage.transactionSync(() => {
            this.sql.exec(`UPDATE rooms SET state = 'disbanded', code = NULL WHERE state IN ${ACTIVE}`);
            this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', '5') ON CONFLICT (key) DO UPDATE SET value = '5'");
        });
    },

    // schema_version 5 -> 6 (phase 4c SD 6.1): rooms remember their dungeon theme.
    migrateThemes(){
        if (this.setting('schema_version', 2) >= 6){ return; }
        this.ctx.storage.transactionSync(() => {
            const cols = this.rows('PRAGMA table_info(rooms)').map(c => c.name);
            if (!cols.includes('theme')){ this.sql.exec("ALTER TABLE rooms ADD COLUMN theme TEXT NOT NULL DEFAULT 'random'"); }
            this.sql.exec("INSERT INTO settings (key, value) VALUES ('schema_version', '6') ON CONFLICT (key) DO UPDATE SET value = '6'");
        });
    },

    // ---- reading ----

    activeRoom(accountId){
        return this.row(`SELECT r.* FROM rooms r JOIN members m ON m.room_id = r.id WHERE m.account_id = ? AND r.state IN ${ACTIVE}`, accountId) || null;
    },

    roomMembers(roomId){
        return this.rows('SELECT m.account_id, m.slot, m.snapshot, m.rewards, a.name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.room_id = ? ORDER BY m.slot', roomId)
            .map(m => ({ ...m, snapshot: JSON.parse(m.snapshot), rewards: m.rewards ? JSON.parse(m.rewards) : null }));
    },

    // Own floor numbers of one member, for phase 2 style views (`me.run`, `runs/claim`).
    ownFloors(floors, slot){
        return floors.map(f => ({ floor: f.floor, tilt: f.tilt, win: f.win, boss: f.boss, move: f.move, kill: f.kill, rest: f.rest, endMs: f.endMs, ...f.heroes[slot] }));
    },

    roomCfg(room){
        return room.state === 'running' || room.state === 'done' ? this.cfgFor(room.balance_ver) : this.cfgFor(this.balance.ver);
    },

    revealed(room, now){
        if (room.state !== 'running' && room.state !== 'done'){ return 0; }
        // Each floor is revealed when its own end time has passed (phase 4b SD 7.2).
        return JSON.parse(room.result).floors.filter(f => f.endMs <= now - room.start).length;
    },

    roomView(room, accountId, now){
        const members = this.roomMembers(room.id);
        const result = room.result ? JSON.parse(room.result) : null;
        const revealed = this.revealed(room, now);
        return {
            id: room.id, code: room.code, diff: room.diff, theme: room.theme || 'random', state: room.state, host: room.host,
            solo: room.muster_end === null,
            musterEnd: room.muster_end, start: room.start,
            nextAt: result && revealed < result.floors.length ? room.start + result.floors[revealed].endMs : null,
            endAt: result ? room.start + result.totalMs : null,
            members: members.map(m => ({ id: m.account_id, name: m.name, cls: m.snapshot.cls, lv: m.snapshot.lv || null, slot: m.slot, me: m.account_id === accountId })),
            revealed, total: result ? result.floors.length : 0,
            floors: result ? result.floors.slice(0, revealed) : [],
            bonus: partyBonus(members.length, this.roomCfg(room))
        };
    },

    results(accountId){
        return this.rows(`SELECT r.*, m.rewards AS my_rewards, m.slot AS my_slot FROM rooms r JOIN members m ON m.room_id = r.id
            WHERE m.account_id = ? AND r.state = 'done' AND m.seen_at IS NULL ORDER BY r.settled_at`, accountId).map(r => {
            const result = JSON.parse(r.result);
            return {
                id: r.id, diff: r.diff, theme: r.theme || 'random', start: r.start, end: r.settled_at, cleared: result.cleared, floors: result.floors, totalMs: result.totalMs,
                slot: r.my_slot, rewards: JSON.parse(r.my_rewards),
                members: this.roomMembers(r.id).map(m => ({ name: m.name, cls: m.snapshot.cls, slot: m.slot }))
            };
        });
    },

    // Phase 2 clients read `me.run`: give them their own hero's floors in the old format.
    legacyRun(room, accountId, now){
        if (!room || room.state !== 'running'){ return null; }
        const v = this.roomView(room, accountId, now);
        const mine = v.members.find(m => m.me);
        return {
            id: v.id, diff: v.diff, theme: v.theme, cls: mine.cls, start: v.start, nextAt: v.nextAt, endAt: v.endAt, total: v.total, revealed: v.revealed,
            floors: this.ownFloors(v.floors, mine.slot),
            done: false, cleared: null, rewards: null
        };
    },

    // ---- time: start, reveal, settle (SD 9.2) ----

    tick(now){
        const touched = new Set();
        this.ctx.storage.transactionSync(() => {
            // Rooms start at their muster time, even when the tick comes late.
            this.rows("SELECT * FROM rooms WHERE state = 'gathering' AND muster_end <= ?", now).forEach(r => {
                this.launch(r, r.muster_end);
                this.roomMembers(r.id).forEach(m => touched.add(m.account_id));
            });
            this.rows("SELECT * FROM rooms WHERE state = 'running'").forEach(r => {
                const total = JSON.parse(r.result).floors.length;
                const rev = this.revealed(r, now);
                if (rev > r.pushed){
                    this.sql.exec('UPDATE rooms SET pushed = ? WHERE id = ?', rev, r.id);
                    this.roomMembers(r.id).forEach(m => touched.add(m.account_id));
                }
                if (rev >= total){ this.settle(r, now); }
            });
        });
        this.cleanup(now);
        this.scheduleAlarm(now);
        return touched;
    },

    launch(room, now){
        const members = this.roomMembers(room.id);
        const seed = parseInt(randomHex(4), 16);
        const result = simulateExpedition(members.map(m => m.snapshot), room.diff, seed, this.cfgFor(this.balance.ver),
            { timeScale: this.testTimeScale(), theme: room.theme || 'random' });
        this.sql.exec("UPDATE rooms SET state = 'running', code = NULL, start = ?, seed = ?, result = ?, pushed = 0, balance_ver = ? WHERE id = ?",
            now, seed, JSON.stringify(result), this.balance.ver, room.id);
    },

    // Pays every member in the same transaction as marking the room done, so a room is paid exactly once.
    settle(room, now){
        const result = JSON.parse(room.result);
        const members = this.roomMembers(room.id);
        const cfg = this.cfgFor(room.balance_ver);
        const bonus = partyBonus(members.length, cfg);
        const end = room.start + result.totalMs;
        const day = dayKeyTW(end);
        members.forEach(m => {
            const today = this.period(m.account_id, day);
            const rw = runRewards(result, m.slot, room.diff, { dailyCoins: today.coins, clearedToday: today.cleared, bonus }, cfg);
            today.coins += rw.coins;
            if (rw.firstClear){ today.cleared = true; }
            this.savePeriod(m.account_id, today);
            const delta = {};
            MATS.forEach(k => { delta[k] = rw[k]; });
            if (MATS.some(k => delta[k] > 0)){ this.move(m.account_id, delta, 'run', room.id, now); }
            this.sql.exec('UPDATE members SET rewards = ? WHERE room_id = ? AND account_id = ?', JSON.stringify(rw), room.id, m.account_id);
        });
        this.sql.exec("UPDATE rooms SET state = 'done', settled_at = ? WHERE id = ?", now, room.id);
    },

    scheduleAlarm(now){
        if (this.testClock){ return Promise.resolve(); }
        const next = [];
        const g = this.row("SELECT MIN(muster_end) AS t FROM rooms WHERE state = 'gathering'");
        if (g && g.t){ next.push(g.t); }
        this.rows("SELECT start, pushed, result FROM rooms WHERE state = 'running'").forEach(r => {
            const floors = JSON.parse(r.result).floors;
            const f = floors[Math.min(r.pushed, floors.length - 1)];
            next.push(r.start + f.endMs);
        });
        if (!next.length){ return this.ctx.storage.deleteAlarm(); }
        return this.ctx.storage.setAlarm(Math.max(Math.min(...next), now + 50));
    },

    cleanup(now){
        if (this.lastCleanup && now - this.lastCleanup < 3600000){ return; }
        this.lastCleanup = now;
        const old = now - P.keepDays * 86400000;
        this.sql.exec("DELETE FROM members WHERE room_id IN (SELECT id FROM rooms WHERE state IN ('done', 'disbanded') AND created_at < ?) AND (seen_at IS NOT NULL OR rewards IS NULL)", old);
        this.sql.exec("DELETE FROM rooms WHERE state IN ('done', 'disbanded') AND created_at < ? AND id NOT IN (SELECT room_id FROM members)", old);
        this.sql.exec('DELETE FROM live_tickets WHERE expires < ?', now);
    },

    // ---- WebSocket pushes ----

    push(accountIds, now){
        accountIds.forEach(id => {
            const sockets = this.ctx.getWebSockets(id);
            if (!sockets.length){ return; }
            const msg = JSON.stringify({ type: 'me', me: this.me(id, now) });
            sockets.forEach(ws => { try { ws.send(msg); } catch (e) { /* closed */ } });
        });
    },

    ticket(accountId, now){
        const t = randomHex(16);
        this.sql.exec('INSERT INTO live_tickets (ticket, account_id, expires) VALUES (?, ?, ?)', t, accountId, now + P.ticketMs);
        return { ticket: t };
    },

    acceptLive(url, now){
        const t = url.searchParams.get('ticket') || '';
        const row = this.row('SELECT account_id, expires FROM live_tickets WHERE ticket = ?', t);
        if (row){ this.sql.exec('DELETE FROM live_tickets WHERE ticket = ?', t); }
        if (!row || row.expires < now){ throw new ApiError(401, 'ticket_invalid'); }
        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1], [row.account_id]);
        pair[1].send(JSON.stringify({ type: 'me', me: this.me(row.account_id, now) }));
        return new Response(null, { status: 101, webSocket: pair[0] });
    },

    // ---- player actions (run inside idempotent(), which wraps a transaction) ----

    checkDiff(diff){
        if (config.dungeon.difficulty[diff] === undefined){ throw new ApiError(400, 'diff_invalid'); }
    },

    // Phase 4c: the dungeon theme of a new room; the host decides it, joiners' themes are ignored.
    checkTheme(theme){
        if (theme === undefined || theme === null || theme === ''){ return 'random'; }
        if (!themeIds(config).includes(theme)){ throw new ApiError(400, 'theme_invalid'); }
        return theme;
    },

    newRoomId(){
        return 'r_' + randomHex(8);
    },

    newCode(){
        for (;;){
            let c = '';
            const bytes = crypto.getRandomValues(new Uint8Array(P.codeLength));
            bytes.forEach(b => { c += P.codeChars[b % P.codeChars.length]; });
            if (!this.row('SELECT id FROM rooms WHERE code = ?', c)){ return c; }
        }
    },

    soloRun(id, body, now){
        this.checkDiff(body.diff);
        const theme = this.checkTheme(body.theme);
        const snapshot = validateSnapshot(body.snapshot);
        if (this.activeRoom(id)){ throw new ApiError(409, 'run_active'); }
        const roomId = this.newRoomId();
        this.sql.exec("INSERT INTO rooms (id, code, host, diff, theme, state, created_at) VALUES (?, NULL, ?, ?, ?, 'gathering', ?)", roomId, id, body.diff, theme, now);
        this.sql.exec('INSERT INTO members (room_id, account_id, slot, snapshot, joined_at) VALUES (?, ?, 0, ?, ?)', roomId, id, JSON.stringify(snapshot), now);
        this.launch({ id: roomId, diff: body.diff, theme }, now);
        return { body: this.me(id, now), touched: [id] };
    },

    createRoom(id, body, now){
        this.checkDiff(body.diff);
        const theme = this.checkTheme(body.theme);
        const snapshot = validateSnapshot(body.snapshot);
        if (this.activeRoom(id)){ throw new ApiError(409, 'busy'); }
        const roomId = this.newRoomId();
        this.sql.exec("INSERT INTO rooms (id, code, host, diff, theme, state, created_at, muster_end) VALUES (?, ?, ?, ?, ?, 'gathering', ?, ?)",
            roomId, this.newCode(), id, body.diff, theme, now, now + this.musterMs());
        this.sql.exec('INSERT INTO members (room_id, account_id, slot, snapshot, joined_at) VALUES (?, ?, 0, ?, ?)', roomId, id, JSON.stringify(snapshot), now);
        return { status: 201, body: this.me(id, now), touched: [id] };
    },

    joinFail(id, now){
        const key = 'join:' + id;
        const minute = Math.floor(now / 60000);
        const r = this.rate.get(key);
        if (!r || r.minute !== minute){ this.rate.set(key, { minute, n: 1 }); }
        else { r.n++; }
    },

    joinRoom(id, body, now){
        const r = this.rate.get('join:' + id);
        if (r && r.minute === Math.floor(now / 60000) && r.n >= P.joinFailsPerMinute){ throw new ApiError(429, 'rate_limited'); }
        const snapshot = validateSnapshot(body.snapshot);
        if (this.activeRoom(id)){ throw new ApiError(409, 'busy'); }
        const room = this.row("SELECT * FROM rooms WHERE code = ? AND state = 'gathering'", normalizeCode(body.code));
        if (!room){ this.joinFail(id, now); throw new ApiError(404, 'room_not_found'); }
        const members = this.roomMembers(room.id);
        if (members.length >= P.maxMembers){ throw new ApiError(409, 'room_full'); }
        const slot = Math.max(...members.map(m => m.slot)) + 1;
        this.sql.exec('INSERT INTO members (room_id, account_id, slot, snapshot, joined_at) VALUES (?, ?, ?, ?, ?)', room.id, id, slot, JSON.stringify(snapshot), now);
        return { body: this.me(id, now), touched: members.map(m => m.account_id).concat([id]) };
    },

    gatheringRoomOf(id){
        const room = this.activeRoom(id);
        if (!room){ throw new ApiError(409, 'no_room'); }
        if (room.state !== 'gathering'){ throw new ApiError(409, 'room_started'); }
        return room;
    },

    updateSnapshot(id, body, now){
        const snapshot = validateSnapshot(body.snapshot);
        const room = this.gatheringRoomOf(id);
        this.sql.exec('UPDATE members SET snapshot = ? WHERE room_id = ? AND account_id = ?', JSON.stringify(snapshot), room.id, id);
        return { body: this.me(id, now), touched: this.roomMembers(room.id).map(m => m.account_id) };
    },

    leaveRoom(id, now){
        const room = this.gatheringRoomOf(id);
        const touched = this.roomMembers(room.id).map(m => m.account_id);
        if (room.host === id){
            this.sql.exec("UPDATE rooms SET state = 'disbanded', code = NULL WHERE id = ?", room.id);
        }
        else {
            this.sql.exec('DELETE FROM members WHERE room_id = ? AND account_id = ?', room.id, id);
        }
        return { body: this.me(id, now), touched };
    },

    startRoom(id, now){
        const room = this.gatheringRoomOf(id);
        if (room.host !== id){ throw new ApiError(403, 'not_host'); }
        const members = this.roomMembers(room.id);
        if (members.length < P.earlyStartMin){ throw new ApiError(409, 'too_few'); }
        this.launch(room, now);
        return { body: this.me(id, now), touched: members.map(m => m.account_id) };
    },

    seeResults(id, body, now){
        const ids = Array.isArray(body.ids) ? body.ids.filter(x => typeof x === 'string').slice(0, 50) : [];
        ids.forEach(rid => this.sql.exec('UPDATE members SET seen_at = ? WHERE room_id = ? AND account_id = ? AND rewards IS NOT NULL AND seen_at IS NULL', now, rid, id));
        return { body: this.me(id, now) };
    },

    // Phase 2 clients: "claim" marks the newest result as seen and returns it in the old shape.
    legacyClaim(id, now){
        const list = this.results(id);
        if (!list.length){
            const room = this.activeRoom(id);
            throw new ApiError(409, room ? 'run_not_done' : 'no_run');
        }
        const r = list[list.length - 1];
        this.sql.exec('UPDATE members SET seen_at = ? WHERE room_id = ? AND account_id = ?', now, r.id, id);
        const mine = r.members.find(m => m.slot === r.slot);
        return { body: { ...this.me(id, now), claimed: {
            id: r.id, diff: r.diff, cls: mine.cls, start: r.start, cleared: r.cleared, rewards: r.rewards,
            totalMs: r.totalMs, floors: this.ownFloors(r.floors, r.slot)
        } } };
    },

    // ---- admin ----

    adminRooms(state){
        const q = state ? this.rows('SELECT id, code, host, diff, theme, state, created_at, muster_end, start, settled_at FROM rooms WHERE state = ? ORDER BY created_at DESC LIMIT 200', state)
            : this.rows('SELECT id, code, host, diff, theme, state, created_at, muster_end, start, settled_at FROM rooms ORDER BY created_at DESC LIMIT 200');
        return q.map(r => ({ ...r, members: this.rows('SELECT account_id FROM members WHERE room_id = ? ORDER BY slot', r.id).map(m => m.account_id) }));
    },

    adminDisband(roomId){
        const room = this.row('SELECT * FROM rooms WHERE id = ?', roomId);
        if (!room){ throw new ApiError(404, 'room_not_found'); }
        if (room.state !== 'gathering' && room.state !== 'running'){ throw new ApiError(409, 'room_closed'); }
        this.sql.exec("UPDATE rooms SET state = 'disbanded', code = NULL WHERE id = ?", roomId);
        return this.roomMembers(roomId).map(m => m.account_id);
    }
};
