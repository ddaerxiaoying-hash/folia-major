// Run after sources:build for a local stage-four preview only. No catalogue or library permissions.
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname, '../../dist-mods/huawei');
const manifest = path.join(dir, 'mod.json');
const mod = JSON.parse(fs.readFileSync(manifest, 'utf8'));
if (mod.id !== 'huawei' || !['client.mjs', 'preview.mjs'].includes(mod.client)) throw new Error('Unexpected preview target');

function registerPreview(folium) {
    const samples = [
        ['1066775', '夜曲', '周杰伦'],
        ['1092974', '晴天', '周杰伦'],
        ['18814113', '海阔天空', 'BEYOND'],
        ['6510211', '光年之外', 'G.E.M.邓紫棋'],
    ];
    for (const [id, title, artist] of samples) {
        folium.registries.commands.register({
            id: 'trial-' + id,
            label: { 'zh-CN': '华为试听 · ' + title + ' — ' + artist, en: 'Huawei · ' + title + ' — ' + artist,
                in: 'Huawei · ' + title + ' — ' + artist, vi: 'Huawei · ' + title + ' — ' + artist },
            keywords: ['华为', '试听', 'Huawei', title],
            async run() {
                const [result] = await folium.omni.resolveSongs([{ source: 'huawei', id }]);
                if (result.status === 'found' && await folium.playback.playSong(result.song)) return title;
                return folium.i18n.text('unavailable');
            },
        });
    }
}

fs.writeFileSync(path.join(dir, 'preview.mjs'), [
    "import activate from './client.mjs';",
    registerPreview.toString(),
    'export default function preview(folium) { activate(folium); registerPreview(folium); }',
].join('\n'));
mod.client = 'preview.mjs';
mod.permissions = ['playback.control'];
fs.writeFileSync(manifest, JSON.stringify(mod, null, 2));
