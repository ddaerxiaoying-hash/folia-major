import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import type { FoliumClientApi } from '@folia/folium';
import { createLibrary } from '../../sources/huawei/client/library';
import { explore } from './explorer';

const { createMusicApi } = createRequire(import.meta.url)('../../sources/huawei/main/musicApi.cjs');
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

// Suspend a real mixed-page scan and the remote writes. The order in which the caller submits
// three different mutations must be the order the server observes, even across a failed write.
function setupWrites() {
    const state = { submitted: '', started: '', finished: '', failed: false, scan: 'pending', stale: false };
    const saved = new Set<string>();
    const releases: Array<(fail: boolean) => void> = [];
    let releaseScan!: () => void;
    const protocol = {
        async musicRequest(path: string, body: { contentID: string } | null) {
            if (path.includes('/simple/all')) {
                await new Promise<void>(resolve => { releaseScan = resolve; });
                return { favoriteInfos: [] };
            }
            if (path.includes('/simple/exist')) {
                const id = new URL(path, 'https://example.org').searchParams.get('contentID');
                return { exist: id && saved.has(id) ? '1' : '0' };
            }
            const id = body?.contentID ?? 'p';
            state.started += id;
            const fail = await new Promise<boolean>(resolve => releases.push(resolve));
            if (fail) throw new Error('write failed');
            saved.add(id);
            return { playListID: 'new' };
        },
    };
    const api = createMusicApi({ protocol, repository: { revision: 1, get: () => ({}) }, media: { clear() {} } });
    void api.execute('library', {}).then(() => { state.scan = 'accepted'; }, () => { state.scan = 'rejected'; });
    const submit = async (id: string) => {
        state.submitted += id;
        const operation = id === 'p' ? 'playlist_create' : id === 'a' ? 'album_like' : 'like_set';
        void api.execute(operation, { id, liked: true, name: 'test' }).then(
            () => { state.finished += id; }, () => { state.finished += '!'; },
        );
        await flush();
    };
    const finish = async (fail = false) => {
        state.failed ||= fail;
        releases.shift()!(fail);
        await flush();
    };
    const scan = async () => {
        state.stale = saved.size > 0;
        releaseScan();
        await flush();
    };
    return { state, submit, scan, finish, releases };
}

it('serializes library writes and rejects a scan overtaken by a successful write', async () => {
    const result = await explore({
        name: 'Huawei library writes', maxDepth: 7, setup: setupWrites,
        actions: h => [
            ...['a', 's', 'p'].filter(id => !h.state.submitted.includes(id)).map(id => ({ label: id, run: () => h.submit(id) })),
            ...(h.state.scan === 'pending' ? [{ label: 'scan', run: h.scan }] : []),
            ...(h.releases.length ? [{ label: 'complete', run: () => h.finish() }] : []),
            ...(h.releases.length && !h.state.failed ? [{ label: 'fail', run: () => h.finish(true) }] : []),
        ],
        observe: h => ({ ...h.state, pending: h.releases.length }),
        invariants: {
            serial: s => s.pending > 1 || !s.submitted.startsWith(s.started) ? 'overlapping or reordered writes' : null,
            fresh: s => s.stale && s.scan === 'accepted' ? 'old scan returned' : null,
            result: s => s.finished.split('').some((id, i) => id === '!' ? !s.failed : id !== s.submitted[i]) ? 'unexpected result' : null,
        },
        eventually: {
            idle: {
                drive: async h => {
                    if (h.state.scan === 'pending') await h.scan();
                    for (let i = 0; i < 3 && h.releases.length; i++) await h.finish();
                },
                holds: s => s.pending || s.finished.length !== s.submitted.length || s.scan === 'pending' ? 'work stuck' : null,
            },
        },
    });
    expect(result.exhausted).toBe(true);
});

// The source client also has a local page cache. Delay either RPC boundary across a reset.
function setupDirectory() {
    let release!: () => void;
    const state = { step: 'library', switched: false, wrote: false, stale: false, result: 'pending' };
    const client = createLibrary({ sources: { error: () => new Error('expired') } } as unknown as FoliumClientApi,
        async <T>(operation: string) => {
            if (operation === 'like_set') return null as T;
            state.step = operation;
            await new Promise<void>(resolve => { release = resolve; });
            return (operation === 'library'
                ? { artists: [{ id: 'old', name: 'Old' }], playlists: [], tracks: [] }
                : { frequent: [], popular: [] }) as T;
        });
    void client.library.getUserArtists!('user', 10, 0).then(
        page => { state.result = page.items[0]?.id ?? 'empty'; },
        () => { state.result = 'rejected'; },
    );
    return {
        state,
        switchAccount() { state.switched = true; client.reset(); },
        async write() { state.wrote = true; await client.mutations.likeSong!('s', true); },
        async finish() { state.stale = state.switched || state.wrote; release(); await flush(); },
    };
}

it('never returns old artists after an account switch or a favorite update', async () => {
    const result = await explore({
        name: 'Huawei library client', setup: setupDirectory, maxDepth: 4,
        actions: h => [
            ...(h.state.switched ? [] : [{ label: 'switch', run: h.switchAccount }]),
            ...(h.state.wrote ? [] : [{ label: 'write', run: h.write }]),
            ...(h.state.result === 'pending' ? [{ label: 'reply', run: h.finish }] : []),
        ],
        observe: h => ({ ...h.state }),
        invariants: {
            fresh: s => s.result === 'pending' || s.result === (s.stale ? 'rejected' : 'old') ? null : 'wrong account',
        },
        eventually: {
            done: {
                drive: async h => { for (let i = 0; i < 2 && h.state.result === 'pending'; i++) await h.finish(); },
                holds: s => s.result === (s.stale ? 'rejected' : 'old') ? null : 'stuck or stale',
            },
        },
    });
    expect(result.exhausted).toBe(true);
});
