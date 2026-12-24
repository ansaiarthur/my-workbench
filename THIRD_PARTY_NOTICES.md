# THIRD_PARTY_NOTICES · 第三方代码与许可清单

> 工程优化任务书 · 执行原则第 13 条：修改或引用 `assets/js/foliate/` 等上游代码时，
> 必须固化版本号、来源与本地裁剪差异，不得静默丢失 LICENSE。
> 本文是这份固化清单（阶段 0 建立）。**下次升级任何第三方文件时，请先更新本表再提交。**

## 1. 总览

| 组件 | 位置 | 版本 / 快照 | 上游来源 | 许可证 | 许可证文件 |
|---|---|---|---|---|---|
| foliate-js | `assets/js/foliate/`（16 个顶层 `.js`） | 2026-12-04 随初始提交 `8a2d098` 引入；**上游 commit 未记录**（见 §3 缺口） | https://github.com/johnfactotum/foliate-js | MIT（Copyright (c) 2022 John Factotum） | `assets/js/foliate/LICENSE`（随库保留，未改动） |
| fflate（经 foliate 随附） | `assets/js/foliate/vendor/fflate.js` | 压缩单文件，版本号未记录（无文件头） | https://github.com/101arrowz/fflate | MIT | `assets/js/foliate/vendor/LICENSE.fflate.txt`（2026-12-24 从上游 LICENSE 补录） |
| zip.js（经 foliate 随附） | `assets/js/foliate/vendor/zip.js` | 压缩单文件，版本号未记录（无文件头） | https://github.com/gildas-lormeau/zip.js | BSD-3-Clause（Copyright (c) 2023, Gildas Lormeau） | `assets/js/foliate/vendor/LICENSE.zip.js.txt`（2026-12-24 从上游 LICENSE 补录） |

其余 `assets/js/**`（含 `lib/`、`views/`、`shell/`）均为本项目自有代码，`package.json` 的 `license` 为 MIT。
`node_modules/` 下的依赖（electron、electron-builder、electron-updater 及其传递依赖）按各自包内 LICENSE 分发，不随源码入库。

## 2. 本地裁剪 / 修改差异（foliate-js）

上游 foliate-js 是「整个仓库」形式分发（含阅读器、词典、TTS、PDF、MOBI、FB2、漫画等），本项目只保留了运行 EPUB 阅读器所需的一部分：

**保留的文件（`assets/js/foliate/`）**

```
comic-book.js  dict.js  epub.js  epubcfi.js  fb2.js  fixed-layout.js  footnotes.js
mobi.js  overlayer.js  paginator.js  progress.js  search.js  text-walker.js
uri-template.js  view.js  LICENSE  vendor/fflate.js  vendor/zip.js
```

**已知的裁剪（按 README / 开发总文档与代码现状核对）**

| 差异 | 说明 | 证据 |
|---|---|---|
| 删除 `tts.js` | 不提供朗读（TTS）能力 | `assets/js/foliate/tts.js` 不存在；README「已裁剪 TTS」 |
| `view.js` 去掉 `initTTS` | 同上，入口不再初始化 TTS | `assets/js/foliate/view.js` 中已无 `tts`/`initTTS` 引用 |
| 未随库分发 `pdf.js` | PDF 支持裁剪；`view.js` 的 `else if (await isPDF(file))` 分支仍保留 `await import('./pdf.js')`（仅当用户拖入 PDF 时才会走到，EPUB 路径不受影响；`tools/check-build.mjs` 将这条记为「已知裁剪」，不算构建失败） | `assets/js/foliate/view.js:107` |
| 其余未列出的上游文件（如 `core/`、`epubcfi` 之外的工具） | 未引入 | `assets/js/foliate/` 文件清单 |

> 注：由于引入时没有记录上游 commit，无法逐行 diff 证明上表之外是否还有本地改动。
> 后续升级前应先固定一个上游 tag/commit，再用 diff 生成本节。**见 §3 缺口 1。**

## 3. 已知缺口（如实记录，不假装已解决）

1. **foliate-js 上游版本号 / commit 未记录**：只知随 2026-12-04 初始提交 `8a2d098` 引入，无上游 commit/tag。下次升级时必须在提交信息与本文件同时写明新旧 commit。
2. **`vendor/fflate.js`、`vendor/zip.js` 的版本号未记录**：两个文件是压缩产物、无文件头版本号。许可证原文已于 2026-12-24 从上游仓库补录到 `vendor/LICENSE.*.txt`；版本号待下次升级时确认。
3. 本清单是阶段 0 的现状固化；阶段 6（ZIP 安全）如改动 `zipStore.js`（自有实现）不涉及本清单；如未来改为复用 `vendor/zip.js` 需同步更新。

## 4. 维护规则

- 新增 / 升级 / 裁剪任何第三方代码：更新本表（组件、位置、版本、来源、许可证、差异）+ 保留 LICENSE 原文。
- 修改第三方文件：在文件头或本表「差异」写明改了什么、为什么。
- `tools/check-build.mjs` 会校验 `assets/js/**` 的 import 是否可解析；`KNOWN_TRIMMED_DYNAMIC` 列表与本表 §2 的裁剪项保持同步。
