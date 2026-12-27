const crypto = require('node:crypto');
const { safeResourceURL } = require('./normalize.cjs');

// Stream only issued resources through opaque URLs, preserving ranges without exposing signed CDN URLs.
function createHuaweiMedia({ fetchImpl, now = Date.now, mediaUrl = key => 'folia-mod://huawei/_media/audio/' + key }) {
    const issued = new Map();
    let generation = 0;
    const controller = () => new AbortController();
    let lifetime = controller();
    function streamBody(body, upstream) {
        if (!body) return null;
        const reader = body.getReader();
        return new ReadableStream({
            async pull(output) {
                const idle = setTimeout(() => upstream.abort(), 30000);
                try {
                    const { done, value } = await reader.read();
                    if (done) output.close(); else output.enqueue(value);
                } catch { output.error(new Error('Audio stream interrupted')); upstream.abort(); }
                finally { clearTimeout(idle); }
            },
            cancel() { upstream.abort(); return reader.cancel().catch(() => {}); },
        });
    }
    async function fetchResource(url, options) {
        for (let redirects = 0; redirects <= 3; redirects++) {
            if (!safeResourceURL(url)) throw new Error('Resource rejected');
            const response = await fetchImpl(url, { ...options, credentials: 'omit', redirect: 'manual' });
            if (![301, 302, 303, 307, 308].includes(response.status)) return response;
            await response.body?.cancel();
            url = new URL(response.headers.get('location'), url).href;
        }
        throw new Error('Resource redirects exceeded');
    }
    return {
        clear() { generation++; issued.clear(); lifetime.abort(); lifetime = controller(); },
        issue(url, mime, identity = 'stream', invalidate = () => {}) {
            if (!safeResourceURL(url)) throw new Error('Resource rejected');
            const key = crypto.randomUUID();
            const address = mediaUrl(Buffer.from(identity).toString('base64url') + '?once=' + key);
            issued.set(key, { url, mime, address, invalidate, expires: now() + 60 * 60 * 1000 });
            while (issued.size > 512) issued.delete(issued.keys().next().value);
            return address;
        },
        allowsCover: details => ['image', 'xhr'].includes(details.resourceType)
            && ['GET', 'HEAD', 'OPTIONS'].includes(details.method) && safeResourceURL(details.url),
        async lyrics(url) {
            const version = generation;
            const response = await fetchResource(url, { method: 'GET', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(25000)]) });
            if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Lyric resource unavailable'); }
            const reader = response.body.getReader();
            const chunks = [];
            let size = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    size += value.length;
                    if (size > 512 * 1024) throw new Error('Lyrics too large');
                    chunks.push(Buffer.from(value));
                }
            } finally { await reader.cancel().catch(() => {}); }
            if (version !== generation) throw new Error('Account changed');
            return Buffer.concat(chunks).toString('utf8');
        },
        async handle(request) {
            const version = generation;
            try {
                const url = new URL(request.url);
                const key = url.searchParams.get('once');
                const entry = issued.get(key);
                if (!entry || request.url !== entry.address || entry.expires <= now()) return new Response(null, { status: 404 });
                if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
                const headers = {};
                const range = request.headers.get('range');
                if (range) {
                    if (!/^bytes=\d*-\d*$/.test(range) || range === 'bytes=-') return new Response(null, { status: 416 });
                    headers.Range = range;
                }
                const upstream = controller();
                const headerTimeout = setTimeout(() => upstream.abort(), 25000);
                let response;
                try {
                    response = await fetchResource(entry.url, { method: request.method, headers,
                        signal: AbortSignal.any([request.signal, lifetime.signal, upstream.signal]) });
                } finally { clearTimeout(headerTimeout); }
                if (version !== generation || ![200, 206, 416].includes(response.status)) {
                    issued.delete(key);
                    entry.invalidate();
                    await response.body?.cancel(); return new Response(null, { status: 502 });
                }
                const outgoing = new Headers({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': entry.mime });
                for (const name of ['content-length', 'content-range', 'accept-ranges']) {
                    if (response.headers.has(name)) outgoing.set(name, response.headers.get(name));
                }
                if (request.method === 'HEAD') await response.body?.cancel();
                return new Response(request.method === 'HEAD' ? null : streamBody(response.body, upstream), { status: response.status, headers: outgoing });
            } catch { return new Response(null, { status: 502 }); }
        },
    };
}
module.exports = { createHuaweiMedia };
