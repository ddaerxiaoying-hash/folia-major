import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// Exercise replacement/cancellation races and encryption using entirely synthetic sessions.
const require = createRequire(import.meta.url);
const { createHuaweiApiBridge } = require('../../../sources/huawei/main/huaweiApiBridge.cjs');
const { createSessionRepository, SESSION_KEY } = require('../../../sources/huawei/main/session.cjs');
const success = (data: unknown) => new Response(JSON.stringify(data));
const music = (id = 'user-1') => success({ result: { resultCode: '000000' }, token: `music-${id}`, snsUserID: id });
const valid = () => success({ result: { resultCode: '000000' } });
const tick = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
function fixture() {
    const values = new Map();
    const store = { get: (key: string) => values.get(key), set: (key: string, value: unknown) => values.set(key, value), delete: (key: string) => values.delete(key) };
    const safeStorage = { isEncryptionAvailable: () => true,
        encryptString: (text: string) => Buffer.from(text.split('').reverse().join('')),
        decryptString: (buffer: Buffer) => buffer.toString().split('').reverse().join('') };
    return { values, store, safeStorage };
}
function harness(fetch: ReturnType<typeof vi.fn>) {
    const storage = fixture();
    const focus = vi.fn();
    let resolveWindow: (value: string) => void = () => {};
    let authURL = '';
    const bridge = createHuaweiApiBridge({ ...storage, fetchImpl: fetch, openWindow: ({ url }: { url: string }) => {
        authURL = url;
        return { promise: new Promise<string>(resolve => { resolveWindow = resolve; }), focus, close: vi.fn() };
    } });
    return { ...storage, bridge, focus, scope: () => new URL(authURL).searchParams.get('scope'), async begin() {
        const { data: { key } } = await bridge.request('login_start');
        await bridge.request('login_open', { key });
        return key;
    }, complete() { resolveWindow(`hms://redirect_uri?code=synthetic-code&state=${new URL(authURL).searchParams.get('state')}`); } };
}
describe('Huawei login bridge', () => {
    it('focuses the pending window on reopen and rejects a cancelled key', async () => {
        const h = harness(vi.fn());
        const key = await h.begin();
        expect(h.focus).not.toHaveBeenCalled();
        expect((await h.bridge.request('login_open', { key })).ok).toBe(true);
        expect(h.focus).toHaveBeenCalledTimes(1);
        await h.bridge.request('login_cancel', { key });
        expect((await h.bridge.request('login_open', { key })).ok).toBe(false);
        expect(h.focus).toHaveBeenCalledTimes(1);
    });

    it('commits only validated sessions, restores encrypted storage and logs out', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(success({ access_token: 'account-secret' })).mockResolvedValueOnce(music()).mockImplementation(async () => valid());
        const h = harness(fetch); const key = await h.begin(); h.complete(); await tick();
        expect(await h.bridge.request('login_check', { key })).toEqual({ ok: true, data: { state: 'confirmed' } });
        expect(await h.bridge.request('login_status')).toEqual({ ok: true, data: { id: 'user-1', nickname: 'user-1' } });
        expect(JSON.stringify([...h.values])).not.toContain('account-secret');
        expect(JSON.stringify([...h.values])).not.toContain('music-user-1');
        const restored = createHuaweiApiBridge({ ...h, fetchImpl: async () => valid() });
        expect((await restored.request('login_status')).data.id).toBe('user-1');
        await h.bridge.request('logout');
        expect(h.values.has(SESSION_KEY)).toBe(false);
        expect((await h.bridge.request('login_status')).data).toBeNull();
    });
    it.each(['login_cancel', 'logout', 'login_start'])('cannot commit a late token exchange after %s', async operation => {
        let release: (value: Response) => void = () => {};
        const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
            .mockResolvedValueOnce(music()).mockImplementation(async () => valid());
        const h = harness(fetch); const key = await h.begin(); h.complete(); await tick();
        await h.bridge.request(operation, { key });
        release(success({ access_token: 'synthetic-access' })); await tick();
        expect(h.values.has(SESSION_KEY)).toBe(false);
        expect((await h.bridge.request('login_status')).data).toBeNull();
        h.bridge.dispose();
    });
    it('keeps the profile scope when a cancelled exchange rejects late', async () => {
        const fetch = vi.fn((_url, options) => new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }));
        const h = harness(fetch);
        const key = await h.begin();
        h.complete();
        await tick();
        expect(fetch).toHaveBeenCalledOnce();
        await h.bridge.request('login_cancel', { key });
        await tick();
        await h.begin();
        expect(h.scope()).toBe('openid profile');
        h.bridge.dispose();
    });
    it('failed new login preserves the previous session', async () => {
        const h = harness(vi.fn().mockResolvedValueOnce(success({ access_token: 'account' })).mockResolvedValueOnce(music('new'))
            .mockResolvedValueOnce(success({ result: { resultCode: '500' } })).mockImplementation(async () => valid()));
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old', expireTime: '' });
        const key = await h.begin(); h.complete(); await tick();
        expect((await h.bridge.request('login_check', { key })).data.state).toBe('error');
        expect((await h.bridge.request('login_status')).data.id).toBe('old');
        h.bridge.dispose();
    });
    it('does not resurrect a signed-out session when an older status request returns', async () => {
        let release: (value: Response) => void = () => {};
        const h = harness(vi.fn().mockImplementation(() => new Promise(resolve => { release = resolve; })));
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        const status = h.bridge.request('login_status');
        await h.bridge.request('logout'); release(valid());
        expect(await status).toEqual({ ok: true, data: null });
    });
    it('keeps sessions on network failure and removes only confirmed expiry', async () => {
        const fetch = vi.fn().mockRejectedValueOnce(new Error('network-secret'))
            .mockResolvedValueOnce(new Response('expired', { status: 401 }))
            .mockResolvedValueOnce(new Response('expired', { status: 401 }));
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        expect((await h.bridge.request('login_status')).ok).toBe(false);
        expect(h.values.has(SESSION_KEY)).toBe(true);
        expect(await h.bridge.request('login_status')).toEqual({ ok: true, data: null });
        expect(fetch.mock.calls[2][0]).toContain('/recentlyplayed/query');
        expect(h.values.has(SESSION_KEY)).toBe(false);
    });
    it('retains the session when favorites reject it but playback history accepts it', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response('unauthorized', { status: 401 })).mockResolvedValueOnce(valid());
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        expect((await h.bridge.request('login_status')).data.id).toBe('old');
        expect(fetch.mock.calls[0][0]).toContain('/favorite/simple/all');
        expect(fetch.mock.calls[1][0]).toContain('/recentlyplayed/query');
        expect(h.values.has(SESSION_KEY)).toBe(true);
    });
    it('keeps the encrypted session when playback alone rejects it', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response('unauthorized', { status: 401 })).mockImplementation(async () => valid());
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        const original = h.values.get(SESSION_KEY);
        const result = await h.bridge.request('audio', { id: 's1', quality: 'standard' });
        expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(fetch.mock.calls[1][0]).toContain('/favorite/simple/all');
        expect(h.values.get(SESSION_KEY)).toBe(original);
        expect((await h.bridge.request('login_status')).data.id).toBe('old');
    });
    it('shares a status check and keeps the session when the second read cannot confirm expiry', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
            .mockRejectedValueOnce(new Error('temporary network failure')).mockImplementation(async () => valid());
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        const original = h.values.get(SESSION_KEY);
        const results = await Promise.all([h.bridge.request('login_status'), h.bridge.request('login_status')]);
        expect(results).toMatchObject([{ ok: false, error: { code: 'network' } }, { ok: false, error: { code: 'network' } }]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(h.values.get(SESSION_KEY)).toBe(original);
        expect((await h.bridge.request('login_status')).data.id).toBe('old');
    });
    it.each([true, false])('keeps the session with another authenticated read finishing before expiry confirmation: %s', async finishFirst => {
        let release: (value: Response) => void = () => {};
        let releaseRead: (value: Response) => void = () => {};
        const expired = () => new Response('unauthorized', { status: 401 });
        const fetch = vi.fn().mockResolvedValueOnce(expired())
            .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
            .mockImplementationOnce(() => new Promise(resolve => { releaseRead = resolve; }))
            .mockImplementation(async () => valid());
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        const status = h.bridge.request('login_status');
        await tick();
        expect(fetch).toHaveBeenCalledTimes(2);
        const read = h.bridge.request('audio', { id: 's1', quality: 'standard' });
        const complete = async () => {
            releaseRead(success({ result: { resultCode: '000000' }, fileURL: 'https://music.dbankcdn.cn/test.mp3' }));
            expect(await read).toMatchObject({ ok: true });
        };
        if (finishFirst) await complete();
        release(expired());
        expect(await status).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        if (!finishFirst) await complete();
        expect((await h.bridge.request('login_status')).data.id).toBe('old');
        expect(h.values.has(SESSION_KEY)).toBe(true);
    });
    it('does not clear a replacement account when the earlier account expiry check returns', async () => {
        let release: (value: Response) => void = () => {};
        const fetch = vi.fn().mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
            .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
            .mockResolvedValueOnce(success({ access_token: 'account' })).mockResolvedValueOnce(music('replacement'))
            .mockImplementation(async () => valid());
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        const status = h.bridge.request('login_status');
        await tick();
        expect(fetch).toHaveBeenCalledTimes(2);
        const key = await h.begin(); h.complete(); await tick();
        expect((await h.bridge.request('login_check', { key })).data.state).toBe('confirmed');
        release(new Response('unauthorized', { status: 401 }));
        expect((await status).data.id).toBe('replacement');
        expect(h.values.has(SESSION_KEY)).toBe(true);
    });
    it('does not report a previous account expiry as a new account playback error', async () => {
        let release: (value: Response) => void = () => {};
        const expired = () => new Response('unauthorized', { status: 401 });
        const fetch = vi.fn().mockResolvedValueOnce(expired()).mockResolvedValueOnce(expired())
            .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
            .mockResolvedValueOnce(success({ access_token: 'account' })).mockResolvedValueOnce(music('replacement'))
            .mockImplementation(async () => valid());
        const h = harness(fetch);
        createSessionRepository(h).set({ token: 'old-token', snsUserID: 'old' });
        const audio = h.bridge.request('audio', { id: 's1', quality: 'standard' });
        await tick();
        expect(fetch).toHaveBeenCalledTimes(3);
        const key = await h.begin(); h.complete(); await tick();
        expect((await h.bridge.request('login_check', { key })).data.state).toBe('confirmed');
        release(expired());
        expect(await audio).toMatchObject({ ok: false, error: { code: 'unavailable', message: 'Music account changed' } });
        expect((await h.bridge.request('login_status')).data.id).toBe('replacement');
    });
    it('rejects arbitrary renderer operations and malformed parameters', async () => {
        const h = harness(vi.fn());
        expect((await h.bridge.request('history_report', { id: 'old' })).error.code).toBe('unsupported');
        expect((await h.bridge.request('query', { url: 'https://example.com' })).error.code).toBe('unsupported');
        expect((await h.bridge.request('login_open', null)).ok).toBe(false);
    });
});
describe('Huawei encrypted session repository', () => {
    it('fails closed without OS encryption, keeping stored data until explicit sign-out', () => {
        const h = fixture();
        const first = createSessionRepository(h); first.set({ token: 'secret', snsUserID: 'user' });
        h.safeStorage.isEncryptionAvailable = () => false;
        const next = createSessionRepository(h);
        expect(() => next.get()).toThrow('encryption unavailable');
        expect(() => next.set({ token: 'new', snsUserID: 'new' })).toThrow();
        expect(h.values.has(SESSION_KEY)).toBe(true);
        next.clear(); expect(h.values.has(SESSION_KEY)).toBe(false);
    });
    it('preserves the current account if encrypting or writing a replacement fails', () => {
        const h = fixture(); const repository = createSessionRepository(h);
        repository.set({ token: 'old', snsUserID: 'old' });
        h.store.set = () => { throw new Error('disk locked'); };
        expect(() => repository.set({ token: 'new', snsUserID: 'new' })).toThrow('could not be saved');
        expect(repository.get().snsUserID).toBe('old');
    });
});
