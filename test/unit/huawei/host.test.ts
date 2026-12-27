import { createRequire } from 'node:module';
import { it, expect, vi } from 'vitest';
import type { FoliumSourceMainApi, FoliumClientApi, FoliumSourceDef } from '@folia/folium';
import main from '../../../sources/huawei/main';
import client from '../../../sources/huawei/client';

const { sourceCredentialStore } = createRequire(import.meta.url)('../../../electron/sourceCredentialStore.cjs');

it('uses the original sealed store, recovers a rejected URL and streams ranges through Folium', async () => {
    const file = new Map<string, string>();
    const settings = new Map();
    const slot = 'HUAWEI_MUSIC_SESSION_V1';
    const store = sourceCredentialStore(settings, function ProfileStore(options: { name: string }) {
        expect(options.name).toBe('huawei-music-auth');
        return file;
    });
    const seal = {
        available: () => true,
        open: (s: string) => Buffer.from(s, 'base64').toString(),
        seal: (s: string) => Buffer.from(s).toString('base64'),
    };
    file.set(slot, seal.seal(JSON.stringify({ version: 1, token: 'fixture', snsUserID: 'demo' })));
    let call!: (op: string, args: unknown) => Promise<unknown>;
    let handle!: (request: { url: string; range?: string }) => Promise<Response>;
    let source!: FoliumSourceDef;
    let count = 0;
    const fetch = async (url: string, init: RequestInit) => {
        if (url.endsWith('.flac')) {
            if (count === 1) return new Response(null, { status: 403 });
            expect(init.headers).toMatchObject({ Range: 'bytes=0-3' });
            return new Response('test', { status: 206, headers: { 'content-range': 'bytes 0-3/100' } });
        }
        const result = { resultCode: '000000' };
        if (!url.endsWith('bycontentcode')) return Response.json({ result });
        count++;
        return Response.json({ result, fileURL: 'https://music.dbankcdn.cn/' + count + '.flac',
            songInfo: { contentName: 'Fixture', contentCode: 'demo' }, lyric: '[00:00.00]Test' });
    };
    main({
        legacy: { store }, seal, net: { fetch }, rpc: { handle: (_: string, fn: typeof call) => { call = fn; } },
        media: { allow: vi.fn(), serve: (_: string, fn: typeof handle) => { handle = fn; },
            url: (route: string, key: string) => 'folia-mod://huawei/_media/' + route + '/' + key },
        onBeforeQuit: vi.fn(), onBeforeUnload: vi.fn(),
    } as unknown as FoliumSourceMainApi);
    client({
        rpc: { call: (_: string, op: string, args: unknown) => call(op, args) },
        sources: { register: (def: FoliumSourceDef) => { source = def; } },
        lyrics: { isPureMusicText: () => false }, i18n: { key: (s: string) => s },
    } as unknown as FoliumClientApi);
    const caps = source.capabilities;
    expect(caps['reports@1']).toBeUndefined();
    expect(await caps['auth@1']!.getLoginStatus()).toMatchObject({ id: 'demo' });
    const song = (await caps['songs@1']!.getSong('demo'))!;
    expect(song.title).toBe('Fixture');
    const audio = () => caps['playback.audio@1']!.getAudioSource(song, 'standard');
    const first = (await audio())!;
    expect((await handle(first)).status).toBe(502);
    const fresh = (await audio())!;
    expect(fresh.quality).toBe('lossless');
    expect(fresh.url).not.toBe(first.url);
    expect(new URL(fresh.url).pathname).toBe(new URL(first.url).pathname);
    const response = await handle({ url: fresh.url, range: 'bytes=0-3' });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe('test');
    expect(await caps['lyrics@1']!.getLyrics(song)).toMatchObject({ main: { format: 'lrc', text: '[00:00.00]Test' } });
    await caps['auth@1']!.logout();
    expect((await handle(fresh)).status).toBe(404);
    expect(file.size).toBe(0);
    expect(settings.size).toBe(0);
});
