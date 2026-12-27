const { isCallback, allowedLoginURL, failure } = require('./auth.cjs');

// A sandboxed, memory-only authorization window; hms:// is intercepted here, never registered globally.
function openLoginWindow({ windows, url, signal }) {
    const window = windows.hidden({ width: 820, height: 720, autoHideMenuBar: true, ephemeralLogin: true });
    const isolated = window.webContents.session;
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    const denyDownload = event => event.preventDefault();
    isolated.on('will-download', denyDownload);
    let settled = false;
    let resolveResult;
    let rejectResult;
    const promise = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    const finish = (error, callback) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', cancel);
        if (window && !window.isDestroyed()) window.destroy();
        isolated.removeListener('will-download', denyDownload);
        void Promise.allSettled([isolated.clearStorageData(), isolated.clearCache(), isolated.closeAllConnections()]);
        if (error) rejectResult(error); else resolveResult(callback);
    };
    const cancel = () => finish(failure('Authorization window closed', 'auth-required'));
    try {
        window.setMenu(null);
        const navigate = (event, destination = event.url) => {
            if (isCallback(destination)) { event.preventDefault(); finish(null, destination); }
            else if (!allowedLoginURL(destination)) event.preventDefault();
        };
        window.webContents.on('will-navigate', navigate);
        window.webContents.on('will-redirect', navigate);
        window.webContents.on('will-frame-navigate', navigate);
        window.webContents.setWindowOpenHandler(({ url: target }) => {
            if (isCallback(target)) finish(null, target);
            else if (allowedLoginURL(target)) void window.loadURL(target).catch(() => { if (!settled) finish(failure('Authorization page failed', 'network')); });
            return { action: 'deny' };
        });
        window.webContents.on('will-attach-webview', event => event.preventDefault());
        window.webContents.on('context-menu', event => event.preventDefault());
        window.on('closed', cancel);
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        else { window.show(); void window.loadURL(url).catch(() => { if (!settled) finish(failure('Authorization page failed', 'network')); }); }
    } catch { finish(failure('Authorization window unavailable', 'unavailable')); }
    function focus() {
        if (settled || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    }
    return { promise, close: cancel, focus };
}
module.exports = { openLoginWindow };
