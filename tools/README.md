# tools/ 目录导览

> 阶段 0 · 任务 0.4：把「日常回归」和「专项排障 / 截图」分开，避免开发期脚本堆叠造成检索干扰。
> 所有脚本都零依赖（只用 Node 内置模块）；`*.mjs` 为 ESM，`*.js` 为 CommonJS。

## 一、日常回归套件（每次改动跑）

| 命令 | 做什么 | 何时跑 |
|---|---|---|
| `npm test` | 全量单测（`tools/run-tests.mjs`：storage / zip / library / notes / tasks / backup / security / client / cache / settings / tools 十一个套件） | 每次提交前 |
| `npm run test:storage` | 服务端数据层：`dataStore`（路径安全/原子写）+ `dataApi`（接口）+ 并发写队列 + 单写者锁 + 恢复事务 + CollectionRepository（读缓存/写失败不污染）+ 查询引擎（ids/等值索引/排序缓存/500 组随机对拍）+ `perfStorage`（性能基准工具自测） | 改 `dataStore.js`、`dataApi.js`、`server.js`、`dataWriteQueue.js`、`dataDirLock.js`、`restoreEngine.js`、`collectionRepository.js`、`collectionQuery.js`、`tools/perf-storage.js`、备份恢复后 |
| `npm run test:zip` | `zipStore.js` 读写与安全边界 + `zipSecurity.test.mjs` 113 条（阶段 6：阈值 / 本地头一致性 / 路径 / 特殊条目 / ZIP64 等） | 改 `zipStore.js`、备份导入导出后 |
| `npm run test:backup` | 模块备份脱敏（apiKey/tavilyKey）+ 随手记设置随备份导出/导入 | 改 `backupProvider.js`、`views/notes/backup.js`、`secrets.js` 后 |
| `npm run test:security` | 网页抓取 SSRF 防护：IP 分类 / DNS 全地址校验 / pinned lookup / DNS rebinding / 重定向重校验 / 代理边界 | 改 `webFetchGuard.js`、`server.js` 的 `/api/web/fetch` 后 |
| `npm run test:client` | 前端批量写入接入：`storage.setCardsState` / `putCards`、`noteStore` reorder/ensureOrder/purgeAll/importJSON、`taskStore.replaceAll`（内存假后端 + 请求计数，断言 1 次 `/batch` 代替 N 次 PUT/DELETE） | 改 `assets/js/lib/storage.js`、`noteStore.js`、`views/tasks/taskStore.js`、`views/library/reader.js` 的写路径后 |
| `npm run test:cache` | `CacheRegistry`：注册/事件过滤/错误隔离/attach/detach/统计单测 + 真实 `search`/`state`/`stats`/`review` 接线（dispatch 后缓存确实失效）+ 静态扫描（除 registry 外无直接 `wb:data-restored`/`wb:chunks-changed`/`wb:cards-changed` 监听） | 新增/修改前端内存缓存、改 `lib/cacheRegistry.js`、`views/library/{search,state,stats,review}.js` 后 |
| `npm run test:settings` | 设置同步脏写检测：服务端 `x-wb-settings-rev` / 409 `SETTINGS_CONFLICT` / 并发 PUT 只成功一个 / 恢复后旧 rev 409；客户端 hydrate 基线、多标签冲突记录与持久化、`resolveSettingsConflict('server'/'local')`、idb 模式、app.js 接线 | 改 `dataApi.js` 的 settings 路由、`lib/settingsSync.js`、`app.js` 冲突 UI 后 |
| （tools 套件）`tools/styleLoader.test.mjs` | 阶段 9 CSS 按模块加载：`STYLE_ORDER` / `PUBLIC_STYLES` / index.html 只剩 2 个公共 link / manifest.styles+tabStyles 覆盖全部 CSS / 假 DOM 的 ensureStyles（按需、并发去重、已有 link 复用、乱序插入、失败 warn 不 reject、超时）/ `loadModule` await CSS / 跨文件重名选择器快照（`ALLOWED_OVERLAPS` 72 组） | 改 `shell/styles.js`、`manifest.styles`、`index.html`、`library/index.js` 的 redraw 后 |
| `npm run test:library` | 图书馆纯函数：study 全部 9 个模块（`scheduler` / `locate` / `anchor` / `cardGen` / `cardManage` / `companion` / `quality` / `chapterEnd` / `reviewStats`）+ LRU 缓存 + 阶段 7 `aiContext` 上下文徽标/隐私文案（11 文件 / 546 断言；阶段 5.1 补齐 study，阶段 7 加 aiContext 60） | 改 `assets/js/views/library/study/*`、`lib/lruCache.js`、`lib/aiContext.js` 后 |
| `npm run lint` | 全量 `node --check` 语法检查（JS/MJS） | 每次提交前 |
| `npm run test:contracts` | 模块契约：manifest 字段、`data.summary()` 形状、`backup.export()` 信封 | 改 manifest / `data.js` / 备份后 |
| `npm run build:check` | 构建前完整性：`package.json` 入口、`index.html` 引用、ESM 相对 import 全部可解析、`manifest.styles` / `tabStyles` 引用的 CSS 存在且 `assets/css` 每个文件都有归属（阶段 9） | 改目录结构 / 移动文件 / 加 CSS 后 |
| `npm run check` | 以上全部（lint + contracts + build:check + 全量测试） | 阶段验收 / CI |

CI：`.github/workflows/ci.yml`（push / PR 自动跑 lint、contracts、tests、build:check）。

## 二、浏览器回归与性能

| 脚本 | 用途 | 说明 |
|---|---|---|
| `perf-storage.js`（`npm run perf:storage`） | 存储性能基准（阶段 4.7） | 在 `os.tmpdir()` 生成 1k/10k/50k 条 cards + tasks；仓库层 + HTTP 层；冷/热查询、单条 PUT、100 条 batch patch、JSON 体积、内存；每规模独立子进程（seed → 全新 measure，`--expose-gc`）。`--json [path]` 写完整结果；默认不写仓库文件。结果见 `docs/perf-storage-20261225.json` + `docs/PHASE-4-7-REPORT-20261225.md`；冒烟：`node tools/perf-storage.js --scales 200 --warmup 1 --reps 2 --cold 1 --writes 1` |
| `zipStreamEval.js`（`npm run perf:zip`） | ZIP 流式解压评估（阶段 6） | 48MB 合成 deflate 条目，四个独立子进程对比 `inspect` / `full`（readZip）/ `perentry` / `stream`（createInflateRaw）的内存峰值；结果写 `docs/perf-zip-stream-20261226.json` |
| `cdp-run.js` | 用 CDP 在真实时间跑探针页 | `node tools/cdp-run.js "<url>" [timeoutMs]`；需先启动 `node server.js`（默认 8761）与 Edge |
| `cdp-ui-matrix.js` | 30 屏 UI 截图矩阵 + 横向溢出/JS 错误检查 | 1280/1440/1920 × 浅/深 × 5 Tab；输出 `screenshots/ui-optimization/` |
| `cdp-ui-matrix8.js` | 阶段 8 全工作台 UI 验收矩阵 | 5 宽度（1920/1440/1280/1024/900）× 浅/深 × 9 屏（首页/图书馆 5 Tab/随手记/任务/阅读器 AI）= 90 屏；先空态断言再 seed 长文本数据；`--widths=720` 测 200% 缩放等效；`--no-shots` / `--quick`；输出 `screenshots/ui-matrix8/`（gitignore） |
| `perf-baseline.js` | M1 性能基线采集（读 `performance` 埋点） | 结果见 `docs/perf-baseline-20261210.json`、`SELF-TEST.md` |
| `mock-llm.js` | 本地 mock 模型服务 | 供 AI 流式/工具调用探针使用 |
| `cleanup-orphan-index.js` | 清理没有对应书籍的索引孤儿 | 默认 dry-run，`--apply` 才真删 |
| `_gen-typeset-book.mjs` | 重建 `assets/_typeset-book.epub` | 探针 53/54 的测试书 |

## 三、截图脚本（`tools/shots/`，专项 / 排障用，不是断言）

产物默认写到仓库根 `preview-*.png`（已 gitignore），按需归档到 `screenshots/`。
`_cdp_*` 临时浏览器 profile 也会落在仓库根，同样已 gitignore。

| 脚本 | 场景 |
|---|---|
| `cdp-sb-shot.js` | 书架（多状态） |
| `cdp-shelf-shot.js` | 书架分组 / 文件夹 |
| `cdp-folder-shot.js` | 文件夹浮层 |
| `cdp-review-shot.js` | 复习页 |
| `cdp-cardlist-shot.js` | 卡片列表 / 批量 / 表单 |
| `cdp-companion-shot.js` | AI 陪读（章节引导） |
| `cdp-goto-shot.js` | 搜索跳转定位 |
| `cdp-toc-shot.js` / `cdp-panel-shot.js` / `cdp-width-shot.js` | 目录、面板、宽度/字体 |
| `cdp-settings-shot.js` | 图书馆设置 |
| `cdp-notes-shot.js` / `cdp-notes2-shot.js` / `cdp-notes4-shot.js` / `cdp-dragshot.js` | 随手记各版本状态（墙/列表/标签/拖拽/回收弧/设置） |

用法示例：`node tools/shots/cdp-review-shot.js "preview-review" "chenwu"`（先 `node server.js`）。

## 四、探针（`tools/probes/`，专项排障 / 历史验收依据）

`_probe*.html/js` 是历史验收证据（见 `SELF-TEST.md`），不是日常套件：跑一个探针需要
`node server.js` + Edge + `tools/cdp-run.js`。日常提交不必全跑，按改动面挑相关探针。

阶段 5.1 新增 `_probe27b.html/js`：只读 `assets/_big-book.epub`（2000 章 / 1.77MB），拆解 `buildIndex`
耗时（`makeBook` / 逐章 DOM / 切词 / 存储 / 让出）并实测「全部章节文本 postMessage 进 Worker 再回来」
的 structured clone 开销，用于 Web Worker 可行性评估（结论见 `docs/PHASE-5-1-REPORT-20261225.md` §5）。
阶段 9 新增 `_probe89.html/js`：在 iframe 里加载**真实 index.html**（app.js 真跑），验证首屏只有 `main.css` + `shell.css`、
进图书馆 / 5 个 Tab / 随手记 / 任务各自按需加载（内容出现时 `link.sheet` 已就绪）、不重复、顺序 == `STYLE_ORDER`、
reload 直链 `#/notes` 只加载 3 个 CSS（50 条）。
跑探针时务必用 `MW_DATA_DIR=<临时目录>` 起 server，别让探针写进真实 `data/`。

## 五、目录约定

- 新增单测：`*.test.mjs`，放到对应模块目录或 `tools/` 下；**必须**在 `tools/run-tests.mjs` 的 `SUITES` 里显式归组（否则 `npm test` 会报「未归类」并失败）。
- 新增截图脚本：放 `tools/shots/`，不要放 `tools/` 根。
- 新的验证探针：放 `tools/probes/`。
