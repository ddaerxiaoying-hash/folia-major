import type { FoliumSourceWindows } from '@folia/folium';

export function openLoginWindow(options: {
    windows: FoliumSourceWindows;
    url: string;
    signal: AbortSignal;
}): { promise: Promise<string>; close(): void };
