import type {
    FoliumClientApi, FoliumSourceAudio, FoliumSourceErrorCode, FoliumSourceLoginState,
    FoliumSourceUser,
} from '@folia/folium';

import { createSearch, playlistOf, songOf } from './catalog';
import type { Playlist, Track } from './catalog';
import { createLibrary } from './library';

type Reply<T> = { ok: true; data: T } | { ok: false; error: { code: FoliumSourceErrorCode; message: string } };


/** Register synchronously so account hydration can find the source on startup. */
export default function activate(folium: FoliumClientApi): void {
    async function request<T>(operation: string, params: Record<string, unknown> = {}): Promise<T> {
        const reply = await folium.rpc.call<Reply<T>>('request', operation, params);
        if (!reply.ok) throw folium.sources.error(reply.error.code, reply.error.message);
        return reply.data;
    }

    async function send(operation: string, params?: Record<string, unknown>): Promise<void> {
        await request(operation, params);
    }

    const account = createLibrary(folium, request);
    folium.sources.register({
        id: 'huawei',
        displayName: folium.i18n.key('name.full'),
        shortName: folium.i18n.key('name.short'),
        mark: { letter: '华', color: '#cf0a2c' },
        capabilities: {
            'search@1': createSearch(request),
            'library@1': account.library,
            'recommendations@1': {
                async getDailySongs() {
                    const data = await request<{ songs: Track[] }>('recommendations');
                    return data.songs.map(songOf);
                },
                async getRecommendedCollections(limit: number) {
                    const data = await request<{ playlists: Playlist[] }>('recommendations');
                    return data.playlists.slice(0, limit).map(playlistOf);
                },
            },
            'catalog@1': account.catalog,
            'mutations@1': account.mutations,
            'auth@1': {
                getLoginTexts: () => ({ title: folium.i18n.key('login.title'), note: folium.i18n.key('login.note') }),
                getLoginStatus: () => request<FoliumSourceUser | null>('login_status'),
                async logout() { await send('logout'); account.reset(); },
                signInRanOut: account.reset,
                async startLogin() { return (await request<{ key: string }>('login_start')).key; },
                openLoginPage: key => send('login_open', { key }),
                async checkLogin(key) {
                    const state = await request<FoliumSourceLoginState>('login_check', { key });
                    if (state.state === 'confirmed') account.reset();
                    return state;
                },
                cancelLogin: key => send('login_cancel', { key }),
                getLoginTtlMs: () => 10 * 60 * 1000,
            },
            'songs@1': {
                async getSong(id) {
                    const track = await request<Track | null>('song_detail', { id });
                    return track ? songOf(track) : null;
                },
            },
            'playback.audio@1': {
                audioQualityLevels: ['standard', 'lossless'],
                getAudioSource: (song, quality) => request<FoliumSourceAudio>('audio', {
                    id: song.id, quality: quality === 'lossless' || quality === 'hires' ? 'lossless' : 'standard',
                }),
            },
            'lyrics@1': {
                access: 'account',
                async getLyrics(song) {
                    const text = await request<string>('lyrics', { id: song.id });
                    if (!text) return null;
                    return { main: { format: 'lrc', text }, isPureMusic: folium.lyrics.isPureMusicText(text) };
                },
            },
        },
    });
}
