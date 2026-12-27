import type { FoliumSourceMainApi } from '@folia/folium';
import { createHuaweiApiBridge } from './huaweiApiBridge.cjs';
import { openLoginWindow } from './loginWindow.cjs';

/** Only fixed operations and opaque media handles cross the process boundary. */
export default function activate(api: FoliumSourceMainApi): void {
    const bridge = createHuaweiApiBridge({
        store: api.legacy.store,
        safeStorage: {
            isEncryptionAvailable: () => api.seal.available(),
            encryptString: text => Buffer.from(api.seal.seal(text), 'base64'),
            decryptString: data => api.seal.open(data.toString('base64')),
        },
        fetchImpl: (url, init) => api.net.fetch(url, init),
        openWindow: options => openLoginWindow({ windows: api.windows, ...options }),
        mediaUrl: key => api.media.url('audio', key),
    });
    api.media.serve('audio', request => bridge.handleAudioRequest(new Request(request.url, {
        headers: request.range ? { Range: request.range } : {},
    })));
    api.media.allow({ hosts: ['*.dbankcdn.cn', '*.tingmall.com', '*.kuke.com'], resourceTypes: ['image', 'xhr'], test: details => bridge.allowsCover(details) });
    api.rpc.handle('request', (operation: unknown, params: unknown) => bridge.request(operation, params));
    api.onBeforeUnload(() => bridge.dispose());
    api.onBeforeQuit(() => bridge.dispose());
}
