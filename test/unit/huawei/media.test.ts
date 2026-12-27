import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// Opaque-resource streaming tests never reach the network or persist audio.
const require = createRequire(import.meta.url);
const { createHuaweiMedia } = require('../../../sources/huawei/main/media.cjs');
const cdn = 'https://music.dbankcdn.cn/file.mp3?signature=private';
describe('Huawei issued media protocol', () => {
    it('forwards ranges without credentials and preserves partial response headers', async () => {
        const fetch = vi.fn<(url: string, options: any) => Promise<Response>>(async () => new Response('bytes', { status: 206,
            headers: { 'Content-Range': 'bytes 10-14/100', 'Content-Length': '5' } }));
        const media = createHuaweiMedia({ fetchImpl: fetch });
        const url = media.issue(cdn, 'audio/mpeg');
        expect(url).not.toContain('private');
        const response = await media.handle(new Request(url, { headers: { Range: 'bytes=10-14', Authorization: 'should-not-forward' } }));
        expect(response.status).toBe(206);
        expect(response.headers.get('Content-Range')).toBe('bytes 10-14/100');
        expect(await response.text()).toBe('bytes');
        expect(fetch.mock.calls[0][1]).toMatchObject({ headers: { Range: 'bytes=10-14' }, credentials: 'omit', redirect: 'manual' });
        expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
    });
    it('rejects unissued resources, writes, invalid ranges and unsafe redirects', async () => {
        const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/private' } }));
        const media = createHuaweiMedia({ fetchImpl: fetch });
        const url = media.issue(cdn, 'audio/mpeg');
        expect((await media.handle(new Request('folia-huawei://audio/unknown'))).status).toBe(404);
        expect((await media.handle(new Request(url, { method: 'POST' }))).status).toBe(405);
        expect((await media.handle(new Request(url, { headers: { Range: 'bytes=0-1,4-5' } }))).status).toBe(416);
        expect((await media.handle(new Request(url))).status).toBe(502);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
    it('follows only safe redirects and removes issued URLs on account change', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://other.dbankcdn.cn/audio.mp3' } }))
            .mockResolvedValueOnce(new Response('song'));
        const media = createHuaweiMedia({ fetchImpl: fetch });
        const url = media.issue(cdn, 'audio/mpeg');
        expect(await (await media.handle(new Request(url))).text()).toBe('song');
        media.clear();
        expect((await media.handle(new Request(url))).status).toBe(404);
    });
    it('discards a response that arrives after sign-out and keeps CDN failure separate from account expiry', async () => {
        let release: any;
        const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
            .mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
        const media = createHuaweiMedia({ fetchImpl: fetch });
        const url = media.issue(cdn, 'audio/mpeg');
        const pending = media.handle(new Request(url)); media.clear(); release(new Response('private'));
        expect((await pending).status).toBe(502);
        expect((await media.handle(new Request(media.issue(cdn, 'audio/mpeg')))).status).toBe(502);
    });
    it('bounds lyrics and issued resource lifetime', async () => {
        let now = 0;
        const media = createHuaweiMedia({ fetchImpl: vi.fn(async () => new Response('x'.repeat(512 * 1024 + 1))), now: () => now });
        await expect(media.lyrics('https://music.dbankcdn.cn/lyric.lrc')).rejects.toThrow('too large');
        const url = media.issue(cdn, 'audio/mpeg'); now = 3600001;
        expect((await media.handle(new Request(url))).status).toBe(404);
    });
    it('allows a progressing stream to last longer than two minutes', async () => {
        vi.useFakeTimers();
        try {
            let source: ReadableStreamDefaultController<Uint8Array>;
            const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
            const fetch = vi.fn<(url: string, options: any) => Promise<Response>>(async () => new Response(body));
            const media = createHuaweiMedia({ fetchImpl: fetch });
            const response = await media.handle(new Request(media.issue(cdn, 'audio/mpeg')));
            const reader = response.body.getReader();
            for (let i = 0; i < 7; i++) {
                const read = reader.read();
                await vi.advanceTimersByTimeAsync(20000);
                source!.enqueue(new Uint8Array([1]));
                await read;
            }
            expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
            source!.close(); await reader.read();
        } finally { vi.useRealTimers(); }
    });
});
