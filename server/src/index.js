// Worker entry: CORS, then every API request goes to the single Ledger Durable Object.
import { Ledger } from './ledger.js';
import ADMIN_PAGE from './admin-page.js';

export { Ledger };

function corsHeaders(env, origin){
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!origin || !allowed.includes(origin)){ return {}; }
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Admin-Key, X-Test-Now',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin'
    };
}

export default {
    async fetch(request, env){
        const origin = request.headers.get('Origin');
        const cors = corsHeaders(env, origin);
        if (request.method === 'OPTIONS'){
            return new Response(null, { status: 204, headers: cors });
        }
        const url = new URL(request.url);
        // Phase 4a admin page. It holds no secret: every admin API call needs the key.
        if (request.method === 'GET' && (url.pathname === '/admin.html' || url.pathname === '/admin')){
            return new Response(ADMIN_PAGE, { headers: {
                'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache',
                'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex'
            } });
        }
        if (!url.pathname.startsWith('/v1/') && !url.pathname.startsWith('/admin/')){
            return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json', ...cors } });
        }
        const headers = new Headers(request.headers);
        headers.set('X-Client-IP', request.headers.get('CF-Connecting-IP') || '127.0.0.1');
        const stub = env.LEDGER.get(env.LEDGER.idFromName('ledger'));
        const res = await stub.fetch(new Request(request, { headers }));
        if (res.webSocket){ return res; }
        const out = new Response(res.body, res);
        Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v));
        return out;
    }
};
