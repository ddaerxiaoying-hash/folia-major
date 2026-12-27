# 华为音乐

Folia 0.8.6 的桌面内置音源，使用 Folium 2.6 接口和 Node 内置模块，无第三方运行依赖。

- 支持扫码授权、账号恢复、标准及无损播放、行级歌词。
- 可以搜索歌曲、专辑、歌手和歌单，公开歌单支持匿名浏览。
- 推荐页结合账号收藏、歌手热门曲目和公开歌单生成每日候选，排除已喜欢的歌曲，不代表华为官方推荐。
- 登录后可以查看自建和收藏的歌单、喜欢的歌曲、收藏的专辑和歌手。书库歌手页按已关注、常听、热门和推荐区分来源。常听按收藏曲目中歌手出现的次数估算。
- 支持收藏和取消收藏歌曲、专辑。在华为账号下按 Ctrl+K，选择“新建歌单”可创建空歌单。暂不提供普通歌单的曲目编辑或播放历史上报。

旧会话沿用当前用户目录中的 huawei-music-auth.json，存储键 HUAWEI_MUSIC_SESSION_V1。凭据仅在主进程使用。授权窗口使用一次性内存分区。退出登录会清理会话和媒体地址。

开发时运行 `npm run sources:build` 和 `npm run typecheck`，使用 `npx vitest run test/unit/huawei test/formal/huaweiSession.model.test.ts` 验证。写入验收使用独立用户目录和模拟账号。第四阶段的 `test/manual/huawei-preview.cjs` 仅供本地预览，不随音源发布。
