# 华为音乐定制版 · 开发与构建

本分支基于 [chthollyphile/folia-major v0.8.6](https://github.com/chthollyphile/folia-major/releases/tag/v0.8.6) 二次开发。源代码沿用 [AGPL-3.0](../LICENSE)。修改范围和使用限制见[定制版说明](../README.md)及[音源说明](../sources/huawei/README.md)。

## 开发环境

在 Windows x64 上使用 Git、Node.js 24 和 npm。先进入仓库根目录。源码压缩包已包含对应版本的源文件，直接从安装依赖开始即可。

```powershell
git clone --branch huawei-0.8.6 --single-branch https://github.com/ddaerxiaoying-hash/folia-major.git
Set-Location folia-major
npm.cmd ci
npm.cmd run sources:build
npm.cmd run typecheck
node node_modules/vitest/vitest.mjs run -c vitest.config.ts test/unit/huawei test/formal/huaweiSession.model.test.ts test/formal/huaweiLibrary.model.test.ts test/unit/sources/sourcePackaging.test.ts
```

## 桌面版前端和音源

```powershell
$env:ELECTRON='true'
$env:ELECTRON_DEV='false'
node node_modules/vite/bin/vite.js build
$qa = Join-Path $env:TEMP ("folia-huawei-" + [guid]::NewGuid())
node_modules/.bin/electron.cmd "--user-data-dir=$qa" .
```

音源输出在 `dist-mods/huawei`，前端输出在 `dist`。通过设置中的音源管理启用华为音乐，使用自己的账号扫码。个人资料目录、临时日志、备份和手工验收入口不属于源码发布内容。

## Windows x64 安装器

需要 Visual Studio 的 C++、.NET Framework 4.8 桌面构建工具、CMake、Rust 和 WebView2 SDK。Windows 辅助程序的源码位于 `packaging/windows/wallpaper-helper` 和 `sources/appleMusic/native/windows`。FFmpeg、MNN 与 Steam Audio 的版本和准备逻辑见 `packaging/ffmpeg`、`build/buildMnnRuntime.mjs` 和 `build/fetchSteamAudio.mjs`。本次构建沿用 0.7.25 的壁纸辅助程序和相同版本的 FFmpeg、MNN 运行库，随附源码包另含该版壁纸辅助程序源码。Apple Music 辅助程序按项目指定的 WebView2 版本编译。

仅在具备分发许可的依赖已备齐的环境中打包。笔顺模型有单独授权，不随本定制版分发。普通开发和上面的音源测试不需要这些权重。请勿将上游官方发布流程当成社区版本的发布授权。

本次本地安装器使用 Electron Builder 的 Windows x64 NSIS 目标，更新通道设为 `internal`，禁用自动发布。构建检查器只验证已准备好的桌面运行库、两份音频分析模型和当前构建产物。对应源码包的 `packaging-notes` 附有本次使用的预检脚本。请先按上面的命令生成音源和前端，并核对依赖、入口文件名及源码指纹，再在源码目录运行以下命令。

```powershell
node node_modules/electron-builder/cli.js --win nsis --x64 --publish never -c.extraMetadata.foliaReleaseChannel=internal -c.beforePack=./packaging-notes/local-preflight.cjs
```

本地说明中的检查器针对本次构建固定了产物标识，前端或音源有改动时应重新核实。安装压缩包作为 [GitHub Release 附件](https://github.com/ddaerxiaoying-hash/folia-major/releases/tag/v0.8.6-huawei) 单独分发，不纳入 Git 源码历史。安装器沿用 Folia 的应用标识和用户数据位置，已有官方版时先备份并退出，避免覆盖未保存的设置。
