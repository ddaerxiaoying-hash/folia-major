const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),assert=require("node:assert/strict");
module.exports.default=async function(ctx){
 const root=ctx.packager.projectDir;
 const load=f=>fs.readFileSync(path.join(root,f));
 const hash=f=>crypto.createHash('sha256').update(load(f)).digest('hex');
 for (const f of ["beat_this-wgsl.bin","htdemucs-wgsl.bin"])assert(load('shared/modelManifest.json').toString().includes(hash('models/'+f)));
 assert.equal(hash('build/ffmpeg/win-x64/ffmpeg.exe'),'fd22c27a36d3b4b5f4c064297301551168b88253baaeb2321bea7b09cb79d7e0');
 for(const f of ['build/steam-audio/win-x64/phonon.dll','build/folia-wallpaper-helper.exe','build/mnn/win-x64/folia_mnn.dll','build/apple-music-native/windows/FoliaAppleMusicCompanion.exe','dist/assets/main-CCj_RP96.js'])assert(load(f).length>0);
 assert.equal(JSON.parse(load('dist-mods/huawei/mod.json')).main,'index.cjs');
 assert.equal(JSON.parse(load('dist-mods/huawei/build.json')).fingerprint,'1e536d355fd9449b');
 console.log('Local preflight OK');
};
