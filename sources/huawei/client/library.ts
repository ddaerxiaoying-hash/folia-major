import type {
    FoliumClientApi, FoliumSourceCollection as Collection, FoliumSourceLibrary, FoliumSourceMutations,
} from '@folia/folium';
import { albumOf, artistOf, createCatalog, LIKED, pageOf, playlistOf } from './catalog';
import type { Artist, Library, Playlist, Request } from './catalog';

type Ranked = Artist & { savedCount: number };
type Suggestions = { frequent: Ranked[]; popular: Ranked[]; recommended?: Artist[]; partial?: true };
type Directory = { items: Collection[]; partial?: true; at: number };

function artistDirectory(data: Library, suggestions: Suggestions): Directory {
    const items: Collection[] = (data.artists ?? []).map(row => ({ ...artistOf(row), origin: 'followed' }));
    const seen = new Set(items.map(item => item.id));
    const recommended: Collection[] = [];
    for (const row of suggestions.recommended ?? []) {
        if (!row.id || !row.name || seen.has(row.id)) continue;
        seen.add(row.id);
        recommended.push({ ...artistOf(row), origin: 'recommended' });
    }
    for (const origin of ['frequent', 'popular'] as const) {
        for (const row of suggestions[origin]) {
            if (!row.id || !row.name || seen.has(row.id)) continue;
            seen.add(row.id);
            items.push({ ...artistOf(row), origin, originCount: row.savedCount });
        }
    }
    return { items: [...recommended, ...items], partial: suggestions.partial, at: Date.now() };
}

/** One snapshot per account. A completed mutation or sign-in invalidates all its pages. */
export function createLibrary(folium: FoliumClientApi, request: Request) {
    let generation = 0;
    let pending: Promise<Library> | undefined;
    let held: Library | undefined;
    let directory: Directory | undefined;
    function reset() {
        generation++;
        held = undefined;
        pending = undefined;
        directory = undefined;
    }
    function check(round: number) {
        if (round !== generation) throw folium.sources.error('unavailable', 'Music account changed');
    }
    async function read(refresh = false): Promise<Library> {
        if (pending) return pending;
        const round = generation;
        const task = request<Library>('library', { refresh }).then(data => {
            check(round);
            held = data;
            return data;
        });
        pending = task;
        try { return await task; } finally { if (pending === task) pending = undefined; }
    }
    const liked = (data: Library): Collection => ({
        id: LIKED, type: 'playlist', isLiked: true, isOwned: true, data: { kind: 'liked' },
        name: folium.i18n.text('liked'), coverUrl: data.tracks[0]?.album?.coverUrl, trackCount: data.tracks.length,
    });
    const library: FoliumSourceLibrary = {
        async getUserPlaylists(_userId, limit, offset) {
            const data = offset && held ? held : await read(offset === 0);
            return pageOf([liked(data), ...data.playlists.map(playlistOf)], limit, offset);
        },
        async getUserAlbums(_userId, limit, offset) {
            const data = offset && held ? held : await read(offset === 0);
            return pageOf((data.albums ?? []).map(albumOf), limit, offset);
        },
        async getUserArtists(_userId, limit, offset) {
            if (!directory || !offset || Date.now() - directory.at >= 60000) {
                const round = generation;
                const data = await read(offset === 0);
                let suggestions: Suggestions;
                try { suggestions = await request<Suggestions>('artist_suggestions'); }
                catch { suggestions = { frequent: [], popular: [], partial: true }; }
                check(round);
                directory = artistDirectory(data, suggestions);
            }
            return { ...pageOf(directory.items, limit, offset), ...(directory.partial ? { partial: true as const } : {}) };
        },
        async getLikedSongIds() { return { ids: (await read()).tracks.map(row => row.id), whole: true }; },
    };
    const mutations: FoliumSourceMutations = {
        canAddToPlaylist: () => false,
        canEditPlaylistTracks: () => false,
        canSubscribe: collection => collection.type === 'album',
        async likeSong(song, value) {
            try { await request('like_set', { id: typeof song === 'string' ? song : song.id, liked: value }); }
            finally { reset(); }
        },
        async subscribeAlbum(id, value) {
            try { await request('album_like', { id, liked: value }); }
            finally { reset(); }
        },
        async createPlaylist(name) {
            try { return playlistOf(await request<Playlist>('playlist_create', { name })); }
            finally { reset(); }
        },
    };
    return { reset, library, mutations, catalog: createCatalog(request, read, liked) };
}
