const { failure } = require('./auth.cjs');
const { recommendArtists } = require('./artistRecommendations.cjs');
const { arrayOf, idOf, countOf, nameOf, pageParams, queryOf, trackOf, albumOf, artistOf, playlistOf, object, number, lyricOf, safeResourceURL } = require('./normalize.cjs');

// Fuzzy search answers one content type per request. Songs are read above; the catalogue types share
// this table, so paging and the response flags stay identical for all three.
const catalogSearches = {
    search_albums: { type: '2', field: 'albumSimpleInfos', pick: albumOf, missing: 'Search album metadata missing' },
    search_artists: { type: '3', field: 'artistSimpleInfos', pick: artistOf, missing: 'Search artist metadata missing' },
    search_playlists: { type: '4', field: 'musicListSimpleInfos', pick: playlistOf, missing: 'Search playlist metadata missing' },
};

// Fixed business operations. Account revisions guard reads, writes and issued playback resources.
function createMusicApi({ protocol, repository, media, now = Date.now }) {
    let version = -1;
    let snapshot = null;
    let pending = null;
    let suggestions = null;
    let playback = new Map();
    const ownedPlaylists = new Map();
    let writes = Promise.resolve();
    let libraryGeneration = 0;
    let validation = null;
    let accountActivity = null;
    // Huawei takes timestamps as UTC yyyyMMddHHmmss.
    const stamp = () => {
        const date = new Date(now());
        const pad = value => String(value).padStart(2, '0');
        return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
            + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
    };
    function reset() { version = repository.revision; libraryGeneration++; snapshot = null; pending = null; suggestions = null; playback.clear(); ownedPlaylists.clear(); media.clear(); }
    function activityFor(revision) {
        if (accountActivity?.revision !== revision) accountActivity = { revision, pending: 0, successes: 0 };
        return accountActivity;
    }
    // A single rejected operation can be endpoint-specific. Confirm with an account read before dropping the session.
    async function verifySession(session, revision) {
        if (validation?.revision === revision) return validation.task;
        const activity = activityFor(revision);
        const successesBeforeCheck = activity.successes;
        const task = (async () => {
            const { signal } = new AbortController();
            try { await protocol.validate(session, signal); }
            catch (error) {
                if (error.code !== 'auth-required' || revision !== repository.revision) throw error;
                // Check a separate authenticated read in case only the favorites endpoint is rejecting requests.
                try {
                    await protocol.musicRequest('/music-userbehavior-service/v1/service/recentlyplayed/query?contentType=1',
                        null, session, signal, 'GET');
                }
                catch (confirmation) {
                    if (confirmation.code !== 'auth-required' || revision !== repository.revision) throw confirmation;
                    if (activity.pending || activity.successes !== successesBeforeCheck) {
                        throw failure('Huawei session status temporarily unavailable', 'unavailable');
                    }
                    repository.clear();
                    reset();
                    return false;
                }
            }
            return true;
        })();
        validation = { revision, task };
        try { return await task; } finally { if (validation?.task === task) validation = null; }
    }
    async function sessionStatus() {
        const session = repository.get();
        if (!session) return null;
        const revision = repository.revision;
        try { await verifySession(session, revision); }
        catch (error) { if (revision === repository.revision) throw error; }
        return repository.get();
    }
    function context() {
        const session = repository.get();
        if (version !== repository.revision) reset();
        if (!session) throw failure('Huawei sign-in required', 'auth-required');
        const revision = repository.revision;
        const activity = activityFor(revision);
        const check = () => { if (revision !== repository.revision) throw failure('Music account changed', 'unavailable'); };
        return { session, check, async request(path, body, method = 'POST') {
            check();
            try {
                activity.pending++;
                let data;
                try { data = await protocol.musicRequest(path, body, session, new AbortController().signal, method); }
                finally { activity.pending--; }
                check();
                activity.successes++;
                return data;
            } catch (error) {
                check();
                if (error.code !== 'auth-required') throw error;
                // Playback alone rejecting must not drop the session (content-specific
                // rejection): keep the original verify-and-keep behaviour there.
                if (path.includes('/file/bycontentcode')) {
                    let valid;
                    try { valid = await verifySession(session, revision); }
                    catch (confirmation) { check(); throw confirmation; }
                    if (!valid && repository.revision === revision + 1) throw error;
                    check();
                    throw failure('Huawei music operation temporarily unavailable', 'unavailable');
                }
                // Retry the original operation once. Business auth-required twice means
                // a half-expired zombie session even if lightweight validation still
                // passes: clear it and surface auth-required so the UI prompts re-login
                // instead of swallowing the error as 'temporarily unavailable'.
                try {
                    activity.pending++;
                    let data;
                    try { data = await protocol.musicRequest(path, body, session, new AbortController().signal, method); }
                    finally { activity.pending--; }
                    check();
                    activity.successes++;
                    return data;
                } catch (retryError) {
                    check();
                    if (retryError.code !== 'auth-required') throw retryError;
                    let valid;
                    try { valid = await verifySession(session, revision); }
                    catch (confirmation) { check(); throw confirmation; }
                    if (!valid && repository.revision === revision + 1) throw error;
                    check();
                    repository.clear();
                    reset();
                    throw error;
                }
            }
        } };
    }
    async function library(ctx, refresh) {
        if (pending) return pending;
        if (!refresh && snapshot && now() - snapshot.at < 60000) return snapshot;
        const generation = libraryGeneration;
        const task = (async () => {
            const seen = new Set(); const tracks = new Map(); const playlists = new Map(); const albums = new Map(); const artists = new Map();
            // Live mixed pages apply limit/start per content type: 50 songs + 6 lists is one first page.
            const pageSize = 50;
            for (let offset = 0; offset < 50000;) {
                const data = await ctx.request('/music-userbehavior-service/v3/service/favorite/simple/all', {
                    targetSnsUserID: ctx.session.snsUserID, start: offset, limit: pageSize, contentTypes: [1, 2, 3, 4, 5, 7],
                });
                const rows = arrayOf(data.favoriteInfos);
                if (rows.length > 10000) throw failure('Music page exceeds response bound');
                const previous = seen.size;
                const counts = new Map();
                for (const row of rows) {
                    if (typeof row?.contentID !== 'string' || !row.contentID) throw failure('Music library ID missing');
                    const kind = Number(row.contentType);
                    if (![1, 2, 3, 4, 5, 7].includes(kind)) throw failure('Unknown library content type');
                    counts.set(kind, (counts.get(kind) || 0) + 1);
                    seen.add(`${kind}:${row.contentID}`);
                    if (kind === 1) {
                        const track = trackOf(row);
                        if (!track) throw failure('Favorite song metadata missing');
                        tracks.set(track.id, track);
                    }
                    if (kind === 2) {
                        const album = albumOf(row);
                        if (!album) throw failure('Favorite album metadata missing');
                        albums.set(album.id, album);
                    }
                    if (kind === 3) {
                        const artist = artistOf(row);
                        if (!artist) throw failure('Followed artist metadata missing');
                        artists.set(artist.id, artist);
                    }
                    const playlist = playlistOf(row);
                    if (playlist) playlists.set(`${playlist.kind}:${playlist.id}`, playlist);
                }
                if ([...counts.values()].some(count => count > pageSize)) throw failure('Library type page exceeds requested size');
                if ([...counts.values()].every(count => count < pageSize)) {
                    ctx.check();
                    if (generation !== libraryGeneration) throw failure('Music library changed during refresh', 'unavailable');
                    snapshot = { tracks: [...tracks.values()], playlists: [...playlists.values()], albums: [...albums.values()], artists: [...artists.values()], at: now() };
                    return snapshot;
                }
                if (seen.size === previous) throw failure('Music pagination made no progress');
                offset += pageSize;
            }
            throw failure('Music library scan limit exceeded');
        })();
        pending = task;
        try { return await task; } finally { if (pending === task) pending = null; }
    }
    // Rank the account's saved credits and look for new artists in the public catalogue.
    async function artistSuggestions(ctx, data) {
        ctx.check();
        if (suggestions?.source === data && now() - suggestions.at < 60000) return suggestions.value;
        const generation = libraryGeneration;
        const recommendedArtists = recommendArtists(protocol, data);
        const followed = new Set(data.artists.map(artist => artist.id));
        const tally = new Map();
        for (const track of data.tracks) {
            for (const credit of track.artists || []) {
                const id = typeof credit?.id === 'string' ? credit.id.trim() : '';
                const name = typeof credit?.name === 'string' ? credit.name.trim() : '';
                // A combined credit like "A/B" carries no id of its own, so its card could not be opened.
                if (!id || !name || followed.has(id)) continue;
                const row = tally.get(id) || { id, name, savedCount: 0 };
                row.savedCount += 1;
                tally.set(id, row);
            }
        }
        const candidates = [...tally.values()].sort((a, b) => b.savedCount - a.savedCount).slice(0, 24);
        let incomplete = false;
        const enriched = await Promise.all(candidates.map(async row => {
            try {
                const detail = await protocol.publicRequest('/music-metacontent-service/v2/service/artist/detail/byartistcode',
                    { artistCode: row.id, songNum: 1, albumNum: 1 }, new AbortController().signal);
                const raw = object(object(detail.artistInfoEx).artistInfo);
                const artist = artistOf(raw);
                return { ...row, name: artist?.name || row.name, coverUrl: artist?.coverUrl || '',
                    popularity: number(raw.collectTimes) ?? 0 };
            } catch { incomplete = true; return { ...row, coverUrl: '', popularity: 0 }; }
        }));
        const bySaved = [...enriched].sort((a, b) => b.savedCount - a.savedCount);
        const frequent = bySaved.slice(0, 10);
        // The popular page is for artists the account is not already hearing all the time: the ones the
        // first page took are left out, so the second page is a real discovery rather than a repeat.
        const taken = new Set(frequent.map(row => row.id));
        const popular = enriched.filter(row => row.popularity > 0 && !taken.has(row.id))
            .sort((a, b) => b.popularity - a.popularity).slice(0, 10);
        const discovery = await recommendedArtists;
        ctx.check();
        if (generation !== libraryGeneration) throw failure('Music library changed during refresh', 'unavailable');
        const value = { frequent, popular, ...discovery, ...(incomplete ? { partial: true } : {}) };
        if (snapshot === data && !value.partial) suggestions = { source: data, at: now(), value };
        return value;
    }

    // Recommendations assembled from the account's own Huawei data (Huawei exposes no
    // public recommendation endpoint to this client): hot songs of frequent/recommended
    // artists, excluding already-liked tracks, plus public hot playlists.
    async function recommendations(ctx) {
        const data = await library(ctx, false);
        const liked = new Set(data.tracks.map(track => track.id));
        let artistIds;
        try {
            const sug = await artistSuggestions(ctx, data);
            artistIds = [...(sug.frequent || []), ...(sug.recommended || []), ...(sug.popular || [])]
                .map(row => row.id).filter(Boolean);
        } catch { artistIds = []; }
        if (!artistIds.length) artistIds = data.artists.map(artist => artist.id).filter(Boolean);
        artistIds = [...new Set(artistIds)].slice(0, 6);
        const songs = new Map();
        await Promise.all(artistIds.map(async id => {
            try {
                const detail = await protocol.publicRequest('/music-metacontent-service/v2/service/artist/detail/byartistcode',
                    { artistCode: id, songNum: 10, albumNum: 1 }, new AbortController().signal);
                for (const row of arrayOf(object(detail.artistInfoEx).songSimpleInfos)) {
                    const track = trackOf(row);
                    if (track && !liked.has(track.id)) songs.set(track.id, track);
                }
            } catch { /* Keep the other artists when one page is unavailable. */ }
        }));
        let list = [...songs.values()];
        if (list.length < 10) {
            try {
                const hot = await protocol.publicRequest('/music-search-service/v10/service/fuzzysearch', {
                    contentType: '1', correct: '1', limit: '30', queryWord: '热门', start: '0',
                }, new AbortController().signal);
                for (const row of arrayOf(hot.songSimpleInfos)) {
                    const track = trackOf(row);
                    if (track && !liked.has(track.id) && !songs.has(track.id)) { songs.set(track.id, track); list.push(track); }
                }
            } catch { /* Keep any songs already collected above. */ }
        }
        // Stable daily shuffle so the page feels like daily picks, not a fixed chart.
        const day = Math.floor(now() / 86400000);
        list = list.map((track, i) => [((i + 1) * 2654435761 ^ day * 40503) >>> 0, track])
            .sort((a, b) => a[0] - b[0]).map(pair => pair[1]).slice(0, 30);
        let playlists = [];
        try {
            const found = await protocol.publicRequest('/music-search-service/v10/service/fuzzysearch', {
                contentType: '4', correct: '1', limit: '12', queryWord: '热门歌单', start: '0',
            }, new AbortController().signal);
            playlists = arrayOf(found.musicListSimpleInfos).map(playlistOf).filter(Boolean);
        } catch { /* Daily songs remain usable without public playlists. */ }
        ctx.check();
        return { songs: list, playlists };
    }
    async function resolve(ctx, id, quality = 'standard') {
        if (!['standard', 'lossless'].includes(quality)) throw failure('Unsupported Huawei quality', 'unsupported');
        const key = `${id}:${quality}`;
        const held = playback.get(key);
        if (held && now() - held.at < 60000) return held;
        let data;
        try {
            data = await ctx.request('/music-play-service/v3/service/file/bycontentcode', {
                contentCode: id, contentType: '1', qualityType: quality === 'lossless' ? '3' : '1',
            });
        } catch (error) {
            // 200002: taken down. 200004: the file is not served to this client at all (certain
            // partner-licensed tracks answer this at every quality).
            if (error?.resultCode === '200002') throw failure('Content is offline', 'not-playable');
            if (error?.resultCode === '200004') throw failure('Content file is not correct', 'not-playable');
            throw error;
        }
        if (!safeResourceURL(data.fileURL)) throw failure('Audio resource unavailable', 'not-playable');
        const codec = String(data.type || '').toLowerCase();
        // `type` can be the numeric content type, not a codec; verified resources also name their format in the path.
        const extension = new URL(data.fileURL).pathname.toLowerCase();
        const mime = /\bflac\b/.test(codec) || extension.endsWith('.flac') ? 'audio/flac'
            : /\bmp3\b|audio\/mpeg/.test(codec) || extension.endsWith('.mp3') ? 'audio/mpeg' : '';
        if (!mime) throw failure('Unsupported Huawei audio format', 'unsupported');
        const song = object(data.songInfo);
        // `contentID` lives in another id space than the `contentCode` we asked by (a favourite's code
        // resolves to a different contentID for many songs), so only the code can be compared.
        if (song.contentCode && song.contentCode !== id) throw failure('Playback song identity mismatch');
        const url = media.issue(data.fileURL, mime, key, () => {
            if (playback.get(key)?.url === url) playback.delete(key);
        });
        const value = { at: now(), url, quality: mime === 'audio/flac' ? 'lossless' : 'standard',
            track: trackOf({ ...song, contentID: id }), lyric: lyricOf(data) };
        ctx.check();
        playback.set(key, value);
        while (playback.size > 128) playback.delete(playback.keys().next().value);
        return value;
    }
    async function likedIn(ctx, contentType, id) {
        const query = new URLSearchParams({ contentType, contentID: id });
        const data = await ctx.request(`/music-userbehavior-service/v1/service/favorite/simple/exist?${query}`, null, 'GET');
        if (!['0', '1', 0, 1].includes(data.exist)) throw failure('Unknown favorite state');
        return String(data.exist) === '1';
    }
    const liked = (ctx, id) => likedIn(ctx, '1', id);
    const albumLiked = (ctx, id) => likedIn(ctx, '2', id);
    async function execute(operation, params) {
        // Search reads the public catalogue, so it is answered before any account is required.
        if (operation === 'search') {
            const queryWord = queryOf(params.query);
            const { offset, limit } = pageParams(params);
            const data = await protocol.publicRequest('/music-search-service/v10/service/fuzzysearch', {
                contentType: '1', correct: '1', limit: String(limit), queryWord, start: String(offset),
            }, new AbortController().signal);
            // A search with no hits may leave the field out altogether; an empty page is not an error.
            const rows = data.songSimpleInfos == null ? [] : arrayOf(data.songSimpleInfos);
            if (rows.length > limit) throw failure('Search page exceeds requested size');
            const tracks = rows.map(trackOf);
            if (tracks.some(track => !track)) throw failure('Search song metadata missing');
            const total = number(data.totalNum);
            const nextOffset = offset + tracks.length;
            // `hasNextPage` comes as a boolean or as "true"/"1"; without it, count what the provider says it has.
            const flag = data.hasNextPage;
            const hasMore = flag === undefined || flag === null
                ? total !== undefined ? tracks.length > 0 && nextOffset < total : tracks.length === limit
                : [true, 1, 'true', '1'].includes(flag) && tracks.length > 0;
            return { items: tracks, total, nextOffset, hasMore };
        }
        // The same search service, asked for albums (2), artists (3) or playlists (4) instead of songs.
        const plan = catalogSearches[operation];
        if (plan) {
            const queryWord = queryOf(params.query);
            const { offset, limit } = pageParams(params);
            const data = await protocol.publicRequest('/music-search-service/v10/service/fuzzysearch', {
                contentType: plan.type, correct: '1', limit: String(limit), queryWord, start: String(offset),
            }, new AbortController().signal);
            const rows = data[plan.field] == null ? [] : arrayOf(data[plan.field]);
            if (rows.length > limit) throw failure('Search page exceeds requested size');
            const items = rows.map(plan.pick);
            if (items.some(item => !item)) throw failure(plan.missing);
            const total = number(data.totalNum);
            const nextOffset = offset + items.length;
            const flag = data.hasNextPage;
            const hasMore = flag === undefined || flag === null
                ? total !== undefined ? items.length > 0 && nextOffset < total : items.length === limit
                : [true, 1, 'true', '1'].includes(flag) && items.length > 0;
            return { items, total, nextOffset, hasMore };
        }
        // Album and artist pages are public too; they share the anonymous reads above.
        if (operation === 'album_detail') {
            const id = idOf(params.id);
            const { offset, limit } = pageParams(params);
            const query = new URLSearchParams({ albumCode: id, start: String(offset), limit: String(limit) });
            const data = await protocol.publicRequest(
                `/music-metacontent-service/v1/service/album/detail/byalbumcode?${query}`,
                null, new AbortController().signal, 'GET');
            const detail = object(data.albumInfoEx);
            const album = albumOf(detail.albumInfo);
            if (!album) throw failure('Album metadata missing');
            const rows = detail.songSimpleInfos == null ? [] : arrayOf(detail.songSimpleInfos);
            if (rows.length > limit) throw failure('Album page exceeds requested size');
            const tracks = rows.map(trackOf);
            if (tracks.some(track => !track)) throw failure('Album song metadata missing');
            const nextOffset = offset + tracks.length;
            const total = number(album.trackCount);
            return { album, items: tracks, total, nextOffset,
                hasMore: total !== undefined ? tracks.length > 0 && nextOffset < total : tracks.length === limit };
        }
        if (operation === 'artist_detail') {
            const id = idOf(params.id);
            // The endpoint requires both counts to be at least one and has no page offset of its own.
            const data = await protocol.publicRequest('/music-metacontent-service/v2/service/artist/detail/byartistcode',
                { artistCode: id, songNum: countOf(params.songs, 50, 20), albumNum: countOf(params.albums, 50, 20) },
                new AbortController().signal);
            const detail = object(data.artistInfoEx);
            const artist = artistOf(detail.artistInfo);
            if (!artist) throw failure('Artist metadata missing');
            const tracks = (detail.songSimpleInfos == null ? [] : arrayOf(detail.songSimpleInfos)).map(trackOf);
            const albums = (detail.albumSimpleInfos == null ? [] : arrayOf(detail.albumSimpleInfos)).map(albumOf);
            if (tracks.some(track => !track) || albums.some(item => !item)) throw failure('Artist page metadata missing');
            return { artist, items: tracks, albums };
        }
        // A public list the search box found belongs to nobody, so it reads before any account is
        // required: the same endpoint the account's collected lists use, asked without a token.
        if (operation === 'playlist_tracks' && params.kind === 'public') {
            const { offset, limit } = pageParams(params);
            const pageLimit = Math.min(limit, 30);
            const data = await protocol.publicRequest('/music-operation-service/v2/service/musiclist/detail/bymusiclistid', {
                musicListID: idOf(params.id), copyrightSwitch: '1', start: offset, limit: String(pageLimit),
            }, new AbortController().signal);
            const rows = arrayOf(data.musicListInfoEx?.songSimpleInfos);
            if (rows.length > pageLimit) throw failure('Playlist page exceeds requested size');
            const tracks = rows.map(trackOf);
            if (tracks.some(track => !track)) throw failure('Playlist song metadata missing');
            return { items: tracks, nextOffset: offset + rows.length, hasMore: rows.length === pageLimit };
        }
        const ctx = context();
        if (operation === 'library') return library(ctx, params.refresh === true);
        // Artists that come from the account's own saved songs: the followed list is not the whole story.
        if (operation === 'artist_suggestions') return artistSuggestions(ctx, await library(ctx, false));
        if (operation === 'recommendations') return recommendations(ctx);
        if (operation === 'like_set') {
            const id = idOf(params.id);
            if (typeof params.liked !== 'boolean') throw failure('Invalid favorite target');
            const task = writes.catch(() => {}).then(async () => {
                ctx.check();
                try {
                    if (await liked(ctx, id) !== params.liked) {
                        let writeError;
                        try { await ctx.request(`/music-userbehavior-service/v1/service/favorite/${params.liked ? 'create' : 'delete'}`,
                            { contentType: '1', contentID: id }); } catch (error) { writeError = error; }
                        ctx.check();
                        if (await liked(ctx, id) !== params.liked) throw writeError || failure('Favorite change was not confirmed');
                    }
                    return null;
                } finally { libraryGeneration++; snapshot = null; pending = null; suggestions = null; }
            });
            writes = task; return task;
        }
        // An empty own playlist: Huawei accepts `songCodes: []`, verified against a real account.
        if (operation === 'playlist_create') {
            const name = nameOf(params.name, 60);
            const task = writes.catch(() => {}).then(async () => {
                ctx.check();
                const data = await ctx.request('/music-userbehavior-service/v1/service/playlist/create', {
                    createTime: stamp(), playListName: name, songCodes: [], shareFlag: '0',
                });
                ctx.check();
                libraryGeneration++; snapshot = null; pending = null; suggestions = null;
                return { id: idOf(String(data.playListID ?? '')), name, kind: 'owned' };
            });
            writes = task; return task;
        }
        // Saving an album to the account: content type 2 is Huawei's album favourite (type 8 answers
        // 110020 "Current content type does not support favorites!").
        if (operation === 'album_like') {
            const id = idOf(params.id);
            if (typeof params.liked !== 'boolean') throw failure('Invalid favorite target');
            const task = writes.catch(() => {}).then(async () => {
                ctx.check();
                try {
                    if (await albumLiked(ctx, id) !== params.liked) {
                        let writeError;
                        try { await ctx.request(`/music-userbehavior-service/v1/service/favorite/${params.liked ? 'create' : 'delete'}`,
                            { contentType: '2', contentID: id }); } catch (error) { writeError = error; }
                        ctx.check();
                        if (await albumLiked(ctx, id) !== params.liked) throw writeError || failure('Favorite change was not confirmed');
                    }
                    return null;
                } finally { libraryGeneration++; snapshot = null; pending = null; suggestions = null; }
            });
            writes = task; return task;
        }
        if (operation === 'album_liked') return albumLiked(ctx, idOf(params.id));
        const id = idOf(params.id);
        if (operation === 'like_status') return liked(ctx, id);
        if (['audio', 'song_detail', 'lyrics'].includes(operation)) {
            const value = await resolve(ctx, id, operation === 'audio' ? params.quality : 'standard');
            if (operation === 'audio') return { url: value.url, quality: value.quality, fetchedAt: value.at, expiresAt: value.at + 60000 };
            if (operation === 'song_detail') return value.track || snapshot?.tracks.find(track => track.id === id) || null;
            if (value.lyric.text) return value.lyric.text;
            if (!value.lyric.url) return '';
            try { const lyrics = await media.lyrics(value.lyric.url); ctx.check(); return lyrics; }
            catch { throw failure('Huawei lyrics unavailable', 'network'); }
        }
        if (operation === 'playlist_tracks') {
            const { offset, limit } = pageParams(params);
            let rows;
            let pageLimit;
            if (params.kind === 'owned') {
                // This endpoint returns the whole owned list and ignores start/limit; slice it locally.
                let held = ownedPlaylists.get(id);
                if (!held || offset === 0 || now() - held.at >= 60000) {
                    const query = new URLSearchParams({ playListID: id, start: '0', limit: '50' });
                    const detail = (await ctx.request(`/music-userbehavior-service/v1/service/playlist/detail/all?${query}`, null, 'GET')).playListInfoEx;
                    const all = arrayOf(detail?.playListSongInfoList).map(trackOf);
                    if (all.some(track => !track) || (number(detail?.playListInfo?.totalCount) ?? 0) > all.length) throw failure('Owned playlist response incomplete');
                    held = { at: now(), tracks: all }; ownedPlaylists.set(id, held);
                    while (ownedPlaylists.size > 32) ownedPlaylists.delete(ownedPlaylists.keys().next().value);
                }
                return { items: held.tracks.slice(offset, offset + limit), total: held.tracks.length,
                    nextOffset: Math.min(held.tracks.length, offset + limit), hasMore: offset + limit < held.tracks.length };
            } else if (params.kind === 'collected') {
                // The public route caps pages at 30 even when the caller requests 50 or 1000.
                pageLimit = Math.min(limit, 30);
                rows = arrayOf((await ctx.request('/music-operation-service/v2/service/musiclist/detail/bymusiclistid', {
                    musicListID: id, copyrightSwitch: '1', start: offset, limit: String(pageLimit),
                })).musicListInfoEx?.songSimpleInfos);
            } else throw failure('Unsupported Huawei playlist type', 'unsupported');
            if (rows.length > pageLimit) throw failure('Playlist page exceeds requested size');
            const tracks = rows.map(trackOf);
            if (tracks.some(track => !track)) throw failure('Playlist song metadata missing');
            return { items: tracks, nextOffset: offset + rows.length, hasMore: rows.length === pageLimit };
        }
        throw failure('Unsupported music operation', 'unsupported');
    }
    return { execute, reset, sessionStatus };
}
module.exports = { createMusicApi };
