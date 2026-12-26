# my-workbench · 我的工作台

个人自用的本地优先工作台，三个**完全独立**的一级模块：

- **图书馆**：EPUB 阅读 + 标注 + AI 对话 + 复习卡片 + AI 陪读。图书、标注、笔记、统计全部存在本机浏览器，AI 只在提问时联网。
- **随手记**：本地灵感便签本，打开就写，不强制分类。数据与图书馆**完全隔离**（独立数据库、独立备份、独立搜索）。
- **任务管理**：待办 / 到期日 / 优先级 / 完成状态。独立 `my-workbench-tasks` 数据库与 `mw.module.tasks` 设置，是 P2 模块契约试点。

- 零依赖：原生 JS ESM + Node 静态服务，没有构建步骤，改完刷新即生效
- EPUB 引擎：[foliate-js](https://github.com/johnfactotum/foliate-js)（MIT，已裁剪 TTS）
- 当前阶段：**工程优化 0–9 + 图书馆 AI 学习体验重构 0–7 全部完成**（2026-12-26）；书库 / 阅读器 / 标注 / 搜索 / 技能 / 统计 / 复习 / 陪读 / 随手记 / 任务管理已点测；学习埋点与复习统计面板已完成；备份恢复与性能大文件指标见 `SELF-TEST.md`

## 文档

| 文档 | 内容 |
|---|---|
| **`开发总文档.md`** | **项目总文档（新会话先读这份）**：功能全集、架构、数据迁移、全部踩坑、测试、Electron/安装包/发布全记录；**§18 = 2026-12-26 最新更新（工程优化 0–9 + 图书馆 AI 0–7 + 4 项收尾修复）** |
| **`docs/DATA-MIGRATION.md`** | **数据迁移方案**：浏览器存储（三个 IndexedDB 库 + localStorage）迁到服务端 `data/`，8 个阶段与验收标准 |
| **`docs/PERF-CONTRACT.md`** | **性能契约**：C1–C5 五条规矩、性能预算表、新模块准入清单、桌面化路线（Electron） |
| `docs/ARCHITECTURE-MODULES.md` | 模块化架构评估与决策记录（每模块 data 门面、备份信封、版本策略） |
| `docs/UI-OPTIMIZATION-REPORT.md` | 图书馆 UI 优化与 30 屏截图矩阵验证报告 |
| **`docs/SQLITE-MIGRATION-DESIGN.md`** | **SQLite 升级设计（只设计，不启用）**：何时迁移的量化判定（已按 4.7 实测校准）、表结构/字段映射、迁移与回滚、备份恢复兼容、里程碑 |
| **`docs/PHASE-4-7-REPORT-20261225.md`** | **存储性能基准报告（阶段 4.7）**：1k / 10k / 50k × 冷/热 × 仓库/HTTP 的查询、写入、文件体积、内存实测与 SQLite 迁移阈值校准 |
| `docs/perf-storage-20261225.json` | 4.7 基准的完整结果数据（`npm run perf:storage -- --json …` 产出；含原始样本、内存检查点、方法配置） |
| **`docs/PHASE-5-1-REPORT-20261225.md`** | **study 纯函数单测 + Web Worker 评估（阶段 5.1）**：6 个新测试文件 + scheduler 边界扩展（+386 断言）；2 个缺陷修复（anchor emoji 代理对 / companion 数字题后置）；大书索引构建耗时拆解与 Worker 可行性结论 |
| **`docs/PHASE-5-2A-REPORT-20261225.md`** | **拆分 reader.js（阶段 5.2a）**：1455 行 → 兼容门面 + `reader/` 18 个职责模块（模块地图 / 状态所有权 / 无循环依赖）；17 个探针拆分前后基线对照；`batchClient` 静态扫描适配 |
| **`docs/PHASE-5-2B-REPORT-20261226.md`** | **拆分 notes/index.js（阶段 5.2b）**：1307 行 → 入口 28 行 + 10 个职责模块（模块地图 / `view`+`ns` 状态所有权 / 无循环依赖）；7 个 notes 探针拆分前后基线对照 |
| **`docs/PHASE-5-2C-REPORT-20261226.md`** | **拆分 library/state.js（阶段 5.2c）**：199 行 → 聚合门面 + `stateCore` / `dataAccess` / `appearance`（`state`/`bus`/`data` 门面/缓存/主题排版职责分离）；6 个探针拆分前后基线对照 |
| **`docs/PHASE-5-2D-REPORT-20261226.md`** | **拆分 lib/storage.js + 修复迁移注释漂移（阶段 5.2d + 5.3）**：989 行 → 兼容入口 + `lib/storage/` 8 个职责模块（idbCore / idbCards / idbAdapter / serverClient / migrateFromIdb / serverAdapter / backupIO / facade）；重写当前存储架构与旧 IDB ↔ 服务端迁移关系；5 个探针基线对照 |
| **`docs/PHASE-5-2E-REPORT-20261226.md`** | **拆分 dataApi.js（阶段 5.2e）**：850 行 → 53 行入口 + `dataApi/` 10 个 CJS 职责模块（shared / http / settings / manifest / collections / migration / binary / backup / restore / router）；8 个导出不变、0 循环依赖；7 个探针基线对照 |
| **`docs/PHASE-5-4-REPORT-20261226.md`** | **迁移完成标记（阶段 5.4）**：`manifest` 新增 `migrationVersion=1` / `completedAt` / `legacySource='indexeddb'` + 逐模块 `status/snapshot/legacyCounts/fingerprint`；`POST /api/data/migration/{begin,complete}`（迁移前快照 `backups/pre-migration-*.zip`、中断恢复复用快照、complete 服务端独立核对 count 后才写标记）；`lib/migrationMarker.js` 的 `runMarkedMigration`；三 store 接入（旧库指纹未变跳过、变了补迁）；新测试 77 条 + `_probe86` 33/0 |
| **`docs/HANDOFF-20261226.md`** | **交接文档（新会话窗口版，2026-12-26；已更新到阶段 9 全部完成）**：当前状态/提交记录/测试基线/阶段 0–9 完成情况/架构不变量/已知限制（**新会话先读这份**；`HANDOFF-20261225.md` 为历史版本） |
| `docs/PHASE-0…5-4-REPORT-2026122*.md` | 工程优化阶段 0–5.4 各小任务报告（改动文件、测试命令与实测结果、限制） |
| **`docs/LIBRARY-AI-PHASE-1…7-REPORT-20261226.md`** | **图书馆 AI 学习体验重构阶段 1–7 报告**：引导 / 费曼 / 卡片来源 / 记忆强化引擎 / 首页·阅读器入口 / 学习档案·周总结 / 完整 UI 回归 |
| **`docs/LIMITATIONS-FIX-20261226.md`** | **已知限制优先修复 4 项**：dataStore rename 重试、reader 监听去重、过时探针 23/81、薄弱点信号 |
| **`docs/requirements/`** | **已完成任务书归档**：工程优化任务书 + 图书馆 AI 需求文档（文首「已完成并归档」状态；含 `README.md` 索引） |
| **`docs/0.2.0-发布说明-20261226.md`** | **v0.2.0 发布说明**（2026-12-26）：工程优化 0–9 + 图书馆 AI 0–7 汇总；GitHub Release https://github.com/ansaiarthur/my-workbench/releases/tag/v0.2.0 |
| `SELF-TEST.md` | 自测清单与探针说明 |
| `变更说明-20261211.md`（已归档到 `过期文件/`） | 历史逐次改动日志 |

> **历史文档已归档到 `过期文件/`**（不入库）。那里有：`变更说明-20261211.md`、旧交接
> `SESSION-HANDOFF-20261206/07/08`、`HANDOFF-20261206`、`HANDOFF-1204-V1`、
> 逐阶段技术契约 `STAGE1–STAGE6-CONTRACT.md`、进度图 `PROGRESS.md` + `progress-chart.png/svg`、
> 已修复 bug 的复盘 `BUG-20261206-drag-jitter.md`，以及根目录的个人副本与原始规格 docx。
> 需要查历史时去那个目录看；**新开发一律以上表为准**。

## 快速开始

```bash
cd "E:/Own projects/个人工作台/my-workbench"
node server.js            # 默认 http://127.0.0.1:8761
```

浏览器打开：

- `http://127.0.0.1:8761/#/library` — 图书馆
- `http://127.0.0.1:8761/#/notes` — 随手记
- `http://127.0.0.1:8761/#/tasks` — 任务管理

- **不能双击 `index.html` 用 `file://` 打开**：ES module、`fetch`、EPUB 解析都要求 http。
- 默认 hash 是 `#/home`（模块汇总），直接开 `http://127.0.0.1:8761/` 会看到各模块卡片。
- 端口 8761 是本项目默认；8733 是原 personal-workbench 的端口，两者可同时运行。
- 服务只监听 `127.0.0.1`，并校验同源与本机令牌。
- 桌面版（Electron 薄壳）：`npm install && npm run desktop`；数据目录与打包说明见 [`electron/README.md`](electron/README.md)。0.1.1 起左下角有「检查更新」按钮+版本号，启动时自动检查更新（electron-updater，可忽略此版本）。

## 目录结构

```
my-workbench/
├── server.js                零依赖 Node：静态资源 + 本机令牌 + 唯一联网出口
├── dataApi.js               数据接口兼容入口（8 个导出不变；阶段 5.2e 拆分后实现见 dataApi/）
├── dataApi/                 数据接口 CJS 职责模块（11 个）：shared / http / settings / manifest / collections /
│                            migration / migrationMarker / binary / backup / restore / router
├── index.html               外壳：侧栏 / 顶栏 / #view / token meta
├── assets/css/              10 个样式：main.css + shell.css 公共（index.html 静态加载）；
│   │                        其余 8 个按模块按需加载（manifest.styles / tabStyles，见 shell/styles.js）
│   ├── main.css             16 套主题变量与工作台基础样式（勿手改）
│   ├── library*.css         图书馆：library / library-ui + 4 个 Tab 专属（shelf / review / stats / skills-settings）
│   ├── notes.css            随手记样式（含主题感知的便签底色）
│   ├── tasks.css            任务管理样式
│   └── shell.css            外壳 + 首页（公共）
├── assets/js/
│   ├── app.js               应用外壳：路由、主题、Ctrl K
│   ├── shell/
│   │   ├── registry.js      模块注册表（manifest 静态引入 + 业务代码懒加载 + loadModule 按需加载 manifest.styles）
│   │   ├── styles.js        阶段 9：模块 CSS 按需加载（ensureStyles / styleHref / STYLE_ORDER）
│   │   ├── chrome.js        侧栏导航 / 顶栏按 manifest 渲染
│   │   └── icons.js         导航图标
│   ├── lib/                 抽象层：storage / noteStore / fileSource / llmClient / fontProvider / backupProvider / settings / theme / ui
│   │   ├── storage/         图书馆存储层（阶段 5.2d 拆分）：idbCore / idbCards / idbAdapter / serverClient / migrateFromIdb / serverAdapter / backupIO
│   │   └── migrationMarker.js  旧 IndexedDB → 服务端迁移完成标记编排（阶段 5.4）：runMarkedMigration / stableFingerprint
│   ├── foliate/             上游 MIT 库（已删 tts.js、裁掉 view.js 的 initTTS）
│   ├── views/library/
│   │   ├── manifest.js      模块元信息
│   │   ├── index.js         模块入口：5 个 Tab + 全库搜索弹窗 + bus 事件
│   │   ├── state.js         聚合门面（re-export 8 个接口；阶段 5.2c 拆分后实现见 stateCore / dataAccess / appearance）
│   │   ├── stateCore.js     共享 state + bus + currentBookTitle / chapterCount
│   │   ├── dataAccess.js    data 门面 + annCache(LRU20) / booksCache + 2 个 CacheRegistry 登记
│   │   ├── appearance.js    hlColor / readerCSS / applyAppearance + wb:theme 监听
│   │   ├── shelf.js         书库：导入、去重、元数据、视图与筛选
│   │   ├── reader.js        三栏阅读器公开门面（re-export 6 个接口；阶段 5.2a 拆分后实现见 reader/）
│   │   ├── reader/          阅读器职责模块（18 个）：readerState / controller / shell / layout / modes / toc /
│   │   │                    pagination / panes / aiPane / annotations / docEvents / navigation / companionBridge /
│   │   │                    appearance / cards / keyboard / events / index
│   │   ├── search.js        关键词索引与站内搜索（书内 / 全库）
│   │   ├── ai.js            对话、技能、设置页
│   │   ├── stats.js         计时与统计图表
│   │   ├── review.js        复习页（书架 / 卡片列表 / 复习队列）
│   │   ├── companionUI.js   陪读面板
│   │   └── study/           纯函数层：scheduler / cardGen / cardManage / companion / chapterEnd / locate / anchor / quality
│   ├── views/notes/
│   │   ├── manifest.js      模块元信息（key/title/icon/group/order/能力开关）
│   │   ├── index.js         随手记入口（meta + re-export mount/unmount；阶段 5.2b 拆分后实现见 note*.js）
│   │   ├── noteState.js     view + ns（定时器·草稿·拖拽引用）+ visibleNotes / allTags
│   │   ├── noteList.js      列表/便签墙 HTML、JS 分列 layoutWall、FLIP、loadMoreNotes
│   │   ├── noteDrag.js      拖拽排序（占位块/FLIP/坐标命中）+ 回收弧
│   │   ├── noteActions.js   loadNotes / refreshLists / commitDrop / 回收站 / togglePin / delNote / showUndo
│   │   ├── noteFilter.js    搜索输入防抖 + 标签筛选
│   │   ├── columnPanel.js   便签墙列数面板
│   │   ├── noteEditor.js    新建/编辑表单（自动保存 / 取消语义）
│   │   ├── noteSettings.js  设置弹窗（存储位置 / 导出 / 导入）
│   │   ├── noteEvents.js    render 外壳 + onClick 委托 + 全局监听
│   │   ├── controller.js    mount / unmount 生命周期
│   │   ├── columns.js       便签墙分列（纯函数：列优先 + DP 最优断点）
│   │   └── markdown.js      便签正文轻量 Markdown（标题/加粗/列表/箭头 + 搜索高亮）
│   └── views/tasks/
│       ├── manifest.js      任务模块元信息（key/title/icon/group/order/version）
│       ├── index.js         任务管理：列表 / 筛选 / 表单 / 设置
│       ├── taskStore.js     独立 DB 门面（my-workbench-tasks）
│       ├── data.js          summary() 只读投影
│       ├── settings.js      mw.module.tasks 设置
│       └── backup.js        任务模块独立备份
├── tools/
│   ├── mock-llm.js          本地 mock 模型服务（测试连接 / SSE 流式 / 请求日志）
│   ├── cdp-run.js           用 CDP 在真实时间下跑探针页
│   ├── cdp-ui-matrix.js     30 屏 UI 截图矩阵 + 溢出/JS 错误回归
│   ├── shots/cdp-*-shot.js  各模块截图脚本（sb / review / folder / companion / goto / settings / shelf / cardlist / toc / width / panel / notes）
│   ├── run-tests.mjs        统一测试入口（npm test）
│   ├── check-syntax.mjs     全量语法检查（npm run lint）
│   ├── check-module-contracts.mjs  模块契约校验（npm run test:contracts）
│   ├── check-build.mjs      构建前静态完整性检查（npm run build:check）
│   ├── _gen-typeset-book.mjs 重建排版测试书
│   └── probes/              开发期验证探针（_probe*.html/js，见 SELF-TEST.md）
├── assets/_long-book.epub   长章测试书（40 段单章）
├── assets/_test-book.epub   两章测试书
├── assets/_big-book.epub    2000 章性能测试书（1.77MB）
└── assets/_typeset-book.epub 排版测试书（仿 calibre：class 缩进 + em 字号链 + 三级嵌套目录）
```

### 测试与检查（阶段 0 起）

```bash
npm test                 # 全量单测（零依赖 runner，32 个文件 / 2161 断言）
npm run test:storage     # 服务端数据层：dataStore / dataApi / 并发 / 单写者锁 / 恢复事务 / Repository 缓存 / 查询引擎 / 性能基准工具
npm run test:zip         # ZIP 读写与安全边界
npm run test:library     # 图书馆纯函数：study/ 全部 9 个模块（scheduler/locate/anchor/cardGen/cardManage/companion/quality/chapterEnd/reviewStats）+ LRU
npm run test:backup      # 模块备份脱敏 + 随手记设置随备份往返
npm run test:security    # 网页抓取 SSRF：IP 分类 / DNS 校验 / 固定地址连接 / 重定向 / 代理边界
npm run test:client      # 前端批量写入接入：1 次 /batch 代替 N 次 PUT/DELETE（假后端 + 请求计数）
npm run test:cache       # CacheRegistry：统一失效入口单测 + 真实模块接线 + 静态扫描无孤立监听
npm run test:settings    # 设置同步版本号/409 冲突：服务端语义 + 客户端多标签冲突/解决/持久化
npm run perf:storage     # 存储性能基准（1k/10k/50k × 冷热 × 仓库/HTTP；临时目录，不碰 data/）
npm run perf:zip         # ZIP 流式解压评估（inspect/full/perentry/stream 四种子进程内存峰值）
npm run test:contracts   # manifest / data.summary() / backup.export() 信封契约
npm run lint             # 全量 node --check 语法检查
npm run build:check      # 入口 / index.html 引用 / ESM import 完整性
npm run check            # 以上全部串联（提交前 / CI 用）
```

CI：`.github/workflows/ci.yml`（push / PR 自动跑）。浏览器探针（`tools/probes/`）仍需
`node server.js` + Edge 手动跑，见 `tools/README.md`。

## 架构约定

### 模块契约（新增模块只改两处）

每个模块是一个目录，至少包含 `manifest.js` 与 `index.js`：

```js
// manifest.js —— 只放元信息，不要 import 业务代码
export default {
  key: 'tasks', title: '任务管理', sub: '待办与计划',
  icon: 'task', group: '工作区', order: 40,
  status: 'ready',          // ready | planned（planned 在侧栏显示为灰色不可点）
  hideTopbarTitle: false,   // true = 内容区已有自己的大标题，顶栏不再重复
  globalSearch: false       // true 才显示全局搜索并响应 Ctrl K
};

// index.js —— 模块入口
export function mount(root) {}
export function unmount() {}   // 必须清掉自己注册的全局监听与定时器

// data.js —— 跨模块唯一只读入口（首页汇总用）
export const data = {
  async summary() {
    return {
      primary:   { label: '待办', value: '7 项' },   // 主指标
      secondary: '今天到期 2 项',                      // 副信息
      updatedAt: new Date().toISOString()              // 没有就返回 null
    };
  }
};
```

首页只调 `data.summary()` 渲染通用卡片。**新增模块只要提供 `data.js` 并在注册表加 `loadData`，
首页一行都不用改。**

模块自己的设置放 `views/<module>/settings.js`（`createSettingsStore('mw.module.<key>', 默认值)`），
不要写进全局 settings。

新增模块时只需要：① 建目录写 `manifest.js`、`index.js`（需要设置/汇总/备份再补 `settings.js`/`data.js`/`backup.js`）；
② 在 `shell/registry.js` 的 `ENTRIES` 里加一行
`{ manifest, load: () => import('../views/<module>/index.js') }`。**壳、侧栏、路由都不用改。**
若模块自带独立 CSS：把文件放 `assets/css/`，在 `manifest.js` 里写 `styles: ['xxx.css']` —— `shell/registry.js` 的 `loadModule()` 会在 mount 前 `await ensureStyles(...)`（有 Tab 级样式可再写 `tabStyles: { tab: ['xxx.css'] }`，由模块入口在渲染前 await）。**不要**再往 `index.html` 加模块 CSS 的 `<link>`（那里只留公共的 `main.css` + `shell.css`）。

三条隔离铁律：

1. **一模块一 DB**（`my-workbench-<module>`），不得读写别的模块的库；
2. **模块之间零 import**，不得引用别的模块的 store / state / view；
3. **跨模块只经只读投影**（`summary()`），不给数据句柄。

> 为什么 manifest 静态引入、业务代码动态 import：侧栏只需要几行元信息，
> 不该为了画一个导航项就把 EPUB 解析、图表这些重代码一起加载。

### 备份：每个模块各备各的

全局侧栏不再有「备份与导出」。每个模块的备份入口在自己模块的设置里：

| 模块 | 入口 | 格式 |
|---|---|---|
| 图书馆 | 设置 → 备份与恢复 | `.zip`（书籍文件/标注/书签/会话/技能/统计/设置）；默认不含 API Key |
| 随手记 | 设置 → 导出 | `.json`（统一信封：完整数据 + `mw.module.notes` 设置）/ `.md`（人读） |
| 任务管理 | 设置 → 备份与恢复 | `.zip`（任务 + 模块设置） |

文件名统一为 **`模块名-v模块版本-YYYYMMDD-HHmm.扩展名`**，例如
`图书馆-v1.0.0-20261207-1721.zip`。备份外壳带 `module / moduleVersion / schemaVersion`，
导入时校验模块归属——随手记的备份导不进图书馆，反之亦然。
`schemaVersion` 是**数据格式版本**，与 `moduleVersion`（功能版本）分开，各自独立演进。

**备份脱敏（阶段 2 · 任务 2.4）**：图书馆设置里的 `chat.apiKey`、`webSearch.tavilyKey`
默认不写入备份（导出时清空为 `''`，保留字段形状）；只有勾选「备份中包含 API Key」才会保留。
整库备份 `POST /api/data/backup` 同理：默认脱敏，body 传 `{ includeSecrets: true }` 才带密钥；
响应里的 `redacted` 列出被清空的字段。随手记旧格式（`__app='my-workbench-notes'`）仍可导入。

### 五个抽象层

业务代码**不得出现** `indexedDB` / `dexie` / `file://` / 绝对路径，只调这些接口；换桌面壳时只需替换实现文件。

| 层 | 文件 | 关键接口 |
|---|---|---|
| storage | `lib/storage.js` | `listBooks/getBook/putBook/deleteBook`；`listAnnotations/putAnnotation/deleteAnnotation`；`listBookmarks`、`listSessions`、`listSkills`、`listChunks/putChunks/clearChunks`；`getMeta/putMeta`；`exportAll/importAll` |
| fileSource | `lib/fileSource.js` | `arrayBuffer/blob/hash/objectURL/revoke` |
| llmClient | `lib/llmClient.js` | `chat({messages,onDelta,signal})`、`test()`、`linkLabel()`、`isConfigured('chat')`；`LLMError` + `friendlyError()` |
| fontProvider | `lib/fontProvider.js` | `list/css/add/restore` |
| backupProvider | `lib/backupProvider.js` | `export({includeSecrets})/import(file)`（零依赖手写 ZIP，store 模式） |

### 数据存储

**当前（数据迁移 Stage 0–7 完成后）：数据由本地服务 `server.js` 托管在 `data/` 目录，浏览器只做缓存。**

- **`data/` 目录**（`MW_DATA_DIR` 可覆盖；开发期默认 `<项目>/data/`，打包后为 userData）
  - `manifest.json`：`dataVersion`、`createdAt`、`migrations[]`、`lastMigration`
  - `settings/<scope>.json`：`shell` / `library` / `notes` / `tasks` 四组设置
  - `library/collections/*.json`：`books`（元数据，`file`/`cover` 是 URL 字符串）、`annotations`、`bookmarks`、`sessions`、`skills`、`cards`、`reviewLogs`、`studySessions`、`meta`
  - `library/books/<id>.<ext>`、`library/covers/<id>.<ext>`：书籍文件与封面（流式读写，支持 Range）
  - `library/index/<bookId>.json`：全文索引（按书拆文件，删书即删索引）
  - `library/fonts/<名字>.<ext>`：自定义字体文件
  - `notes/notes.json`、`tasks/tasks.json`
  - `backups/`：`POST /api/data/backup` 生成的 zip（保留最近 10 份）；`tmp/`：原子写入中转目录
- **接口**：`/api/data/*`，全部需要本机令牌（`x-wb-token` 请求头；GET/HEAD 也接受 `?t=`，
  因为 `<img src>` 带不了自定义头）。实现在 `dataApi.js`，路径校验与原子写入在 `dataStore.js`。
- **并发写入（阶段 1）**：
  - 同一集合的 PUT / DELETE / 批量（`POST /api/data/:module/:collection/batch`，body `{ops:[{op:'put'|'patch'|'delete',…}]}`）/ 迁移导入，
    整段「读 → 改 → 写」都走 `dataWriteQueue.js` 的**按集合串行队列**；不同集合互不等待，可并行。
    批量接口一次读、一次原子写（N 条修改只写 1 次文件），任一条失败整批不落盘。
  - 队列只保证**当前 Node 进程内**串行。跨进程由 `dataDirLock.js` 的单写者锁保证：启动时在
    `data/.server.lock` 写入 PID，**同一 `data/` 只允许一个 server 实例**；第二个实例（另一个
    `node server.js`，或桌面壳开发模式与浏览器服务同时开）会启动失败并提示占用者 PID。
    上次崩溃留下的陈旧锁（PID 已退出）会自动接管；确认无实例运行时也可手工删除锁文件。
  - `data/.server.lock` 是运行期文件，不进备份 zip、不进恢复前快照、恢复时跳过。
- **数据访问边界与集合读缓存（阶段 4.1）**：
  - `collectionRepository.js`：`业务模块 → /api/data/*（dataApi）→ CollectionRepository → JSON 文件`；
    集合路径映射（`collectionRelPath`）只在仓库里；dataApi 不再直接 `readCollection/writeCollection`。
  - 读缓存：每个 `dataDir` 一个仓库；每次读先 `stat` 比对 stamp（`mtimeMs|ctimeMs|size|ino`），
    未变 → 直接返回缓存数组（不读盘不解析）；外部修改 / 恢复 / 回滚 → 自动重读。
  - 写：`mutate()` 在集合写队列内「读 → 改 → 写」，成功后用写后 stamp 更新缓存；
    **写失败不改缓存**（不会把未落盘数据当已保存返回）。恢复/回滚后 `invalidateAll()` 兜底。
  - 仓库接口（`read/count/mutate/replaceAll/invalidate/invalidateAll/waitForIdle/stats`）
    是将来 SQLite 实现的同一契约（设计见阶段 4.6 文档）。
- **查询引擎与索引（阶段 4.2）**：
  - `collectionQuery.js`：ids / since / filter / sort / offset-limit / countOnly 的解析与比较器
    （与原 `dataApi` 内联实现逐条等价，500 组随机查询对拍固定）。
  - `repository.query()`：在当前 rows 快照上挂懒建辅助结构——`idMap`（`?ids=` O(k)）、
    字段等值索引（`done:false`、`recycledAt:`、`pinned:true` 等 `=` 条件走索引）、
    筛选结果缓存（≤32 条，重复 `countOnly`/分页 O(1)）、排序顺序缓存（≤16 条，翻页不重排）。
    写入成功换新快照 → 索引/查询缓存自动作废；外部改文件 → stat 变化重读。
  - 范围谓词（`due:<=now`）与 `since` 仍线性扫描内存缓存数组（不读盘/不解析）。
    20k 条微基准：旧路径 17–87ms/次 → 热查询 0.13–0.19ms/次；冷首查略慢（建索引），详见阶段 4.2 报告。
- **前端批量写入接入（阶段 4.3）**：
  - `storage.setCardsState(ids, state)`（复习页批量暂停/恢复）：旧「GET + 逐条 PUT」→ 1 次 `?ids=` GET + 1 次
    `POST /api/data/library/cards/batch`（只 `patch {state}`，保留 SM-2 字段；不存在的 id 跳过；整批原子）。
  - `storage.putCards(recs)`（新增；按章生成卡片）：1 次 `/batch` put，代替逐张 PUT（`reader.js` 已改用）。
  - 随手记：`reorder` / `ensureOrder` → 1 次 batch `patch {order}`；`purgeAll` → 1 次 batch delete；
    `importJSON` → 每 500 条一个 batch put（1201 条 = 3 次请求，旧实现 1201 次 PUT）。
  - 任务 `replaceAll` 原本就是单次 `migration/import`（替换语义），无需改动；IndexedDB 回滚路径行为不变。
- **备份 / 恢复事务（阶段 2）**：
  - `POST /api/data/backup`：打包 `data/`（跳过 `tmp/`、`backups/`、`.server.lock`），默认脱敏设置里的密钥；
    body 可选 `{ includeSecrets: true }`。备份保留最近 10 份。
  - `POST /api/data/restore`（`{file}` 或直接上传 zip）：**保留覆盖式语义**（备份中有的文件覆盖、没有的保留、新增写入），
    流程为「只读校验 → staging 副本（含恢复前快照）→ 备份覆盖进 staging → 校验最终数据 → 同卷目录 rename 切换 → 校验 → 清理」。
    校验失败当前数据一个字节都不改；切换/校验失败自动回滚；崩溃留下 journal（`<dataDir 父目录>/.mw-restore-journal-<scope>.json`），
    下次启动 `recoverInterruptedRestore` 自动回滚或清理。恢复期间 `dataGate` 关闭：其它 `/api/data/*` 请求一律 503，
    已在处理的请求先完成（等队列清空），恢复结束才放行。
  - 校验包含（阶段 6 起阈值统一在 `zipStore.ZIP_LIMITS`，`inspectZip` / `readZip` 默认强制）：ZIP 结构/ZIP64/加密/压缩方式、
    条目数（≤10000）、单文件（≤512MB）/累计解压（≤1GB）/压缩比（≤200×）、本地头 vs 中央目录一致性（含 bit3 数据描述符）、
    路径穿越/绝对路径/盘符/UNC/ADS/保留名/`.` 段、重复路径、目录文件冲突、符号链接/特殊文件属性、路径白名单、CRC32、JSON 语法、
    manifest `dataVersion`、集合/设置结构。
  - 恢复前快照：`data/backups/pre-restore-<时间>-<id>/`（回滚时也尽量保留）。
- **设置**：`localStorage` 仍是**同步读写缓存**（`mw.shell` / `mw.module.*`），改动防抖 200ms 写透到
  `data/settings/*.json`；本地为空时从服务端回填。首屏主题由服务端注入 `<html data-theme>` 保证不闪。
  **多标签脏写检测（阶段 4.5）**：服务端以「设置文件内容 sha1 前 16 位」为版本，经响应头
  `x-wb-settings-rev` 下发（不改 `settings/*.json` 格式、GET 响应体仍是原样设置对象）。
  客户端写透时带 `x-wb-settings-rev: 基线版本`；若服务端已被其它窗口更新 → **409 `SETTINGS_CONFLICT`**、
  不覆盖，弹窗让用户选「使用其它窗口的设置 / 保留本机设置 / 稍后决定」（冲突持久化在
  `mw.settings.conflicts`，刷新后仍会提示）。不带版本头的旧调用方仍是无条件覆盖（兼容探针）。
  详见 `lib/settingsSync.js` 与阶段 4.5 报告。
- **双适配器回滚**：`storage.js` / `noteStore.js` / `taskStore.js` 都有「服务端 / IndexedDB」两套实现。
  把 `mw.data.mode` 设为 `'idb'` 即回滚到浏览器本地库（数据在 `my-workbench`、`my-workbench-notes`、
  `my-workbench-tasks` 三个旧库里；迁移不会删除它们，直到你主动「释放旧数据」）。
- **释放旧数据**：左下角「外观设置」→「释放旧数据…」。三道闸：必须是 server 模式、
  服务端每个集合的条数不少于浏览器、执行前自动备份到 `data/backups/`。删除不可恢复。
- **字体**：服务端模式存 `library/fonts/` + `meta` 只记文件名；IndexedDB 模式存 `meta` 的 `ArrayBuffer`。
  两者 `restore()` 都认，老数据不用迁。
- 内存缓存与统一失效（阶段 4.4，`lib/cacheRegistry.js`）：
- `search` 的 chunks 缓存（LRU 3 本）、`dataAccess.js`（原 `state.js`）的标注缓存（LRU 20 本）与书架列表缓存、`stats.js` 统计缓存、
    `review.js` 复习页内存状态——全部用 `registerCache(name, {events, invalidate})` 登记到 **CacheRegistry**；
    模块里不再各自 `addEventListener('wb:data-restored' / 'wb:chunks-changed' / …)`。
  - registry 每个事件只挂 1 个 window 监听，收到后按事件过滤调用各缓存（`data-restored` 全清、`chunks-changed`
    只删 `detail.bookId` 那本书、无 detail 不误删）；单个缓存失效抛错不影响其它缓存；`invalidate(name)` /
    `invalidateEvent` / `invalidateAll` 可手动调用；`listCaches()` / `registryStats()` 可诊断。
  - 新增缓存必须 `registerCache(...)`；`npm run test:cache` 的静态扫描会拦住「又自己 addEventListener」的回归
    （`review.js` 数据恢复后的视图重载监听除外——那是 UI 刷新，不是缓存失效）。
  - `storage` 的 IDB 写缓存只在回滚模式使用，导入时自己 `cache.clear()`。
- **存储性能基准（阶段 4.7）**：
  - `tools/perf-storage.js`（`npm run perf:storage`）：在 `os.tmpdir()` 确定性生成 1,000 / 10,000 / 50,000 条
    `library/cards` + `tasks/tasks`，分别走**仓库层**（进程内直接 `createCollectionRepository`）与
    **HTTP 层**（真实 `startServer({port:0})` + keep-alive），记录冷/热查询（列表、分页、排序分页、范围/等值筛选、ids）、
    单条 PUT、100 条 batch patch、JSON 文件体积、内存（独立子进程 + `--expose-gc`，baseline 为空载进程）；
    结果 JSON + 报告：`docs/perf-storage-20261225.json`、`docs/PHASE-4-7-REPORT-20261225.md`。
  - 实测：**10,000 条 cards（7.27MB）以内 JSON 仍舒适**（冷查 41–46ms、单条 PUT 44–45ms、热查 1.6–1.7ms）；
    **50,000 条（36.42MB）命中 3 项 SQLite 迁移阈值**（集合规模 / 单条 PUT P95 200ms / 冷查询 P95 220–277ms），
    达到设计文档「≥2 项才进入 SQLite 实施」的触发条件；阈值与触发点（约 3.5–4 万条）见
    `docs/SQLITE-MIGRATION-DESIGN.md` §2。**当前仍不启用 SQLite**（无运行时代码变更）。
- **`study/` 纯函数单测（阶段 5.1）**：
  - `assets/js/views/library/study/` 的 9 个模块全部有零依赖单测：scheduler（20 用例，含 HARD/grade=3
    分支、答错重来、interval/ease 兜底、跨年/闰年 dueLabel）、locate（exact→prefix→fuzzy 三级定位）、
    anchor（最小假 DOM 跑归一化→Range→CFI，含跨节点/边界/emoji 代理对/错章校验）、cardGen（Prompt
    携带已出题去重 ≤40、归一化、数字题过滤、错误分支）、cardManage（编辑白名单/暂停恢复幂等/新建/
    已掌握）、companion（陪读状态机、中断作废迟到结果、历史题、anchor 窗口）、quality（考数字判定）、
    chapterEnd、reviewStats。
  - 5.1 测试顺带修 2 个小缺陷：`anchor.js` 的 emoji 代理对坐标映射（原 `slots[k]` 混用 UTF-16 偏移与
    码点下标 → 返回 null；改为逐码点累计）；`companion.js` 的数字题「后置」改为收齐后再分流（原先前
    `want` 条里的数字题会挤掉后面的非数字题）。
  - Web Worker 评估：2000 章 `buildIndex` 2515ms 中 DOM 解析 ~97%（2440ms）、切词仅 3%（86ms）、
    存储 2%、让出 1%；Worker 无 DOMParser，**暂不迁 Worker**（详见 `docs/PHASE-5-1-REPORT-20261225.md` §5）。
- **阅读器拆分（阶段 5.2a）**：
  - `views/library/reader.js` 由 1455 行单文件改为 **27 行兼容门面**（仍导出 `enterReader / leaveReader /
    renderPanes / renderShell / reflowWidth / askAI`，`library/index.js` 与所有探针零改动）；实现按职责拆到
    `views/library/reader/` **18 个模块**（`readerState` / `controller` / `shell` / `layout` / `modes` / `toc` /
    `pagination` / `panes` / `aiPane` / `annotations` / `docEvents` / `navigation` / `companionBridge` /
    `appearance` / `cards` / `keyboard` / `events` / `index`）。
  - 原 14 个模块级可变变量（定时器 / 目录折叠 Set / 节流时间 / 缓存等）统一收进 `readerState.js` 的 `rs`
    单例（唯一一份）；`state.*` 共享状态未动；reader 模块内部 **0 循环依赖**；`bindAIPane(el, {refreshPanes})`
    与 `bindEvents(root, {enterReader, leaveReader})` 用回调注入断环。
  - 验证：`npm run check` 全绿；17 个相关探针无回归（15 个拆分前后基线 `41ba2d6` 对照一致 + 55/56 通过）；
    详见 `docs/PHASE-5-2A-REPORT-20261225.md`。
- **随手记拆分（阶段 5.2b）**：
  - `views/notes/index.js` 由 1307 行单文件改为 **28 行入口**（`meta` + re-export `mount` / `unmount`，registry 与探针
    零改动）；实现按职责拆到 `views/notes/` 的 **10 个新模块**：`noteState`（`view` + `ns` 唯一可变状态 + 过滤查询）/
    `noteList`（列表·便签墙渲染 + `layoutWall` + FLIP + `loadMoreNotes`）/ `noteDrag`（拖拽排序 + 回收弧）/
    `noteActions`（loadNotes / refreshLists / commitDrop / 回收站 / togglePin / delNote / showUndo）/
    `noteFilter`（搜索防抖 + 标签筛选）/ `columnPanel`（列数面板）/ `noteEditor`（表单 + 自动保存 + 取消语义）/
    `noteSettings`（设置弹窗）/ `noteEvents`（render + onClick 委托 + 全局监听）/ `controller`（mount/unmount）。
  - 原 `view` 对象 + 11 个模块级 `let` 变量统一收进 `noteState.js`（唯一一份）；**0 循环依赖**；
    `noteDrag` 的 `commitDrop`/`recycleNote` 由 `controller.js` 通过 `configureDragHandlers` 注入；
    `loadMoreNotes` 放 `noteList.js` 断开 `noteList ↔ noteActions` 环；既有 `columns.js`/`markdown.js` 等未改。
  - 验证：`npm run check` 全绿；7 个 notes 探针拆分前后基线 `c9c3ddb` 对照一致（58=56/0、58b=22/0、59=56/0、
    63=33/0、64=11/0、65=6/0、67=12/1 —— 67 的 FAIL 两边相同，为既有问题）；详见 `docs/PHASE-5-2B-REPORT-20261226.md`。
- **图书馆共享状态拆分（阶段 5.2c）**：
  - `views/library/state.js`（199 行）改为 **18 行聚合门面**（8 个导出不变：`state / bus / data / hlColor /
    readerCSS / applyAppearance / currentBookTitle / chapterCount`，全仓库 77 处 import 零改动）；实现按职责拆到
    `stateCore.js`（`state` + `bus` + 派生）、`dataAccess.js`（`data` 门面 + `annCache` LRU20 + `booksCache` +
    两个 CacheRegistry 登记）、`appearance.js`（`hlColor` / `readerCSS` / `applyAppearance` + `wb:theme` 监听）。
  - `state` / `data` 仍是同一对象引用；缓存仍模块私有唯一一份；**0 循环依赖**；`data.js`（模块契约 summary）未改；
    `tools/cacheRegistry.test.mjs` 的静态扫描期望随之指向 `dataAccess.js`（数量仍 5 处，60 条全过）。
  - 验证：`npm run check` 全绿；6 个探针（`_probe17/16/14/26/28/35`）拆分前后基线 `8bfe3c4` 对照一致
    （16/28 的既有 ERR 两边相同）；详见 `docs/PHASE-5-2C-REPORT-20261226.md`。
- **图书馆存储层拆分 + 迁移注释修复（阶段 5.2d + 5.3）**：
  - `lib/storage.js`（989 行）改为 **61 行兼容入口**（只 `export { storage } from './storage/facade.js'` +
    当前存储架构/迁移关系说明）；实现拆到 `lib/storage/` **8 个模块**：`idbCore`（IDB 底层 + 写缓存 +
    closeIdb）/ `idbCards`（cardsByBook / dueCardsByBook / setCardsStateBulk / getCardsBulk）/
    `idbAdapter`（IndexedDBAdapter）/ `serverClient`（HTTP + listAll/putCol/byIds/importInBatches +
    SERVER_COLLECTIONS）/ `migrateFromIdb`（migrateAll：books → 8 集合 → chunks，按 id 合并）/
    `serverAdapter`（ServerAdapter）/ `backupIO`（exportAll/importAll）/ `facade`（pickAdapter + storage 自动生成）。
  - 公开接口不变（只导出 `storage`；`storage.closeIdb` / `storage.activeAdapter` 保持）；**0 循环依赖**；
    `dbPromise` + `cache` 收在 `idbCore` 唯一一份；`batchClient` / `cacheRegistryWiring` / `backupRedaction` 未改一行全过。
  - **5.3**：删除过期 Stage 5 注释（「books/chunks 仍走 IndexedDB、ServerAdapter 转调 IDB」「备份 Stage 6 补全」等），
    重写当前存储架构与「旧 IndexedDB ↔ 服务端」迁移关系（选路 → init 按 id 合并接管 → 回退 / 回滚 / 释放 / 备份语义；
    `init()` 每次加载都会跑 → 5.4 待办）；详见 `docs/PHASE-5-2D-REPORT-20261226.md`。
  - 验证：`npm run check` 全绿；5 个探针（`_probe81/82/84/75/71`）基线 `beee402` 对照一致
    （81=37/3 —— 3 个 FAIL 是探针自身 Stage 5 旧边界断言，两边相同）；详见 `docs/PHASE-5-2D-REPORT-20261226.md`。
- **数据接口拆分（阶段 5.2e）**：
  - `dataApi.js`（850 行）改为 **53 行兼容入口**（原 8 个导出不变：`handle / HttpError / COLLECTIONS /
    SETTINGS_SCOPES / gate / _restoreHooks / invalidateAllCollectionCaches / releaseRepository`）；实现拆到
    `dataApi/` **10 个 CJS 模块**：`shared`（单例：writeQueue / dataGate / _restoreHooks / repositories + 常量）/
    `http`（HttpError、safeSegment、resolveBinary、sendBinary、readRawBody、幂等删除）/ `settings`（GET/PUT +
    x-wb-settings-rev 409）/ `manifest`（collectCounts + getManifest）/ `collections`（查询、单条 PUT/DELETE、
    `/batch`）/ `migration`（import/verify + MIGRATION_BUFFERS）/ `binary`（books file/cover、index、fonts）/
    `backup`（zip + 脱敏 + pruneBackups）/ `restore`（gate + wait + restoreEngine + invalidate）/ `router`（handle）。
  - **0 循环依赖**；进程级单例只在 `shared.js` 一份；`_restoreHooks` 与 `dataStore.atomicWrite` 的测试注入点保持同一引用；
    `zipStore` / `dataSecrets` / `restoreEngine` 仍函数内 lazy require；`tools/check-syntax.mjs` 扫描范围补上
    `dataApi/`（lint 292 → 302）。
  - 验证：`npm run check` 全绿；`dataApi` 111 / `dataConcurrency` 56 / `restoreTransaction` 138 / `collectionQuery` 71 /
    `perfStorage` 119 全过；7 个探针（`_probe78/80/81/82/75/84/71`）基线 `256292a` 对照一致
    （81=37/3 同上，两边相同）；详见 `docs/PHASE-5-2E-REPORT-20261226.md`。
- **迁移完成标记（阶段 5.4）**：
  - `data/manifest.json` 新增顶层 `migrationVersion: 1` / `completedAt` / `legacySource: 'indexeddb'` 与
    `migration{version, status:'in_progress'|'completed', startedAt, completedAt, snapshot, modules{library|notes|tasks{status, snapshot, legacyCounts, fingerprint}}}`；
    顶层完成字段只在迁移 + 校验成功后写入。
  - 新端点 `POST /api/data/migration/begin`（先拍迁移前快照 `backups/pre-migration-<stamp>-<module>.zip` → 写
    `in_progress`；中断后重复 begin 复用未完成快照）与 `POST /api/data/migration/complete`（服务端用实时
    `collectCounts` 独立核对「服务端 count ≥ 旧库 count」，不满足 → 409 不写标记）；`dataApi/migrationMarker.js`。
  - 浏览器端 `lib/migrationMarker.js` 的 `runMarkedMigration`：读 manifest + 旧库 `count()` 指纹（`idbCore.storeCounts()`
    / `noteStore.countLegacy()` / `taskStore.countLegacy()`，**不读记录体**）→ 已完成且指纹未变 → 直接跳过；
    否则 begin → 按 id 合并（library：books/8 集合/chunks + 索引回读校验；notes/tasks：分页读服务端 id → 缺失走
    `/batch`）→ 校验 → complete。旧库指纹变了（回滚 idb 写新数据 / 另一浏览器有旧数据）→ 不凭标记忽略，重新补迁。
  - 同时把 `pickAdapter`/`activePromise`/`storage` 门面从 `storage/facade.js` 移回入口 `lib/storage.js`（删 `facade.js`）：
    修复 5.2d 后探针 `?seed=`/`?migrate=` 共享 activePromise、旧库迁移断言空跑的问题。
  - 验证：`npm run check` 全绿（30 文件 / 1982 断言，新增 `tools/migrationMarker.test.mjs` 77 条）；`_probe86` **33/0**
    （基线 `2e4f8c2` 上 4 通过 / 7 失败 → 能检出特性）；`_probe79` ⑥ 按 5.4 语义更新（21/0）；详见
    `docs/PHASE-5-4-REPORT-20261226.md`。
- **ZIP 安全 / 可靠性增强（阶段 6）**：
  - `zipStore.ZIP_LIMITS`（10000 条 / 512MB / 1GB / 200×）是唯一阈值来源；`inspectZip` / `readZip` / `unzipToDirectory`
    默认强制执行（`options.limits` 可覆盖），`restoreEngine.RESTORE_LIMITS === ZIP_LIMITS`。
  - 本地文件头 vs 中央目录全字段一致性（文件名逐字节 / flags / method / versionNeeded / CRC / 大小；bit 3 数据描述符）；
    数据区不得越过中央目录、不得重叠；ZIP64 定位器 / 扩展字段、`versionNeeded>20`、未支持 flags 明确拒绝。
  - 路径安全下沉：`safeEntryRelPath` 全平台收紧（`.`/空段/控制字符/保留名/尾点空格），规范化后查重、目录文件冲突、
    Unix 符号链接/FIFO/设备/socket 与 Windows 重解析点拒绝。
  - 流式评估：`npm run perf:zip`（`tools/zipStreamEval.js` + `docs/perf-zip-stream-20261226.json`）；48MB 单条目
    full ΔRSS 48.8MB / stream ΔmaxRSS 16.1MB；`readZip` 的 chunkSize 修复 2× 分配（96.1→48.0MB arrayBuffers）。
    流式恢复流程未重写（评估结论与后续方案见 `docs/PHASE-6-REPORT-20261226.md` §4）。
  - 验证：`npm run check` 全绿（31 文件 / 2101 断言，新增 `tools/zipSecurity.test.mjs` 113 条）；`restoreTransaction`
    138→144；`_probe75` 39/0、`_probe86` 33/0。
- **AI 上下文徽标 / 隐私提示 / 三种模式（阶段 7）**：
  - 新 `assets/js/lib/aiContext.js`（纯函数）：`AI_PRIVACY_NOTE`（隐私提示原文）、`AI_MODE_LABELS/NOTES`、
    `providerLabel/modelInfo`（baseUrl 主机 → 服务商 + 模型名）、`buildChatContext`（上下文徽标）、
    `contextPromptSection`（system 的【本轮上下文】段）——UI 徽标与 prompt 用同一份 ctx。
  - AI 对话区 `#aiCtxPanel`：模型服务商 + 模型名、模式（普通对话 / 当前内容辅助）、上下文徽标
    （仅书名/元信息 · 选中段落 · 当前章节 · 联网搜索：开/关）、隐私提示原文、三模式说明（整本书检索写「未实现」）。
    每条 user 消息下显示该轮实际 `context` 徽标；划词浮条 `.selbar-ctx`「将发送：选中段落 N 字 · 模型」；
    陪读面板 `.companion-ctx` 一行。
  - `sendQuestion` 用同一 ctx 生成【本轮上下文】prompt 段并回传 `onMeta.context` / `context`；prompt 明确
    「本轮没有附带正文片段」/选段字数/章节字数/联网开关，以及「不具备整本书检索能力，不要声称已读整本书」。
  - 文案修正：设置页旧「首次提问前提示 N 段」→ 隐私提示原文；`SKILL_VARS.context`「检索到的书籍片段」→
    「当前章节正文（最多 6000 字，不是检索结果）」；思维导图预设「检索片段」→「用户问题」。
  - 验证：`npm run check` 全绿（32 文件 / 2161 断言，新增 `tools/aiContext.test.mjs` 60 条）；`_probe87` **39/0**
    （mock-llm `/__log` 真实 payload 对照）；回归 `_probe32/31/23/30/33` 一致；详见 `docs/PHASE-7-REPORT-20261226.md`。
- **桌面端 UI 响应式与交互体验（阶段 8）**：
  - Electron `minWidth 1100 → 900`（按 90 屏 UI 矩阵实测）；≤1023 时侧栏 216px → **64px 图标栏**（nav `title`）。
  - 新 `tools/cdp-ui-matrix8.js`：1920/1440/1280/1024/900 × chenwu/shentan × 9 屏（首页 · 图书馆 5 Tab · 随手记 · 任务 · 阅读器 AI 区）
    = **90/90**；`--widths=720` 18/18（200% 缩放等效）；90 张截图在 `screenshots/ui-matrix8/`（gitignore）；`_probe88` **44/0**。
  - 交互：随手记回收 **5 秒撤销 Toast**；`manualSort` + `.note-sort-tag`「↕ 手动排序」角标；`Ctrl+K` 全库搜索底部
    「在随手记/任务中搜索『xxx』」（`lib/crossSearch.js` 只传关键词；其它模块 Ctrl+K 也跳图书馆打开全库搜索；任务加搜索框）；
    阅读器搜索跳转 1.2s 临时高亮 + 结果 `tabindex=0`/Enter；主题 `bg/ink` + 护眼标签 + `.ap-preview` 迷你预览。
  - 统计页空态（顶部提示 + 近 7 天 / 阅读日历 / 卡片状态）；设置页 5 组（AI 模型 / 联网与工具权限 / 本地数据与隐私 /
    数据备份与恢复 / 索引与性能）+ `<details>` 高级折叠 + 备份导入确认；弹窗焦点圈/Esc/焦点还原。
  - 验证：`npm run check` 全绿（lint 314 / 32 文件 2161 断言）；`cdp-ui-matrix8` 90/90 + 720 zoom 18/18；`_probe88` 44/0；
    回归 `_probe20/47/70/58/58b/59/63` 通过；详见 `docs/PHASE-8-REPORT-20261226.md`。
- **CSS 按模块加载（阶段 9）**：
  - `index.html` 只静态加载公共样式 `main.css` + `shell.css`（10 个 link / 168,041B → 2 个 / 46,689B = 27.8%）；
    其余 8 个 CSS 由 `assets/js/shell/styles.js` 的 `ensureStyles()` 按需注入（`STYLE_ORDER` = 改前 index.html 顺序）。
  - 声明：`manifest.styles`（library：`library.css` + `library-ui.css`；notes：`notes.css`；tasks：`tasks.css`；home：`[]`）+
    `library.manifest.tabStyles`（shelf / review / stats / skills+settings → 4 个 Tab 专属 CSS）。
  - `registry.loadModule()` 在 `entry.load()` 后 `await ensureStyles(manifest.styles)` 才返回（app.js 拿到模块 → mount 时样式已就绪）；
    `views/library/index.js` 的 `redraw()` 改 async：先 await 当前 Tab 的 CSS 再写 DOM（`drawToken` 防连点乱序、卸载/进阅读器守卫）。
  - 去重：同 href 一个 `<link>`（并发共用 Promise、已有 link 复用）；乱序访问也按 `STYLE_ORDER` 插入 → 72 组跨文件重名选择器
    （`.note-card` / `.chip` 等）级联结果不变（快照在 `tools/styleLoader.test.mjs` 的 `ALLOWED_OVERLAPS`）；
    `styleHref()` 用 `import.meta.url` 解析绝对 URL（http 与 file:// 都成立）；加载失败 warn 不 reject + 3s 超时。
  - 验证：`npm run check` 全绿（lint 317 / contracts 107 / build 53 / **33 文件 2245 断言**，新增 `tools/styleLoader.test.mjs` 84 条）；
    新 `_probe89` **50/0**（iframe 加载真实 index.html）；`cdp-ui-matrix8` 90/90；回归 `_probe88` 44/0 等；
    详见 `docs/PHASE-9-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 1：降低学习启动阻力**：
  - 章节结束不再自动出 3 题陪读 → 右栏新「引导」Tab 的 **1 个动态理解问题**（`study/chapterGuide.js` + `guideUI.js`）：
    可跳过 / 稍后再想；没有值得验证的点时只给一句 `summary`；prompt 带「读者关注」信号（本章高亮 ≤6 / 笔记 ≤4 /
    学习素材 ≤4 / 本轮提问 ≤5）+ 上下文徽标计数；`guideState.phase = idle|asking|awaiting|assessing|feedback|summary|done|skipped`。
  - 右栏 4 Tab：AI 对话 / 引导 / 陪读 / 笔记（多题「陪读」保留手动「现在问我」）。
  - AI 回答下新增「转为理解练习」「保存为学习素材」：素材存 `annotations`（`kind:'material'`，`sourceKind:'ai'`，
    `sourceLabel:'AI 延伸讨论'`），不建待复习卡片；「转为理解练习」用该回答作 `reference` 走「引导」Tab 作答 → 反馈。
  - 设置页改「章节理解引导」开关（`#compEnabled`），取消 `#compCount`；顺手修了 `companionBridge` 的 `$` 未 import
    （原「章节结束自动三问」真实调用会 ReferenceError）。
  - 验证：`npm run check` 全绿（lint 321 / 34 文件 2305 断言，新增 `chapterGuide.test.mjs` 60 条）；新 `_probe90` **50/0**；
    回归 43=29/0、47=12/0、46=14/0、48=8/0、49=19/0、87=39/0；`cdp-ui-matrix8 --quick` 18/18；
    详见 `docs/LIBRARY-AI-PHASE-1-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 2：费曼式理解验证**：
  - 新 `study/feynman.js`：四档理解状态（尚未理解 / 部分理解 / 基本理解 / 能够迁移）+ `normalizeDiagnosis` +
    `buildDiagnosisMessages`（`【读者解释】` / `【读者的重新解释】`，可选 `【参考解释】`）。
  - 反馈改为费曼三段：**你理解正确的部分 / 最重要的盲区（只一个）/ 下一步引导**，带 `followUp / understanding /
    understandingReason / goalMet`；练习目标 `guide.goal`；`guideState` 新 `round / diagnosis / history / userUnderstanding /
    goalMet / cardDecision`。
  - 一次针对性追问 → 重新解释（round 1）→ 再诊断（goalMet）；四档状态用户可修正（`correctUnderstanding` +
    「不是绝对的能力测量」文案）；最终确认「生成知识卡片 / 暂不生成」→ 确认后 `storage.putCard`
    （`generatedBy:'feynman'`、`understanding`），确认前不建卡。
  - 验证：`npm run check` 全绿（lint 324 / 35 文件 2359 断言，`feynman.test.mjs` 31 + `chapterGuide.test.mjs` 83）；
    新 `_probe91` **45/0**；`_probe90` 50/0；回归 43=29/0、47=12/0、87=39/0；
    详见 `docs/LIBRARY-AI-PHASE-2-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 3：建立高质量卡片与来源记录**：
  - 新 `study/cardSchema.js`：三种卡片类型（概念理解卡 / 原理机制卡 / 应用迁移卡）+ 四档来源（书本知识 /
    AI 延伸讨论 / 用户个人理解 / 来源未验证）+ 关联结构（`concepts[]` / `example` / `counterfactual`）+
    `importance`（★ 重点）；旧卡读取默认（type 缺省 concept；sourceKind 按 excerpt → book/unknown）。
  - `cardGen` prompt/schema/normalize 产出 type + 结构字段（sourceKind 'book'）；`cardManage` 编辑白名单 / newCard 扩展。
  - **确认后入队**：`reader/cards.js` 生成后弹勾选确认弹窗（确认前 0 张入队；取消勾选只写勾选的；取消不新增）。
  - `review.js` 卡片列表类型/来源/★标签 + 展开显示关联结构；编辑/新建表单新增 `#cfType #cfSrc #cfConcepts
    #cfExample #cfCf #cfImp`；调度字段不动。
  - 验证：`npm run check` 全绿（lint 327 / 36 文件 2398 断言，`cardSchema.test.mjs` 39）；新 `_probe92` **34/0**；
    回归 41=10/0、51=33/0、52=27/0、52d=22/0、90=50/0、91=45/0；详见 `docs/LIBRARY-AI-PHASE-3-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 4：实现记忆强化引擎**：
  - 新 `study/recallSchedule.js`：可配置阶梯 **1→3→7→16→35 天**（`study.memory.ladder`）、`ladderStep` 档位、
    `scheduleDecision/scheduleRecall`（again→第 1 天 / partial 退一档 / good 进一档 / strong·transfer 进两档 /
    长期逾期最多进一档）、`combineRecallOutcome`（自评+AI 取更保守，AI 不确定以自评为主）、`buildDailyQueue`
    （逾期→重点→失败次数→due；默认每日 **3** 张可调，`rest` 保留不隐藏）、`snoozeCard`、`buildReviewLog`。
  - 新 `study/recallAssess.js`（语义评估 Prompt + 五档 quality + uncertain）、`study/recallHints.js`（方向→结构→关键词 3 级提示）、
    `study/elaboration.js`（解释现象 / 已有知识的关系 / 反事实推演；成功回忆才给 1 个，可换角度）。
  - `review.js` 队列重写：答案默认隐藏 → 文字回忆 → 逐级提示 → AI 评估 → 参考答案 → 5 档自评 → 阶梯调度 → 完成页；
    「显示答案」未尝试 → 明确不算成功（`mode:'peek'`，again / 1 天）；AI 失败不丢回答、可重试；
    完成页明示「还有 N 张到期…没有隐藏」；`reviewLogs` 扩为独立复习记录（userAnswer / selfRating / aiAssessment /
    outcome / intervalBefore·After / dueAfter / step / overdue / hintsUsed / elaboration）。
  - 设置页新「复习与记忆」组（`#memDailyGoal` / `#memLadder`）+「删除全部复习记录」；`serverAdapter.listReviewLogs()`
    无参修复（服务端模式原来 0 条）。
  - 验证：`npm run check` 全绿（lint 336 / 40 文件 2449 断言，+4 文件 51 条）；新 `_probe93` **84/0**（含刷新后记录仍在 →
    删除）；回归 39=44/0（按阶段 4 语义更新）、41=10/0、51=33/0、52=27/0、52d=22/0、90=50/0、91=45/0、92=34/0；
    `cdp-ui-matrix8 --quick` 18/18；详见 `docs/LIBRARY-AI-PHASE-4-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 5：复习入口融入首页和阅读器**：
  - 新 `lib/libraryIntent.js`（sessionStorage 一次性意图）+ `study/todayLearning.js`（纯函数）+ `data.todayLearning()`；
    首页 `#homeToday`「今天的学习」：今日到期数、今日建议 1–3 个、开始今天的回忆、继续上次阅读、上次读到、
    待理解问题（`meta['study.lastGuideQuestion']`）、近 7 天进展、今天真正理解了哪个知识点。
  - 「开始今天的回忆」→ 意图 `today-review` → 图书馆挂载后直接进今日重点队列（`requestReviewAutoStart`）；
    「继续上次阅读」→ `open-book` → 直接打开阅读器。
  - 阅读器工具栏「复习」→ `reader/quickReview.js` 弹窗（本书待复习列表 +「开始回忆 1 张」→ 主动回忆 →
    AI 评估 → 5 档自评 → 阶梯调度 → reviewLog →「回到阅读」）；划词浮条「转为理解练习」「保存素材」
    （`seedPracticeFromSelection` / annotations kind material + sourceKind book，不建卡）。
  - `reader/wrapUp.js`：章节结束非模态学习收尾条（今天读到了哪里 / 今天真正理解了哪个知识点 / 本章卡片 /
    到期复习；「复习 1 张」「理解这一章」「先这样，继续阅读」）。
  - 验证：`npm run check` 全绿（lint 342 / 41 文件 2457 断言，+`todayLearning.test.mjs` 8）；新 `_probe94` **48/0**；
    回归 71=16/0、43=29/0、47=12/0、46=14/0、48=8/0、49=19/0、87=39/0、90=50/0、91=45/0、92=34/0、93=84/0、
    39=44/0、52d=22/0；`cdp-ui-matrix8 --quick` 18/18；详见 `docs/LIBRARY-AI-PHASE-5-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 6：个人学习档案与每周总结**：
  - 新 `study/learningProfile.js`：四档掌握状态（已阅读 / 已解释 / 延迟回忆成功 / 能够迁移，只由学习证据推导，
    不看阅读时长或卡片数量）；`buildBookProfiles` 每本书知识点状态；`buildWeeklySummary` 近 7 天（本周阅读 /
    理解练习 / 延迟回忆成功 / 反复盲区 / 下周复习建议，带 cardId / 次数 / 时间依据）。
  - 统计页新 `#studyProfile`「学习档案」+ `#weeklySummary`「每周总结」；`guideUI` 把每次解释评估写
    `studySessions kind:'guide'` 作为解释证据。
  - 验证：`npm run check` 全绿（lint 345 / 42 文件 2469 断言，`learningProfile.test.mjs` 12）；新 `_probe95` **19/0**；
    回归 26、76=14/0、77=10/0、88=44/0、90=50/0、91=45/0、92=34/0、93=84/0、94=48/0；`cdp-ui-matrix8 --quick` 18/18；
    详见 `docs/LIBRARY-AI-PHASE-6-REPORT-20261226.md`。
- **图书馆 AI 学习体验重构 · 阶段 7：完整 UI 与回归测试（收尾）**：
  - 新 `_probe96` **20/0**：空数据（首页 / 学习档案 / 周总结空态 + 骨架屏）、加载态（`.review-loading`）、
    暂停卡不计到期、**离线 AI 请求失败 → 回答不丢 → 仍可自评 → 3 天 → `aiAssessment:null` → 统计页延迟回忆成功 1**。
  - `cdp-ui-matrix8 --no-shots` **全量 90/90**（5 宽度 1920–900 × 浅/深 × 9 屏，0 exception / 0 log error）；广泛回归 34 探针通过。
  - 验证：`npm run check` 全绿（lint 346 / 42 文件 2469 断言）；`_probe23` / `_probe81` 既有失败（基线复现，探针过时）；
    详见 `docs/LIBRARY-AI-PHASE-7-REPORT-20261226.md`。**图书馆 AI 学习体验重构阶段 0–7 全部完成**。
- **已知限制 · 优先修复 4 项（2026-12-26）**：
  - `dataStore.atomicWrite/atomicWriteStream` 的 rename 加有限退避重试（EPERM/EBUSY/EACCES，20/50/100/200ms，最多 5 次尝试）；
  - `reader/events.js` 的 resize / root click / root wheel 改命名 handler + 先 remove 再 add（不再随 `enterReader` 重复挂）；
  - 更新过时探针 `_probe23`（guide 预设已移除 → mine-old）、`_probe81`（books/chunks 走服务端 + 完整导出 → 42/0）；
  - `chapterGuide.buildWeakPointSignals` + `guideUI`：cards 的 lapses/partialCount/lastOutcome → 引导 signals 的 `weakPoints` → prompt / 上下文徽标。
  - 验证：lint 348 / 42 文件 **2486** 断言；`_probe97` 5/0、`_probe98` 7/0；详见 `docs/LIMITATIONS-FIX-20261226.md`。

> **迁移已完成**：方案与阶段划分见 [`docs/DATA-MIGRATION.md`](docs/DATA-MIGRATION.md)；
> 性能与桌面化约束见 [`docs/PERF-CONTRACT.md`](docs/PERF-CONTRACT.md)。
> 现在「换端口 / 换浏览器 / 换桌面壳」都不会丢数据——它只取决于 `data/` 目录在哪。

### 三栏布局

阅读器按《阅读应用三栏布局规格说明》实现：

- **宽屏（≥1440px）**：左栏 240px（目录/笔记/书签/搜索）、正文自适应、右栏 380px（AI/笔记）三栏并排。**左右两栏都可拖拽调宽**（左 180–420、右 320–560），松手记住。
- **左栏**：图标条常驻（56px，目录/笔记/书签/搜索四个图标）；点图标向右滑出对应面板（合计 240px），**再点同一个图标收回**（面板右上角 × 也可收起）；菜单里可完全隐藏，隐藏后左边缘出现悬浮入口。工具栏不再放目录按钮。
- **正文**：单栏，容器最大 760px 并居中，中文约 40–44 字/行，行高 1.7–1.9；空间不足时优先让左右栏变形态，不硬压正文。导入书自带的页宽/白底 CSS 会被主题强制覆盖。
- **右栏**：可拖拽左边缘调宽（320–560px），松手记住；对话流独立滚动，输入框固定在底部。
- **中屏（1024–1440px）**：右栏转为悬浮抽屉（约 1/3 宽），默认收起；正文拿回宽度。
- **窄屏（<1024px）**：左栏转浮层，进入时默认收成 60px 图标条；正文单栏限宽。
- **三种阅读模式**（工具栏 ⋯ 菜单）：对照学习（目录 + 正文 + AI）、专注阅读（两栏隐藏，Esc 退出）、集中问答（左栏收起、AI 加宽到 480px）。
- **状态记忆**：左栏形态、右栏宽度、阅读模式存 `settings.ui`；右栏开合在宽屏/窄屏分开记，下次进入恢复。

### 随手记：便签墙为什么不用 CSS 多列

便签墙**没有**用 `column-count`，而是 JS 分列（每列一个纵向 flex 容器）。

原因只有一个：`column-count` 的**列高平衡算法**在插入一个元素时会重新分配整面墙的卡片。实测把一张便签插到中间，卡片跨列位移达 **269px**，7 列下更乱——那样做不出「拖着便签移动时周围便签平滑让位」的效果，只会乱飞。分列后插入只影响本列，推开动画才成立。

| 项 | 做法 |
|---|---|
| 断点 | **列优先 + 动态规划**，最小化最高列高（`views/notes/columns.js`） |
| 为什么不用贪心 | 最短列贪心会变成行优先，阅读顺序与 `column-count` 不一致；DP 的参差与 `column-count` **完全相同**（实测 0/0、110/110、727/727） |
| 拖拽落点 | 指针在目标卡**上半区插前 / 下半区插后** |
| 推开动画 | **FLIP**：记录旧位置 → 改 DOM → `transform` 反向位移 → 归零。没有 CSS 属性可以 transition「因兄弟节点变化而移动」的距离 |
| 只动两列 | 源列塌陷、目标列扩张，**其余列零位移**（探针断言 `crossed=0`） |
| 列数 | 按可用宽度收敛（`effectiveColumns`），不再用媒体查询——媒体查询会覆盖用户手选的列数 |

性能：n=400 时 DP 耗时 **2.5ms**。纯函数层有 79 条单测（`columns.test.mjs`）。

### 随手记的行为约定

| 项 | 行为 |
|---|---|
| 标题 | 顶栏在随手记页**不显示标题**（只留主题选择器），内容区 `.notes-title` 是唯一标题 |
| 搜索 | 只有模块内搜索框；全局搜索（Ctrl+K）只在图书馆生效。关键词同时匹配**标题 / 正文 / 标签**，命中词高亮（`--amber-soft` 底 + `--amber` 下划线） |
| 正文渲染 | 轻量 Markdown：`#`~`######` 标题、`**粗体**`、`*斜体*`、`` `行内代码` ``、`-`/`1.` 列表、`>` 引用；`->`/`=>` 显示为 `→`（行内代码内不转） |
| 排序 | **置顶 → 更新时间倒序**。拖拽 = 把该便签「更新」了一遍：在落点前后两张便签的 `updatedAt` 之间插中间时间戳，所以拖到指定位置就停在指定位置 |
| 标签筛选 | 胶囊由真实标签生成；切换带 FLIP 位移动画。**标签过滤优先于置顶**：不含该标签的置顶便签不会显示 |
| 回收站 | 页面底部居中的**弧形区**（半页宽），平时隐藏，拖拽接近（外扩 16px）才高亮；松手即回收，无确认框 |
| 设置 | 入口在筛选行最右侧，内容只有「存储位置」段 + 导出/导入 |

### 任务管理（P2 模块契约试点）

| 项 | 行为 |
|---|---|
| 数据 | 独立 DB `my-workbench-tasks` v1，store `tasks`；设置 `mw.module.tasks` |
| 模型 | `{ id, title, note, due, priority, done, doneAt, createdAt, updatedAt }` |
| 排序 | 未完成在前 → `due` 升序（空排后）→ 优先级降序 → `updatedAt` 降序 |
| 筛选 | 全部 / 今天 / 已完成；设置可在「全部」中隐藏已完成 |
| 操作 | 勾选完成、新建/编辑弹窗、删除二次确认、空状态 |
| 备份 | 设置 → 备份与恢复；文件名 `任务管理-v0.1.0-YYYYMMDD-HHmm.zip`，payload=`{tasks,settings}` |

首页通过 `views/tasks/data.js` 的 `data.summary()` 自动出现「任务管理」卡片，首页代码零改动。

### 拖拽：为什么只有一个 dragover 监听

拖拽时「占位块该在哪」**只能有一个决策者**。早先让每张卡和便签墙各自监听 `dragover` 并各自搬占位块，结果占位块插进列里后**光标底下就是占位块自己**，卡片处理器不触发、墙处理器把它搬到列末，搬走后光标落回卡片 → `A,END,A,END…` 无限交替，用户看到的就是「同一个向下动画被无限重复」。

现在：

- 只在便签墙容器上监听 `dragover`/`drop`，卡片只负责 `dragstart`/`dragend`
- `.note-placeholder { pointer-events: none }` —— 占位块永不参与命中测试
- 命中判定用 `layoutBox()`（`offsetLeft/offsetTop`），**不能用 `getBoundingClientRect()`**：后者包含 FLIP 动画的 `transform`，动画期间会把指针算到隔壁卡片
- 指针落在占位块自己矩形内时直接 return（稳态）

详见 `过期文件/BUG-20261206-drag-jitter.md`（含两次误判的完整排查记录）。

### 主题与阅读器

- 主题 15 套（`lib/theme.js`），切换时派发 `wb:theme`；`appearance.js`（由 `state.js` 聚合导出）的 `readerCSS()` 把语义色解析成具体值注入书页 iframe，`renderer.setStyles()` 应用，不做轮询。
- **切换入口在左下角「外观设置」**：点开是主题色板（恬淡/清朗/夜间三组），选中即生效并持久化。顶栏不再放主题下拉——主题是全局能力，不该挂在每个模块的上下文里。
- 高亮色由 `hlColor(key)` 从 `--amber/--green/--accent/--red` 派生（浅色 alpha 0.42 / 深色 0.30）；`library.css` 里 `--overlayer-highlight-opacity: 1` 避免与 foliate 自带的 0.3 叠加（否则几乎看不见）。
- **标注定位一律用 EPUB CFI**，不用页码/坐标；改字号/行距/页宽后按 CFI 回位（`restoreCfi`），切分页↔滚动按书级进度回位（`restoreFraction`）。
- **滚动模式是「按章滚动」**：foliate 的 `flow=scrolled` 只在一章内连续滚动，进入下一章会重新定位，不做跨章拼接。这是有意取舍：跨章连续滚动需要自己拼接章节、映射进度与 CFI，代价很高。
- 排版参数按书记忆（`book.layout`），全局设置作为新书默认值。

### 排版：默认尊重原书

阅读器默认**以书自带的排版为准**，本项目的字号/行距/缩进/段距只在书没声明时才作兜底。

| 项 | 默认 | 说明 |
|---|---|---|
| `layout.overrideLayout` | `false` | 勾选后才用本项目的排版强制覆盖书 |
| `layout.indent` | `2`（字） | 首行缩进兜底值；书自己写了 `text-indent` 就以书为准 |
| `layout.widthMode` | `'pct'` | 页宽单位：`pct` 按可用宽度百分比 / `px` 固定像素 / `full` 占满 |
| `layout.widthPct` | `100` | pct 模式的百分比（40–100） |
| `layout.width` | `760`（px） | px 模式的宽度（480–1800） |
| `layout.fs` / `lh` / `para` | 17px / 1.9 / 10px | 同上，书没声明才生效 |

**三种页宽模式最终都折成绝对 px** 再交给 foliate：它会把 `max-inline-size` 乘进 CSS 变量算网格（`--_max-width: calc(max-inline-size * 栏数)`），**百分比会让 `calc` 失效**。`pct`/`full` 由 `textAvailWidth()`（整行宽 − 左右栏 − 拖拽条）折算，所以**拖动左右栏时正文会自动跟着变**。拖动与窗口缩放走 `reflowWidth()`：只改 `max-inline-size` 一个属性，不重建文档也不重放标注。

实现靠 **CSS 层叠而非 JS 判断**：书里几乎总用类选择器（`.calibre2`），特异性高于本项目的元素选择器（`p`），所以只要不写 `!important`，书自然赢；书没声明该属性时普通声明才生效——正好是「兜底」语义。字号基准写在 `html` 上（书里的字号多是 em，基准放 body 会被书的 body 规则顶掉）。

**字体是唯一的例外，始终强制**：字号/行距/缩进可以「书优先」，但字体是用户在设置面板里主动挑的，选了没反应就是功能坏了。所以 `font-family` 一律 `!important` 并覆盖到正文常见容器（只写 `body` 会被书的类规则盖住继承值）；`pre/code` 保留等宽——那是语义不是偏好。这与 SageRead 的取舍一致（它默认 `overrideLayout:false` 但 `overrideFont:true`）。

**背景色与文字色始终强制**：项目有 15 套主题，书普遍硬编码白底黑字，不强制的话深色主题下会闪出一整页白纸。

> ⚠️ **CSP 必须放行 `blob:`**（`style-src` 与 `font-src`）。foliate 会把书的 CSS 读出来重写成 blob: URL 再挂回 `<link>`，书页本身也是 blob: 文档。缺 `blob:` 时书里所有排版声明会被整份丢弃——表现为缩进消失、标题不居中、字重丢失，看起来像「排版做得差」，实际是样式表没加载。详见 `开发总文档.md` 与探针 `_probe53`。

**目录**：深度优先渲染（层级正确）、可折叠、当前章高亮并自动滚到可视区中部。折叠状态按 foliate 分配的 `item.id` 记，不用 label——真实书里「小结」「前言」这类标题会重复。

- **长标题**：左栏 240px 放不下，每行带原生 `title`，悬停即见全文（用原生提示而非自绘浮层：左栏是滚动容器，浮层会被裁掉）。
- **折叠优先级高于自动定位**：自动展开祖先与滚动定位只在「当前章节变了」时执行一次。否则每次重绘都按当前章展开，用户正在读某个子章节时就收不起它的父章节。
- **折叠后仍能定位**：收起含当前章的父项时，该行左侧出现竖线，并在下一行以 `↳ 当前章名` 标出正在读哪一节（点它直接展开）。提示单独成行而不是挤在标题后——240px 放不下两个标题，实测会把父章节名压成「第一部…」。

## 配置模型（AI）

设置页（模块顶部「设置」）填三样即可：

| 项 | 示例 |
|---|---|
| Base URL | `http://localhost:11434/v1`（Ollama） / `https://api.deepseek.com/v1` |
| 模型名 | `qwen2.5:7b` / `deepseek-chat` |
| API Key | 本地模型可留空；云端填自己的 Key（只存本机） |

### Ollama 本地部署

1. 安装 Ollama 后运行 `ollama serve`，拉模型：`ollama pull qwen2.5:7b`
2. Base URL 填 `http://localhost:11434/v1`，模型名 `qwen2.5:7b`
3. 默认链路「本地代理」：页面请求 `/api/ai/*`，由 `server.js` 转发到 Ollama，**不受 CORS 限制**

### LM Studio / vLLM

- LM Studio：开启 Local Server（默认 `http://localhost:1234/v1`），设置里打开 CORS
- vLLM：默认 `http://localhost:8000/v1`
- 设置页有一键预填按钮，填完核对模型名即可

### CORS 排查（切到「直连」链路时）

1. 浏览器控制台出现 `blocked by CORS policy` → 在模型服务端放行来源（Ollama 需设置 `OLLAMA_ORIGINS=*` 或用代理链路）
2. 页面是 http 而端点 https / 反之 → 混合内容会被拦，改用「本地代理」
3. 代理链路下报「网络不可达」→ 先在终端 `curl http://localhost:11434/v1/models` 确认服务在跑、端口没写错

### Agent 模式（模型自己动手）

提问时应用会把工具清单交给模型，由它自己决定要不要用、用哪个、用几次（最多 4 轮）。工具都在浏览器里执行——书本正文存在本机 IndexedDB，服务端读不到。

| 工具 | 作用 | 何时用 |
|---|---|---|
| `read_chapter(index)` | 读取本书某一章正文（单次上限 6000 字） | 问「这章讲什么」「总结第二章」「原文依据」时，模型先读再答 |
| `web_search(query)` | 联网搜索（Bing 免 Key / Tavily 可填 Key） | 判断自己的知识可能过期或不足时；设置页可关闭 |
| `web_fetch(url)` | 抓取某个网页正文（限 2MB / 12000 字） | 搜索结果需要细读时；只接受搜索结果里的链接 |

- 聊天里会显示步骤：「正在读取第 2 章… / 已读取「第二章 …」307 字」「正在联网搜索… / 已搜到 5 条（Bing）」「正在读取网页正文… / 已读取网页「…」171 字」。
- 每条回答下方标注实际用到的信息层，例如 `来源：内部知识`、`来源：内部知识 + 书中原文`、`来源：内部知识 + 联网检索`、`来源：内部知识 + 网页正文`。
- 系统提示里会带一份**目录**（章节编号 + 标题，最多 80 条），模型按编号读章，不需要你手动贴正文。
- 模型/服务商不支持 tool calling（例如部分本地小模型）时自动降级为普通对话，界面提示「模型不支持工具调用」。
- 关闭「联网搜索」只是去掉 `web_search`，`read_chapter` 仍然可用。
- 对照：WorkBuddy / DeepSeek Harness 这类 Agent 还有文件、命令、知识库、连接器、任务规划与长期记忆；本项目目前是 3 个工具 + 4 轮循环。

### 回答依据：三层来源

系统提示里写死了优先级，模型按这个顺序取用：

1. **参数化知识**（训练时学到的）：常识、概念、推理，能直接答就直接答，不为了显得严谨每次都检索。
2. **本轮用户消息里实际附带的上下文**（见 AI 面板的「本轮上下文」徽标：选中段落 / 当前章节）：问「这段 / 这章 / 这本书」时以它为准；需要更多原文用 `read_chapter`。与外部信息冲突时说明差异，不用外部知识覆盖原文。
3. **工具检索**：只在模型判断「记忆可能过期或不足」时才发起——时效性信息（新闻、价格、版本、政策、人物近况）、具体数据、拿不准的事实。先 `web_search`，需要细读再用 `web_fetch`。

检索后仍不确定、结果不相关或抓取失败时，要求模型明确说「没查到可靠信息」，不得编造；引用外部信息要附来源链接。

### AI 行为说明（重要）

- **提问不会检索整本书**：普通对话只发「书名 / 作者 / 当前章节名 / 目录」等元信息 + 你的问题；只有你选中段落，或用带 context 变量的技能时，才把选中段落 / 当前章节正文（≤6000 字）随消息发出；模型还可按需调用 `read_chapter` 读某一章（每次 ≤6000 字）。不做跨章节的整本书检索。每轮实际附带了什么，以 AI 面板的「本轮上下文」徽标为准。
- **模型是否联网取决于服务商**：本程序只做原样转发。Kimi / Perplexity / 开启 web search 的 OpenAI 接口会自己联网查；普通本地 Ollama 模型没有联网能力，只能凭自身知识回答。
- 默认技能只有「生成思维导图」（可在技能页关闭），也是唯一会附带**当前章节正文**（≤6000 字）的技能——那是你正在读的内容，不是检索。原「阅读向导」长提示词已删除（它会限制联网与自由作答）。
- 对话输入框 **Enter 发送、Shift+Enter 换行**（中文输入法组合中不会误发）。
- 回答下方保留「存为笔记」「存为摘录」。
- AI 回答按 **Markdown 渲染**（标题、粗体、列表、表格、引用、代码块、链接），不再显示 `##`、`**`、`|` 这些原始符号；用户消息仍按纯文本显示。渲染前先转义 HTML，链接只放行 http(s)。
- 站内搜索（`Ctrl F` / `Ctrl K`）仍使用本地关键词索引，与 AI 无关。

## 安全与隐私

- 服务只监听 `127.0.0.1`，拒绝非本机访问与跨站 POST。
- 每次启动生成随机令牌注入 `index.html` 的 `<meta name="wb-token">`，`/api/*`（除 `/api/ping`）必须携带。
- **唯一联网出口**：`/api/ai/chat`（SSE 透传）、`/api/ai/test`；API Key 随请求体由页面带来，**服务端不写日志、不落盘**。
- CSP：`script-src 'self'`（内联事件处理器会被禁用，写代码时注意）、`connect-src 'self' https: http://localhost:* http://127.0.0.1:*`、`frame-src 'self' blob:`。
- API Key 只存在本机 `localStorage`；**备份默认脱敏**：模块备份 / 整库备份默认不写 `apiKey`、`tavilyKey`
  （图书馆设置里勾选「包含 API Key」或整库备份传 `includeSecrets:true` 才会保留）。用脱敏备份恢复后需重新填写 Key。
- **网页抓取 SSRF 防护（`webFetchGuard.js`）**：`/api/web/fetch`（AI 的 `web_fetch` 工具）先 DNS 解析并校验
  **所有** IPv4/IPv6 地址是否公网（拒绝回环/私有/链路本地/CGNAT/文档/组播/保留、IPv4-mapped、NAT64、6to4、Teredo 等），
  再用固定 `lookup` 把连接钉在已验证 IP 上（Host / SNI / TLS 证书校验仍按原主机名）；每次重定向重新校验；
  DNS 失败/不确定默认拒绝；20 秒超时、2MB 响应上限。**不支持代理**：不读取 `HTTP_PROXY` 等环境变量，环境变量代理不能绕过校验。

## 常见问题

**上游报 `unknown variant 'ai'` / `messages[n].role` 不合法**
2026-12-04 前的 bug：本地会话把回答存成 `role:'ai'`，多轮时原样发给了模型（OpenAI 兼容接口只认 `assistant`）。已修；若仍出现，强制刷新（Ctrl+F5）确保加载新脚本。

**明明能聊天，却提示「模型不支持工具调用」**
旧版判定用 `/tool|function/` 粗匹配，某些 400 的错误信息里本来就含 `tool` 这个词（例如角色枚举），会被误判。现改为只认「does not support tools / 不支持工具」这类明确措辞。

## 已知限制

- 备份导出/恢复已完成三模块端到端回归（`_probe75`：图书馆 / 随手记 / 任务管理）；随手记 JSON 备份暂不含 `mw.module.notes` 设置（见 `开发总文档.md` 的已知限制）。
- 大书解析在主线程分片执行（每 8 章让出一次），**没有用 Web Worker**；2000 章实测主线程最大停顿 105ms。
- 50MB / 2000 章规格未实测（环境限制），现有数据是 2000 章 / 1.77MB / 4 秒。
- headless 虚拟时间下同一页面第二次 `view.open` 会挂起，属环境限制；真实浏览器请人工确认「退回书库再进书」。
- 跨书搜索跳转、浮条「问 AI」尚未单独点测。

## 许可证

- `assets/js/foliate/` 为上游 foliate-js（MIT），LICENSE 随库保留。
- 本项目个人自用、不商用、不分发。若将来分发或对外提供网络服务，需注意 AGPL 相关义务（见项目工作日志）。
