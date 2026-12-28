import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

// Protocol tests use synthetic credentials and never contact Huawei.
const require = createRequire(import.meta.url);
const { createAttempt, createProtocol, isCallback, allowedLoginURL, TTL, markProfileScopeRejected,
    resetProfileScope } = require('../../../sources/huawei/main/auth.cjs');
const callback = (attempt: { url: string }, suffix = '') => `hms://redirect_uri?code=synthetic-code&state=${new URL(attempt.url).searchParams.get('state')}${suffix}`;
const ok = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('Huawei authorization protocol', () => {
    it('binds a single-use code to S256, state, and the exact callback', () => {
        const attempt = createAttempt();
        const url = new URL(attempt.url);
        const form = attempt.accept(callback(attempt));
        expect(createHash('sha256').update(form.get('code_verifier')).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
        expect(form.get('redirect_uri')).toBe('hms://redirect_uri');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(() => attempt.accept(callback(attempt))).toThrow();
    });
    it.each(['&code=second', '&state=second', '&error=denied', '#fragment'])('rejects ambiguous/denied callback %s', suffix => {
        const attempt = createAttempt();
        expect(() => attempt.accept(callback(attempt, suffix))).toThrow();
    });
    it('rejects mismatched state and consumes the attempt', () => {
        const attempt = createAttempt();
        expect(() => attempt.accept('hms://redirect_uri?state=wrong&code=secret')).toThrow('state mismatch');
        expect(() => attempt.accept(callback(attempt))).toThrow();
    });
    it('rejects timeout, clock rollback, and cancellation', () => {
        let now = 100;
        for (const change of [TTL + 1, -1]) {
            now = 100;
            const attempt = createAttempt(() => now);
            now += change;
            expect(() => attempt.accept(callback(attempt))).toThrow('expired');
        }
        const cancelled = createAttempt(); cancelled.cancel();
        expect(() => cancelled.accept(callback(cancelled))).toThrow();
    });
    it('enforces exact callback and HTTPS navigation destinations', () => {
        expect(isCallback('hms://redirect_uri?state=x&code=y')).toBe(true);
        for (const url of ['hms://redirect_uri.evil?code=y', 'hms://user@redirect_uri?code=y', 'hms://redirect_uri/path', 'hms://redirect_uri#x']) expect(isCallback(url)).toBe(false);
        expect(allowedLoginURL('https://account.huawei.com:443/a')).toBe(true);
        expect(allowedLoginURL('https://oauth-login1.cloud.huawei.com/oauth2/v3/loginCallback')).toBe(true);
        for (const url of ['http://account.huawei.com', 'https://account.huawei.com.evil', 'https://user@account.huawei.com', 'https://account.huawei.com:444', 'https://oauth-login1.cloud.huawei.com/other']) expect(allowedLoginURL(url)).toBe(false);
    });
    it('exchanges and validates a music session without returning account tokens', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(ok({ access_token: 'account-secret', refresh_token: 'refresh-secret' }))
            .mockResolvedValueOnce(ok({ result: { resultCode: '000000' }, token: 'music-secret', snsUserID: 'user-1' }))
            .mockResolvedValueOnce(ok({ result: { resultCode: '000000' } }));
        const attempt = createAttempt(); const form = attempt.accept(callback(attempt));
        const result = await createProtocol(fetch).exchange(form, new AbortController().signal);
        expect(result).toEqual({ token: 'music-secret', snsUserID: 'user-1', expireTime: '',
            displayName: '', avatarUrl: '', accountId: '' });
        expect(form.has('code_verifier')).toBe(false);
        expect(fetch.mock.calls[1][1].headers.Authorization).not.toContain('token=');
        expect(fetch.mock.calls[2][1].headers.Authorization).toContain('token=music-secret');
        expect(fetch.mock.calls.every(call => call[1].redirect === 'error')).toBe(true);
    });
    it('keeps the account name, picture and openid when the sign-in answer carries them', async () => {
        const claims = Buffer.from(JSON.stringify({ openid: 'hw-openid-1', display_name: '张三' })).toString('base64url');
        const fetch = vi.fn().mockResolvedValueOnce(ok({ access_token: 'account-secret', id_token: `header.${claims}.sig` }))
            .mockResolvedValueOnce(ok({ result: { resultCode: '000000' }, token: 'music-secret', snsUserID: 'music-user',
                headPictureURL: 'https://img.hwimg.com/avatar/1.jpg' }))
            .mockResolvedValueOnce(ok({ result: { resultCode: '000000' } }));
        const attempt = createAttempt(); const form = attempt.accept(callback(attempt));
        const result = await createProtocol(fetch).exchange(form, new AbortController().signal);
        expect(result).toMatchObject({ token: 'music-secret', snsUserID: 'music-user',
            displayName: '张三', avatarUrl: 'https://img.hwimg.com/avatar/1.jpg', accountId: 'hw-openid-1' });
        expect(JSON.stringify(result)).not.toContain('account-secret');
        expect(JSON.stringify(result)).not.toContain('header.');
    });
    it('ignores a picture from an unsafe address and falls back to the music account id', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(ok({ access_token: 'account-secret' }))
            .mockResolvedValueOnce(ok({ result: { resultCode: '000000' }, token: 'music-secret', snsUserID: 'music-user',
                headPictureURL: 'http://img.hwimg.com/a.jpg' }))
            .mockResolvedValueOnce(ok({ result: { resultCode: '000000' } }));
        const attempt = createAttempt(); const form = attempt.accept(callback(attempt));
        const result = await createProtocol(fetch).exchange(form, new AbortController().signal);
        expect(result).toMatchObject({ avatarUrl: '', accountId: '', displayName: '' });
    });
    it('takes the name and picture from the account userinfo when the scope allows it', async () => {
        const fetch = vi.fn(async (url: string) => {
            const href = String(url);
            if (href.includes('/oauth2/v3/token')) return ok({ access_token: 'account-token' });
            if (href.includes('/oauth2/v3/userinfo')) return ok({ open_id: 'hw-1', display_name: '李四', picture: 'https://cdn.hwimg.com/p.jpg' });
            if (href.includes('loginex')) return ok({ result: { resultCode: '000000' }, token: 'music-secret', snsUserID: 'music-user' });
            return ok({ result: { resultCode: '000000' } });
        });
        const attempt = createAttempt(); const form = attempt.accept(callback(attempt));
        const result = await createProtocol(fetch).exchange(form, new AbortController().signal);
        expect(result).toMatchObject({ displayName: '李四', avatarUrl: 'https://cdn.hwimg.com/p.jpg', accountId: 'hw-1' });
        expect(JSON.stringify(result)).not.toContain('account-token');
    });
    it('asks for the wider scope, then falls back to openid alone after a refusal', () => {
        expect(new URL(createAttempt().url).searchParams.get('scope')).toBe('openid profile');
        markProfileScopeRejected();
        expect(new URL(createAttempt().url).searchParams.get('scope')).toBe('openid');
        resetProfileScope();
        expect(new URL(createAttempt().url).searchParams.get('scope')).toBe('openid profile');
    });
    it('treats non-JSON 401 as session expiry but rejects unrelated failures without leaking them', async () => {
        const signal = new AbortController().signal;
        const value = { token: 'synthetic-token', snsUserID: 'user' };
        await expect(createProtocol(async () => new Response('unauthorized', { status: 401 })).validate(value, signal)).rejects.toMatchObject({ code: 'auth-required' });
        await expect(createProtocol(async () => ok({ result: { resultCode: '500', resultMessage: 'SECRET BODY' } }, 500)).validate(value, signal)).rejects.toMatchObject({ code: 'invalid-response', message: 'Provider request rejected' });
        await expect(createProtocol(async () => { throw new Error('URL?token=SECRET'); }).validate(value, signal)).rejects.toMatchObject({ message: 'Huawei network request failed' });
    });
    it('logs numeric diagnostics without provider messages, credentials or arbitrary codes', async () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            for (const code of ['200002', 'unsafe-code']) {
                const protocol = createProtocol(async () => ok({ result: { resultCode: code, resultMessage: 'private data' } }, 403));
                await expect(protocol.validate({ token: 'synthetic', snsUserID: 'private' }, new AbortController().signal)).rejects.toThrow();
            }
            expect(warning.mock.calls).toEqual([['[huawei]', 'rejected', '200002'], ['[huawei]', 'rejected', 403]]);
        } finally { warning.mockRestore(); }
    });

    it('bounds provider response size', async () => {
        const protocol = createProtocol(async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)));
        await expect(protocol.validate({ token: 'x', snsUserID: 'y' }, new AbortController().signal)).rejects.toThrow('too large');
    });
});
