const crypto = require('node:crypto');

// Huawei's experimental music OAuth identity, ported from Tinglan's protocol (AGPL-3.0).
const AUTHORIZE = 'https://oauth-login.platform.hicloud.com/oauth2/v3/authorize';
const TOKEN = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token';
const MUSIC = 'https://api-drcn.music.dbankcloud.cn';
const CLIENT_ID = '101444301';
const REDIRECT = 'hms://redirect_uri';
const TTL = 10 * 60 * 1000;
const random = size => crypto.randomBytes(size).toString('base64url');
const failure = (message, code = 'invalid-response') => Object.assign(new Error(message), { code });
// Never log provider messages, URLs or account data.
function reportFailure(kind, code, status) {
    const safeCode = typeof code === 'string' && /^\d{6}$/.test(code) ? code : status;
    console.warn('[huawei]', kind, safeCode);
}

function isCallback(raw) {
    try {
        const u = new URL(raw);
        return u.protocol === 'hms:' && u.host.toLowerCase() === 'redirect_uri'
            && !u.username && !u.password && !u.pathname && !raw.includes('#');
    } catch { return false; }
}

function allowedLoginURL(raw) {
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
        return ['oauth-login.platform.hicloud.com', 'id1.cloud.huawei.com', 'oauth-login.cloud.huawei.com',
            'account.huawei.com', 'consumer.huawei.com'].includes(u.hostname)
            || (u.hostname === 'oauth-login1.cloud.huawei.com' && u.pathname === '/oauth2/v3/loginCallback');
    } catch { return false; }
}

// `profile` is what carries the account's nickname and picture. If a sign-in with it fails for any
// reason, the next attempt drops back to plain `openid`, so a rejected scope can never lock the
// listener out of their account.
let profileScopeRejected = false;
const authorizeScope = () => (profileScopeRejected ? 'openid' : 'openid profile');

function createAttempt(now = Date.now) {
    let verifier = random(48);
    let state = random(32);
    const created = now();
    let consumed = false;
    const params = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT,
        response_type: 'code', access_type: 'offline', scope: authorizeScope(), countryCode: 'cn', ui_locales: 'zh-cn',
        state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const url = `${AUTHORIZE}?${params}`;
    return {
        url,
        accept(raw) {
            if (consumed || !isCallback(raw)) throw failure('Authorization callback rejected');
            consumed = true;
            try {
                if (now() < created || now() - created > TTL) throw failure('Authorization expired');
                const query = new URL(raw).searchParams;
                if (['state', 'code', 'error'].some(key => query.getAll(key).length > 1)) throw failure('Duplicate authorization parameter');
                const received = Buffer.from(query.get('state') || '');
                const expected = Buffer.from(state);
                if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) throw failure('Authorization state mismatch');
                if (query.has('error')) throw failure('Authorization denied', 'auth-required');
                const code = query.get('code');
                if (!code) throw failure('Authorization code missing');
                return new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT_ID,
                    redirect_uri: REDIRECT, code, code_verifier: verifier });
            } finally { verifier = ''; state = ''; }
        },
        cancel() { consumed = true; verifier = ''; state = ''; },
    };
}

// The account's own picture and name, where the sign-in answer carries them: the id_token's claims
// first (that is where HMS puts them), then whatever loginex adds. Nothing here is trusted for
// identity; only shown.
const PICTURE_HOSTS = ['hwimg.com', 'hicloud.com', 'huawei.com', 'dbankcdn.cn', 'dbankcdn.com', 'tingmall.com', 'kuke.com'];
function pictureUrl(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    try {
        const url = new URL(raw.trim());
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
        return PICTURE_HOSTS.some(suffix => url.hostname === suffix || url.hostname.endsWith(`.${suffix}`)) ? url.href : '';
    } catch { return ''; }
}
const firstText = (...values) => values.find(value => typeof value === 'string' && value.trim())?.trim() || '';
function idTokenClaims(raw) {
    if (typeof raw !== 'string') return {};
    const parts = raw.split('.');
    if (parts.length !== 3) return {};
    try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) || {}; } catch { return {}; }
}
function profileOf(data, idToken, info = {}) {
    const claims = idTokenClaims(idToken);
    return {
        displayName: firstText(info.display_name, info.nickName, info.nickname, info.name,
            claims.display_name, claims.nickname, claims.name,
            data.nickName, data.nickname, data.displayName, data.userName),
        avatarUrl: pictureUrl(firstText(info.picture, info.headPictureURL, info.headImgURL, info.avatar,
            claims.picture, claims.headimgurl,
            data.headPictureURL, data.headImgURL, data.avatarURL, data.avatar, data.picture, data.bigPictureURL)),
        // The account's own id (openid), not the music library's snsUserID.
        accountId: firstText(claims.openid, claims.sub, info.open_id, info.openid, info.sub,
            data.openID, data.openId, data.unionID),
    };
}
// A best-effort read of the account profile with the access token. Never throws: the sign-in must
// survive an endpoint that does not exist or refuses the scope.
async function readProfile(fetchImpl, accessToken, signal) {
    if (typeof accessToken !== 'string' || !accessToken) return {};
    const attempts = [
        { url: 'https://oauth-login.cloud.huawei.com/oauth2/v3/userinfo', init: { headers: { Authorization: `Bearer ${accessToken}` } } },
        { url: 'https://oauth-api.cloud.huawei.com/rest.php?nsp_fmt=JSON&nsp_svc=huawei.oauth2.user.getTokenInfo',
            init: { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ access_token: accessToken, nsp_fmt: 'JSON', nsp_svc: 'huawei.oauth2.user.getTokenInfo' }).toString() } },
    ];
    for (const attempt of attempts) {
        try {
            const response = await fetchImpl(attempt.url, { ...attempt.init, redirect: 'error', credentials: 'omit',
                signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) });
            if (!response.ok) continue;
            const data = await response.json().catch(() => null);
            if (data && typeof data === 'object') return data;
        } catch { /* the profile is optional; the session is not */ }
    }
    return {};
}
function musicHeaders(token = '') {
    if (typeof token !== 'string' || /[\r\n,]/.test(token)) throw failure('Invalid music session');
    return { Authorization: `Digest username=app-music-baseline, nonce=${random(24)}, created=${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}${token ? `, token=${token}` : ''}` };
}

// Errors never retain provider bodies, URLs, credentials or the original network exception.
function createProtocol(fetchImpl) {
    async function post(url, body, headers, signal, music = false, authenticated = false, method = 'POST', maxBytes = 2 * 1024 * 1024) {
        try {
            const response = await fetchImpl(url, { method, redirect: 'error', credentials: 'omit',
                body, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) });
            if (authenticated && response.status === 401) {
                await response.body?.cancel().catch(() => {});
                throw failure('Music session expired', 'auth-required');
            }
            const reader = response.body?.getReader();
            if (!reader) throw failure('Empty provider response');
            const chunks = [];
            let size = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    size += value.length;
                    if (size > maxBytes) throw failure('Provider response too large');
                    chunks.push(Buffer.from(value));
                }
            } finally { await reader.cancel().catch(() => {}); }
            let data;
            try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
            catch { throw failure('Invalid provider response'); }
            const message = String(data?.result?.resultMessage || '').toLowerCase();
            const expired = authenticated && (response.status === 401 || (data?.result?.resultCode !== '000000'
                && /token (?:has )?expired|session expired|invalid token|token.*invalid|unauthorized|not logged in|token已过期|令牌已过期|登录已过期|会话已过期|未登录|请登录|登录失效|鉴权失败|认证失败/.test(message)));
            if (expired) {
                reportFailure('auth-required', data?.result?.resultCode, response.status);
                throw failure('Music session expired', 'auth-required');
            }
            if (!response.ok || !data || typeof data !== 'object' || data.error
                || (music && data.result?.resultCode !== '000000')) {
                const rejected = failure('Provider request rejected');
                // The platform's own business code travels on the error so the caller can name the reason.
                if (music && typeof data?.result?.resultCode === 'string') rejected.resultCode = data.result.resultCode;
                reportFailure('rejected', rejected.resultCode, response.status);
                throw rejected;
            }
            return data;
        } catch (error) {
            if (['auth-required', 'invalid-response'].includes(error?.code)) throw error;
            throw failure('Huawei network request failed', 'network');
        }
    }
    async function validate(session, signal) {
        await post(`${MUSIC}/music-userbehavior-service/v3/service/favorite/simple/all`, JSON.stringify({
            targetSnsUserID: session.snsUserID, start: 0, limit: 1, contentTypes: [1],
        }), { ...musicHeaders(session.token), 'Content-Type': 'application/json' }, signal, true, true);
    }
    return {
        validate,
        // Public catalogue reads (search, album, artist) answer a signed-out app too: the same Digest
        // identity, no token. Nothing account-scoped goes through here.
        publicRequest(path, body, signal, method = 'POST') {
            return post(`${MUSIC}${path}`, method === 'GET' ? undefined : JSON.stringify(body),
                { ...musicHeaders(), 'Content-Type': 'application/json' }, signal, true, false, method);
        },
        musicRequest(path, body, session, signal, method = 'POST') {
            return post(`${MUSIC}${path}`, method === 'GET' ? undefined : JSON.stringify(body),
                { ...musicHeaders(session.token), 'Content-Type': 'application/json' }, signal, true, true, method,
                path.startsWith('/music-userbehavior-service/v1/service/playlist/detail/all?') ? 16 * 1024 * 1024 : 2 * 1024 * 1024);
        },
        async exchange(form, signal) {
            let tokens;
            try { tokens = await post(TOKEN, form.toString(), { 'Content-Type': 'application/x-www-form-urlencoded' }, signal); }
            finally { form.delete('code'); form.delete('code_verifier'); }
            if (typeof tokens.access_token !== 'string' || !tokens.access_token) throw failure('Account access token missing');
            // The claims are read before the token is dropped; the token itself is never kept.
            const idToken = tokens.id_token;
            const accessToken = tokens.access_token;
            const body = JSON.stringify({ accessToken: tokens.access_token });
            delete tokens.access_token; delete tokens.refresh_token; delete tokens.id_token;
            const data = await post(`${MUSIC}/music-odpapp-service/v5/service/userinfo/loginex`, body,
                { ...musicHeaders(), 'Content-Type': 'application/json' }, signal, true);
            if (typeof data.token !== 'string' || !data.token || typeof data.snsUserID !== 'string' || !data.snsUserID) throw failure('Music session incomplete');
            musicHeaders(data.token);
            const session = { token: data.token, snsUserID: data.snsUserID, expireTime: String(data.expireTime || '') };
            await validate(session, signal);
            // Enriched last: a profile the account API will not give must not cost a validated session.
            const info = await readProfile(fetchImpl, accessToken, signal);
            return { ...session, ...profileOf(data, idToken, info) };
        },
    };
}

// A sign-in that failed right after the window closed may have been refused for its scope: the next
// attempt asks for `openid` alone, so the listener is never stuck.
const markProfileScopeRejected = () => { profileScopeRejected = true; };
const resetProfileScope = () => { profileScopeRejected = false; };
module.exports = { TTL, isCallback, allowedLoginURL, createAttempt, createProtocol, musicHeaders, failure,
    markProfileScopeRejected, resetProfileScope };
