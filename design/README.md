# 设计文件

这里是设计稿的源文件快照，和 claude.ai 上的线上版本逐字节一致（2026-12-15）。线上版本仍是唯一的编辑入口；改了线上的设计后，记得同步回这里。

| 目录 | 内容 | 线上地址 |
|---|---|---|
| `spec/functional-spec.md` | 功能文档（所有功能点、商业化、后台、技术选型） | claude.ai/artifact/L4oQMmQYU2yRmWB54xXoMg |
| `design-system/` | 设计规范：`tokens.json`（颜色、字号、间距、圆角、尺寸）、`design-system.json`、组件包（`components/bundle.js`、`bundle.css`）、图标与徽章素材、`README.md` 规范说明 | 设计规范 artifact `60446122-6aa3-4c97-a19b-6c235cf20e6d` |
| `main-canvas/` | 主画布：所有页面的深色 / 浅色、移动端 / 桌面端、各种状态与骨架屏，共 486 个画板（`*.dc.html`），`canvas.json` 是画板排布 | claude.ai/code/artifact/24542ea6-5fcf-4ad0-b592-ff395e2c1104 |
| `drama-canvas/` | 短剧画布：短剧频道、详情、付费解锁、管理、后台等 78 个画板 | claude.ai/code/artifact/fcf66771-1057-400e-af7a-17b31c30040f |

## 怎么用

- 看效果：打开上面的线上地址。`*.dc.html` 依赖画布运行时，直接用浏览器打开单个文件不会完整渲染。
- 写代码时对照：每个画板是普通 HTML，结构、文案、间距都能直接读。文件名就是页面名，`Light` 后缀是浅色版，`Mobile` 是移动端，`Sk` 前缀是骨架屏。
- 颜色和尺寸以 `design-system/tokens.json` 为准；代码里的 `packages/ui/src/tokens.css` 由它生成。

## 已知过时的画板

短剧画布里的「新建一集」「生成中」「生成失败」（`DramaEpisodeNew*`、`DramaEpisodeGenerating*`、`DramaEpisodeFailed*`）是按“在本平台生成短剧”画的。现在的方案是外部平台通过 OIDC 授权后把成片投递回来，这三组需要重画。
