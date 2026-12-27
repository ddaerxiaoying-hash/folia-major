import type { FoliumSourceMainApi } from '@folia/folium';

export function createHuaweiApiBridge(options: {
    store: FoliumSourceMainApi['legacy']['store'];
    safeStorage: {
        isEncryptionAvailable(): boolean;
        encryptString(text: string): Buffer;
        decryptString(data: Buffer): string;
    };
    fetchImpl(url: string, init: Record<string, unknown>): Promise<Response>;
    openWindow(options: { url: string; signal: AbortSignal }): { promise: Promise<string>; close(): void };
    mediaUrl(key: string): string;
}): {
    dispose(): void;
    request(operation: unknown, params: unknown): Promise<unknown>;
    allowsCover(details: unknown): boolean;
    handleAudioRequest(request: Request): Promise<Response>;
};
