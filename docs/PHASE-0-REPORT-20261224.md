# 阶段 0 报告：项目现状检查、测试体系与最小契约校验

> 日期：2026-12-24
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 0；《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 0（现状审查与基线）
> 分支：`feat/pc-update-0.1.1`　基线提交：`1a5ebf7`（工作区初始 clean，无 stash，无未提交修改）
> 数据安全：本阶段**没有**读取或改动 `data/`、`.desktop-userdata/` 里的任何真实数据；所有测试均使用 `os.tmpdir()` 下的临时目录并在结束时清理。

---

## 1. 执行摘要

| 项 | 修改前 | 修改后（阶段 0 交付） |
|---|---|---|
| 统一测试入口 | 无（只有 10 个 `*.test.mjs` 逐个 `node` 跑） | `npm test` / `test:storage` / `test:zip` / `test:library` / `test:contracts` / `lint` / `build:check` / `check` |
| CI | 无 `.github/` | `.github/workflows/ci.yml`（Node 22 + 26 矩阵） |
| 模块契约校验 | 无 | `tools/check-module-contracts.mjs`：90 项通过 / 0 失败 / 1 已知缺口（随手记旧备份格式，阶段 2 关闭） |
| 语法检查 | 手工 `node --check` | `tools/check-syntax.mjs`：221 个 JS/MJS 文件 0 失败 |
| 构建完整性 | 无 | `tools/check-build.mjs`：27 项通过（入口、`index.html` 引用、154 条 ESM import、Electron require） |
| `tools/` 卫生 | 15 个截图脚本与回归脚本混放在 `tools/` 根 | 全部移入 `tools/shots/`；新增 `tools/README.md` 分类导览 |
| 第三方许可 | 只有 `assets/js/foliate/LICENSE` | 新增 `THIRD_PARTY_NOTICES.md` + `vendor/LICENSE.fflate.txt` + `vendor/LICENSE.zip.js.txt` |
| 测试基线 | **10 个文件 / 535 断言 / 0 失败** | 同左（原有测试全部保留，未删未弱化） |
| 业务行为 | — | **零改动**（本阶段只加工具、CI、文档、移动截图脚本） |

**结论：阶段 0 完成，可以进入阶段 1（集合数据并发写入保护）。**

---

## 2. 仓库现状

### 2.1 Git 状态（修改前）

```
当前分支：feat/pc-update-0.1.1（HEAD 1a5ebf7 fix(updater): v0.1.3 …）
git status：clean（无未提交修改、无未跟踪文件）
git stash：空
远程：origin https://github.com/ansaiarthur/my-workbench.git
其它分支：main（278c379）、backup/pre-rollback-20261208-1438、feat/tauri-rust、ui/library-optimization-20261210
```

历史里没有本任务书相关的提交；本阶段是工程优化任务的第一笔提交。

### 2.2 目录结构（与任务书「示意结构」的差异）

任务书里的 `views/notes/columns.test.mjs`、`dataApi.js` 等位置与仓库一致；但项目**没有** `views/library/study/` 之外的 `reader/` 目录、没有 `views/notes/controller.js` 等拆分文件——它们是阶段 5 的目标结构，不是现状。

```
index.html                  静态壳：10 个 CSS 全部全局加载；<script type=module src=assets/js/app.js>
assets/js/
  app.js                    启动：hydrateSettings → 主题 → 路由 → 模块动态 import → mount/unmount
  shell/                    registry（模块注册表 + 动态 import）/ chrome / appearance / update / icons
  lib/                      storage（双适配器：IndexedDB 回滚 / Server 服务端）
                            noteStore / settings / settingsStore / settingsSync / runtimeMode
                            moduleBackup / backupProvider / llmClient / fontProvider / fileSource
                            legacyCleanup / lruCache / ui / theme / perf
  views/home/               index.js（只调各模块 data.summary() 的只读汇总）+ manifest.js
  views/library/            index.js 入口；ai.js 807 行 / reader.js 1454 / review.js 1169
                            shelf.js / stats.js / search.js / companionUI.js / state.js / settings.js
                            study/{scheduler,chapterEnd,companion,cardGen,cardManage,locate,anchor,quality,reviewStats}.js
                            study/*.test.mjs（3 个现有测试）
  views/notes/              index.js 1294 行 / columns.js / markdown.js / data.js / manifest.js / settings.js
  views/tasks/              index.js / taskStore.js / backup.js / data.js / manifest.js / settings.js
  foliate/                  第三方 foliate-js（MIT，已裁剪 TTS；见 THIRD_PARTY_NOTICES.md）
assets/css/                 10 个样式文件（main 955 行、library 540 行等）
server.js                   零依赖本地 HTTP 服务（127.0.0.1，随机令牌）
dataApi.js                  712 行：/api/data/* 路由层
dataStore.js                386 行：路径安全 + 原子写
zipStore.js                 662 行：零依赖 ZIP 读写
electron/                   main / preload / launch / updater
tools/                      测试、探针（probes/ 101 html / 103 js）、截图（shots/）、性能、mock-llm
docs/                       12 份设计/验收文档；另有 开发总文档.md、SELF-TEST.md、README.md
```

### 2.3 调用关系（真实链路）

```
浏览器 / Electron 渲染进程
  index.html → app.js
     → settingsSync.hydrateSettings()（localStorage ↔ /api/data/settings/*）
     → shell/registry.js：manifest 静态 import，业务模块动态 import()
     → views/<module>/index.js  mount(root)
         → views/<module>/data.js（对外只读门面 summary()）
         → lib/storage.js | lib/noteStore.js | views/tasks/taskStore.js
               ├─ ServerAdapter → fetch('/api/data/*') → server.js → dataApi.js → dataStore.js → data/<...>.json
               └─ IndexedDBAdapter（mw.data.mode='idb' 回滚 / 探针页 / 服务不可达时）

server.js（127.0.0.1:8761，仅本机 Host + 同源校验 + x-wb-token）
  ├─ 静态资源：index.html、assets/**、tools/**（data/ 不在白名单）
  ├─ /api/data/* → dataApi.js（集合 CRUD、settings、二进制、迁移、备份/恢复）
  ├─ /api/ai/chat、/api/ai/test → 转发到用户配置的 OpenAI 兼容上游（SSE 透传，工具调用由页面执行）
  └─ /api/web/search、/api/web/fetch → Bing RSS / Tavily；doWebFetch 抓网页正文给 AI 的 web_fetch 工具

Electron（electron/main.js）
  → app.setPath('userData', <repo>/.desktop-userdata)（开发期）
  → startServer({ port: preferredPort, dataDir })（同进程）
  → BrowserWindow（默认 1440×900，minWidth 1100，minHeight 700，窗口状态记忆）
  → preload 暴露 window.wbDesktop（更新检查等 IPC）
```

### 2.4 数据存储位置、格式与迁移版本

| 项 | 现状 |
|---|---|
| 数据根 | 开发期 `<repo>/data/`；打包后 `app.getPath('userData')/data`；`MW_DATA_DIR` 可覆盖（`server.js:486`、`electron/main.js:84-85`） |
| 版本 | `data/manifest.json`：`dataVersion: 1`、`createdAt`、`migrations[]`、`lastMigration`（`dataStore.js:27,227`、`dataApi.js:509`） |
| 集合（JSON 数组） | `library/collections/{books,annotations,bookmarks,sessions,skills,cards,reviewLogs,studySessions,meta}.json`；`notes/notes.json`；`tasks/tasks.json`（`dataApi.js:31-36,78-81`） |
| 设置 | `settings/{shell,library,notes,tasks}.json`，对应 localStorage `mw.shell` / `mw.module.library`（占位符见代码）/ `mw.module.notes` / `mw.module.tasks` |
| 二进制 | `library/books/<id>.<ext>`、`library/covers/<id>.<ext>`、`library/fonts/<name>.<ext>`、`library/index/<bookId>.json`（chunks 按书拆文件） |
| 备份 | `backups/backup-YYYYMMDD-HHmmss.zip`（保留最近 10 份）；恢复前快照 `backups/pre-restore-<stamp>/`（目录，不参与淘汰） |
| 写入 | `dataStore.atomicWrite`：写 `tmp/<随机>.tmp` → `fsync` → `rename` 覆盖（Windows 跳过目录 fsync）；流式上传 `atomicWriteStream`（单文件上限 512MB） |
| 迁移 | 数据已全部迁到服务端 `data/`（2026-12-08，`docs/DATA-MIGRATION.md` Stage 0–7 完成）。旧 IndexedDB 三库只作回滚副本（`mw.data.mode='idb'`），`legacyCleanup.js` 负责「释放旧数据」（三闸：server 模式、逐 store 条数比对、先备份）。**没有**「迁移完成标记」的独立版本号字段（只有 `manifest.lastMigration` 时间戳 + 每次迁移追加的 `migrations[]`）；重复迁移靠「按 id 补差集」幂等。 |
| 缓存 | `storage.js` 写缓存；`search.js` 的 chunkCache（LRU 20→3）；`state.js` 的 annCache（LRU 20）。失效事件：`wb:data-restored`、`wb:chunks-changed`、`wb:cards-changed`（分散在各处 addEventListener） |

### 2.5 运行环境

- 开发机 Node **v26.12.1**、npm 11.20.0；Electron 37.10.3 内置 **Node 22.21.1**（`ELECTRON_RUN_AS_NODE` 实测）。
- 两者均支持 `node --check` 直接检查 ESM `.js`（模块语法检测）与 `node:module` 的 `registerHooks`（契约校验脚本用到）。
- `package.json` 无 `"type":"module"`（Electron 主进程用 CommonJS）；`npm test` 等脚本运行在 Node 22+ 即可。

---

## 3. 测试体系与修改前基线

### 3.1 修改前测试基线（2026-12-24 实测，逐文件 `node <file>`）

| 套件 | 文件 | 通过 | 失败 | 覆盖 |
|---|---|---:|---:|---|
| storage | `tools/dataStore.test.mjs` | 91 | 0 | 路径安全、原子写、流式写、manifest |
| storage | `tools/dataApi.test.mjs` | 111 | 0 | 真实 server + HTTP：令牌/同源、集合 CRUD、过滤排序分页、二进制 Range、备份恢复往返 |
| zip | `tools/zipStore.test.mjs` | 69 | 0 | ZIP 读写、CRC、路径、目录打包/解包 |
| library | `assets/js/lib/lruCache.test.mjs` | 56 | 0 | LRU 容量/淘汰/失效 |
| library | `assets/js/views/library/study/scheduler.test.mjs` | 11 | 0 | SM-2 边界 |
| library | `assets/js/views/library/study/chapterEnd.test.mjs` | 14 | 0 | 章节结束判据/去重 |
| library | `assets/js/views/library/study/reviewStats.test.mjs` | 19 | 0 | 复习统计口径 |
| notes | `assets/js/views/notes/columns.test.mjs` | 85 | 0 | 列/排序纯函数 |
| notes | `assets/js/views/notes/markdown.test.mjs` | 68 | 0 | Markdown 渲染/转义 |
| tasks | `assets/js/views/tasks/taskStore.test.mjs` | 11 | 0 | 任务 store |
| **合计** | **10 个文件** | **535** | **0** | 与 `SELF-TEST.md:186` 记载一致 |

- 全部使用 `os.tmpdir()` 临时目录（`dataStore`/`zipStore`/`dataApi` 均如此），跑完自清理；`dataApi.test.mjs` 起真实 `startServer({port:0, dataDir: 临时目录})`。
- 修改前**没有** `npm test` / `npm run lint` / CI；`docs/PERF-CONTRACT.md:153-162` 明确记录「`npm run check` 与 `npm run selfcheck` 都不存在」，回归靠手工 `node --check` + `tools/cdp-run.js` 跑探针。
- 浏览器探针 101 个 html / 103 个 js（`tools/probes/`），依赖 Edge + 运行中的服务，**本阶段未执行**（非日常套件；Windows 手动回归用，CI 里跑不了）。
- 单测缺口（与任务书阶段 5 对应）：`study/locate.js`、`study/anchor.js`、`study/cardGen.js`、`study/cardManage.js`、`study/companion.js`、`study/quality.js` 无单测。

### 3.2 阶段 0 完成后的验证（实测）

```
npm run lint              → 语法检查：221 个文件，0 个失败（PASS）
npm run test:contracts    → 模块契约：90 通过 / 0 失败 / 1 已知缺口（PASS）
npm run build:check       → 构建完整性检查：27 通过 / 0 失败（PASS）
npm test                  → 10 个文件 / 535 通过 / 0 失败（PASS，约 1.7s）
npm run test:storage      → storage 套件 202 通过 / 0 失败
npm run test:zip          → zip 套件 69 通过 / 0 失败
npm run check             → 以上串联，退出码 0
```

---

## 4. 阶段 0 四项任务的实施

### 4.1 任务 0.1：统一测试命令

`package.json` 新增脚本（原有 `dev/start/server/desktop/desktop:dist/release` 不变）：

| 脚本 | 命令 | 说明 |
|---|---|---|
| `npm test` | `node tools/run-tests.mjs` | 全量 6 个套件（storage / zip / library / notes / tasks / tools） |
| `npm run test:storage` | `node tools/run-tests.mjs storage` | `dataStore` + `dataApi` |
| `npm run test:zip` | `node tools/run-tests.mjs zip` | `zipStore` |
| `npm run test:library` | `node tools/run-tests.mjs library` | study 纯函数 + LRU |
| `npm run test:contracts` | `node tools/check-module-contracts.mjs` | 模块契约（0.3） |
| `npm run lint` | `node tools/check-syntax.mjs` | 全量 `node --check` |
| `npm run build:check` | `node tools/check-build.mjs` | 构建前静态完整性 |
| `npm run check` | lint → contracts → build:check → test | 阶段验收一条命令 |

`tools/run-tests.mjs` 设计要点：
- 零依赖，沿用项目「`*.test.mjs` 直接 `node` 跑、退出码 0 为通过」的约定，不引入 jest/vitest；
- **显式套件清单 + 自动发现**：自动扫 `assets/js`、`tools` 下所有 `*.test.mjs`，若发现未归组的文件 → 报错退出（防止「写了测试却没人跑」）；
- 解析各测试文件既有汇总行（`91 通过，0 失败` / `111 passed, 0 failed` / `通过 11/11 个用例`），汇总真实通过/失败数量；解析不到数量以退出码为准，不误判；
- 失败时打印该文件最后 25 行输出；`--list` 可查看套件清单。

> 没有引入 ESLint：项目零依赖、无构建步骤、代码风格已统一；任务书要求「先评估引入成本」。`npm run lint` 用 V8 语法检查承担「语法和代码规范检查」的最低成本职责，并在 `tools/README.md` 写明边界。

### 4.2 任务 0.2：基础 CI

新增 `.github/workflows/ci.yml`：
- 触发：`push`（main / feat/** / fix/** / ui/**）、`pull_request`、`workflow_dispatch`；同 ref 并发取消旧任务；
- `permissions: contents: read`；Node 矩阵 **[22, 26]**（22 = Electron 37 内置运行时，26 = 开发机版本）；
- 步骤：checkout → setup-node（npm cache）→ `npm ci` → `npm run lint` → `npm run test:contracts` → `npm test` → `npm run test:storage` → `npm run test:zip` → `npm run build:check`；
- `ELECTRON_SKIP_BINARY_DOWNLOAD=1`：CI 不下载 ~100MB Electron 二进制（测试不需要）；
- **没有**在 CI 里跑 `electron-builder --win nsis`：NSIS 只能 Windows 构建且下载 Electron 二进制，成本高、网络敏感；由 `build:check` 零成本覆盖「入口 / 静态资源引用 / ESM import 可解析 / electron require」这些日常最容易坏的构建输入。正式安装包仍是 Windows 本地/发布流程 `npm run desktop:dist`。**这一取舍已写进 workflow 注释与本报告，未假装 CI 已跑过安装包构建。**
- 说明：本次未能实际在 GitHub 上触发 workflow（本地环境无远端 Actions 权限），只做了 YAML 结构与本地等价命令验证；首次推送后需观察一次 CI 结果。

### 4.3 任务 0.3：模块契约最小校验

`tools/check-module-contracts.mjs`，检查三类：

1. **manifest 必备字段**（home / library / notes / tasks）：`key`（与目录同名）、`title`、`sub`、`icon`、`version`（x.y.z）、`schemaVersion`（正整数）、`group`、`order`、`status`（ready/planned）；可选布尔字段若存在必须为布尔；`shell/registry.js` 的 `modules()` 与 manifest 清单一致、同源、按 order 升序、`load` 为函数。
2. **`data.summary()` 首页卡片契约**：顶层恰好 `{primary:{label,value}, secondary, updatedAt}`；`primary.label` 非空字符串、`primary.value` 非空字符串或数字、`secondary` 字符串、`updatedAt` 为 `null` 或可解析时间。**有数据 + 空数据各跑一次**。
3. **`backup.export()` 信封字段**：`__app === 'my-workbench'`、`module === manifest.key`、`moduleVersion === manifest.version`、`schemaVersion` 正整数、`exportedAt` 为 ISO 时间、`payload` 为对象；并检查文件名 `标题-v版本-时间.zip`、payload 结构（library: tables+settings；tasks: tasks+settings）。

**如何做到不靠浏览器也测真实代码**：用 `node:module` 的 `registerHooks` 只把叶子依赖（`lib/ui.js` 的 `download`、`lib/storage.js`、`lib/noteStore.js`、`views/tasks/taskStore.js`）替换为测试替身，其余全部真跑——`buildPayload`、`buildBackupEnvelope`、`makeZip`、真实 `export()`；用 mock `download` 截获 zip Blob，再用真实 `readZip()` 解开断言信封。不是正则扫源码的「看起来像」。

**结果**：90 通过 / 0 失败 / **1 已知缺口**：
> ⚠ 随手记尚无统一备份信封：`noteStore.exportAll('json')` 仍是旧格式 `{__app:'my-workbench-notes', version:1, exportedAt, notes}`，没有 `module`/`moduleVersion`/`schemaVersion`，也不含 `mw.module.notes` 设置（`noteStore.js:472`）。本阶段记为 WARN（脚本仍退出 0），**阶段 2 任务 2.4 接入 `notesBackup` 后该检查自动转为强校验**（脚本已写好检测分支）。

### 4.4 任务 0.4：`tools/` 目录卫生

- 15 个截图脚本 `tools/cdp-*shot.js` → `tools/shots/`（`git mv` 保留历史）：cardlist、companion、dragshot、folder、goto、notes、notes2、notes4、panel、review、sb、settings、shelf、toc、width。
- 修正脚本内路径：`path.join(__dirname, '..', …)`（仓库根）→ `path.join(__dirname, '..', '..', …)`（两处：`_cdp_*` 临时 profile、`preview-*.png` 输出）；用法注释同步改为 `tools/shots/…`；顺带修正了 3 处原本就写错的用法注释（notes2 / panel / width）。
- 同步文档引用：`SELF-TEST.md`、`开发总文档.md`、`tools/probes/_probe5{6,7,8,9}shot.js` 注释。
- 留在 `tools/` 根的：`cdp-run.js`（探针运行器）、`cdp-ui-matrix.js`（30 屏 UI 回归矩阵）、测试、性能、mock、清理、生成脚本。
- 新增 `tools/README.md`：把「日常回归套件 / 浏览器回归与性能 / 截图脚本 / 探针 / 目录约定」五类说清楚，并写明「新增 `*.test.mjs` 必须在 `run-tests.mjs` 归组，否则 `npm test` 失败」。
- 额外（执行原则第 13 条）：新增 `THIRD_PARTY_NOTICES.md`，固化 foliate-js 的来源/MIT 许可/本地裁剪差异（删 `tts.js`、去 `view.js initTTS`、未分发 `pdf.js` 但 `view.js:107` 仍动态 import），并补录 `vendor/LICENSE.fflate.txt`（MIT）与 `vendor/LICENSE.zip.js.txt`（BSD-3-Clause）。已知缺口：foliate-js 上游 commit 与两个 vendor 单文件版本号在引入时未记录，已在清单如实写明。

---

## 5. 本阶段修改文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `package.json` | 改 | 新增 test/lint/contracts/build 脚本 |
| `tools/run-tests.mjs` | 新 | 统一测试入口 |
| `tools/check-syntax.mjs` | 新 | 全量语法检查（lint） |
| `tools/check-module-contracts.mjs` | 新 | 模块契约校验 |
| `tools/check-build.mjs` | 新 | 构建前静态完整性检查 |
| `tools/README.md` | 新 | tools 分类导览 |
| `.github/workflows/ci.yml` | 新 | 基础 CI |
| `tools/shots/*.js`（15 个） | 移 | 从 `tools/` 移入，路径/注释修正 |
| `SELF-TEST.md`、`开发总文档.md`、`tools/probes/_probe5{6,7,8,9}shot.js` | 改 | 截图脚本路径引用 |
| `THIRD_PARTY_NOTICES.md`、`assets/js/foliate/vendor/LICENSE.*.txt` | 新 | 第三方许可与裁剪清单 |
| `docs/PHASE-0-REPORT-20261224.md` | 新 | 本报告 |

**没有改动**：任何业务 JS/CSS/HTML、`server.js`、`dataApi.js`、`dataStore.js`、`zipStore.js`、`electron/`、`assets/js/views/**`、`assets/js/lib/**`、`data/`。

---

## 6. 工程优化任务 · 各阶段现状与差距（阶段 1–9 输入）

> 以下均为读代码得到的现状证据；作为后续阶段实施与验收的依据。

| 阶段 | 现状（证据） | 差距 |
|---|---|---|
| 1 并发写入 | `dataApi.handleCollection`：`readCollection → 改内存 → writeCollection` 三步之间无任何串行化（`dataApi.js:398-416`）；`handleMigrationImport` 也直接 `writeCollection`（`:558`） | 同时 PUT 两条不同记录会丢更新；无写队列；无跨进程互斥（单实例靠 `electron/main.js:202 requestSingleInstanceLock`，但浏览器 + 桌面双开可同时写同一 dataDir） |
| 2 备份恢复 | `handleRestore`：`readZip` → 复制快照 → **逐条 `atomicWrite` 直接写当前 dataDir**（`dataApi.js:602-638`）；只做 `../`、绝对路径、`tmp/backups` 检查；无版本/结构/JSON 校验、无条目数/解压上限（依赖 zipStore 内部）、无 staging、无失败回滚、无恢复日志/启动检测、无写入暂停 | 覆盖式语义当前是「逐条覆盖」实现：中途失败会半恢复；快照在写前复制，但失败后不会自动回滚 |
| 2 脱敏 | `backupProvider.buildPayload()` 返回 `settings: librarySettings.get()`（`backupProvider.js:50`）→ 含 `chat.apiKey`、`webSearch.tavilyKey`（`views/library/settings.js:10-29`） | 默认备份**含 API Key**；无「包含 API Key」显式勾选；随手记备份无设置、无统一信封 |
| 3 SSRF | `isPrivateHost(hostname)` 仅字符串判断（`server.js:255-264`）；`doWebFetch` 用 `fetch` + `redirect:'manual'` 逐跳查 hostname（`:280-325`） | 未做 DNS 解析与 IP 级校验；`fetch` 连接时重新解析（DNS rebinding 风险）；无 IPv4-mapped IPv6（如 `::ffff:127.0.0.1`）、`0.0.0.0/8`、`100.64/10`、`198.18/15`、`240/4`、IPv6 文档/组播等；`fetch` 受 `HTTP_PROXY` 等环境变量影响未确认；`doWebFetch` 无单跳 URL 长度/端口检查 |
| 4 JSON 存储 | 每次读写整文件（`readCollection`/`writeCollection`）；`collectCounts` 逐集合读全量（`dataApi.js:277-286`）；无批量接口（批量=多次 PUT/DELETE）；`dataApi.test` 无并发测试 | 无 Repository 边界、无进程内缓存、`CacheRegistry` 不存在（失效事件分散）、`settingsSync` 本地优先且无版本比对（多标签脏写）、无性能基准、无 SQLite 设计文档 |
| 5 拆分/迁移 | `reader.js` 1454 行、`review.js` 1169 行、`notes/index.js` 1294 行、`storage.js` 970 行、`dataApi.js` 712 行；study 缺 6 个纯函数单测；迁移只有 `manifest.migrations[]`/`lastMigration`，无独立 `migrationVersion`/`completedAt` 标记 | 未拆分；未补 study 单测；迁移标记机制未建 |
| 6 ZIP | `zipStore.readZip` 已有：拒绝 ZIP64（`:328-329`）、本地头/中央目录一致性（`name`/`size`/`crc` 比对）、CRC32 校验、`maxOutputLength`（`:407` 附近）、`unzipToDirectory` 路径检查 | 需逐项核对：条目数上限、单文件/累计解压大小、压缩比阈值、重复路径、目录/文件冲突、symlink/外部属性、加密条目、数据描述符、压缩方法白名单 |
| 7 AI 边界 | 见 §7；AI 已用工具 `read_chapter/web_search/web_fetch`（`ai.js:110-216`）；系统提示已说明三层来源；UI 只有 `mode` 文本（`Agent（可读章节 + 联网）` 等）与工具步骤，**无**「本轮上下文徽标/模型服务商/是否联网」的固定展示 | 无上下文徽标；无三种模式区分；「整本书检索」未实现（`ai.js:714` 明说「AI 提问不再检索书籍」）；无隐私提示与真实 payload 对应测试 |
| 8 UI | Electron `minWidth:1100`（`electron/main.js:137`）；CSS 断点 1023/960/900/720 等；统计页空状态已有 `暂无复习记录`（`stats.js:242,264`）等简单文案；Ctrl+K 只在 `globalSearch:true` 模块生效（`app.js:69-79`，只有图书馆）；回收站无撤销 Toast（`notes/index.js:1004` 只 toast「已移到回收站」）；阅读器搜索跳转无闪烁高亮 | 最小宽度与断点不统一；设置页未分组；无 Ctrl+K 跨模块跳转；无撤销 Toast；无主题预览；无 900/1024 宽度矩阵测试 |
| 9 CSS | `index.html` 一次性 `<link>` 10 个 CSS（含 library-*、notes、tasks） | 无按模块加载 |

---

## 7. 图书馆 AI 学习体验重构 · 阶段 0 现状审查

### 7.1 真实调用链

**A. 右侧 AI 自由问答（`views/library/ai.js` + `lib/llmClient.js` + `server.js`）**
- 入口：`sendQuestion({question, selection, skill, ...})`（`ai.js:257`）→ 组装 `messages` → `runAgent({messages, tools})`（`:223`）→ `llmClient.chat` → `POST /api/ai/chat` → `server.js handleChat` → `fetch(baseUrl + '/chat/completions')`（SSE 透传，`server.js:138-200`）。
- **每轮真实 payload**（`ai.js:271-302`）：
  - system：书名、作者、当前章节标题 + index、目录摘要（`tocBrief(80)`，仅标题不含正文）、可用工具清单、三层来源说明；
  - 历史：最近 8 条（各截 1200 字，`historyForChat` `:249-255`）；
  - user：普通提问 = 原问题；有选区 = `请结合这段选文回答：「<selection>」\n\n问题：…`；技能 = 模板渲染（`{{selection}} {{chapter}} {{book_title}} {{context}} {{question}}`，仅当技能模板含 `{{context}}` 才取当前章正文 ≤6000 字，`:288-289,331-334`）。
  - tools：始终有 `read_chapter(index)`（读任意章正文，≤6000 字）；`webSearch.enabled` 为真时加 `web_search`、`web_fetch`。工具由浏览器执行，服务端只透传。
  - **不是整本书检索**：全文索引 `chunks` 只用于「搜索」功能；`ai.js:714` 设置页原文「导入时建立关键词索引，仅用于本书库内的全文搜索；AI 提问不再检索书籍，问题会直接发送给你配置的模型」。AI 能读整本书的任意章节，但靠模型自己多轮调 `read_chapter`，没有跨章检索/原文定位/来源引用。
- 返回：`mode` 文本（`内部知识` / `内部知识 + 书中原文` / `… + 联网检索` / `… + 网页正文`，`sourceLabel` `:321-328`），以及工具步骤（`onStep`）。**没有**模型名/服务商/是否联网的固定徽标，没有「本轮上下文」清单。
- 失败降级：模型不支持 tools（400/422 且文案匹配）→ 退回一次普通对话（`:309-317`）。

**B. 章节结束引导（「三个问题」）**
- 判定：`reader.js:308` 在 relocate 时调 `onChapterRelocate(ctx)`（`study/chapterEnd.js:112`）；默认策略 `nextChapter`（上一章章内进度 > 0.8 且翻到下一章）；可配 `progressDone`/`dwellTime`，`scrollBottom` 未实现；同章只触发一次、往回翻会清去重标记。
- 触发：`reader.js:1105 triggerCompanion(chapterIndex)` → 若 `settings.study.trigger.chapterEnd.enabled !== false` 且已配置模型 → 切右侧「陪读」Tab → `runCompanion({bookId, chapterIndex, chapterTitle, bookTitle, count: 3})`（`reader.js:1116-1124`）。
- 出题：`study/companion.js:278 startCompanion` → 读章节正文（当前章优先渲染器、否则 `createDocument()`；`contextWindow` 截取）+ 标题 + 本章已问过的题 → `llmClient.chatJSON` → 2–3 题（默认 count=3），每题 `{question, focus, excerpt}`；`normalizeQuestions` 去重/过滤，优先非数字题。
- 作答/评估：`companionUI.js` 渲染问题 → 用户输入文字 → `assessAnswer`（`companion.js:334`）→ 模型返回 `{hitPoints, missedPoints, feedback, gradeSuggestion}`（0–5）→ 展示反馈 → 下一题或结束。**不自动生成卡片**；`cardsGenerated` 恒为 0（`companionUI.js:44`）。
- 落库：一轮结束写一条 `studySessions`（`{bookId, chapterIds, startedAt, endedAt, durationMs, cardsGenerated:0, kind:'companion', questions, answers, reason}`，`companionUI.js:37-49`）。**不保存**每题用户答案正文、反馈内容到 `studySessions`（只在 `companionState` 内存里，切章 `resetCompanion` 清空）。
- 开关：`librarySettings.study.trigger.chapterEnd.{enabled,count}`，默认 `enabled:true,count:3`；设置页有对应项。

**C. 卡片生成 / 管理（`study/cardGen.js`、`study/cardManage.js`、`review.js`）**
- 生成：**手动**点阅读器工具栏「卡片」→ `generateCards()`（`reader.js:1140-1178`）→ 同章已有卡片先 `confirmBox` 提示「继续会追加」→ `generateCardsForChapter`（`cardGen.js:134`）→ 读当前章正文（≤6000 字）→ `chatJSON` 出 3–5 张 → `normalizeCard` → 过滤「考具体数字」的卡（`quality.js splitNumericCards`）→ `storage.putCard` 逐张写入 → `wb:cards-changed`。
  - **无逐张用户确认**（生成即入队，`due = now`、`state:'new'`）；**无来源类别**、无卡片类型、无关联概念/例子/反事实、无首次/最终解释。
  - 卡片字段（`cardGen.js:97-119`）：`id, bookId, chapterId(String), chapterTitle, cfi, question, answer, keyPoints[], excerpt, createdAt, due, interval:0, ease:2.5, reps:0, lapses:0, state:'new', lastGrade:null, generatedBy:'ai', updatedAt`。
- 管理：`review.js` 卡片列表：看答案/收起、按章分组、全选/批量暂停/恢复/删除（`bulkSetState`）、单张暂停/恢复/编辑/新增（`openCardForm`、`submitCardForm`）、暂停卡筛选 `showPaused`。`cardManage.js` 提供暂停/恢复/归一化等纯函数（需补单测）。
- 状态：`state ∈ new | learning | review | paused`（`paused` 由 `cardManage.pauseCard` 设置；`review.js:635-720`）。

**D. 复习流程（`views/library/review.js` + `study/scheduler.js`）**
- 队列：`loadQueue` → `fetchQueue`（`storage.listDueCards` / `listDueCardsByBook`，按 due 升序、排除 paused/未来）；入口在「复习」Tab：按书分组 → 开始复习。
- 单卡：`paintCard`（`review.js:971-988`）→ **先只显示问题**（`revealed=false`）→ 按钮「显示答案」→ 显示 `answer + keyPoints + excerpt` → 四个自评按钮 `重来(0)/困难(2)/良好(4)/容易(5)`（`GRADE`，`:24-30`）→ `applyGrade`（`:930-950`）→ `schedule(card, grade, now)` → `storage.putCard(next)` + `storage.putReviewLog({id, cardId, ts, grade, mode:'self', latencyMs})` → 下一张。
- **没有**：用户文字作答输入框、AI 对比评估、逐级提示、回忆难度与回答质量分离、elaboration 引导、下次复习日期展示（完成页有「下一次」？`renderDone` 需后续确认）。「显示答案」前的等待没有计时或「我暂时想不起来」入口。
- 调度算法（`study/scheduler.js:46-88`）：**SM-2 简化版**——`grade<3` → `interval=1, reps=0, lapses+1, state='learning'`；`reps===1 → 1`；`reps===2 → 6`；否则 `round(prevInterval * ease)`；`ease += 0.1 - (5-g)*(0.08+(5-g)*0.02)`，下限 1.3；`due = now + interval*86400000`；`dueLabel` 按本地自然日。**不是 1/3/7/16/35 阶梯**，没有可配置策略、没有每日上限/优先级、没有逾期降档逻辑。
- 复习日志字段：`{id, cardId, ts, grade, mode:'self', latencyMs}`（`review.js:941`）。无用户回答文本、无 AI 评估、无间隔快照。
- 统计：`study/reviewStats.js` 汇总 `studySessions`/`reviewLogs` → `views/library/stats.js` 展示；`reviewLogs` 只增不减。

**E. 学习记录与首页**
- `studySessions`：阅读计时（`stats.js:53-56` 写 `{id, bookId, startedAt, endedAt, durationMs, cardsGenerated, kind:'reading'}`）与陪读会话（`companionUI.js:37`）。
- `sessions`：AI 会话（`{id, bookId, name, messages, createdAt, updatedAt}`，`ai.js:340-343`）。
- 首页（`views/home/index.js`）：只有三张模块汇总卡（`data.summary()`）；**没有**「今天的学习 / 今日到期 / 继续阅读」区域。
- 阅读器：右侧 Tab 为 `AI 对话 | 陪读 | 笔记`；工具栏有「卡片」生成按钮；**没有**「将选区转为理解练习 / 保存为学习素材 / 查看本书待复习」入口；阅读结束无收尾提示。

### 7.2 现有数据模型（与重构需求的兼容风险）

| 集合 | 现有字段 | 重构需要新增/注意 |
|---|---|---|
| `cards` | 见 §7.1 C | 需增量字段：`type`（概念/原理/应用）、`sourceKind`（书本/AI 延伸/用户理解）、`sourceRef`（book/chapter/cfi/excerpt）、`concepts`、`example`、`counterfactual`、`firstExplanation`、`finalExplanation`、`importance`、`ladderStage`、`paused` 等。**旧卡没有这些字段** → 读取处必须容忍 undefined，默认值走 `cardManage.normalize`，不要写迁移脚本改旧数据；`state` 现有 `new/learning/review/paused` 不能直接复用为「理解状态」。 |
| `reviewLogs` | `{id, cardId, ts, grade, mode:'self', latencyMs}` | 需扩展为独立复习记录（用户回答、自评、AI 评估、实际结果、更新后间隔、下次到期）；旧记录字段缺失要能参与统计（`reviewStats` 已按 grade/ts 聚合）。 |
| `studySessions` | `{id, bookId, chapterIds, startedAt, endedAt, durationMs, cardsGenerated, kind, questions?, answers?, reason?}` | 现有 `questions/answers` 只是计数不是正文；重构需要理解练习记录、AI 反馈、用户确认结果 → 建议新增独立集合（如 `learningEvidence`/`studyItems`）而不是把大字段塞进 `studySessions`；需在 `COLLECTIONS.library` 白名单（`dataApi.js:31-36`）与备份导出（`storage.js SERVER_COLLECTIONS`）同步登记。 |
| `sessions` | `{id, bookId, name, messages, createdAt, updatedAt}` | 可继续复用为 AI 对话历史；消息级「上下文徽标/来源」需扩展消息结构（增量字段，旧消息无则按「未知/历史」显示）。 |
| `annotations/bookmarks` | 现有 CFI 标注/书签 | 可复用为「用户关注点」信号（章节引导选点）；`anchor.js/locate.js` 已有 CFI 定位工具。 |
| `settings.library` | `linkMode, chat, layout, ui, webSearch, study.trigger` | 新增 `study.dailyGoal`、`study.ladder` 等；`chat.apiKey`/`webSearch.tavilyKey` 属于敏感字段（阶段 2 备份脱敏对象）。 |

### 7.3 现有能力 vs 目标需求（差距速览）

| 需求（重构文档） | 现状 | 差距等级 |
|---|---|---|
| 保留右侧自由问答 | ✅ 已有（Agent + 工具） | 保持 |
| 取消默认三问 → 一个动态可跳过引导 | 现状：默认每章结束自动 2–3 问（`count:3`），不能跳过/稍后，只能答完/结束 | 改造 |
| 回答后「转为理解练习 / 保存为学习素材」 | 无 | 新增 |
| 三类知识来源标注 | 无（卡片只有 `generatedBy:'ai'`） | 新增 |
| 上下文透明徽标 | 只有 `mode` 文本；无固定徽标/模型/联网状态 | 改造 |
| 费曼式解释 + 正确部分/一个盲区/下一步 | 现状 `assessAnswer` 返回 `hitPoints/missedPoints/feedback/gradeSuggestion`（偏「判分」）；无「重新解释」轮次、无理解状态四档、无用户可修正 | 改造 |
| 卡片三类 + 关联结构 + 用户确认后入队 | 无类型、无结构；生成即入队（仅同章重复时二次确认） | 改造 |
| 主动回忆：默认隐藏答案、用户先作答、逐级提示、AI 对比、自评 | 现状已隐藏答案，但只能点「显示答案」后四档自评；**无作答输入、无提示、无 AI 评估** | 改造 |
| 1/3/7/16/35 可配置间隔 + 每日 1–3 项 | SM-2（1/6/…）；无每日上限、无逾期/暂停策略、无优先级 | 改造（可保留旧 `schedule` 兼容旧卡） |
| elaboration 三类引导 | 无 | 新增 |
| 独立复习历史 | `reviewLogs` 仅 grade/ts | 扩展 |
| 首页「今天的学习」 | 无（首页只有汇总卡） | 新增 |
| 学习档案 / 每周总结 | 无（stats 是阅读/复习统计，不是证据档案） | 新增 |
| 旧数据兼容 | — | `cards` 增量字段默认值；`reviewLogs` 兼容旧记录；不删旧 `chunks`/`sessions`；迁移前快照（阶段 2 机制可复用） |

### 7.4 改造影响清单（文件 / 可复用 / 风险）

| 需求点 | 主要文件 | 可复用 | 兼容风险 |
|---|---|---|---|
| 取消默认三问、动态引导 | `study/chapterEnd.js`（判据保留）、`study/companion.js`、`companionUI.js`、`reader.js:1105`、`views/library/settings.js` | 章节结束判据、`contextWindow`、`llmClient.chatJSON`、`normalizeQuestions` | 默认 `count:3` 改 1；旧设置 `chapterEnd.count` 兼容；`chapterEnd.test.mjs` 14 条不能弱化 |
| 转为理解练习 / 保存素材 | `companionUI.js`、`ai.js`（回答后操作条）、`state.js`、新 `study/` 模块 | `sessions` 存储、`uid`、`toast` | 新集合需登记 `COLLECTIONS` + 备份 |
| 来源三类 | `cardGen.js normalizeCard`、`review.js`、`ai.js` | `cfi`/`excerpt`/`chapterId` 已有 | 旧卡无 `sourceKind` → 默认「书本知识」或「来源未验证」要谨慎（按是否有 excerpt 判断） |
| 上下文徽标 | `ai.js`（`aiPaneHTML`/`sendQuestion`/`onMeta`）、`companionUI.js`、`lib/llmClient.js` | `onMeta` 回调、`sourceLabel` | 必须与真实 payload 一致（测试断言 payload 字段） |
| 费曼诊断 | `study/companion.js` 的 `assessAnswer`（改 prompt/返回结构）、新 `study/feynman.js` | `chatJSON`、`normalizeFeedback` | 旧反馈结构兼容（`hitPoints/missedPoints/feedback` 保留） |
| 卡片三类 + 确认 | `cardGen.js`、`review.js`（卡片表单）、`cardManage.js` | `putCard`、`normalizeCard`、`cardManage` | 旧卡 `type` 缺省为 `concept`；`state` 语义不要混用 |
| 主动回忆 | `review.js`（`paintCard/applyGrade/gradeHTML`）、`study/scheduler.js`、新 `study/recall.js` | 队列 `fetchQueue`、`latencyMs`、`putReviewLog` | 旧 `GRADE` 0/2/4/5 映射；旧 `reviewLogs` 参与统计 |
| 间隔阶梯 | `study/scheduler.js`、`review.js`、`views/library/settings.js` | `schedule` 纯函数、`dueLabel`、`scheduler.test.mjs` | 新策略不能破坏旧卡 `ease/reps/interval` 字段；`scheduler.test.mjs` 11 条必须保留（可新增函数 `scheduleRecall` 而非改 `schedule` 语义） |
| elaboration | 新 `study/elaboration.js`、`review.js`、`companionUI.js` | `chatJSON` | 不强制每卡三问 |
| 首页「今天的学习」 | `views/home/index.js`、`views/library/data.js`（`summary()` 契约不能破坏）、新只读 API | `data.summary()` 契约、`home/index.js` 卡片 | `home` 不 import store；`data.js` 新增方法而非改 `summary()` 形状（契约检查会拦） |
| 学习档案/周总结 | `views/library/stats.js` 或新 `study/profile.js`、新集合 | `reviewStats.js` 聚合、`stats.js` 图表 | 需记录证据；不能拿阅读时长当掌握 |
| 每日队列 1–3 | `review.js`、新 `study/dailyQueue.js` | `listDueCards` 服务端过滤 | 不隐藏到期卡（显示总量） |

---

## 8. 已知缺口 / 未解决问题（阶段 0）

1. **随手记备份仍是旧格式**（无统一信封、无 settings）→ 阶段 2 任务 2.4 关闭；契约脚本已留强校验分支。
2. **foliate-js 上游 commit / vendor 单文件版本未记录** → 已写入 `THIRD_PARTY_NOTICES.md` §3；下次升级补。
3. **CI 未在 GitHub 实跑**：本地验证了等价命令，workflow YAML 未实际触发；`electron-builder` 安装包构建未纳入 CI（Windows-only，见 §4.2）。
4. **浏览器探针未执行**：101 个探针依赖 Edge + 服务，本阶段未跑；移动截图脚本后仅做语法/引用检查，未实跑截图脚本（需 `node server.js` + Edge）。如后续需要，可在 Windows 本地按 `tools/README.md` 跑 `cdp-ui-matrix.js`。
5. **阶段 1–9 与图书馆 AI 重构的实质实现均未开始**——本阶段按任务书「只执行阶段 0」要求，仅完成审查、基线、工具链；业务行为零改动。
6. `tools/check-build.mjs` 的 import 扫描是正则级（不解析注释/字符串内的 `import(` 文本），对当前代码无漏报；若未来代码里出现示例字符串形式的 `import('...')` 需调整。
7. `npm run lint` 只做语法检查，不做风格/未使用变量检查（零依赖取舍，已写入 `tools/README.md`）。

---

## 9. 验收对照（阶段 0）

| 验收标准 | 结果 | 证据 |
|---|---|---|
| 能够通过统一命令执行完整测试 | ✅ | `npm test` → 10 文件 535 通过 / 0 失败；`npm run check` 退出 0 |
| 原有测试全部保留 | ✅ | 10 个原测试文件未修改，断言数 535 不变 |
| CI 能够自动发现基础回归问题 | ✅（配置就绪，待远端首跑） | `.github/workflows/ci.yml`：lint + contracts + test + storage + zip + build:check |
| 最小模块契约校验脚本可独立运行并通过 | ✅ | `node tools/check-module-contracts.mjs` → 90 通过 / 0 失败 / 1 已知缺口 |
| 有一份明确的修改前测试报告 | ✅ | 本文 §3（修改前逐文件基线）+ 后续独立提交记录 |
| `tools/` 目录卫生 | ✅ | `tools/shots/` 15 脚本；`tools/README.md` |
| 第三方裁剪与许可清单固化 | ✅（含 2 项已记录缺口） | `THIRD_PARTY_NOTICES.md` + `vendor/LICENSE.*.txt` |

**下一步（阶段 1）**：为 `dataApi.js` 的集合写路径建立按集合串行队列，覆盖 PUT / DELETE / 迁移导入 / 批量接口，并补充并发自动化测试（两请求改不同记录、并发新增、改+删、批量+单条、写异常不阻塞后续、跨集合并行、失败后恢复）。
