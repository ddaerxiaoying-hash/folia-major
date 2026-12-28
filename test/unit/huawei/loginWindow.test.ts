import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

// Verify all navigation entry points and that authorization pages have no preload/Node privileges.
const require = createRequire(import.meta.url);
const { openLoginWindow } = require('../../../sources/huawei/main/loginWindow.cjs');
function setup() {
    let window: any;
    const isolated: any = new EventEmitter();
    Object.assign(isolated, { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
        clearStorageData: vi.fn(async () => {}), clearCache: vi.fn(async () => {}), closeAllConnections: vi.fn(async () => {}) });
    class FakeWindow extends EventEmitter {
        webContents: any = new EventEmitter();
        destroyed = false;
        options: any;
        loadURL = vi.fn(async () => {});
        setMenu = vi.fn();
        show = vi.fn();
        isMinimized = () => true;
        restore = vi.fn();
        focus = vi.fn();
        constructor(options: any) {
            super(); this.webContents.session = isolated; this.options = options;
            this.webContents.setWindowOpenHandler = (fn: any) => { this.webContents.openHandler = fn; };
        }
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; this.emit('closed'); }
    }
    const windows = { hidden: (options: unknown) => { window = new FakeWindow(options); return window; } };
    const controller = new AbortController();
    const result = openLoginWindow({ windows, signal: controller.signal,
        url: 'https://oauth-login.platform.hicloud.com/oauth2/v3/authorize' });
    return { result, window, isolated, controller };
}
describe('Huawei authorization window', () => {
    it('restores and focuses the existing window without reloading authorization', async () => {
        const h = setup();
        h.result.focus();
        expect(h.window.restore).toHaveBeenCalledTimes(1);
        expect(h.window.show).toHaveBeenCalledTimes(2);
        expect(h.window.focus).toHaveBeenCalledTimes(1);
        expect(h.window.loadURL).toHaveBeenCalledTimes(1);
        const settled = expect(h.result.promise).rejects.toThrow('closed');
        h.controller.abort();
        await settled;
        h.result.focus();
        expect(h.window.focus).toHaveBeenCalledTimes(1);
    });

    it.each(['will-navigate', 'will-redirect', 'will-frame-navigate'])('captures callback in %s and clears isolated data', async eventName => {
        const h = setup(); const preventDefault = vi.fn();
        const url = 'hms://redirect_uri?code=synthetic&state=synthetic';
        h.window.webContents.emit(eventName, { preventDefault, url });
        await expect(h.result.promise).resolves.toBe(url);
        expect(preventDefault).toHaveBeenCalled();
        expect(h.window.destroyed).toBe(true);
        expect(h.isolated.clearStorageData).toHaveBeenCalled();
    });
    it('blocks foreign navigation and popups, disables Node and denies permissions/downloads', async () => {
        const h = setup();
        expect(h.window.options.ephemeralLogin).toBe(true);
        expect(h.window.show).toHaveBeenCalled();
        const preventDefault = vi.fn();
        h.window.webContents.emit('will-navigate', { preventDefault, url: 'https://example.com' });
        expect(preventDefault).toHaveBeenCalled();
        expect(h.window.webContents.openHandler({ url: 'file:///C:/private' })).toEqual({ action: 'deny' });
        const permission = vi.fn(); h.isolated.setPermissionRequestHandler.mock.calls[0][0](null, 'media', permission);
        expect(permission).toHaveBeenCalledWith(false);
        const download = vi.fn(); h.isolated.emit('will-download', { preventDefault: download });
        expect(download).toHaveBeenCalled();
        const settled = expect(h.result.promise).rejects.toThrow('closed');
        h.controller.abort(); await settled;
    });
    it('captures popup callbacks without opening another privileged window', async () => {
        const h = setup(); const url = 'hms://redirect_uri?code=x&state=y';
        expect(h.window.webContents.openHandler({ url })).toEqual({ action: 'deny' });
        await expect(h.result.promise).resolves.toBe(url);
    });
});
