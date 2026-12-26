# 阶段 5 · 小任务 5.2c 报告：拆分 `views/library/state.js`（199 行 → 聚合门面 + 3 个职责模块）

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.2「拆分大型 JavaScript 文件」→ 第 3 个拆分小任务（library/state.js，God Object 风险）
> 前置：阶段 0–4、5.1、5.2a、5.2b 完成（进入本轮前 HEAD `8bfe3c4`）
> 本轮只拆 `views/library/state.js`；`storage.js`（5.2d + 5.3）、`dataApi.js`（5.2e）、5.4 待逐项确认。
> 数据安全：测试 / 探针均用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`）与浏览器临时 profile，跑完清理；未触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 拆分前 | `assets/js/views/library/state.js` **199 行**：同时承担共享 `state`、`bus`、`data` 数据门面、标注/书架 LRU 缓存（含 2 个 CacheRegistry 登记）、`readerCSS` / `hlColor` / `applyAppearance` 主题排版、`wb:theme` 监听、`currentBookTitle` / `chapterCount` 派生 |
| 拆分后 | `state.js` = **18 行聚合门面**（只 re-export + 模块地图）；新增 **3 个职责模块**：`stateCore.js`（41 行：`state` + `bus` + 派生）、`dataAccess.js`（86 行：`data` 门面 + 缓存 + 2 个 CacheRegistry 登记）、`appearance.js`（97 行：`hlColor` / `readerCSS` / `applyAppearance` + `wb:theme` 监听） |
| 公开接口 | **完全不变**：8 个导出 `state / bus / data / hlColor / readerCSS / applyAppearance / currentBookTitle / chapterCount`（全仓库 **77 处** import 与探针 import 路径零改动） |
| 循环依赖 | **0**（`stateCore ← appearance / dataAccess ← state` 聚合；脚本验证 `cycles: none`） |
| 状态所有权 | `state` 仍在 `stateCore.js`（唯一对象引用，未改字段）；`annCache`（LRU 20）、`booksCache` / `booksPromise` 留在 `dataAccess.js` 模块私有（唯一一份）；无新增全局状态 |
| 行为变化 | **无**：6 个相关探针（`_probe17/16/14/26/28/35`）在「拆分前基线 `8bfe3c4` 干净导出」与「拆分后」各跑一遍，输出一致 |
| 测试 | `npm run check` 全绿：lint **284** 文件 0 失败；contracts **102**；build:check **27**；**29 个测试文件 / 1905 通过 / 0 失败**；`tools/cacheRegistry.test.mjs` 的静态扫描把两个缓存登记的文件名从 `state.js` 更新为 `dataAccess.js`（断言与数量不变，仍 60 条全过；`cacheRegistryWiring.test.mjs` 36 条全过） |
| 新增运行时依赖 | 无（全部相对 ESM 模块；零第三方库） |

---

## 2. 拆分前后结构对照

### 2.1 模块地图（`assets/js/views/library/`）

| 模块 | 行数 | 职责（单一） | 导出 | 依赖 |
|---|---:|---|---|---|
| `stateCore.js`（新增） | 41 | **共享状态 + 事件总线 + 只读派生**：`state`（界面/数据状态，不持久化）、`bus`（`lib:xxx` 事件，`on()` 返回解绑函数）、`currentBookTitle()` / `chapterCount()`；`state.layout` 初始值仍来自 `librarySettings.get().layout` | `state`, `bus`, `currentBookTitle`, `chapterCount` | `./settings.js`（仅取默认 layout） |
| `dataAccess.js`（新增） | 86 | **内部数据访问门面 `data` + 缓存**：`annCache`（标注 LRU 20）、`booksCache`/`booksPromise`（书架列表会话缓存）、`registerCache('library.annotations')` / `registerCache('library.books')`（DATA_RESTORED → 清空）；`data.*` 全部方法（books/book/saveBook/removeBook/annotations/saveAnnotation/deleteAnnotation/bookmarks/…/meta） | `data` | `lib/storage.js`, `lib/lruCache.js`, `lib/cacheRegistry.js` |
| `appearance.js`（新增） | 97 | **主题与书页排版**：`withAlpha`（私有）、`hlColor`（主题语义色派生高亮）、`readerCSS`（书页 iframe 排版 CSS：尊重原书 + 字体/背景/文字色强制）、`applyAppearance`（应用样式 + 重放标注）；模块加载时 `window.addEventListener('wb:theme', () => applyAppearance())` | `hlColor`, `readerCSS`, `applyAppearance` | `lib/storage.js`, `lib/fontProvider.js`, `lib/theme.js`, `./stateCore.js` |
| `state.js`（改写） | 18 | **兼容聚合门面**：re-export 上述 8 个名字 + 模块地图注释 | 同原 8 个 | `./stateCore.js`, `./appearance.js`, `./dataAccess.js` |
| `data.js`（既有，未改） | 16 | 模块契约对外数据门面 `summary()`（首页汇总；与内部 `data` 门面是两回事，文件名保持不变） | `data` | `lib/storage.js` |

> 行数按含空行的文件行数；`state.js` + 3 个新模块合计 242 行（原 199 行，+43 行来自文件头职责说明、import/export 语句）。任务书建议的「data 门面 / 缓存 / 主题同步 / bus」四块：data 门面 + 缓存合并为 `dataAccess.js`（缓存只服务 data 方法，同文件最内聚），bus 留在 `stateCore.js`（与 `state` 同源、无依赖），主题同步独立 `appearance.js`。

### 2.2 每个原声明/函数的去向

- `state`、`bus`、`currentBookTitle`、`chapterCount` → `stateCore.js`（原样，含 `layout: { ...settings.get().layout }`）。
- `withAlpha`（私有）、`hlColor`、`readerCSS`、`applyAppearance`、`window.addEventListener('wb:theme', …)` → `appearance.js`。
- `annCache`、`booksCache`、`booksPromise`、`invalidateBooksCache`（私有）、两个 `registerCache(...)`、`data` → `dataAccess.js`。
- `state.js` 仅剩 3 行 re-export + 文件头模块地图（`export { … } from …`）。

---

## 3. 状态所有权 / 事件绑定 / 生命周期（拆分前先梳理）

### 3.1 状态与缓存（唯一一份）

| 状态 | 现在的位置 | 说明 |
|---|---|---|
| `state`（对象，26 个字段） | `stateCore.state` | 对象引用唯一；所有模块读写的仍是同一个 `state`；**字段与初始值逐字未改**（`layout` 仍由 `settings.get().layout` 展开） |
| `bus` | `stateCore.bus` | `emit` 仍派发 `lib:xxx` CustomEvent；`on` 仍返回解绑函数 |
| `annCache`（`createLruCache(20)`） | `dataAccess.js` 模块私有 | 只有 `data.annotations / saveAnnotation / deleteAnnotation` 访问；`registerCache('library.annotations')` 的 invalidate 清它 |
| `booksCache` / `booksPromise` | `dataAccess.js` 模块私有 | `data.books / saveBook / removeBook` 访问；`registerCache('library.books')` 清它 |
| `wb:theme` 监听 | `appearance.js` 模块顶层（一次） | 与原 `state.js` 模块顶层注册时机等价（`state.js` 聚合 import 即加载 `appearance.js`） |

- 没有把任何缓存/状态复制到多个模块；没有新增 `state.*` 字段。

### 3.2 生命周期 / 监听

- `wb:theme`：`appearance.js` 顶层 `window.addEventListener('wb:theme', () => applyAppearance())` —— 与原 `state.js` 顶层一致；模块只会被求值一次，不会重复注册。
- 标注/书架缓存失效：`registerCache('library.annotations')` / `registerCache('library.books')` 仍在模块求值时登记（与原来同一时机）；`data.saveAnnotation / deleteAnnotation / saveBook / removeBook` 的显式局部失效逻辑逐字保留。
- `bus.on` 返回解绑函数、`bus.emit` 语义未变；`currentBookTitle()` / `chapterCount()` 仍读 `state.book` / `state.view.book.sections`。
- 没有任何 DOM / 事件 / 定时器 / 资源生命周期被移动或改写。

### 3.3 为什么没有循环依赖

```
stateCore.js  → ./settings.js（外部叶子）
appearance.js → stateCore.js + lib/{storage,fontProvider,theme}
dataAccess.js → lib/{storage,lruCache,cacheRegistry}（不依赖 stateCore）
state.js      → stateCore.js + appearance.js + dataAccess.js（只 re-export）
```

`stateCore.js` 不 import `state.js`；`appearance.js` / `dataAccess.js` 也都不 import `state.js`（只在注释里提到旧路径）。脚本按实际 `import/export … from` 语句解析：`cycles: none`。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/state.js` | 199 行实现 → 18 行聚合门面（8 个导出不变 + 模块地图注释） |
| `assets/js/views/library/stateCore.js`（新增） | `state` / `bus` / `currentBookTitle` / `chapterCount` |
| `assets/js/views/library/dataAccess.js`（新增） | `data` 门面 + `annCache` / `booksCache` + 2 个 CacheRegistry 登记 |
| `assets/js/views/library/appearance.js`（新增） | `hlColor` / `readerCSS` / `applyAppearance` + `wb:theme` 监听 |
| `tools/cacheRegistry.test.mjs` | 静态扫描期望：`library.annotations` / `library.books` 的登记文件 `state.js` → `dataAccess.js`；登记计数映射同步（`dataAccess.js: 2`）；断言/数量不变（60 条仍全过） |
| `docs/PHASE-5-2C-REPORT-20261226.md`（新增） | 本报告 |
| `docs/HANDOFF-20261225.md` | 更新到「5.1 + 5.2a + 5.2b + 5.2c 完成」状态 |
| `README.md` | 文档索引 + 目录树 + 架构说明补 state 拆分模块地图 |

未改：`data.js`、`settings.js`、`reader/*`、`study/*`、`storage.js`、`noteStore.js`、`search.js`、`stats.js`、`review.js`、`shelf.js`、`ai.js`、`dataApi.js`、CSS / 数据格式 / HTTP 契约。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **284** 个文件，0 个失败（PASS；原 281 + 新增 3 个模块） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS） |
| `npm test` | **29 个测试文件 / 1905 通过 / 0 失败**（PASS；`cacheRegistry.test.mjs` 60 条、`cacheRegistryWiring.test.mjs` 36 条均全过，其余 27 个文件原样全绿） |

> 说明：`cacheRegistry.test.mjs` 的静态扫描原先断言 `state.js` 内有 2 个 `registerCache(`；拆分后登记点随 `data` 门面迁到 `dataAccess.js`，因此把期望文件名/计数映射改成 `dataAccess.js: 2`（其余 3 个模块不变，总数仍 5 处；「除 registry 外无直接监听」「恰好 5 处」等断言原样保留）。`cacheRegistryWiring.test.mjs` 仍从 `state.js` 聚合入口 import，未改一行、36 条全过（验证 data 门面缓存经 registry 失效的语义不变）。

### 5.2 浏览器探针：拆分前后逐项对照

方法：`git archive 8bfe3c4`（拆分前）导出到 `os.tmpdir()`；分别起临时 `MW_DATA_DIR` 的 server（随机端口）+ Edge 159 headless，用 `tools/cdp-run.js` 跑同一探针；`_probe26` 同时起 `tools/mock-llm.js 8762`；`PROBE_TIMEOUT=60000`（14/16/17/35 未设 `__probeDone`，等满超时取 `#out`）。输出对比忽略随机端口 / 时间戳 / 采样时序。

| 探针 | 覆盖的拆分模块 | 拆分后 | 拆分前基线 `8bfe3c4` | 判定 |
|---|---|---|---|---|
| `_probe17` 主题同步（浅色/夜航/墨夜/深潭/回浅色 + 高亮色） | appearance（hlColor / readerCSS / applyAppearance / wb:theme） | `light=rgb(250,249,247)/rgb(51,49,46) … yehang=rgb(27,32,37)/… hl=rgba(208,168,96,0.3) dark=true … moye=… hl=rgba(203,169,106,0.3) … shentan=… hl=rgba(210,169,97,0.3) … back=…` | 逐字相同 | ✅ 一致 |
| `_probe16` 笔记跳回 + 四色高亮 | appearance（hlColor）+ dataAccess（annotations） | `colors=rgba(185,138,75,0.42)|rgba(95,143,113,0.42)|rgba(74,111,138,0.42)|rgba(180,101,94,0.42) | anno=1/highlight/r | ERR=…null.click` | 完全相同（该 ERR 基线同样存在，为探针既有问题） | ⚠️ 既有问题，无回归 |
| `_probe14` 标注闭环（高亮/下划线/笔记/摘录/书签/重放/导出/删除） | dataAccess（annotations/save/delete）+ appearance（hlColor） | `annos=4:highlight/y,underline/b,note/y+note,excerpt/y | marks=1 | replay=… | del=4->4 | toasts=…` | 完全相同 | ✅ 一致 |
| `_probe26` 阅读统计（计时 / 切后台） | stateCore（state/bus）+ dataAccess（data）+ stats | `reader=true | fg=10s | hidden=0s` | 完全相同 | ✅ 一致 |
| `_probe28` 阅读性能（打开/翻页/搜索） | stateCore + dataAccess + reader | `open=215ms ok=true | turn avg=109ms max=116ms | search cold=540ms warm=2ms rows=200/200 | ERR=…/tools/probes/js/views/library/reader.js` | `open=198ms … turn avg=107ms … search cold=494ms …` + **同一个既有 ERR**（探针路径写错，基线同样） | ⚠️ 既有问题，无回归（性能同量级） |
| `_probe35` 三栏布局规格 | stateCore（state.ui/leftMode/rightOpen） | `W=1408 L=240 R=0 C=1154 … maxInline=1159px ui={"left":"open","leftWidth":240,"rightOpen":true,"rightWidth":380,"reading":"compare"}` | 完全相同 | ✅ 一致 |

- 清理：所有探针的临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；`os.tmpdir()` 无 `mw-probe5-*` / `mw-baseline-state` 残留；无遗留探针 server / Edge 进程。
- 结论：**6 个相关探针拆分前后行为一致，无回归**；`_probe16` / `_probe28` 的报错为拆分前就存在的探针自身问题（基线相同）。

---

## 6. 行为变化 / 兼容性

- **对外接口零变化**：`state.js` 仍导出全部 8 个名字，语义与引用一致（`state` / `data` 仍是同一对象；`bus` 仍是同一实现）。
- 所有 `import { … } from './state.js'`（77 处，含 reader/study/probes）**未改一行**。
- `wb:theme` 监听时机、CacheRegistry 登记（5 处）与失效行为、`readerCSS` 生成内容、`hlColor` 计算、`data.*` 各方法逐字保留。
- 唯一改动的测试是 `tools/cacheRegistry.test.mjs` 的「登记点在哪个文件」期望（`state.js` → `dataAccess.js`）；这是拆分带来的位置变化，不是断言弱化（条数、内容与其它断言不变）。
- 未改任何持久化数据 / IndexedDB / 设置格式 / 备份格式 / HTTP 契约。

---

## 7. 已知限制 / 观察

1. **没有为 state 拆分新增单测**：本轮以 `cacheRegistry` / `cacheRegistryWiring` 两个既有套件（96 条，覆盖 `data` 缓存 + CacheRegistry 登记/失效）+ 6 个真实 Edge 探针（主题/高亮/标注/统计/性能/布局）作为回归安全网。
2. `dataAccess.js` 同时承担 data 门面与两个缓存（任务书建议的 data 门面 / 缓存两块合并）：缓存只被 `data` 方法读写、失效也由 `data` 方法触发，同文件内聚；若后续缓存继续增多可再拆 `libraryCaches.js`。
3. `stateCore.js` 仍 import `settings.js` 取 `state.layout` 的初始默认值（与原 `state.js` 一致）；`state` 对象本身仍偏大（26 个字段，跨模块共享的界面状态），本轮按任务书要求只拆职责、未改字段结构。
4. `data.js`（模块契约 summary 门面）与 `dataAccess.js`（内部 `data` 对象）名字相近但职责不同；两者未合并（`data.js` 是契约文件，不能动）。
5. `tools/probes/_probe16` / `_probe28` 的既有报错仍在（基线相同）；`_probe14/16/17/35` 未设 `__probeDone`，cdp-run 会等满超时（本轮用 `PROBE_TIMEOUT=60000`）。

---

## 8. 下一步（等用户确认）

阶段 5 剩余：
1. **5.2d + 5.3** 拆 `assets/js/lib/storage.js`（~881 行 → 适配器 / 集合 / 迁移 / 导出）并修复迁移注释漂移（建议合并为一个小任务或连续两个）
2. **5.2e** 拆 `dataApi.js`（~716 行 → 路由 / 校验 / 备份恢复 / 设置 / 二进制）
3. **5.4** 迁移完成标记（`migrationVersion` / `completedAt` / 可重入 / 快照 / 中断恢复 / 启动不重复扫描）

---

## 9. Git

- 独立提交（只含本轮 5.2c 改动）：`refactor(phase-5.2c): 拆分 library/state.js（stateCore / dataAccess / appearance + 聚合门面，行为不变）`
- 提交范围：`assets/js/views/library/state.js`、`stateCore.js`、`dataAccess.js`、`appearance.js`、`tools/cacheRegistry.test.mjs`、`docs/PHASE-5-2C-REPORT-20261226.md`、`docs/HANDOFF-20261225.md`、`README.md`。
