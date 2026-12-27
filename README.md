# Folia 0.8.6 华为音乐定制版

在 Folia 桌面播放器中登录华为音乐，听歌、查看歌词、管理收藏和歌单。

**[从 GitHub 下载华为定制版 · Windows x64](https://github.com/ddaerxiaoying-hash/folia-major/releases/download/v0.8.6-huawei/Folia-Huawei-0.8.6-Windows-x64.zip)** · **[百度网盘备用下载](https://pan.baidu.com/s/1_leaR3KW6MvyXsjXqGe8UA?pwd=ddae)**　提取码 `ddae`

`Folia-Huawei-0.8.6-Windows-x64.zip` · 约 275 MiB · 安装器未签名

[English](README.en.md) · [构建说明](docs/huawei-edition.md) · [华为音源说明](sources/huawei/README.md)

## 安装与登录

1. 任选上方一个链接下载安装压缩包并解压。GitHub 的 **Code → Download ZIP** 只提供源码。
2. 如果已安装 Folia，请先备份用户数据并完全退出。定制版与原版共用应用标识和数据目录，安装可能覆盖原版。
3. 运行解压后的安装程序，启动 Folia，在设置中启用「华为音乐」音源，用自己的账号扫码登录。

<details>
<summary>校验下载的 ZIP 文件</summary>

在下载目录打开 PowerShell，运行以下命令。

```powershell
Get-FileHash .\Folia-Huawei-0.8.6-Windows-x64.zip -Algorithm SHA256
```

本次发布的压缩包 SHA-256 为 `3B8D0C5AC8930DC9066D23393F2922977A83B4510D45011577A825139A25AF4B`。如果结果不一致，请勿运行安装程序。

</details>

## 华为音乐功能

- **播放与搜索**　搜索歌曲、歌手、专辑和歌单，支持标准及无损播放、行级歌词和登录状态恢复。曲目和音质取决于账号权限与地区。
- **书库与收藏**　查看自建和收藏的歌单，收藏或取消收藏歌曲与专辑。按 `Ctrl+K` 选择「新建歌单」可创建空歌单。
- **发现歌手**　按「已关注」「常听」「热门」「推荐」浏览歌手。常听根据收藏曲目估算。
- **每日推荐**　定制版根据收藏、歌手热门曲目和公开歌单生成推荐，独立于华为官方推荐服务。

当前暂不支持编辑普通歌单曲目或上报播放历史。

## 项目来源与许可

本版由 [ddaerxiaoying-hash](https://github.com/ddaerxiaoying-hash) 基于原作者 [chthollyphile](https://github.com/chthollyphile) 和社区贡献者开发的 [Folia v0.8.6](https://github.com/chthollyphile/folia-major/tree/v0.8.6) 二次开发。感谢[原项目](https://github.com/chthollyphile/folia-major)的所有贡献者。本版由社区独立维护，未经 Folia 官方或华为背书。

本仓库的 `huawei-0.8.6` 分支提供源码和文档，安装包通过 [GitHub Releases](https://github.com/ddaerxiaoying-hash/folia-major/releases/tag/v0.8.6-huawei) 和百度网盘分发。发布内容不含个人账号凭据或单独授权的笔顺模型权重。代码沿用 [GNU AGPL-3.0](LICENSE)，第三方组件和资源遵循各自许可。
