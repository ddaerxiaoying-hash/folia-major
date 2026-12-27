import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { explore } from './explorer';

const require = createRequire(import.meta.url);
const { createHuaweiApiBridge } = require('../../sources/huawei/main/huaweiApiBridge.cjs');
const { createSessionRepository } = require('../../sources/huawei/main/session.cjs');

// The real bridge uses sources/huawei/main/musicApi.cjs for login_status and the two expiry reads.
// A suspended expiry check, two sign-ins and sign-out, in any order. No network or real credentials.
async function setup() {
    const store = new Map<string, string>();
    const storage = { store, safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s: string) => Buffer.from(s),
        decryptString: (s: Buffer) => s.toString(),
    } };
    createSessionRepository(storage).set({ token: 'fixture', snsUserID: 'old' });
    const reject = () => new Response('', { status: 401 });
    let resolve!: (r: Response) => void;
    let phase = 0;
    const callbacks: Array<() => void> = [];
    const bridge = createHuaweiApiBridge({
        ...storage,
        openWindow({ url }: { url: string }) {
            const state = new URL(url).searchParams.get('state');
            const promise = new Promise<string>(finish => callbacks.push(() => finish('hms://redirect_uri?code=demo&state=' + state)));
            return { promise, close() {} };
        },
        async fetchImpl(url: string) {
            if (phase++ === 0) return reject();
            if (phase === 2) return new Promise<Response>(done => { resolve = done; });
            if (url.includes('/oauth2/v3/token')) return Response.json({ access_token: 'demo' });
            return Response.json({ result: { resultCode: '000000' }, token: 'demo', snsUserID: 'new' + callbacks.length });
        },
    });
    const check = bridge.request('login_status');
    await settle();
    return { bridge, callbacks, expected: 'old' as string | null, active: 0, done: [false, false], pending: true,
        expire: async () => { resolve(reject()); await check; },
        actual: () => createSessionRepository(storage).get()?.snsUserID ?? null };
}

async function settle() {
    for (let i = 0; i < 6; i++) await new Promise(done => setImmediate(done));
}

it('rejects stale sign-ins and stale account expiry', async () => {
    const result = await explore({
        name: 'Huawei session', maxDepth: 10, setup,
        teardown: h => h.bridge.dispose(),
        actions: h => [
            ...(h.callbacks.length < 2 ? [{ label: 'start', run: async () => {
                const { data } = await h.bridge.request('login_start');
                await h.bridge.request('login_open', data);
                h.active = h.callbacks.length;
            } }] : []),
            ...h.callbacks.flatMap((finish, i) => h.done[i] ? [] : [{ label: 'finish' + i, run: async () => {
                h.done[i] = true;
                if (h.active === i + 1) h.expected = 'new' + (i + 1);
                finish();
                await settle();
            } }]),
            { label: 'logout', run: async () => {
                await h.bridge.request('logout');
                h.expected = null;
                h.active = 0;
            } },
            ...(h.pending ? [{ label: 'expire', run: async () => {
                h.pending = false;
                if (h.expected === 'old') h.expected = null;
                await h.expire();
            } }] : []),
        ],
        observe: h => ({ actual: h.actual(), expected: h.expected, done: [...h.done], active: h.active,
            attempts: h.callbacks.length, pending: h.pending }),
        invariants: { account: s => s.actual === s.expected ? null : 'stale authorization or expiry' },
    });
    expect(result.exhausted).toBe(true);
});
