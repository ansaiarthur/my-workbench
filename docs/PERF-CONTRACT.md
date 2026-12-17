# 性能契约与桌面化路线

> 日期：2026-12-08（整合版，2026-12-08 16:59 校准）
> 适用项目：my-workbench
> 配套文档：[`docs/DATA-MIGRATION.md`](DATA-MIGRATION.md)
> 用途：① 给现有与未来所有模块立性能规矩；② 规划「浏览器 + 本地服务为开发主战场、桌面壳为日常窗口」的路线。

**版本说明**：本文由《性能契约与桌面化路线.md》整合进仓库，并按当前代码实况做了勘误与校准。
所有校准点集中记在[第 11 节](#11-勘误与校准相对原始文档)，正文中涉及处标 `【校准】`。

---

## 0. 一页摘要

- **模块变多不是问题**：manifest 静态引入 + 业务代码懒加载 + 一模块一库，已经把「加模块」的成本压到几乎为零。
- **真正的问题是三条轴**：数据量增长、使用时长增长、缓存与备份无上限。
- **对策**：五条性能契约（C1–C5）+ 一张性能预算表 + 一份新模块准入清单 + 一套回归测量方法。
- **桌面化路线**：阶段 0 继续浏览器 + 本地服务 → 阶段 1 Edge「安装为应用」→ 阶段 2 Electron 薄壳（复用同一 `server.js`）→ 阶段 3 仅在存储迁移完成且确有需要时评估 Tauri。
- **开发方式不变**：始终在浏览器里对着本地服务调试；桌面壳只负责托盘、自启、分发。

---

## 1. 为什么现在立契约

现在的已知数据（来自 `README.md` / `SELF-TEST.md`，2026-12-08 核对）：

| 项目 | 现状 | 依据 |
|---|---|---|
| 便签墙分列 DP | n=400 时 **2.5ms**（单测阈值 `dt < 200`） | `views/notes/columns.test.mjs` `perf-400` |
| 2000 章书解析 | 1.77MB / **4 秒**，主线程最大停顿 **105ms**（未用 Worker） | `_probe27`，SELF-TEST 性能表 |
| 50MB 书 | **未实测** | 同上，明确标注未达标项 |
| 全库搜索 | `chunkCache` 原为无上限 `Map`，2026-12-08 已换成 `createLruCache(20)`，**2026-12-17 因全库 index 13.4MB 调小为 `createLruCache(3)`**；`tokenSets`/`lowerText` 用 `WeakMap` 挂在 chunk 上（随 chunk 回收，无需上限） | `views/library/search.js`、`lib/lruCache.js` |
| 标注按书缓存 | `annCache` 原为无上限 `Map`，2026-12-08 已换成 `createLruCache(20)` | `views/library/state.js`、`lib/lruCache.js` |
| 首页汇总 | `summaryStats()` 用 `objectStore.count()`，**已经是 O(1)** | `lib/storage.js` `summaryStats` |
| 任务 / 便签 | 全量 `listTasks()` / `listNotes()` 后内存排序筛选 | `views/tasks/data.js`、`views/notes/data.js` |
| 历史流水 | `reviewLogs`、`studySessions`、回收站**只增不减** | 无归档代码 |
| 性能埋点 | 全仓 **0 处** `performance.mark/measure` | `grep` 结果为空 |

这些在当前数据量下都不卡。契约的意义是：**在还便宜的时候把规则定下来，避免以后靠重构补课。**

`【校准】` 两处已达标（首页汇总走 `count`、两个缓存已 LRU 化），一处完全空白（无任何性能埋点，M1 基线要从零搭）。

---

## 2. 性能契约（C1–C5）

### C1 · 列表按需取，禁止全量渲染
- 任何列表（便签、任务、标注、卡片、会话）超过 **200 条**必须分页或虚拟滚动。
- 查询必须走索引字段；禁止 `getAll()` 后在内存里过滤。
- 首页 `data.summary()` 必须是 O(1) 或走 `count`，不得为了显示一个数字读取整张表。

> **现状**：图书馆 `summaryStats()` 已走 `count()`，达标。便签与任务仍是全量读 + 内存筛选，
> 属**已知欠账**；`noteStore`/`taskStore` 的 `listNotes()`/`listTasks()` 是唯一入口，改造点集中，风险可控。
> 迁移到服务端后由 `GET /api/data/:module/:collection` 的分页参数接管。

### C2 · 大对象与元数据分离
- Blob（书籍文件、封面、字体）不与元数据同表/同文件存放；元数据只存相对路径与哈希。
- 列表、统计、搜索只读元数据；打开某本书时才读取其文件。
- 备份按文件复制/打包，不把整库读进内存。

> **现状**：`books` 记录里 `cover(Blob)` 与 `file(Blob)` 与元数据同表，这是当前最主要的 C2 违规，
> 也是数据迁移 Stage 6 要解决的核心问题。字体同样以 `ArrayBuffer` 存在 `meta` store 里。

### C3 · 重活离开主线程，缓存必须有上限
- EPUB 解析、索引切词、备份打包等超过 **50ms** 的任务必须放到 Web Worker（或迁到服务端）。
- 所有跨请求缓存声明容量上限与淘汰策略（LRU），例如全库索引只保留最近 20 本书的 chunks。
- 每个模块给出常驻内存预算（见第 3 节），超出时先清缓存再考虑其他。

> **现状（2026-12-08 更新：已修复）**：原有两个无上限 `Map` 已换成 `lib/lruCache.js` 的 `createLruCache(20)`：
> - `search.js` 的 `chunkCache`（`bookId → chunks[]`）
> - `state.js` 的 `annCache`（`bookId → annotations[]`）
>
> 失效语义一字未改（`wb:data-restored` 清空、`wb:chunks-changed` 按书删除、写/删标注即失效）。
> 单测 `assets/js/lib/lruCache.test.mjs` 56 条；探针 `_probe52`（27 条）、`_probe77`（10 条）回归通过，
> `_probe14` 与改动前输出逐字一致。
>
> **仍未纳入上限的缓存（截至 2026-12-08，属已知欠账，需单独评估）**：
> - `lib/storage.js` 的 `cache`（写穿透 + 单记录读缓存）；
> - `lib/noteStore.js` 的同款写缓存；
> - `views/library/study/anchor.js` 的 `CHAR_CACHE`。
>
> 这三处**不能照搬 LRU**：`storage` 与 `noteStore` 的写缓存同时承担「刚写入但还没落盘，必须能立刻读到」
> 的正确性职责，过早淘汰会读到旧数据。改它们要先想清楚「未落盘写入」怎么保活，不是换个容器就完事。

### C4 · 数据有生命周期
- 完成任务、回收站、学习流水按年归档；统计读**按天聚合表**，不扫原始日志。
- 回收站默认保留 30 天后清理（用户可关闭）。
- 自动备份保留最近 10 份；备份目录总量超过上限时删除最旧的。

> **现状**：`noteStore` 的 `recycledAt` 字段注释已明确写着「这样以后要做『回收站保留 30 天自动清理』不用再改模型」——
> **模型已就绪，清理逻辑未实现**。归档与聚合表完全未做。

### C5 · 启动与模块加载预算
- 首屏只加载壳 + 当前路由模块；其余模块保持懒加载。
- 模块 `manifest.js` 只放元信息，不得 `import` 业务代码或大资源。
- 模块 `unmount()` 必须清理自己注册的全局监听、定时器、缓存引用。

> **现状**：`shell/registry.js` 已是「manifest 静态 import + `load: () => import()` 懒加载」，
> C5 前两条**已达标**；`unmount()` 清理有 `_probe68` 断言覆盖（离开后 Ctrl+J 与全局搜索不再响应）。

---

## 3. 性能预算表

| 指标 | 目标 | 现状 | 测量方式 |
|---|---|---|---|
| 首页到可交互 | < 300ms | **未测**（无埋点） | `performance.mark` 从导航开始到首屏渲染 |
| 模块首次加载 | < 500ms | **未测** | 路由切换到 `mount()` 完成 |
| 模块再次进入 | < 100ms | **未测** | 同上 |
| 列表滚动 / 拖拽主线程停顿 | < 50ms | **未测** | Performance 面板 Long Tasks |
| 大书解析最长停顿 | < 50ms（Worker 化后） | **105ms**（主线程，未 Worker 化） | 解析期间 Long Tasks 最大值 |
| 图书馆模块常驻内存 | < 150MB | **未测** | 任务管理器 / `performance.memory` |
| 全库搜索响应（10 本书） | < 200ms | 2000 块：冷读 598ms / 热缓存 4ms | 输入到结果渲染 |
| 10 年数据量下备份 | 可分片、不阻塞界面 | **未测** | 备份期间 Long Tasks |
| 便签墙 1000 张时滚动 | 帧率 ≥ 50fps | 分列 DP 2.5ms@400，滚动未测 | 帧率采样 |

> 数值是起点，不是教条；每次基线测试后按实际情况修订，但**修订需要写进本文档并说明原因**。

`【校准】` 原始文档的预算表没有「现状」列，无法判断哪些已达标、哪些是欠账。已补。
空白项不是「待优化」，是「还没有测量手段」——见第 5 节 M1。

---

## 4. 新模块准入清单

新增一个一级模块前，逐条确认：

- [ ] `manifest.js` 只含元信息（key / title / sub / icon / version / schemaVersion / group / order / status / globalSearch）。
- [ ] `index.js` 通过 `registry.js` 的 `load: () => import(...)` 懒加载。
- [ ] 一模块一库/一目录，不读写其他模块的数据。
- [ ] 模块之间零 `import`；跨模块只经 `data.summary()` 只读投影。
- [ ] 列表查询有索引字段；超过 200 条有分页或虚拟滚动。
- [ ] `summary()` 不读全表（用 `count`）。
- [ ] 超过 50ms 的计算任务已放到 Worker 或服务端。
- [ ] 声明了缓存上限与淘汰策略。
- [ ] `unmount()` 清理了监听器、定时器、缓存。
- [ ] 有独立备份/恢复入口（若模块持有数据）。
- [ ] 提供一个性能探针（至少覆盖「列表 1000 条」和「空数据」两种情况）。

`【校准】` 第 1 条按 `views/tasks/manifest.js` 的实际字段补全（原文档漏了 `sub` / `version` / `schemaVersion` / `hideTopbarTitle`）。
`【校准】` 第 10 条与 `docs/ARCHITECTURE-MODULES.md` D2「备份下沉到模块设置」一致，已确认现状如此
（图书馆 `lib/backupProvider.js`、任务 `views/tasks/backup.js`、随手记导出在 `views/notes/index.js`）。

---

## 5. 测量与回归

### 工具
- 浏览器：DevTools Performance 面板、`performance.mark/measure`、Long Tasks 观察器。
- 自动化：沿用 `tools/cdp-run.js` 与各 `cdp-*-shot.js`，新增 `cdp-perf.js` 输出关键指标 JSON。
- 服务端：迁移后对 `/api/data/*` 记录 P95 响应时间（简单计时即可，不引入依赖）。

`【校准】` 原始文档假设存在 `npm run check` 与 `npm run selfcheck` 两个脚本——**两者都不存在**。
`package.json` 当前只有 `dev` / `start` / `server` 三条，且项目刻意保持零依赖。
实际可用的校验手段是 `SELF-TEST.md` 第三节里的两段命令：

```powershell
# 全量语法检查（.js 是 ESM，项目无 "type":"module"，需复制成 .mjs 再 --check）
node --check server.js
# 探针
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe77.html" 150000
```

M1 若要「一条命令跑基线」，应新增一个**零依赖**的 `tools/perf-baseline.js`，而不是引入测试框架。

### 流程
1. 每次改动涉及数据层或列表渲染，跑语法检查 + 对应探针。
2. 每个版本发布前，跑一次完整基线，把结果追加到 `SELF-TEST.md` 的「性能基线」表。
3. 任一指标劣化超过 **20%** 且超出预算，视为回归，必须在提交前处理或在交接文档中记录原因。

### 里程碑 M1 的具体做法
M1 已按以下方式落地（2026-12-10）：

1. `app.js` 路由切换处使用 `mw:route-start` / `mw:module-mount`，启动处使用 `mw:boot-start` / `mw:first-screen`；
2. `shell/registry.js` 的 `loadModule()` 前后使用 `mw:module-first-load`；
3. `views/library/search.js` 的 `search()` 入口/出口使用 `mw:search`；
4. 新增零依赖 `tools/perf-baseline.js`，用 CDP 读取 `performance.getEntriesByType('measure')` 并输出 JSON；
5. 首轮结果写入 `SELF-TEST.md` 第三节，原始 JSON 为 `docs/perf-baseline-20261210.json`。

---

## 6. 数据生命周期（与 C4 对应）

| 数据 | 保留策略 | 归档方式 | 现状 |
|---|---|---|---|
| 已完成任务 | 1 年后归档 | 移入 `tasks-archive-<年>.json`，列表默认不读 | 未实现 |
| 回收站（便签/标注） | 30 天 | 到期自动清理，清理前写一条日志 | **模型已就绪**（`recycledAt`），清理未实现 |
| `reviewLogs` / `studySessions` | 原始记录保留 1 年 | 按天聚合后写入 `daily-<年>.json` | 未实现 |
| AI 会话 | 保留最近 100 条或 1 年 | 超出的可导出后删除 | 未实现 |
| 自动备份 | 最近 10 份 | 超出删除最旧 | 未实现（当前是用户手动导出 zip） |
| 全文索引 | 随书存在 | 删书即删索引 | **已实现**（`wb:chunks-changed` → `chunkCache.delete`） |

`【校准】` 保留期已按本轮决策落定：**归档 1 年 / 回收站 30 天**（见第 10 节 D1）。
迁移到 `data/` 之后，这些策略全部变成服务端定时任务，比在浏览器里做更可靠——这也是迁移的一个附带收益。

---

## 7. 桌面化路线

### 前提认知
- 同一地址 ≠ 共享存储：Chrome、Edge、Electron、WebView2 各有独立用户数据目录。**这正是要先做数据迁移的原因**——数据落到 `data/` 目录后，壳只是窗口。
- 桌面壳不解决任何性能问题；性能靠第 2 节的契约。

### 阶段 0 · 现在：浏览器 + 本地服务（主战场）
- 入口：`node server.js` → 打开 `http://127.0.0.1:8761`。
- 开发：改前端保存后 Ctrl+F5；改 `server.js` 用 `node --watch server.js` 自动重启。
- 开发期 `server.js` 已经对 `assets/` 返回 `Cache-Control: no-store`（`STATIC_HEADERS`），
  所以「改了没反应」的模块缓存问题**已经不存在**，无需额外改动。
- 同时推进 [`docs/DATA-MIGRATION.md`](DATA-MIGRATION.md)。

### 阶段 1 · 零成本桌面窗口：Edge「安装此站点为应用」
- 在 Edge 中打开工作台 → 「应用」菜单 → 「将此站点作为应用安装」。
- 得到独立窗口、任务栏图标、可开机自启；无代码改动。
- 用来验证：是否真的需要托盘、原生对话框等桌面能力。

### 阶段 2 · 薄壳：Electron

`【校准】` 本轮决策：**桌面壳选 Electron，不选 WebView2 宿主**（见第 10 节 D2）。
理由：Electron 的托盘、单实例锁、`app.getPath('userData')`、原生目录选择框都是现成 API，
WebView2 宿主需要自己写 C++/C# 宿主工程，与「零依赖、改完刷新即生效」的项目风格冲突。

**已有可复用实现**：备份分支 `backup/pre-rollback-20261208-1438` 的提交 `3831e49`
（「TXT/PDF：导入与只读支持 + Electron 桌面壳预览」）与 `3d3f095`（「桌面：补充 Electron 安装镜像说明」）
已经做过一版 Electron 薄壳。**参考它的 `main.js`，不要整体 cherry-pick**——那个分支同时带着
TXT/PDF 导入与 `cdp-run` 改动，而 TXT/PDF 已明确从 main 移除。

**结构**：

```
electron/main.js
  ├─ require('../server.js').startServer({ port, dataDir })
  ├─ new BrowserWindow({ webPreferences: { contextIsolation: true, nodeIntegration: false } })
  ├─ win.loadURL(`http://127.0.0.1:${port}/`)
  ├─ 单实例锁 / 托盘 / 窗口状态记忆
  └─ 外链只放行 http(s) 并交给系统浏览器
```

`server.js` 需要的最小改动 `【校准：当前不具备】`：

> **历史说明（2026-12-08 补）**：以下为 Stage 0 之前的待做方案；Stage 0 已落地 `startServer({port,dataDir})` 并导出，当前实现以 `README.md` / `开发总文档.md` 为准。

`server.js` 现在是**启动即监听**的脚本：第 377 行 `http.createServer(...)`，第 408 行 `server.listen(PORT, '127.0.0.1', ...)`，
没有 `module.exports`，也无法传入 `dataDir`。所以下面这段是**待做改动**，不是现状描述：

```js
// 末尾：既能被桌面壳 require，也能直接 node server.js 启动
function startServer({ port = 8761, dataDir = process.env.MW_DATA_DIR } = {}) {
  /* 现在 createServer / listen 直接写在模块顶层，需整体搬进这个函数 */
  ...
  return server;
}
if (require.main === module) {
  startServer({ port: Number(process.argv[2]) || 8761 });
}
module.exports = { startServer };
```

要点：
- 页面不获得 Node 权限；桌面专属能力（如选目录返回真实路径）走 `preload` + `ipcMain`，只暴露一个函数。
- `dataDir` 默认指向 `app.getPath('userData')` 下的目录，代码目录在 asar 内只读。
- 保留端口探测与「端口上是否已是本服务」的判断，避免多开冲突。
- `【校准】` 注意 `TOKEN` 是每次启动 `crypto.randomBytes(18)` 随机生成的，桌面壳重启后 token 变化，
  页面必须重新加载才能拿到新 token（`index.html` 由服务端注入 `wb-token` meta）。这条在薄壳里要处理成
  「服务重启 → 重新 `loadURL`」，否则接口全 401。

### 阶段 3 · 仅在确有需要时评估 Tauri
- 条件：存储已完全迁出浏览器、愿意用 Rust 重写 `server.js` 的静态服务/令牌/AI 代理、需要更小安装包与更低内存。
- 代价：失去 Node 运行时；origin 变化；需要重新做一轮迁移验证。
- 结论：**当前不选**。Electron 已能满足「窗口 + 托盘 + 分发」，且复用全部现有代码。

### 选型对照

| 路径 | 代码改动 | 安装包 | 内存 | 何时用 |
|---|---|---|---|---|
| 浏览器 + 本地服务 | 0 | 0 | 最低 | 开发期、日常 |
| Edge 安装为应用 | 0 | 0 | 低 | 想要独立窗口 |
| **Electron 薄壳**（已选） | 小（一个主进程文件 + `server.js` 导出化） | 大 | 中高 | 需要托盘/自启/分发 |
| WebView2 宿主 | 中（需写宿主） | 小 | 中 | 同上，且在意体积 |
| Tauri | 大（Rust 重写服务层） | 小 | 中 | 存储迁移完成且有明确诉求 |

---

## 8. 迁移后的开发流程

```
改前端（模块 / 样式 / 逻辑）
   → 保存 → 浏览器 Ctrl+F5 → 立即生效

改服务端（server.js / 数据接口）
   → 保存 → node --watch 自动重启 → 页面刷新（token 变了，必须刷新）

加新模块
   → 建目录 + manifest/index + 注册表加一行 → 浏览器验证 → 过第 4 节准入清单

打包桌面版
   → 仅在发布节点；日常开发不打开桌面壳
   → 壳内需要排查时：开 DevTools / Ctrl+R，作为兜底
```

`【校准】` 新增一条：`node --watch` 重启后 `TOKEN` 变化，页面必须刷新，否则所有 `/api/*` 返回 401。
这一点在迁移前也存在（AI 接口同样带 token），只是迁移后所有业务数据都走 token，影响面从「AI 不可用」变成「整页空白」，
所以要在开发流程里写死。

---

## 9. 里程碑与验收

| 里程碑 | 完成标志 | 现状 |
|---|---|---|
| M0 契约生效 | 本文档进入 `docs/`，新模块评审对照第 4 节清单 | ✅ 本文档即交付物 |
| M1 基线建立 | `SELF-TEST.md` 新增性能基线表，含当前所有指标 | ✅ **2026-12-10 已建立**：`SELF-TEST.md` 第三、五节；采集脚本 `tools/perf-baseline.js`，首轮 JSON `docs/perf-baseline-20261210.json` |
| M2 数据迁移完成 | 见 [`docs/DATA-MIGRATION.md`](DATA-MIGRATION.md) 第 7 节验收标准 | ✅ **Stage 0–7 全部完成**（2026-12-08）：全部数据迁到 `data/`，备份补全，旧数据释放入口上线，验收清单全部打勾 |
| M3 桌面窗口可用 | Edge 安装为应用后，日常使用一周无障碍 | ⬜ 未开始 |
| M4 薄壳可用（可选） | Electron 启动 → 自动起服务 → 加载页面；托盘、单实例正常 | ✅ 2026-12-10 已实现 `electron/main.js`（复用 `startServer`，单实例 / 托盘 / 窗口状态 / dataDir）；待桌面环境启动验收 |

---

## 10. 决策记录（2026-12-08 已确认）

| # | 决策 | 结论 | 何时需要推翻 |
|---|---|---|---|
| D1 | 归档保留期 | **原始记录 1 年归档，回收站 30 天自动清理** | 若 `reviewLogs` 一年内超过 5 万条导致聚合变慢，改成按季度聚合 |
| D2 | 阶段 2 桌面壳 | **Electron**（不选 WebView2 宿主） | 若安装包体积成为实际痛点且愿意写宿主工程 |
| D3 | `data/` 默认位置 | **开发期 `<项目>/data/`，打包期 `app.getPath('userData')/data/`**，可用 `MW_DATA_DIR` 覆盖 | 若开发期误把测试数据写进仓库（`.gitignore` 兜底） |
| D4 | 性能预算数值 | 先用第 3 节的目标值，M1 实测后按当前机器基线修订 | M1 完成后 |
| D5 | 归档策略是否可关闭 | 回收站 30 天清理**可由用户关闭**（C4 原文要求），归档不可关闭 | — |

---

## 11. 勘误与校准（相对原始文档）

本文整合自 `C:\Users\ansai\Downloads\性能契约与桌面化路线.md`。以下为按当前代码实况的校准，逐条可查。

| # | 原始文档说法 | 实际 | 影响 |
|---|---|---|---|
| 1 | 第 5 节引用 `npm run check`、`npm run selfcheck` | `package.json` 只有 `dev`/`start`/`server`，**无测试脚本** | 回归流程改为「语法检查 + `tools/cdp-run.js`」，M1 需新增零依赖 `tools/perf-baseline.js` |
| 2 | 第 7 节说 `server.js` 「需要的最小改动」并给出 `require.main === module` 片段 | 现状是**启动即监听**（377 行 `createServer`、408 行 `listen`，无 `module.exports`） | 该片段是待做改动，已改写标注 |
| 3 | 第 3 节预算表无现状列 | 9 项里 1 项已达标、1 项明确超、6 项未测、1 项无测量手段 | 已补现状列，避免把「已达标」当欠账重做 |
| 4 | 第 2 节 C3 只说「缓存必须有上限」 | `chunkCache` 与 `annCache` 都是无上限 `Map`，**当时已违规**；2026-12-08 已 LRU 化（见 C3 现状） | 已提升为迁移前置项并完成 |
| 5 | 第 7 节阶段 0 建议「开发期对 `assets/` 返回 `no-store`」 | **已实现**（`STATIC_HEADERS`） | 删除该建议，避免重复劳动 |
| 6 | 第 7 节阶段 2 未提 token | `TOKEN` 每次启动随机生成 | 补「重启后必须刷新页面」的约束 |
| 7 | 第 7 节阶段 2 未提备份分支已有 Electron 实现 | `backup/pre-rollback-20261208-1438` 有 `3831e49` 含 Electron 预览 | 补「参考但不整体 cherry-pick」 |
| 8 | 第 5 节「新增 `cdp-perf.js`」 | 全仓 **0 处** `performance.mark`，先埋点才有数据 | 补 M1 的 5 步埋点做法 |
| 9 | 第 4 节 manifest 字段列表 | 实际还有 `sub`/`version`/`schemaVersion`/`hideTopbarTitle` | 已补全 |

---

## 附：契约速查（贴在开发环境旁）

- 列表过 200 必分页，查询必走索引，summary 不读全表。
- Blob 与元数据分离，列表不碰大对象。
- 超 50ms 的活进 Worker，缓存必须有上限。
- 流水数据按年归档，统计读聚合表。
- 首屏只加载当前模块，unmount 必清理。
- 换壳不解决性能问题，先量再改。

> （原始文档注：部分内容由豆包 AI 生成。本整合版已逐条对照代码校准，校准点见第 11 节。）
