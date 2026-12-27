const { failure } = require('./auth.cjs');

// Only an OS-encrypted music session is persisted; account access/refresh tokens are never stored.
const SESSION_KEY = 'HUAWEI_MUSIC_SESSION_V1';
function createSessionRepository({ store, safeStorage }) {
    let loaded = false;
    let current = null;
    let revision = 0;
    const available = () => safeStorage?.isEncryptionAvailable()
        && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
    return {
        get revision() { return revision; },
        get() {
            if (loaded) return current;
            const sealed = store.get(SESSION_KEY);
            if (!sealed) { loaded = true; return null; }
            if (!available()) throw failure('OS credential encryption unavailable', 'unavailable');
            try {
                const value = JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64')));
                if (value.version !== 1 || typeof value.token !== 'string' || !value.token
                    || /[\r\n,]/.test(value.token) || typeof value.snsUserID !== 'string' || !value.snsUserID) throw new Error();
                current = { token: value.token, snsUserID: value.snsUserID, expireTime: String(value.expireTime || ''),
                    displayName: typeof value.displayName === 'string' ? value.displayName : '',
                    avatarUrl: typeof value.avatarUrl === 'string' ? value.avatarUrl : '',
                    accountId: typeof value.accountId === 'string' ? value.accountId : '' };
                loaded = true;
                return current;
            } catch { throw failure('Stored music session could not be read', 'unavailable'); }
        },
        set(value) {
            if (!available()) throw failure('OS credential encryption unavailable', 'unavailable');
            try { store.set(SESSION_KEY, safeStorage.encryptString(JSON.stringify({ version: 1, ...value })).toString('base64')); }
            catch { throw failure('Music session could not be saved', 'unavailable'); }
            current = value; loaded = true; revision++;
        },
        clear() {
            try { store.delete(SESSION_KEY); }
            catch { throw failure('Music session could not be removed', 'unavailable'); }
            current = null; loaded = true; revision++;
        },
    };
}
module.exports = { SESSION_KEY, createSessionRepository };
