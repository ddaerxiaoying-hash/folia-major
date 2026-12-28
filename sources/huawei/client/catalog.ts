import type {
    FoliumSourceSong, FoliumSourcePage, FoliumSourceCollection as Collection, FoliumSourceCatalog, FoliumSourceSearch,
} from '@folia/folium';

export type Request = <T>(operation: string, params?: Record<string, unknown>) => Promise<T>;
export type Track = Pick<FoliumSourceSong, 'artists' | 'album' | 'durationMs'> & { id: string; name: string };
export type Playlist = { id: string; name: string; kind: 'owned' | 'collected' | 'public'; coverUrl?: string; description?: string; trackCount?: number };
export type Album = Omit<Collection, 'type'>;
export type Artist = Pick<Collection, 'id' | 'name' | 'coverUrl' | 'description' | 'albumCount'> & { songCount?: number };
export type Library = { tracks: Track[]; playlists: Playlist[]; albums?: Album[]; artists?: Artist[] };
type Page<T> = FoliumSourcePage<T>;
type ArtistDetail = { artist: Artist; albums: Album[]; items: Track[] };
type AlbumDetail = Page<Track> & { album: Album };

export const LIKED = 'huawei-liked';
export const songOf = ({ name, ...track }: Track): FoliumSourceSong => ({ ...track, title: name });
export const albumOf = (album: Album): Collection => ({ ...album, type: 'album' });
export const artistOf = ({ songCount, ...artist }: Artist): Collection => ({ ...artist, type: 'artist', trackCount: songCount });
export const playlistOf = ({ kind, ...playlist }: Playlist): Collection => ({
    ...playlist, type: 'playlist', isOwned: kind === 'owned', data: { kind },
});
export function pageOf<T>(items: T[], limit: number, offset: number): Page<T> {
    return { items: items.slice(offset, offset + limit), total: items.length,
        nextOffset: Math.min(items.length, offset + limit), hasMore: offset + limit < items.length };
}
const songPage = (value: Page<Track>): Page<FoliumSourceSong> => ({
    items: value.items.map(songOf), total: value.total, nextOffset: value.nextOffset, hasMore: value.hasMore,
});

export function createSearch(request: Request): FoliumSourceSearch {
    type SearchRow = {
        search: Track;
        search_albums: Album;
        search_artists: Artist;
        search_playlists: Playlist;
    };
    const find = <K extends keyof SearchRow, U>(operation: K, convert: (row: SearchRow[K]) => U) => async (
        query: string, limit: number, offset: number,
    ): Promise<Page<U>> => {
        const trimmed = query.trim();
        if (!trimmed) return { items: [], nextOffset: offset, hasMore: false };
        const page = await request<Page<SearchRow[K]>>(operation, { query: trimmed, limit, offset });
        return { ...page, items: page.items.map(convert) };
    };
    return {
        access: 'anonymous',
        searchSongs: find('search', songOf),
        searchAlbums: find('search_albums', albumOf),
        searchArtists: find('search_artists', artistOf),
        // The same ID may also be in an account. A search result must stay readable without that account.
        searchPlaylists: find('search_playlists', (row: Playlist) => playlistOf({ ...row, kind: 'public' })),
    };
}

export function createCatalog(request: Request, read: (refresh?: boolean) => Promise<Library>,
    liked: (data: Library) => Collection): FoliumSourceCatalog {
    const artist = (id: string, songs: number, albums: number) => request<ArtistDetail>('artist_detail', { id, songs, albums });
    return {
        async getPlaylistTracks(id, limit, offset, collection) {
            if (id === LIKED) return songPage(pageOf((await read(offset === 0)).tracks, limit, offset));
            const kind = collection?.data?.kind ?? (await read()).playlists.find(row => row.id === id)?.kind;
            return songPage(await request<Page<Track>>('playlist_tracks', { id, limit, offset, kind }));
        },
        async getPlaylistDetail(id, collection) {
            if (id === LIKED) return liked(await read());
            if (collection) return collection;
            const found = (await read()).playlists.find(item => item.id === id);
            return found ? playlistOf(found) : null;
        },
        async getAlbumDetail(id) {
            return albumOf((await request<AlbumDetail>('album_detail', { id, limit: 1, offset: 0 })).album);
        },
        async getAlbumTracks(id, limit = 50, offset = 0) {
            return songPage(await request<AlbumDetail>('album_detail', { id, limit, offset }));
        },
        getSubscriptionStatus: async (type, id) => type === 'album' && await request<boolean>('album_liked', { id }),
        async getArtistDetail(id) { return artistOf((await artist(id, 1, 1)).artist); },
        // The artist endpoint takes counts only. Repeating it with an offset would duplicate the first page.
        async getArtistSongs(id, limit, offset) {
            if (offset) return { items: [], hasMore: false, nextOffset: offset };
            const result = await artist(id, limit, 1);
            return { items: result.items.map(songOf), total: result.artist.songCount, hasMore: false, nextOffset: result.items.length };
        },
        async getArtistAlbums(id, limit, offset) {
            if (offset) return { items: [], hasMore: false, nextOffset: offset };
            const result = await artist(id, 1, limit);
            return { items: result.albums.map(albumOf), total: result.artist.albumCount, hasMore: false, nextOffset: result.albums.length };
        },
    };
}
