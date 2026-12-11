export class ApiError extends Error {
    constructor(status, code, message){
        super(message || code);
        this.status = status;
        this.code = code;
    }
}

export function json(body, status = 200){
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export function randomHex(bytes){
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256(text){
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function readJson(request){
    try {
        const text = await request.text();
        return text ? JSON.parse(text) : {};
    }
    catch (e){
        throw new ApiError(400, 'json_invalid');
    }
}
