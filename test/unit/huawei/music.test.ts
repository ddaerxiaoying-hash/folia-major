import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// Synthetic metadata and account revisions cover library completeness, write readback and playback isolation.
const require = createRequire(import.meta.url);
const { createMusicApi } = require('../../../sources/huawei/main/musicApi.cjs');
const { trackOf, safeResourceURL, lyricOf } = require('../../../sources/huawei/main/normalize.cjs');
const raw = (id: string, type = '1') => ({ contentID: id, contentName: `Song ${id}`, contentType: type,
    duration: '203', artistName: 'Earth, Wind & Fire', albumID: 'album', albumName: 'Album',
    picture: { bigImgURL: 'https://music.dbankcdn.cn/cover.jpg' } });
function harness(request: any) {
    let current: any = { token: 'private', snsUserID: 'user-1' };
    const repository = { revision: 0, get: () => current, clear() { current = null; this.revision++; } };
    const media = { clear: vi.fn(), issue: vi.fn<(url: string, mime: string) => string>(() => 'folia-mod://huawei/_media/audio/opaque'), lyrics: vi.fn(async () => '[00:01]line') };
    return { api: createMusicApi({ protocol: { musicRequest: request, publicRequest: request }, repository, media }), repository, media,
        replace() { current = { token: 'new', snsUserID: 'new' }; repository.revision++; } };
}
describe('Huawei music business API', () => {
    it('reports the actual format and keeps quality caches separate', async () => {
        const request = vi.fn(async (_path, body) => ({
            fileURL: 'https://music.dbankcdn.cn/audio.' + (body.qualityType === '3' ? 'flac' : 'mp3'),
            songInfo: { ...raw('other'), contentCode: 's1' },
        }));
        const { api, media } = harness(request);
        expect(await api.execute('audio', { id: 's1', quality: 'lossless' })).toMatchObject({ quality: 'lossless' });
        expect(await api.execute('audio', { id: 's1', quality: 'standard' })).toMatchObject({ quality: 'standard' });
        expect(await api.execute('song_detail', { id: 's1' })).toMatchObject({ id: 's1', durationMs: 203000 });
        expect(media.issue.mock.calls.map(c => c[1])).toEqual(['audio/flac', 'audio/mpeg']);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('scans all mixed pages, de-duplicates IDs and counts favorites independently of playlist rows', async () => {
        const first = [...Array.from({ length: 50 }, (_, i) => raw(String(i))), raw('owned', '5'), raw('collected', '4'), raw('chart', '7')];
        const request = vi.fn().mockResolvedValueOnce({ favoriteInfos: first })
            .mockResolvedValueOnce({ favoriteInfos: [raw('0'), raw('50'), raw('owned', '5'), raw('collected', '4'), raw('chart', '7')] });
        const h = harness(request);
        const result = await h.api.execute('library', {});
        expect(result.tracks).toHaveLength(51);
        expect(result.playlists.map((p: any) => p.kind)).toEqual(['owned', 'collected']);
        expect(request.mock.calls.map(call => call[1].start)).toEqual([0, 50]);
        expect(JSON.stringify(result)).not.toContain('private');
    });
    it('searches Huawei fuzzy matches with paging, and an empty answer is an empty page', async () => {
        const request = vi.fn().mockResolvedValueOnce({ songSimpleInfos: [raw('hs1')], hasNextPage: 'true', totalNum: '2' })
            .mockResolvedValueOnce({});
        const h = harness(request);
        const page = await h.api.execute('search', { query: ' 夜曲 ', limit: 30, offset: 0 });
        expect(request.mock.calls[0][0]).toBe('/music-search-service/v10/service/fuzzysearch');
        expect(request.mock.calls[0][1]).toEqual({ contentType: '1', correct: '1', limit: '30', queryWord: '夜曲', start: '0' });
        expect(page).toMatchObject({ nextOffset: 1, hasMore: true, total: 2 });
        expect(page.items[0]).toMatchObject({ id: 'hs1', name: 'Song hs1' });
        expect(await h.api.execute('search', { query: '无结果', limit: 30, offset: 0 }))
            .toMatchObject({ items: [], hasMore: false, nextOffset: 0 });
        await expect(h.api.execute('search', { query: '   ' })).rejects.toMatchObject({ code: 'invalid-response' });
        await expect(h.api.execute('search', { query: '字'.repeat(81) })).rejects.toMatchObject({ code: 'invalid-response' });
    });
    it('answers search while signed out, and only search', async () => {
        const request = vi.fn().mockResolvedValueOnce({ songSimpleInfos: [raw('hs2')], hasNextPage: '0' });
        const h = harness(request);
        h.repository.clear();
        const page = await h.api.execute('search', { query: '夜曲', limit: 30, offset: 0 });
        expect(page).toMatchObject({ items: [{ id: 'hs2' }], hasMore: false });
        await expect(h.api.execute('library', {})).rejects.toMatchObject({ code: 'auth-required' });
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('reads an album page from the public catalogue and counts its songs', async () => {
        const request = vi.fn().mockResolvedValueOnce({ albumInfoEx: {
            albumInfo: { contentID: 'al1', contentName: 'Album', totalCount: '12', releaseDate: '20051031160000',
                description: 'Notes', picture: { bigImgURL: 'https://image.tingmall.com/a.jpg' },
                artistSimpleInfos: [{ artistID: 'ar1', artistName: 'Artist' }] },
            songSimpleInfos: [raw('s1'), raw('s2')],
        } });
        const h = harness(request);
        const page = await h.api.execute('album_detail', { id: 'al1', limit: 2, offset: 10 });
        const [path, body, , method] = request.mock.calls[0];
        expect(path).toBe('/music-metacontent-service/v1/service/album/detail/byalbumcode?albumCode=al1&start=10&limit=2');
        expect(body).toBeNull();
        expect(method).toBe('GET');
        expect(page).toMatchObject({ total: 12, nextOffset: 12, hasMore: false });
        expect(page.items.map((item: { id: string }) => item.id)).toEqual(['s1', 's2']);
        expect(page.album).toMatchObject({ id: 'al1', name: 'Album', trackCount: 12,
            coverUrl: 'https://image.tingmall.com/a.jpg', artists: [{ id: 'ar1', name: 'Artist' }] });
        expect(page.album.description).toBe('Notes');
        expect(page.album.publishedAt).toBe(Date.UTC(2005, 9, 31, 16, 0, 0));
    });
    it('reads an artist page, and both list sizes must be at least one', async () => {
        const request = vi.fn().mockResolvedValueOnce({ artistInfoEx: {
            artistInfo: { contentID: 'ar1', contentName: 'Artist', songNum: '120', albumNum: '9',
                description: 'Bio', picture: { bigImgURL: 'https://image.tingmall.com/b.jpg' } },
            songSimpleInfos: [raw('s1')],
            albumSimpleInfos: [{ contentID: 'al1', contentName: 'Album', totalCount: '12' }],
        } });
        const h = harness(request);
        const page = await h.api.execute('artist_detail', { id: 'ar1' });
        const [path, body] = request.mock.calls[0];
        expect(path).toBe('/music-metacontent-service/v2/service/artist/detail/byartistcode');
        expect(body).toEqual({ artistCode: 'ar1', songNum: 20, albumNum: 20 });
        expect(page.artist).toMatchObject({ id: 'ar1', name: 'Artist', songCount: 120, albumCount: 9,
            coverUrl: 'https://image.tingmall.com/b.jpg', description: 'Bio' });
        expect(page.items).toHaveLength(1);
        expect(page.albums[0]).toMatchObject({ id: 'al1', name: 'Album', trackCount: 12 });
        await expect(h.api.execute('artist_detail', { id: 'ar1', songs: 0 })).rejects.toMatchObject({ code: 'invalid-response' });
    });
    it('creates an empty playlist after validating its name', async () => {
        const request = vi.fn().mockResolvedValueOnce({ playListID: 'pl-1' }).mockResolvedValueOnce({});
        const h = harness(request);
        expect(await h.api.execute('playlist_create', { name: ' 新的歌单 ' })).toEqual({ id: 'pl-1', name: '新的歌单', kind: 'owned' });
        const [createPath, createBody] = request.mock.calls[0];
        expect(createPath).toBe('/music-userbehavior-service/v1/service/playlist/create');
        expect(createBody).toMatchObject({ playListName: '新的歌单', songCodes: [], shareFlag: '0' });
        expect(createBody.createTime).toMatch(/^\d{14}$/);
        await expect(h.api.execute('playlist_create', { name: '   ' })).rejects.toMatchObject({ code: 'invalid-response' });
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('asks the same search for artists when the content type is 3', async () => {
        const request = vi.fn().mockResolvedValueOnce({ totalNum: '40', hasNextPage: 'true',
            artistSimpleInfos: [{ contentID: 'ar1', contentName: '周杰伦', picture: { bigImgURL: 'https://music.dbankcdn.cn/a.jpg' } }] });
        const h = harness(request);
        const page = await h.api.execute('search_artists', { query: '周杰伦', limit: 1, offset: 0 });
        expect(request.mock.calls[0][1]).toMatchObject({ contentType: '3', queryWord: '周杰伦', start: '0', limit: '1' });
        expect(page.items[0]).toMatchObject({ id: 'ar1', name: '周杰伦', coverUrl: 'https://music.dbankcdn.cn/a.jpg' });
        expect(page).toMatchObject({ total: 40, nextOffset: 1, hasMore: true });
    });
    it('asks the same search for albums when the content type is 2', async () => {
        const request = vi.fn().mockResolvedValueOnce({ totalNum: '200', hasNextPage: '1', albumSimpleInfos: [
            { contentID: '99529', contentName: '十一月的萧邦', contentType: '2', totalCount: '12', artistName: '周杰伦',
                picture: { bigImgURL: 'https://music.dbankcdn.cn/album.jpg' } }] });
        const h = harness(request);
        const page = await h.api.execute('search_albums', { query: '夜曲', limit: 6, offset: 0 });
        expect(request.mock.calls[0][1]).toMatchObject({ contentType: '2', queryWord: '夜曲', start: '0', limit: '6' });
        expect(page.items[0]).toMatchObject({ id: '99529', name: '十一月的萧邦', trackCount: 12,
            coverUrl: 'https://music.dbankcdn.cn/album.jpg', artists: [{ id: '', name: '周杰伦' }] });
        expect(page).toMatchObject({ total: 200, nextOffset: 1, hasMore: true });
    });
    it('asks the same search for playlists when the content type is 4', async () => {
        const request = vi.fn().mockResolvedValueOnce({ totalNum: '86', hasNextPage: '1', musicListSimpleInfos: [
            { contentID: 'u.MTcwVZbqaywcLXEsO', contentName: '华语百首经典', contentType: '4', totalCount: '141',
                description: '老歌', picture: { bigImgURL: 'https://music.dbankcdn.cn/list.jpg' } }] });
        const h = harness(request);
        const page = await h.api.execute('search_playlists', { query: '夜曲', limit: 6, offset: 0 });
        expect(request.mock.calls[0][1]).toMatchObject({ contentType: '4', queryWord: '夜曲' });
        // A public list reads through the same public endpoint the account's collected lists use.
        expect(page.items[0]).toMatchObject({ id: 'u.MTcwVZbqaywcLXEsO', name: '华语百首经典', kind: 'collected',
            coverUrl: 'https://music.dbankcdn.cn/list.jpg', description: '老歌', trackCount: 141 });
    });
    it('refuses a catalogue row without an id instead of passing it on as a hit', async () => {
        const request = vi.fn().mockResolvedValueOnce({ albumSimpleInfos: [{ contentName: '无名' }] });
        const h = harness(request);
        await expect(h.api.execute('search_albums', { query: 'x', limit: 6, offset: 0 }))
            .rejects.toMatchObject({ code: 'invalid-response' });
    });
    it('reads a public list found by search without a session, while account lists still need one', async () => {
        const request = vi.fn().mockResolvedValueOnce({ musicListInfoEx: { songSimpleInfos: [raw('p1')] } });
        const h = harness(request);
        h.repository.clear();
        const page = await h.api.execute('playlist_tracks', { id: 'u.MTcw', kind: 'public', limit: 3, offset: 0 });
        expect(page.items.map((item: { id: string }) => item.id)).toEqual(['p1']);
        expect(request.mock.calls[0][0]).toContain('bymusiclistid');
        expect(request.mock.calls[0][1]).toMatchObject({ musicListID: 'u.MTcw', start: 0, limit: '3' });
        await expect(h.api.execute('playlist_tracks', { id: 'own', kind: 'collected', limit: 3, offset: 0 }))
            .rejects.toMatchObject({ code: 'auth-required' });
    });
    it('collects favourite albums from the same mixed pages', async () => {
        const request = vi.fn().mockResolvedValueOnce({ favoriteInfos: [raw('s1'), raw('al1', '2')] });
        const h = harness(request);
        const result = await h.api.execute('library', {});
        expect(request.mock.calls[0][1].contentTypes).toEqual([1, 2, 3, 4, 5, 7]);
        expect(result.tracks.map((track: { id: string }) => track.id)).toEqual(['s1']);
        expect(result.albums).toHaveLength(1);
        expect(result.albums[0]).toMatchObject({ id: 'al1', name: 'Song al1',
            coverUrl: 'https://music.dbankcdn.cn/cover.jpg', artists: [{ id: '', name: 'Earth, Wind & Fire' }] });
    });
    it('retries missing popular artists after a temporary detail failure', async () => {
        const tracks = Array.from({ length: 11 }, (_, i) => ({ ...raw('s' + i), artistID: ['a' + i], artistName: 'Singer ' + i }));
        let timeout = true;
        const h = harness(async (path: string, body: { artistCode: string }) => {
            if (path.includes('favorite/simple/all')) return { favoriteInfos: tracks };
            if (!path.includes('artist/detail')) return { musicListSimpleInfos: [] };
            if (body.artistCode === 'a10' && timeout) throw new Error('timeout');
            return { artistInfoEx: { artistInfo: { ...raw(body.artistCode, '3'), collectTimes: 20 } } };
        });
        expect(await h.api.execute('artist_suggestions', {})).toMatchObject({ partial: true, popular: [] });
        timeout = false;
        const retry = await h.api.execute('artist_suggestions', {});
        expect(retry.partial).toBeFalsy();
        expect(retry.popular).toMatchObject([{ id: 'a10' }]);
    });

    it('keeps public recommendations available when artist detail fails and excludes liked tracks', async () => {
        const h = harness(async (path: string, body: { contentType?: string }) => {
            if (path.includes('favorite/simple/all')) return { favoriteInfos: [raw('liked'), raw('followed', '3')] };
            if (path.includes('artist/detail')) throw new Error('offline');
            if (path.includes('fuzzysearch')) return body.contentType === '1'
                ? { songSimpleInfos: [raw('liked'), raw('new'), raw('new')] }
                : { musicListSimpleInfos: [raw('list', '4')] };
            return {};
        });
        const daily = await h.api.execute('recommendations', {});
        expect(daily.songs).toMatchObject([{ id: 'new' }]);
        expect(daily.playlists).toMatchObject([{ id: 'list' }]);
    });

    it('ranks the account own artists, and the popular page skips the ones it already showed', async () => {
        const credit = (id: string, artistId: string) => ({ ...raw(id), artistID: [artistId], artistName: `Artist ${artistId}` });
        const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);
        const tracks = [credit('s1', 'a0'), credit('s2', 'a0'), ...ids.slice(1).map((id, i) => credit(`x${i}`, id))];
        const request = vi.fn(async (path: string, body: any) => {
            if (String(path).includes('favorite/simple/all')) return { favoriteInfos: [...tracks, raw('followed', '3')] };
            if (String(path).includes('artist/detail')) {
                const id = String(body.artistCode);
                return { artistInfoEx: { artistInfo: { contentID: id, contentName: id.toUpperCase(), collectTimes: String(Number(id.slice(1)) * 1000) } } };
            }
            return {};
        });
        const h = harness(request);
        const value = await h.api.execute('artist_suggestions', {});
        expect(value.frequent).toHaveLength(10);
        expect(value.frequent[0]).toMatchObject({ id: 'a0', savedCount: 2, name: 'A0', popularity: 0 });
        const shown = new Set(value.frequent.map((row: any) => row.id));
        expect(value.popular).toHaveLength(2);
        expect(value.popular.every((row: any) => !shown.has(row.id))).toBe(true);
        expect(value.popular[0].popularity).toBeGreaterThan(value.popular[1].popularity);
        expect([...value.frequent, ...value.popular].some((row: any) => row.id === 'followed')).toBe(false);
    });
    it('skips a combined credit and survives an artist page that will not load', async () => {
        const request = vi.fn(async (path: string, body: any) => {
            if (String(path).includes('favorite/simple/all')) return { favoriteInfos: [
                { ...raw('s1'), artistID: [], artistName: 'A/B' },
                { ...raw('s2'), artistID: ['ok1'], artistName: 'Artist ok1' },
                { ...raw('s3'), artistID: ['broken'], artistName: 'Artist broken' },
            ] };
            if (String(path).includes('artist/detail')) {
                if (body.artistCode === 'broken') throw new Error('unreachable');
                return { artistInfoEx: { artistInfo: { contentID: 'ok1', contentName: 'OK', collectTimes: '5' } } };
            }
            return {};
        });
        const h = harness(request);
        const value = await h.api.execute('artist_suggestions', {});
        expect(value.frequent.map((row: any) => row.id)).toEqual(['ok1', 'broken']);
        expect(value.frequent[1]).toMatchObject({ name: 'Artist broken', coverUrl: '', popularity: 0 });
    });
    it('keeps successful discoveries after a search timeout and refreshes the exclusions with the library', async () => {
        const credit = (id: string) => ({ ...raw(`song-${id}`), artistID: [id], artistName: `Artist ${id}` });
        let favorites = [raw('followed', '3'), credit('saved')];
        const searchDeadline = new AbortController();
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(searchDeadline.signal);
        const request = vi.fn(async (path: string, body: Record<string, string>, signal: AbortSignal) => {
            if (path.includes('favorite/simple/all')) return { favoriteInfos: favorites };
            if (path.includes('fuzzysearch')) {
                if (body.queryWord === '新歌速递') {
                    searchDeadline.abort();
                    throw new Error('search timed out');
                }
                return { musicListSimpleInfos: [
                    { contentID: 'first-list', contentType: '4' }, { contentID: 'second-list', contentType: '4' },
                ] };
            }
            if (signal.aborted) throw new Error('request aborted');
            if (path.includes('bymusiclistid')) {
                const ids = body.musicListID === 'first-list' ? ['saved', 'followed'] : ['new', 'new', 'unavailable'];
                return { musicListInfoEx: { songSimpleInfos: ids.map(credit) } };
            }
            if (body.artistCode === 'unavailable') throw new Error('unreachable');
            return { artistInfoEx: { artistInfo: { contentID: body.artistCode, contentName: `Artist ${body.artistCode}` } } };
        });
        try {
            const { api } = harness(request);
            const value = await api.execute('artist_suggestions', {});
            expect(value.recommended).toMatchObject([{ id: 'new', name: 'Artist new' }]);
            expect(value.partial).toBeUndefined();
            expect(request.mock.calls.filter(([path]) => path.includes('bymusiclistid'))).toHaveLength(2);
            favorites = [...favorites, credit('new')];
            await api.execute('library', { refresh: true });
            expect(await api.execute('artist_suggestions', {})).toMatchObject({ recommended: [], partial: true });
            await api.execute('artist_suggestions', {});
            expect(request.mock.calls.filter(([path]) => path.includes('fuzzysearch'))).toHaveLength(9);
        } finally { timeout.mockRestore(); }
    });
    it('collects followed artists from the same mixed pages', async () => {
        const request = vi.fn().mockResolvedValueOnce({ favoriteInfos: [raw('s1'), raw('ar1', '3')] });
        const h = harness(request);
        const result = await h.api.execute('library', {});
        expect(request.mock.calls[0][1].contentTypes).toEqual([1, 2, 3, 4, 5, 7]);
        expect(result.artists).toHaveLength(1);
        expect(result.artists[0]).toMatchObject({ id: 'ar1', name: 'Song ar1' });
    });
    it('saves an album with content type 2 and confirms it by reading back', async () => {
        const request = vi.fn().mockResolvedValueOnce({ exist: '0' }).mockResolvedValueOnce({})
            .mockResolvedValueOnce({ exist: '1' }).mockResolvedValueOnce({ exist: '1' });
        const h = harness(request);
        await h.api.execute('album_like', { id: 'al1', liked: true });
        expect(request.mock.calls[0][0]).toContain('contentType=2');
        expect(request.mock.calls[1][0]).toBe('/music-userbehavior-service/v1/service/favorite/create');
        expect(request.mock.calls[1][1]).toMatchObject({ contentType: '2', contentID: 'al1' });
        expect(await h.api.execute('album_liked', { id: 'al1' })).toBe(true);
    });
    it('shares scans, rejects repeated full pages, and never returns an incomplete snapshot', async () => {
        const page = Array.from({ length: 50 }, (_, i) => raw(String(i)));
        const request = vi.fn(async () => ({ favoriteInfos: page }));
        const h = harness(request);
        await expect(Promise.all([h.api.execute('library', {}), h.api.execute('library', {})])).rejects.toThrow('no progress');
        expect(request).toHaveBeenCalledTimes(2);
        request.mockResolvedValue({ favoriteInfos: [] });
        expect((await h.api.execute('library', {})).tracks).toEqual([]);
    });
    it('preserves prior complete data after a failed refresh', async () => {
        const request = vi.fn().mockResolvedValueOnce({ favoriteInfos: [raw('one')] }).mockRejectedValueOnce(new Error('offline'));
        const h = harness(request);
        await h.api.execute('library', {});
        await expect(h.api.execute('library', { refresh: true })).rejects.toThrow('offline');
        expect((await h.api.execute('library', {})).tracks[0].id).toBe('one');
    });
    it('routes owned and collected lists to their correct endpoints and bounds each upstream page', async () => {
        const request = vi.fn().mockResolvedValueOnce({ playListInfoEx: { playListSongInfoList: [raw('a')] } })
            .mockResolvedValueOnce({ musicListInfoEx: { songSimpleInfos: [raw('b')] } });
        const h = harness(request);
        const owned = await h.api.execute('playlist_tracks', { id: 'owned', kind: 'owned', offset: 10, limit: 1000 });
        expect(owned.items).toHaveLength(0);
        expect(owned.nextOffset).toBe(1);
        expect(request.mock.calls[0][0]).toContain('playListID=owned');
        expect(request.mock.calls[0][0]).toContain('start=0&limit=50');
        expect(request.mock.calls[0][4]).toBe('GET');
        await h.api.execute('playlist_tracks', { id: 'collected', kind: 'collected' });
        expect(request.mock.calls[1][1]).toEqual({ musicListID: 'collected', copyrightSwitch: '1', start: 0, limit: '30' });
        await expect(h.api.execute('playlist_tracks', { id: 'chart', kind: 'chart' })).rejects.toMatchObject({ code: 'unsupported' });
    });
    it('slices owned whole-list responses and keeps reading full 30-row public pages', async () => {
        const request = vi.fn().mockResolvedValueOnce({ playListInfoEx: { playListInfo: { totalCount: '70' },
            playListSongInfoList: Array.from({ length: 70 }, (_, i) => raw(String(i))) } })
            .mockResolvedValueOnce({ musicListInfoEx: { songSimpleInfos: Array.from({ length: 30 }, (_, i) => raw(String(i))) } });
        const h = harness(request);
        const first = await h.api.execute('playlist_tracks', { id: 'owned', kind: 'owned', limit: 50 });
        const second = await h.api.execute('playlist_tracks', { id: 'owned', kind: 'owned', offset: 50, limit: 50 });
        expect(first.items).toHaveLength(50); expect(first.hasMore).toBe(true);
        expect(second.items).toHaveLength(20); expect(second.hasMore).toBe(false);
        expect(request).toHaveBeenCalledTimes(1);
        const page = await h.api.execute('playlist_tracks', { id: 'collected', kind: 'collected', limit: 50 });
        expect(page.hasMore).toBe(true); expect(page.nextOffset).toBe(30);
    });
    it('returns only opaque audio resources and uses top-level audio rather than auxiliary fileInfos', async () => {
        const request = vi.fn(async () => ({ fileURL: 'https://music.dbankcdn.cn/private.mp3?signature=SECRET', type: '1',
            songInfo: { ...raw('song'), contentExInfo: JSON.stringify({ lyricAddres: 'https://music.dbankcdn.cn/lyric.lrc' }) },
            auditionTime: 30000, fileInfos: [{ fileURL: 'https://music.dbankcdn.cn/descriptor.json' }] }));
        const h = harness(request);
        const audio = await h.api.execute('audio', { id: 'song', quality: 'standard' });
        expect(audio.url).toBe('folia-mod://huawei/_media/audio/opaque');
        expect(audio.preview).toBeUndefined();
        expect(JSON.stringify(audio)).not.toContain('SECRET');
        expect(h.media.issue.mock.calls[0][0]).toContain('private.mp3');
        expect(await h.api.execute('lyrics', { id: 'song' })).toBe('[00:01]line');
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('rejects an unsafe URL, an unsupported codec and a wrong content code', async () => {
        for (const data of [
            { fileURL: 'https://evil.example/song.mp3', type: 'MP3' },
            { fileURL: 'https://music.dbankcdn.cn/song', type: 'encrypted' },
            { fileURL: 'https://music.dbankcdn.cn/song.mp3', type: 'MP3', songInfo: { contentCode: 'other' } },
        ]) {
            const h = harness(vi.fn(async () => data));
            await expect(h.api.execute('audio', { id: 'song', quality: 'lossless' })).rejects.toThrow();
            expect(h.media.issue).not.toHaveBeenCalled();
        }
    });
    it('accepts a different contentID, which is another id space than the code asked by', async () => {
        const h = harness(vi.fn(async () => ({ fileURL: 'https://music.dbankcdn.cn/song.mp3', type: 'MP3',
            songInfo: { contentID: 'another-id', duration: '200' } })));
        expect((await h.api.execute('audio', { id: 'song', quality: 'standard' })).url).toBe('folia-mod://huawei/_media/audio/opaque');
    });
    it('names a taken-down song as not playable instead of an unknown failure', async () => {
        const h = harness(vi.fn(async () => {
            throw Object.assign(new Error('Provider request rejected'), { code: 'invalid-response', resultCode: '200002' });
        }));
        await expect(h.api.execute('audio', { id: 'song', quality: 'lossless' }))
            .rejects.toMatchObject({ code: 'not-playable', message: 'Content is offline' });
    });
    it('names a file the client never gets as not playable too', async () => {
        const h = harness(vi.fn(async () => {
            throw Object.assign(new Error('Provider request rejected'), { code: 'invalid-response', resultCode: '200004' });
        }));
        await expect(h.api.execute('audio', { id: 'partner-licensed-1', quality: 'lossless' }))
            .rejects.toMatchObject({ code: 'not-playable', message: 'Content file is not correct' });
    });
    it('does not install data or clear a replacement account after an older read expires', async () => {
        let reject: any;
        const h = harness(vi.fn(() => new Promise((_resolve, fail) => { reject = fail; })));
        const read = h.api.execute('library', {}); h.replace();
        reject(Object.assign(new Error('expired'), { code: 'auth-required' }));
        await expect(read).rejects.toThrow('account changed');
        expect(h.repository.get().snsUserID).toBe('new');
    });
    it('does not replay a timed-out write; readback determines its actual result', async () => {
        const request = vi.fn().mockResolvedValueOnce({ exist: '0' }).mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({ exist: '1' });
        const h = harness(request);
        expect(await h.api.execute('like_set', { id: 'song', liked: true })).toBeNull();
        expect(request.mock.calls.filter(call => call[0].endsWith('/create'))).toHaveLength(1);
    });
    it('does not report a favorite change that was not read back, and skips already matching states', async () => {
        const request = vi.fn().mockResolvedValueOnce({ exist: '0' }).mockResolvedValueOnce({})
            .mockResolvedValueOnce({ exist: '0' }).mockResolvedValueOnce({ exist: '1' });
        const h = harness(request);
        await expect(h.api.execute('like_set', { id: 'song', liked: true })).rejects.toThrow('not confirmed');
        await h.api.execute('like_set', { id: 'song', liked: true });
        expect(request).toHaveBeenCalledTimes(4);
    });
    it('invalidates in-progress library scans when a favorite changes', async () => {
        let release: any;
        const request = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
            .mockResolvedValueOnce({ exist: '1' });
        const h = harness(request);
        const read = h.api.execute('library', {});
        await h.api.execute('like_set', { id: 'song', liked: true });
        release({ favoriteInfos: [raw('old')] });
        await expect(read).rejects.toThrow('library changed');
    });
});
describe('Huawei metadata', () => {
    it('keeps artist names intact and converts seconds to milliseconds', () => {
        const track = trackOf(raw('id'));
        expect(track.artists).toEqual([{ id: '', name: 'Earth, Wind & Fire' }]);
        expect(track.durationMs).toBe(203000);
        expect(trackOf({ ...raw('id'), duration: undefined, contentExInfo: JSON.stringify({ completeFileInfos: { '1': { duration: '296' } } }) }).durationMs).toBe(296000);
        expect(trackOf({ ...raw('id'), duration: undefined, contentExInfo: JSON.stringify({ completeFileInfos: [{ duration: '296' }] }) }).durationMs).toBe(296000);
        expect(lyricOf(JSON.stringify({ lyrics: { lineByLineLyric: '[00:01]line' } }))).toEqual({ text: '[00:01]line' });
        for (const url of ['http://music.dbankcdn.cn/a', 'https://music.dbankcdn.cn.evil/a', 'https://user@music.dbankcdn.cn/a']) expect(safeResourceURL(url)).toBe(false);
    });
});
