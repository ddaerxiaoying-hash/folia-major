// @builtin-sources
import { expect, it, vi } from 'vitest';
import { omni } from '@/services/onlineMusic/omni';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import { setBuiltinSourceRpc } from '../helpers/builtinSources';

it('routes collection searches, artist pages, album subscriptions and creation through the registered source', async () => {
    const providerId = 'huawei';
    const row = { id: 'a', name: 'Example' };
    const replies: Record<string, unknown> = {
        library: { artists: [row], playlists: [], tracks: [] },
        artist_suggestions: { frequent: [], popular: [] },
        album_like: null,
        playlist_create: { ...row, kind: 'owned' },
    };
    const request = vi.fn((operation: unknown) => {
        const key = String(operation);
        const data = key.startsWith('search_') ? { items: [row], hasMore: false } : replies[key];
        if (data === undefined) throw new Error(key);
        return { ok: true, data };
    });
    const unregister = setBuiltinSourceRpc(providerId, { request });
    const store = useOnlineProviderAccountStore;
    const previous = store.getState();
    const refresh = vi.spyOn(omni, 'refreshProviderPlaylists').mockRejectedValue(new Error('offline'));
    try {
        store.setState({ activeProviderId: providerId, accounts: { ...previous.accounts, [providerId]: {
            user: { id: 'user', nickname: 'Demo' }, status: 'authenticated', hydration: 'ready', freshness: 'fresh',
            collections: [], likedSongIds: [], wantedLikes: {},
        } } });
        const page = { limit: 10, offset: 0 };
        for (const kind of ['artist', 'album', 'playlist'] as const) {
            const found = await omni.searchProviderCollections(providerId, kind, ' Example ', page);
            expect(request).toHaveBeenCalledWith('search_' + kind + 's', { ...page, query: 'Example' });
            expect(found.items).toMatchObject([{ ...row, providerId, type: kind }]);
        }
        const artists = await omni.getUserArtists('user', page);
        expect(artists.items).toMatchObject([{ ...row, origin: 'followed', providerId }]);
        expect(omni.canSubscribeCollection({ providerId, ...row, type: 'playlist' })).toBe(false);
        await omni.subscribe({ providerId, ...row, type: 'album' }, true);
        expect(request).toHaveBeenCalledWith('album_like', { id: 'a', liked: true });
        await expect(omni.createEmptyPlaylist(' Example ')).resolves.toMatchObject({ ...row, providerId, isOwned: true });
        expect(refresh).toHaveBeenCalledWith(providerId);
        expect(request.mock.calls.filter(([op]) => op === 'playlist_create')).toEqual([['playlist_create', { name: 'Example' }]]);
    } finally {
        refresh.mockRestore();
        store.setState(previous);
        unregister();
    }
});
