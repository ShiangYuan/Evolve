// Admin tool for the dungeon server. The admin key is read from the environment, never from the repo.
//
//   DUNGEON_SERVER=https://...  ADMIN_KEY=...  node scripts/admin.mjs <command> [args]
//
// Commands:
//   accounts                                 list accounts with wallets
//   tx <id>                                  transactions of one account
//   grant <id> coins=100 train=10 [items=card_small,card_mid] [note=text]
//   settings [max_accounts=N] [signups_per_ip_day=N]
//   transfer <from> <to>                     move wallet and pending items (lost save), disables <from>
//   disable <id> | enable <id>
//   rooms [state]                            list rooms (gathering | running | done | disbanded)
//   disband <roomId>                         force-disband a room (a running room pays nothing)
//   balance get                              current balance version and overrides
//   balance history                          versions, newest first
//   balance set <file.json> note=text        save a file exported from the admin page as a new version
//   balance restore <ver> [note=text]        new version equal to <ver> (0 = defaults)
const SERVER = (process.env.DUNGEON_SERVER || 'http://127.0.0.1:8787').replace(/\/$/, '');
const KEY = process.env.ADMIN_KEY;
if (!KEY){ console.error('Set ADMIN_KEY.'); process.exit(2); }

function kv(args){
    const o = {};
    args.forEach(a => {
        const [k, v] = a.split('=');
        if (k === 'items'){ o.items = v.split(',').filter(Boolean); }
        else if (k === 'note'){ o.note = v; }
        else { o[k] = Number(v); }
    });
    return o;
}

async function call(method, path, body){
    const r = await fetch(SERVER + path, { method, headers: { 'X-Admin-Key': KEY, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => null);
    if (!r.ok){ console.error(`${method} ${path} -> ${r.status}`, data); process.exit(1); }
    return data;
}

async function balance([sub, a, ...rest]){
    const cur = await call('GET', '/admin/balance');
    const note = (rest.concat(a ? [a] : []).find(x => x.startsWith('note=')) || '').slice(5);
    if (sub === 'get'){ return cur; }
    if (sub === 'history'){ return (await call('GET', '/admin/balance/history?limit=200')).versions; }
    if (sub === 'set'){
        const { readFileSync } = await import('node:fs');
        const data = JSON.parse(readFileSync(a, 'utf8'));
        return call('PUT', '/admin/balance', { base: cur.ver, overrides: data.overrides || data, note });
    }
    if (sub === 'restore'){ return call('POST', `/admin/balance/${Number(a)}/restore`, { base: cur.ver, note: note || undefined }); }
    console.error('balance get | history | set <file> note=... | restore <ver> [note=...]');
    process.exit(2);
}

const [cmd, ...args] = process.argv.slice(2);
let out;
switch (cmd){
    case 'accounts': out = await call('GET', '/admin/accounts'); break;
    case 'tx': out = await call('GET', `/admin/accounts/${args[0]}/transactions`); break;
    case 'grant': out = await call('POST', `/admin/accounts/${args[0]}/grant`, kv(args.slice(1))); break;
    case 'settings': out = await call('PUT', '/admin/settings', kv(args)); break;
    case 'transfer': out = await call('POST', `/admin/accounts/${args[0]}/transfer`, { to: args[1] }); break;
    case 'rooms': out = await call('GET', '/admin/rooms' + (args[0] ? `?state=${args[0]}` : '')); break;
    case 'disband': out = await call('POST', `/admin/rooms/${args[0]}/disband`, {}); break;
    case 'balance': out = await balance(args); break;
    case 'disable': case 'enable': out = await call('POST', `/admin/accounts/${args[0]}/${cmd}`, {}); break;
    default:
        console.error('Commands: accounts | tx <id> | grant <id> k=v... | settings k=v... | transfer <from> <to> | disable <id> | enable <id> | rooms [state] | disband <roomId> | balance get|history|set|restore');
        process.exit(2);
}
console.log(Array.isArray(out) && out.length && typeof out[0] === 'object' ? (console.table(out), '') : JSON.stringify(out, null, 2));
