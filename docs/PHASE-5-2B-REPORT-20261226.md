# 阶段 5 · 小任务 5.2b 报告：拆分 `views/notes/index.js`（1307 行 → 入口 28 行 + 10 个职责模块）

> 日期：2026-12-26（跨零点完成；本轮开始于 2026-12-25 深夜）
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.2「拆分大型 JavaScript 文件」→ 第 2 个拆分小任务（notes/index.js）
> 前置：阶段 0–4、5.1、5.2a 完成（进入本轮前 HEAD `c9c3ddb`）
> 本轮只拆 `notes/index.js`；`library/state.js`、`storage.js`、`dataApi.js`（5.2c–5.2e）、5.3、5.4 待逐项确认。
> 数据安全：测试 / 探针均用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`）与浏览器 IndexedDB 临时 profile，跑完清理；未触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 拆分前 | `assets/js/views/notes/index.js` **1307 行**（单文件：状态 / 时间格式化 / 过滤 / 全局监听 / 加载 / 渲染 / 分列 / 拖拽 / 回收弧 / 表单 / 设置全在一起） |
| 拆分后 | `notes/index.js` = **28 行入口**（`meta` + re-export `mount`/`unmount` + 模块地图注释）；新增 **10 个职责模块**（`noteState` / `noteList` / `noteDrag` / `noteActions` / `noteFilter` / `columnPanel` / `noteEditor` / `noteSettings` / `noteEvents` / `controller`）；既有 `columns.js` / `markdown.js` / `backup.js` / `data.js` / `manifest.js` / `settings.js` **未改** |
| 公开接口 | **完全不变**：`meta` / `mount` / `unmount`（`shell/registry.js` 的 `import('../views/notes/index.js')` 与 `_probe58/59/63/64/65/67` 等调用方零改动） |
| 循环依赖 | **0**（脚本验证 notes 模块内部 import 图无环；拓扑/边表见 §3.3） |
| 状态所有权 | 原 `index.js` 的模块级 `view` 对象与 11 个 `let` 变量（colPanelOpen / root / searchTimer / saveTimer / draft / draftIsNew / globalCleanup / dragSrcId / dragSrcEl / dragPh / dragCardH）收进 `noteState.js` 的 `view` + `ns`（唯一一份）；常量 `NOTE_PAGE_SIZE` / `COLOR_LABEL` 同文件 |
| 行为变化 | **无**：7 个 notes 探针在「拆分前基线 `c9c3ddb` 干净导出」与「拆分后」各跑一遍，输出一致（58=56/0、58b=22/0、59=56/0、63=33/0、64=11/0、65=6/0、67=12/1 —— 67 的 1 FAIL 两边相同，为探针既有问题） |
| 测试 | `npm run check` 全绿：lint **281** 文件 0 失败；contracts **102**；build:check **27**；**29 个测试文件 / 1905 通过 / 0 失败**（测试数不变） |
| 新增运行时依赖 | 无（全部相对 ESM 模块；零第三方库） |

---

## 2. 拆分前后结构对照

### 2.1 模块地图（`assets/js/views/notes/`）

| 模块 | 行数 | 职责（单一） | 导出 |
|---|---:|---|---|
| `noteState.js`（新增） | 85 | `view` 视图状态对象；`ns`（定时器 / root / 草稿 / 列数面板 / 全局监听 cleanup / 拖拽引用）；`NOTE_PAGE_SIZE`、`COLOR_LABEL`、`RECYCLE_TAG`；派生查询 `visibleNotes()` / `allTags()` | `view`, `ns`, `NOTE_PAGE_SIZE`, `COLOR_LABEL`, `RECYCLE_TAG`, `visibleNotes`, `allTags` |
| `noteList.js`（新增） | 286 | 列表/便签墙渲染：`renderFilter`、`renderBody`、`highlightPlain`、`relTime`、`absTime`、`cardHTML`、`listRowHTML`、`emptyState`、`wallHTML`、`layoutWall`（JS 分列）、`captureItemRects`、`animateFilteredIn`（FLIP）、`loadMoreNotes`（滚动/按钮加载下一页） | `renderFilter`, `renderBody`, `layoutWall` |
| `noteDrag.js`（新增） | 352 | 拖拽排序：`bindDragHandlers` / `makeDraggable` / `bindWallDrag` / `bindListDrag` / 坐标命中 / 占位块 / FLIP 推开 / 回收弧（`bindTrashArc` / `isInTrashZone` / `showTrashArc` / `hideTrashArc`）；落点提交/回收动作通过 `configureDragHandlers({onCommitDrop,onRecycle})` 注入 | `bindDragHandlers`, `configureDragHandlers` |
| `noteActions.js`（新增） | 180 | 数据加载与便签操作：`loadNotes`（首屏/刷新）、`refreshLists`、`commitDrop`（中间时间戳）、`recycleNote` / `restoreNote` / `purgeNote` / `purgeAll`、`togglePin`、`delNote`（+ 5 秒撤销 Toast） | 同左 9 个 |
| `noteFilter.js`（新增） | 23 | 搜索输入防抖 `onInput` + 标签筛选 `applyTagFilter`（带 FLIP 动画） | 同左 2 个 |
| `columnPanel.js`（新增） | 74 | 便签墙列数面板：`toggleColumnPanel` / `closeColumnPanel` / `clampColumns`（4–7）/ `setColumns`（写设置 + 只重绘 body/面板） | 同左 4 个 |
| `noteEditor.js`（新增） | 136 | 新建/编辑表单：`openForm`、`persistDraft`（500ms 防抖自动保存、空新建不落盘）、`cancelForm`（取消=丢弃本次编辑）、`refreshAfterForm`；`onClose` 兜底补存 | 同左 4 个 |
| `noteSettings.js`（新增） | 79 | 设置弹窗 `openSettings`（存储位置/条数/占用；导出 JSON（统一信封+设置）/Markdown；导入 JSON 新旧格式） | `openSettings` |
| `noteEvents.js`（新增） | 128 | `render`（外壳只建一次）、`onClick`（data-act 委托）、`bindGlobalHandlers`（Ctrl+J 新建 / resize 重新分列，cleanup 解绑） | `render`, `onClick`, `bindGlobalHandlers` |
| `controller.js`（新增） | 45 | `mount` / `unmount` 生命周期；把 `commitDrop` / `recycleNote` 注入 `noteDrag` | `mount`, `unmount` |
| `index.js`（改写） | 28 | 公开入口：`meta` + re-export `mount`/`unmount` + 模块地图注释 | `meta`, `mount`, `unmount` |
| `columns.js` / `markdown.js` / `backup.js` / `data.js` / `manifest.js` / `settings.js` | 未改 | 既有纯函数（`columns.test.mjs` 85 条、`markdown.test.mjs` 68 条）与模块配套 | 原样 |

> 行数按含空行的文件行数；新增/改写的 11 个文件合计 1416 行（原 1307 行，+109 行来自文件头职责说明、import/export、`ns.` 前缀）。任务书建议里的 `search.js` / `tags.js` 合并为 `noteFilter.js`（同一职责：内存筛选 + 输入防抖 + 标签切换）；`columns.js` 保持原纯函数不动，列数面板 UI 放 `columnPanel.js`。

### 2.2 每个原函数的去向

- 状态/过滤：`view` / `NOTE_PAGE_SIZE` / `COLOR_LABEL` / `visibleNotes` / `allTags` → `noteState.js`；`colPanelOpen` / `root` / `searchTimer` / `saveTimer` / `draft` / `draftIsNew` / `globalCleanup` / `dragSrcId` / `dragSrcEl` / `dragPh` / `dragCardH` → `noteState.ns`。
- 渲染：`highlightPlain` / `relTime` / `absTime` / `renderFilter` / `renderBody` / `captureItemRects` / `animateFilteredIn` / `wallHTML` / `layoutWall` / `emptyState` / `cardHTML` / `listRowHTML` / `loadMoreNotes` → `noteList.js`。
- 拖拽/回收弧：`bindDragHandlers` / `makeDraggable` / `bindWallDrag` / `wallOrderWithPlaceholder` / `bindListDrag` / `layoutBox` / `cardAtPoint` / `rowAtPoint` / `beginWallDrag` / `movePlaceholderNear` / `movePlaceholderToColumnEnd` / `flipColumns` / `columnAtPoint` / `hidePlaceholder` / `showPlaceholder` / `endDrag` / `bindTrashArc` / `isInTrashZone` / `showTrashArc` / `hideTrashArc` → `noteDrag.js`。
- 数据/操作：`loadNotes` / `refreshLists` / `commitDrop` / `recycleNote` / `restoreNote` / `purgeNote` / `purgeAll` / `togglePin` / `delNote` / `showUndo` → `noteActions.js`。
- 筛选：`onInput` / `applyTagFilter` → `noteFilter.js`。
- 列数：`toggleColumnPanel` / `closeColumnPanel` / `clampColumns` / `setColumns` → `columnPanel.js`。
- 表单：`openForm` / `persistDraft` / `cancelForm` / `refreshAfterForm` → `noteEditor.js`。
- 设置：`openSettings` → `noteSettings.js`。
- 外壳/事件：`render` / `onClick` / `bindGlobalHandlers` → `noteEvents.js`；`mount` / `unmount` → `controller.js`。

---

## 3. 状态所有权 / 事件绑定 / 生命周期（拆分前先梳理）

### 3.1 模块级可变状态（唯一一份）

| 原变量 | 现在 | 谁写 / 谁读 |
|---|---|---|
| `view`（对象） | `noteState.view` | 全部模块读写其字段（`notes/trash/total/trashCount/loadedCount/hasMore/loadingMore/ready/loading/columns/mode/keyword/tag/dragging/dragId`） |
| `colPanelOpen` | `ns.colPanelOpen` | `columnPanel.toggleColumnPanel/closeColumnPanel`、`noteEvents.onClick`（切视图时置 false） |
| `root` | `ns.root` | `controller.mount/unmount`、`noteEvents.render/bindGlobalHandlers` |
| `searchTimer` | `ns.searchTimer` | `noteFilter.onInput` 排；`controller.unmount` 清 |
| `saveTimer` | `ns.saveTimer` | `noteEditor.openForm` 的 markDirty / settleOnClose / nf-done / cancelForm 排清；`controller.unmount` 清 |
| `draft` | `ns.draft` | `noteEditor.openForm/persistDraft/cancelForm/refreshAfterForm`；`controller.unmount` 置 null |
| `draftIsNew` | `ns.draftIsNew` | `noteEditor.openForm/persistDraft/cancelForm`；`controller.unmount` 置 false |
| `globalCleanup` | `ns.globalCleanup` | `noteEvents.bindGlobalHandlers` 写；`controller.unmount` 调并置 null |
| `dragSrcId` / `dragSrcEl` / `dragPh` / `dragCardH` | `ns.dragSrcId` / `ns.dragSrcEl` / `ns.dragPh` / `ns.dragCardH` | `noteDrag.*` 读写；`noteActions.commitDrop` 读 `ns.dragSrcId` |

- 没有把任何状态复制到多个模块；`noteState.js` 是唯一声明处。
- 常量 `NOTE_PAGE_SIZE` / `COLOR_LABEL` / `RECYCLE_TAG` 也集中到 `noteState.js`（`RECYCLE_TAG` 为 `noteStore.RECYCLE_TAG` 的只读别名，避免各模块硬编码 `'已回收'`）。

### 3.2 事件绑定与生命周期（保持原语义）

- **`mount(el)`**：`ns.root = el; ns.root.className = 'view'; bindGlobalHandlers(); render(); void loadNotes();` —— 与原来逐行一致。
- **`unmount()`**：`globalCleanup()` 解绑 keydown/resize 并置 null；`clearTimeout(ns.searchTimer / ns.saveTimer)`；`closeColumnPanel()`；清 `ns.draft` / `ns.draftIsNew`；重置 `view.*`（notes/trash/total/trashCount/loadedCount/hasMore/loadingMore/ready/loading）；`ns.root = null` —— 与原来一致。
- **`render()`**：只建一次外壳（`notes-page` / `notes-head` / `notesFilter` / `notesBody` / `trashArc`），绑定 `root.addEventListener('click', onClick)`、`root.addEventListener('input', onInput)`、搜索框 Escape；再 `renderFilter()` + `renderBody()`。`notes-mode` 切换时会再次 `render()`（原实现如此）；`onClick`/`onInput` 是模块级同一函数引用，`addEventListener` 对相同 listener 自动去重，不会叠加监听。
- **`bindGlobalHandlers()`**：`if (ns.globalCleanup) return;` 幂等；keydown（Ctrl/⌘+J，输入框内不抢）与 resize（120ms 防抖 → `layoutWall`）只在随手记页面 + root 已连接时生效；cleanup 解绑并清 resizeTimer。与原来一致。
- **`noteDrag` 的事件**：`makeDraggable` 在每次 `renderBody` 后对新卡片/行绑定 dragstart/dragend（节点随 `innerHTML` 重建，旧监听随节点回收）；墙/列表/页面的 dragover/drop 也随新节点绑定；`bindTrashArc` 用 `page.dataset.arcBound` 防重复（与原实现一致）。`bindDragHandlers()` 仍由 `noteList.renderBody` 末尾调用（空状态/无匹配/正常渲染三条路径都调用）。
- **注入点（断环）**：`noteDrag.js` 不 import `noteActions.js`；`controller.js` 在模块顶层调用 `configureDragHandlers({ onCommitDrop: commitDrop, onRecycle: recycleNote })`。墙 drop / 列表 drop 调 `hooks.onCommitDrop`；回收弧 drop 调 `hooks.onRecycle`。与原来「直接调用 commitDrop / recycleNote」的时机一致。

### 3.3 为什么没有循环依赖

脚本对 `views/notes/*.js` 的 `from './xxx.js'` 边做 DFS：`cycles: none`。边表：

```
noteState.js      → （无）
noteList.js       → noteState, columns, markdown, noteDrag
noteDrag.js       → noteState
noteActions.js    → noteState, noteList
noteFilter.js     → noteState, noteList
columnPanel.js    → noteState, noteList, settings
noteEditor.js     → noteState, noteActions
noteSettings.js   → noteActions, backup, manifest
noteEvents.js     → noteState, noteList, noteFilter, columnPanel, noteEditor, noteSettings, noteActions, settings
controller.js     → noteState, noteEvents, noteActions, columnPanel, noteDrag
index.js          → controller
```

- 层次：`noteState`（叶子）→ `noteDrag` / `columns` / `markdown` → `noteList` → `noteActions` / `noteFilter` / `columnPanel` → `noteEditor` / `noteSettings` → `noteEvents` → `controller` → `index`。
- 唯一原本会成环的是 `noteList ↔ noteActions`（`renderBody` 里的「加载更多」要调 `loadMoreNotes`，而 `loadNotes` 又要 `renderFilter/renderBody`）：把 `loadMoreNotes`（只被列表的「加载更多」按钮/滚动触发，是列表分页行为）放进 `noteList.js`，`loadNotes/refreshLists` 留在 `noteActions.js`，环被断开。
- 另一处是 `noteDrag ↔ noteActions`（`commitDrop` / `recycleNote`）：用 `configureDragHandlers` 回调注入断开。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/notes/index.js` | 1307 行单文件 → 28 行入口（`meta` + re-export `mount`/`unmount` + 模块地图注释） |
| `assets/js/views/notes/noteState.js`（新增） | `view` / `ns` / 常量 / `visibleNotes` / `allTags` |
| `assets/js/views/notes/noteList.js`（新增） | 列表/便签墙渲染、`layoutWall`、FLIP、`loadMoreNotes` |
| `assets/js/views/notes/noteDrag.js`（新增） | 拖拽排序 + 回收弧（`configureDragHandlers` 注入） |
| `assets/js/views/notes/noteActions.js`（新增） | `loadNotes` / `refreshLists` / `commitDrop` / 回收站操作 / `togglePin` / `delNote` / `showUndo` |
| `assets/js/views/notes/noteFilter.js`（新增） | `onInput` / `applyTagFilter` |
| `assets/js/views/notes/columnPanel.js`（新增） | 列数面板 + `clampColumns` / `setColumns` |
| `assets/js/views/notes/noteEditor.js`（新增） | 新建/编辑表单 + 自动保存 + 取消语义 |
| `assets/js/views/notes/noteSettings.js`（新增） | 设置弹窗（存储位置 / 导出 / 导入） |
| `assets/js/views/notes/noteEvents.js`（新增） | `render` / `onClick` / `bindGlobalHandlers` |
| `assets/js/views/notes/controller.js`（新增） | `mount` / `unmount` + 拖拽动作接线 |
| `docs/PHASE-5-2B-REPORT-20261226.md`（新增） | 本报告 |
| `docs/HANDOFF-20261225.md` | 更新到「5.1 + 5.2a + 5.2b 完成」状态 |
| `README.md` | 文档索引 + 目录树 + 架构说明补 notes 拆分模块地图 |

未改：`columns.js` / `markdown.js` / `backup.js` / `data.js` / `manifest.js` / `settings.js`、`lib/noteStore.js`、`lib/storage.js`、CSS、其它模块；未改 DOM 结构 / 文案 / 事件语义 / 数据格式 / HTTP 契约。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **281** 个文件，0 个失败（PASS；原 271 + 新增 10 个 notes 模块） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS；全部新模块相对 import 可解析） |
| `npm test` | **29 个测试文件 / 1905 通过 / 0 失败**（PASS；与 5.2a 基线一致，含 `columns.test.mjs` 85、`markdown.test.mjs` 68、`batchClient.test.mjs` 70 全过） |

### 5.2 浏览器探针：拆分前后逐项对照

方法：`git archive c9c3ddb`（拆分前）导出到 `os.tmpdir()`；分别起临时 `MW_DATA_DIR` 的 server（随机端口）+ Edge 159 headless，用 `tools/cdp-run.js` 跑同一探针；每次结束杀进程、删临时目录与 `_cdp_*` profile。输出对比忽略时间戳 / 随机端口 / 动画中间帧采样时序。

| 探针 | 覆盖的拆分模块 | 拆分后 | 拆分前基线 `c9c3ddb` | 判定 |
|---|---|---|---|---|
| `_probe58` 随手记模块（存储/CRUD/排序/规范化/搜索/自动保存/信息） | noteState/noteList/noteActions/noteEditor/noteEvents | `RESULT pass=56 fail=0`（`DBS=my-workbench,my-workbench-notes`、`CHIPS=3`、`AUTOSAVE-FOUND=true`、`INFO count=5 bytes=1166`） | 完全相同 `pass=56 fail=0` | ✅ 一致 |
| `_probe58b` 真实应用壳里的随手记（路由/侧边栏/主题跟随） | index/controller/noteEvents/noteList | `RESULT pass=22 fail=0`（`HASH=#/notes`、`LIGHT-BG=… DARK-BG=…`） | 完全相同 | ✅ 一致 |
| `_probe59` 四项增强（列数设置 / 自动保存取消 / 拖拽排序墙+列表 / 回收站） | columnPanel/noteDrag/noteEditor/noteActions/noteList | `RESULT pass=56 fail=0`（`ORDER-AFTER-DRAG`/`PERSISTED`/`LIST-ORDER`/`COLS-AFTER-6=6`/`RECYCLED`/`RESTORED`/`PURGE-ALL=2`/`AFTER-CANCEL=2` 等） | 完全相同（仅 `recycledAt` 时间戳不同） | ✅ 一致 |
| `_probe63` 便签墙 JS 分列 + 推开感 | noteList/noteDrag/columns | `RESULT pass=33 fail=0`（`COLS6=6`、`SOLO cols=6 want=6 cardW=205`、`PUSH-SEQ` 收敛到 347） | 完全相同（`PUSH-SEQ` 中间帧采样差几 ms） | ✅ 一致 |
| `_probe64` 拖拽抖动复现（占位块稳态） | noteDrag/noteList | `RESULT pass=11 fail=0`（`REPEAT-SEQ=367×13` 稳态、`HALF-SEQ=before,after,…`） | 完全相同 | ✅ 一致 |
| `_probe65` 抖动真因复现器（注释称「当前预期失败」） | noteDrag | `RESULT pass=6 fail=0` | 完全相同 `pass=6 fail=0`（该探针注释已过时，两边一致） | ✅ 一致 |
| `_probe67` 图书馆 → 随手记拖拽遮罩 bug 回归 | controller/noteEvents/noteDrag/noteEditor | `RESULT pass=12 fail=1`：`FAIL[library-drop-hint-shows]=hidden=true`，其余 `CHIPS-AFTER=,新标签,原有`、`SAVED-TAGS=["新标签"]`、`LIVE-CARDS=q1` 等通过 | **完全相同 `pass=12 fail=1`**（该 FAIL 拆分前就存在，非本轮引入） | ⚠️ 既有问题，无回归 |

- 清理：所有探针的临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；`os.tmpdir()` 无 `mw-probe5-*` / `mw-baseline-notes` 残留；无遗留 `node`/`msedge` 进程。
- 结论：**7 个 notes 相关探针拆分前后行为一致，无回归**；`_probe67` 的 1 个 FAIL 为既有问题（两边相同，已如实记录）。

---

## 6. 行为变化 / 兼容性

- **对外接口零变化**：`views/notes/index.js` 仍导出 `meta` / `mount` / `unmount`（registry 与探针 import 路径不变）。
- **DOM / 文案 / 事件语义零变化**：所有 HTML 模板、data-act 名称、事件委托分支、Toast 文案、时间格式、自动保存/取消语义逐字搬移（未重写逻辑）。
- 内部新增两个模块级接线函数（不对外）：`configureDragHandlers({ onCommitDrop, onRecycle })`（`noteDrag.js`）、`controller.js` 顶层调用一次；`noteEvents.render/onClick/bindGlobalHandlers` 等为模块间导出。
- `columns.js` / `markdown.js` 未改，原有 85 + 68 条单测原样通过。
- 未改任何持久化数据 / IndexedDB schema / noteStore 契约 / 设置格式 / 备份格式。

---

## 7. 已知限制 / 观察

1. **notes 模块没有新增纯函数单测**：本轮延续 5.2a 的做法，用 7 个真实 Edge 探针（含拖拽 / FLIP / 分列 / 自动保存 / 回收站 / 路由）作为回归安全网；`columns.js` / `markdown.js` 既有单测未动。后续如继续拆 `noteList`（如把时间格式化/高亮抽纯函数）可顺手补单测。
2. **`loadMoreNotes` 放在 `noteList.js`**（而非 `noteActions.js`）：它是 `renderBody` 的「加载更多」按钮/滚动监听触发的列表分页行为；这样放是为了断开 `noteList ↔ noteActions` 循环。若后续调整，请保持 `loadNotes/refreshLists` 与 `renderFilter/renderBody` 的依赖方向。
3. **`noteDrag` 通过 `configureDragHandlers` 注入 `commitDrop` / `recycleNote`**：接线在 `controller.js` 模块顶层，只执行一次；若未来新增拖拽动作入口，记得从 controller 注入（或改回 import 并接受一个环）。
4. **既有探针问题（拆分前就存在，未改）**：`_probe67` 的 `library-drop-hint-shows` 在基线同样 FAIL（`hidden=true`）；`_probe65` 头部注释说「预期 2 FAIL」但实际两边都是 6/0（注释过时）；`_probe63/64/65/67` 没有设 `window.__probeDone`，`cdp-run.js` 会等满超时（本轮基线对照用 `PROBE_TIMEOUT=60000` 缩短等待）。
5. `views/notes/` 现有 17 个 `.js` 文件（原 7 个 + 新 10 个）；新增/改写合计比原 `index.js` 多 ~109 行（文件头/import/`ns.` 前缀开销）。
6. `columns.js` / `markdown.js` / `backup.js` 等既有文件未拆未改；任务书建议的 `noteState/noteEditor/noteList/search/tags` 已覆盖（search+tags 合并为 `noteFilter.js`）。

---

## 8. 下一步（等用户确认）

阶段 5 剩余（建议顺序，逐项确认）：
1. **5.2c** 拆 `assets/js/views/library/state.js`（~178 行，God Object 风险 → data 门面 / 缓存 / 主题同步 / bus；`data`/`state`/`bus` 被很多模块 import，须保持导出稳定）
2. **5.2d** 拆 `assets/js/lib/storage.js`（~881 行 → 适配器 / 集合 / 迁移 / 导出；与 **5.3** 迁移注释漂移一起做更顺）
3. **5.2e** 拆 `dataApi.js`（~716 行 → 路由 / 校验 / 备份恢复 / 设置 / 二进制）
4. **5.4** 迁移完成标记（`migrationVersion` / `completedAt` / 可重入 / 快照 / 中断恢复 / 启动不重复扫描）

---

## 9. Git

- 独立提交（只含本轮 5.2b 改动）：`refactor(phase-5.2b): 拆分 notes/index.js（1307 行 → 入口 28 行 + 10 个职责模块，行为不变）`
- 提交范围：`assets/js/views/notes/index.js`、`assets/js/views/notes/{noteState,noteList,noteDrag,noteActions,noteFilter,columnPanel,noteEditor,noteSettings,noteEvents,controller}.js`（10 个新增）、`docs/PHASE-5-2B-REPORT-20261226.md`、`docs/HANDOFF-20261225.md`、`README.md`。
