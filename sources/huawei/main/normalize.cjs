const { failure } = require('./auth.cjs');

// Only bounded metadata leaves the protocol layer; raw provider objects and resource credentials do not.
const text = (...values) => values.find(value => typeof value === 'string' && value.trim())?.trim() || '';
function safeResourceURL(raw) {
    try {
        const url = new URL(raw);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port
            && ['.dbankcdn.cn', '.tingmall.com', '.kuke.com'].some(suffix => url.hostname.endsWith(suffix));
    } catch { return false; }
}
const object = value => {
    if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return {}; } }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
};
const number = value => value !== '' && value != null && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : undefined;
const coverOf = raw => [raw?.picture?.bigImgURL, raw?.picture?.middleImgURL, raw?.picture?.smallImgURL, raw?.coverUrl, raw?.cover].find(safeResourceURL) || '';
function trackOf(value) {
    const raw = object(value);
    const id = text(raw.contentID, raw.contentId, raw.songCode);
    const name = text(raw.contentName, raw.songName);
    if (!id || !name) return null;
    let artists = Array.isArray(raw.artistNamePairs) ? raw.artistNamePairs.flatMap(pair => {
        const name = text(pair?.artistName, pair?.name);
        return name ? [{ id: text(pair.artistID, pair.id), name }] : [];
    }) : [];
    if (!artists.length && text(raw.artistName, raw.singerName)) artists = [{
        id: Array.isArray(raw.artistID) && raw.artistID.length === 1 ? text(raw.artistID[0]) : '',
        name: text(raw.artistName, raw.singerName),
    }];
    const album = object(raw.albumNamePair);
    const extra = object(raw.contentExInfo);
    const files = Array.isArray(extra.completeFileInfos) ? extra.completeFileInfos : Object.values(object(extra.completeFileInfos));
    const fileDurations = files.map(file => number(object(file).duration));
    const listedFiles = Array.isArray(extra.fileInfos) ? extra.fileInfos : [];
    const duration = number(raw.duration) ?? fileDurations.find(value => value !== undefined)
        ?? listedFiles.map(file => number(file?.duration)).find(value => value !== undefined) ?? 0;
    return { id, name, artists, album: { id: text(raw.albumID, raw.albumId, album.id, album.albumID),
        name: text(raw.albumName, album.name, album.albumName, extra.albumName), coverUrl: coverOf(raw) }, durationMs: duration * 1000 };
}
function playlistOf(value) {
    const raw = object(value);
    const kind = Number(raw.contentType);
    const id = text(raw.contentID);
    if (![4, 5].includes(kind) || !id || !text(raw.contentName)) return null;
    return { id, name: text(raw.contentName), kind: kind === 5 ? 'owned' : 'collected',
        coverUrl: coverOf(raw), description: text(raw.listDesc, raw.description), trackCount: number(raw.totalCount) };
}
function releaseTime(raw) {
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$/.exec(String(raw ?? '').trim());
    if (!match) return undefined;
    const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
    const at = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    return Number.isFinite(at) ? at : undefined;
}
// An album summary, as search, album detail and an artist's album list each spell it.
function albumOf(value) {
    const raw = object(value);
    const id = text(raw.contentID, raw.albumID, raw.albumCode);
    const name = text(raw.contentName, raw.albumName);
    if (!id || !name) return null;
    const artists = Array.isArray(raw.artistSimpleInfos) ? raw.artistSimpleInfos.flatMap(item => {
        const artist = object(item);
        const artistName = text(artist.artistName, artist.contentName);
        return artistName ? [{ id: text(artist.artistID, artist.contentID), name: artistName }] : [];
    }) : [];
    if (!artists.length && text(raw.artistName)) artists.push({ id: '', name: text(raw.artistName) });
    return { id, name, coverUrl: coverOf(raw), description: text(raw.description),
        trackCount: number(raw.totalCount), publishedAt: releaseTime(raw.releaseDate), artists };
}
// An artist summary; the detail endpoint adds the counts of what the account can see.
function artistOf(value) {
    const raw = object(value);
    const id = text(raw.contentID, raw.artistID, raw.artistCode);
    const name = text(raw.contentName, raw.artistName);
    if (!id || !name) return null;
    return { id, name, coverUrl: coverOf(raw), description: text(raw.description),
        songCount: number(raw.songNum), albumCount: number(raw.albumNum) };
}
function arrayOf(value) {
    if (!Array.isArray(value)) throw failure('Music list response missing');
    return value;
}
function idOf(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\r\n]/.test(value)) throw failure('Invalid music ID');
    return value;
}
function queryOf(value) {
    const query = typeof value === 'string' ? value.trim() : '';
    // The provider counts runes, not UTF-16 units, and rejects anything longer than 80.
    if (!query || [...query].length > 80 || /[\u0000-\u001f\u007f]/.test(query)) throw failure('Invalid search keyword');
    return query;
}
function nameOf(value, max = 60) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || [...name].length > max || /[\u0000-\u001f\u007f]/.test(name)) throw failure('Invalid name');
    return name;
}
function countOf(value, max = 50, fallback = 20) {
    if (value === undefined || value === null) return fallback;
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count < 1) throw failure('Invalid list size');
    return Math.min(count, max);
}
function pageParams(params) {
    const offset = params.offset ?? 0;
    const limit = params.limit ?? 50;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 50000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw failure('Invalid music pagination');
    return { offset, limit: Math.min(limit, 50) };
}
function lyricOf(value, depth = 0) {
    if (depth > 4) return {};
    if (typeof value === 'string') {
        if (safeResourceURL(value)) return { url: value };
        if (value.length > 512 * 1024) return {};
        try { return lyricOf(JSON.parse(value), depth + 1); }
        catch { return /\[\d+:\d+/.test(value) ? { text: value } : {}; }
    }
    const raw = object(value);
    for (const key of ['lyricAddress', 'lyricAddres', 'lineByLineLyric', 'lyric', 'lyrics', 'contentExInfo', 'songInfo']) {
        const found = lyricOf(raw[key], depth + 1);
        if (found.url || found.text) return found;
    }
    return {};
}
module.exports = { safeResourceURL, object, number, trackOf, albumOf, artistOf, playlistOf, arrayOf, idOf, countOf, nameOf, pageParams, queryOf, lyricOf };
