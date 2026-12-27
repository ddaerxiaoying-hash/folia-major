const { arrayOf, artistOf, trackOf } = require('./normalize.cjs');

// Find new artists in Huawei's public playlists. Account data is only used locally to exclude known artists.
const discoveryQueries = ['华语流行', '流行热歌', '新歌速递'];

async function recommendArtists(protocol, library) {
    const known = new Set(library.artists.map(artist => artist.id));
    for (const track of library.tracks) {
        for (const artist of track.artists || []) known.add(artist.id);
    }
    // Each stage gets its own deadline so one timeout cannot invalidate successful candidates.
    const searchDeadline = AbortSignal.timeout(2500);
    const found = await Promise.allSettled(discoveryQueries.map(async queryWord => {
        const result = await protocol.publicRequest('/music-search-service/v10/service/fuzzysearch', {
            contentType: '4', correct: '1', limit: '2', queryWord, start: '0',
        }, searchDeadline);
        return arrayOf(result.musicListSimpleInfos)
            .filter(row => row?.contentType === '4' && typeof row.contentID === 'string' && row.contentID)
            .slice(0, 2).map(row => row.contentID);
    }));
    const lists = new Set(found.flatMap(result => result.status === 'fulfilled' ? result.value : []));
    const playlistDeadline = AbortSignal.timeout(2500);
    const pages = await Promise.allSettled([...lists].map(async musicListID => {
        const result = await protocol.publicRequest('/music-operation-service/v2/service/musiclist/detail/bymusiclistid', {
            musicListID, copyrightSwitch: '1', start: 0, limit: '12',
        }, playlistDeadline);
        return result.musicListInfoEx?.songSimpleInfos || [];
    }));
    const candidates = new Map();
    for (const page of pages) {
        if (page.status !== 'fulfilled' || !Array.isArray(page.value)) continue;
        for (const raw of page.value.slice(0, 12)) {
            for (const artist of trackOf(raw)?.artists || []) {
                if (artist.id && !known.has(artist.id)) candidates.set(artist.id, artist);
            }
        }
    }
    const artistDeadline = AbortSignal.timeout(2500);
    const artists = await Promise.allSettled([...candidates.values()].slice(0, 12).map(async candidate => {
        const detail = await protocol.publicRequest('/music-metacontent-service/v2/service/artist/detail/byartistcode', {
            artistCode: candidate.id, songNum: 1, albumNum: 1,
        }, artistDeadline);
        const artist = artistOf(detail.artistInfoEx?.artistInfo);
        return artist?.id === candidate.id ? artist : null;
    }));
    const recommended = artists.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []).slice(0, 10);
    const partial = !recommended.length && [found, pages, artists].some(results =>
        results.some(result => result.status === 'rejected'));
    return { recommended, ...(partial ? { partial: true } : {}) };
}

module.exports = { recommendArtists };
