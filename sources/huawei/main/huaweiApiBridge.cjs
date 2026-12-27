const crypto = require('node:crypto');
const { TTL, createAttempt, createProtocol, failure, markProfileScopeRejected, resetProfileScope } = require('./auth.cjs');
const { createSessionRepository } = require('./session.cjs');
const { createMusicApi } = require('./musicApi.cjs');
const { createHuaweiMedia } = require('./media.cjs');

// The renderer receives opaque login/media keys, normalized music metadata, and a non-secret account summary.
function createHuaweiApiBridge({ store, safeStorage, openWindow, mediaUrl, fetchImpl = globalThis.fetch, now = Date.now }) {
    const repository = createSessionRepository({ store, safeStorage });
    const protocol = createProtocol(fetchImpl);
    const media = createHuaweiMedia({ fetchImpl, now, mediaUrl });
    const music = createMusicApi({ protocol, repository, media, now });
    let active = null;
    // The account's own name and picture when the sign-in answer carried them; the music account id
    // stays the fallback, since it is the only identifier that is always there.
    const user = value => value ? {
        id: value.accountId || value.snsUserID,
        nickname: value.displayName || value.snsUserID,
        ...(value.avatarUrl ? { avatarUrl: value.avatarUrl } : {}),
    } : null;
    const stop = () => {
        if (!active) return;
        const previous = active;
        active = null;
        clearTimeout(previous.timer);
        previous.attempt.cancel();
        previous.controller.abort();
        previous.window?.close();
    };
    const current = record => active === record && !record.controller.signal.aborted && now() < record.expires;
    function start() {
        stop();
        const record = { key: crypto.randomUUID(), attempt: createAttempt(now), controller: new AbortController(),
            state: { state: 'waiting' }, expires: now() + TTL, window: null, timer: null };
        record.timer = setTimeout(() => {
            if (active !== record) return;
            record.state = { state: 'expired' };
            record.attempt.cancel(); record.controller.abort(); record.window?.close();
        }, TTL);
        record.timer.unref?.();
        active = record;
        return record.key;
    }
    function open(key) {
        const record = active;
        if (!record || record.key !== key || !current(record)) throw failure('Authorization expired', 'auth-required');
        if (record.state.state !== 'waiting') return;
        if (record.window) { record.window.focus?.(); return; }
        try { record.window = openWindow({ url: record.attempt.url, signal: record.controller.signal }); }
        catch { throw failure('Authorization window unavailable', 'unavailable'); }
        void (async () => {
            try {
                const callback = await record.window.promise;
                if (!current(record)) return;
                let candidate;
                try { candidate = await protocol.exchange(record.attempt.accept(callback), record.controller.signal); }
                catch (error) {
                    // A sign-in refused over its scope must not repeat: the next one asks for openid alone.
                    if (current(record)) markProfileScopeRejected();
                    throw error;
                }
                // Only a sign-in that really brought the name proves the wider scope is welcome.
                if (!current(record)) return;
                if (candidate?.displayName) resetProfileScope();
                repository.set(candidate);
                music.reset();
                record.state = { state: 'confirmed' };
            } catch (error) {
                if (!current(record)) return;
                record.state = { state: 'error', message: ['auth-required', 'invalid-response', 'network', 'unavailable'].includes(error?.code)
                    ? error.message : 'Huawei authorization failed' };
            } finally {
                clearTimeout(record.timer);
                record.attempt.cancel();
            }
        })();
    }
    return {
        dispose() { stop(); music.reset(); },
        handleAudioRequest: media.handle,
        allowsCover: media.allowsCover,
        async request(operation, params = {}) {
            try {
                if (!params || typeof params !== 'object' || Array.isArray(params)) throw failure('Invalid login parameters');
                let data;
                switch (operation) {
                    case 'login_start': data = { key: start() }; break;
                    case 'login_open': open(params.key); data = null; break;
                    case 'login_check':
                        data = active?.key === params.key ? active.state : { state: 'expired' }; break;
                    case 'login_cancel': if (active?.key === params.key) stop(); data = null; break;
                    case 'login_status': data = user(await music.sessionStatus()); break;
                    case 'logout': stop(); repository.clear(); music.reset(); data = null; break;
                    case 'audio': case 'song_detail': case 'lyrics':
                    case 'search': case 'search_artists': case 'search_albums': case 'search_playlists':
                    case 'album_detail': case 'artist_detail': case 'playlist_tracks':
                    case 'library': case 'artist_suggestions':
                    case 'recommendations': case 'like_status': case 'like_set':
                    case 'playlist_create': case 'album_like': case 'album_liked':
                        data = await music.execute(operation, params); break;
                    default: throw failure('Unsupported login operation', 'unsupported');
                }
                return { ok: true, data };
            } catch (error) {
                const code = ['network', 'auth-required', 'unavailable', 'unsupported', 'invalid-response', 'not-playable'].includes(error?.code) ? error.code : 'unavailable';
                return { ok: false, error: { code, message: code === error?.code ? error.message : 'Huawei login unavailable' } };
            }
        },
    };
}
module.exports = { createHuaweiApiBridge };
