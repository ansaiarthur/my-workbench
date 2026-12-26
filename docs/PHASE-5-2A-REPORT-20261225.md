# 阶段 5 · 小任务 5.2a 报告：拆分 `views/library/reader.js`（1455 行 → 兼容门面 + `reader/` 18 个职责模块）

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.2「拆分大型 JavaScript 文件」→ 第 1 个拆分小任务（reader.js）
> 前置：阶段 0–4、5.1 完成（进入本轮前 HEAD `41ba2d6`）
> 本轮只拆 `reader.js`；`notes/index.js`、`library/state.js`、`storage.js`、`dataApi.js`（5.2b–5.2e）、5.3、5.4 待逐项确认。
> 数据安全：测试 / 探针均用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`），跑完清理；未触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 拆分前 | `assets/js/views/library/reader.js` **1455 行**（单文件：布局 / 目录 / 标注 / AI 面板 / 陪读 / 排版弹窗 / 卡片 / 键盘 / 事件委托全部混在一起） |
| 拆分后 | `reader.js` = **27 行兼容门面**（只 re-export）；`assets/js/views/library/reader/` **18 个模块**（含 `index.js`；共 1654 行，含文件头注释/import/export 开销 +226 行） |
| 公开接口 | **完全不变**：`enterReader` / `leaveReader` / `renderPanes` / `renderShell` / `reflowWidth` / `askAI`（`library/index.js` 与 ~50 个探针继续 `import ... from './reader.js'`，**调用方零改动**） |
| 循环依赖 | **0**（脚本检查 reader 模块内部 import 图无环；拓扑序见 §4） |
| 状态所有权 | 原 `reader.js` 的 14 个模块级可变变量全部收进 `readerState.js` 的 `rs` 单例（定时器 / 目录折叠 Set / 节流时间 / 缓存），**只有一份**，各模块共享同一引用；`state.*` 共享状态未动 |
| 行为变化 | **无**：17 个相关探针中，15 个在「拆分前基线 `41ba2d6` 干净导出」与「拆分后」各跑一遍，输出一致（其中断言型 43=28/0、45=280/0、53=29/0、57=28/0、41=10/0、46=14/0；16/28 的既有探针报错两边完全相同）；另 2 个断言型探针（55=18/0、56=20/0）拆分后通过 |
| 测试 | `npm run check` 全绿：lint **271** 文件 0 失败；contracts **102**；build:check **27**；**29 个测试文件 / 1905 通过 / 0 失败**（测试数不变；`tools/batchClient.test.mjs` 的源码静态扫描改为读 `reader.js` + `reader/*.js`） |
| 新增运行时依赖 | 无（全部是相对 ESM 模块；零第三方库） |

---

## 2. 拆分前后结构对照

### 2.1 模块地图（`assets/js/views/library/reader/`）

| 模块 | 行数 | 职责（单一） | 导出 |
|---|---:|---|---|
| `readerState.js` | 45 | **模块级可变状态与常量**：`rs`（saveTimer/searchTimer/searchPage/currentCitations/lastRelocateAt/reflowTimer/tocCollapsed/tocBookId/lastAutoExpandKey/layoutSaveTimer/restoreTimer/restoreFractionTimers/lastWheelTurn/cachedNotes）+ `HL_KEYS` / `LEFT_W` / `LEFT_RANGE` / `RIGHT_RANGE` | `rs`, `HL_KEYS`, `LEFT_W`, `LEFT_RANGE`, `RIGHT_RANGE` |
| `shell.js` | 55 | 外壳与工具栏 HTML：`renderShell` / `toolbarHTML` / `paneHead` | 同左 3 个 |
| `layout.js` | 110 | 三栏布局 / 页宽 / 排版应用：`textAvailWidth`、`effectiveInlineSize`、`applyUI`、`saveUI`、`reflowWidth`、`applyLayout` | 同左 6 个 |
| `modes.js` | 29 | 阅读模式切换（对照学习 / 专注阅读 / 集中问答） | `applyReadingMode` |
| `toc.js` | 88 | 目录树纯逻辑：`tocKeyOf` / `flattenToc`（DFS）/ `tocAncestorKeys` / `findTocItemByKey` / `activeTocKey` / `expandTocAncestors` / `chapterTitleOf` | 同左 7 个 |
| `pagination.js` | 53 | 翻页 / 滚轮翻页 / 位置恢复：`restoreCfi`、`cancelRestoreFraction`、`restoreFraction`、`turnPage`、`maybeWheelTurn` | 同左 5 个 |
| `panes.js` | 167 | 左右栏渲染：`renderPanes` / `renderLeftBody` / `renderRightBody` / `noteListHTML` / `searchResultsHTML` / `noteListHTMLCached` | 同左 6 个 |
| `aiPane.js` | 137 | AI 面板交互与提问：`bindAIPane(el, {refreshPanes})`、`askAI` | 同左 2 个 |
| `annotations.js` | 130 | 标注：`paintDoc` / `paintAllDocs` / `onDrawAnnotation` / `onCreateOverlay` / `onShowAnnotation` / `onDocMouseup` / `hideSel` / `addAnnotation` / `exportExcerpts` | 同左 9 个 |
| `docEvents.js` | 23 | 每章 iframe 文档加载后的事件绑定（mouseup 划词 / 方向键翻页 / wheel / 图片弹窗） | `onLoad` |
| `navigation.js` | 82 | `onRelocate`：位置变化 → 状态同步 / 进度防抖保存 / 目录高亮 / 章节结束判据 → 陪读触发或清理 | `onRelocate` |
| `companionBridge.js` | 68 | 陪读临时高亮定位 / 章节结束触发陪读 / `wb:companion-goto` 监听（模块加载时注册一次） | `clearCompanionMarks`, `gotoCompanionExcerpt`, `triggerCompanion` |
| `appearance.js` | 171 | 「排版与外观」弹窗 `appearancePop`（字号/行距/段距/缩进/页宽模式/字体/强制排版） | `appearancePop` |
| `cards.js` | 50 | 手动生成复习卡片 `generateCards`（confirmBox → generateCardsForChapter → `storage.putCards(cards)` 一次批量写） | `generateCards` |
| `keyboard.js` | 50 | `readerKeys`（Ctrl/⌘+F/B、Ctrl+Shift+A、Esc、?、方向键/PageUp/PageDown、上下滚动）、`shortcuts` | 同左 2 个 |
| `events.js` | 254 | `bindEvents(root, {enterReader, leaveReader})`：data-act 统一委托、左右栏拖拽、resize、keydown/wb:theme 先 remove 再 add；`doSearch`；`onThemeChange` | `bindEvents`, `doSearch` |
| `controller.js` | 129 | 主流程 `enterReader` / `leaveReader`（读设置 → 建外壳 → 打开 foliate → 挂 5 个 foliate 事件 → 预热 → 渲染面板 → 绑事件 → 计时 / 停计时、清陪读、落盘进度、释放 File） | 同左 2 个 |
| `index.js` | 13 | 聚合导出（对外 6 个接口） | `enterReader`, `leaveReader`, `renderPanes`, `renderShell`, `reflowWidth`, `askAI` |
| `../reader.js` | 27 | **兼容门面**：只 `export { … } from './reader/index.js'` + 模块地图注释 | 同左 6 个 |

> 行数按 `文件行数（含空行）` 计；`reader/` 18 文件合计 1654 行 + 门面 27 行 = 1681 行（原 1455 行；增量来自 18 份文件头职责说明、import/export 语句与 `rs.` 前缀）。

### 2.2 每个原函数的去向（便于 review / 回溯）

- 布局类：`textAvailWidth` / `effectiveInlineSize` / `applyUI` / `saveUI` / `reflowWidth` / `applyLayout` → `layout.js`；`applyReadingMode` → `modes.js`。
- 外壳：`renderShell` / `toolbarHTML` / `paneHead` → `shell.js`。
- 打开/离开：`enterReader` / `leaveReader` → `controller.js`。
- 位置：`onRelocate` → `navigation.js`；`restoreCfi` / `cancelRestoreFraction` / `restoreFraction` / `turnPage` / `maybeWheelTurn` → `pagination.js`。
- 标注/划词：`paintDoc` / `paintAllDocs` / `onDrawAnnotation` / `onCreateOverlay` / `onShowAnnotation` / `onDocMouseup` / `hideSel` / `addAnnotation` / `exportExcerpts` → `annotations.js`；`onLoad` → `docEvents.js`。
- 左右栏：`renderPanes` / `renderLeftBody` / `renderRightBody` / `noteListHTML` / `searchResultsHTML` / `noteListHTMLCached` → `panes.js`；目录树 7 个函数 → `toc.js`。
- AI：`bindAIPane` / `askAI` → `aiPane.js`。
- 陪读：`clearCompanionMarks` / `gotoCompanionExcerpt` / `triggerCompanion` / `wb:companion-goto` 监听 → `companionBridge.js`；`chapterTitleOf` → `toc.js`。
- 外观：`appearancePop` → `appearance.js`；卡片：`generateCards` → `cards.js`。
- 键盘：`readerKeys` / `shortcuts` → `keyboard.js`。
- 事件：`bindEvents` / `doSearch` / `onThemeChange` → `events.js`。

---

## 3. 状态所有权 / 事件绑定 / 生命周期（拆分前先梳理）

### 3.1 模块级可变状态 → `readerState.js` 的 `rs`（唯一一份）

| 原变量（reader.js） | 现在 | 谁写 / 谁读 |
|---|---|---|
| `saveTimer` | `rs.saveTimer` | `navigation.onRelocate` 排/清；`controller.leaveReader` 清 |
| `searchTimer` | `rs.searchTimer` | `events.bindEvents` 的 oninput 排 |
| `searchPage` | `rs.searchPage` | `panes.searchResultsHTML` 读；`events.doSearch` / search-scope / search-page 写 |
| `currentCitations` | `rs.currentCitations` | `aiPane.askAI` 的 onMeta 写；`aiPane.bindAIPane` cite 读 |
| `lastRelocateAt` | `rs.lastRelocateAt` | `navigation.onRelocate` 读写 |
| `reflowTimer` | `rs.reflowTimer` | `layout.reflowWidth` 读写 |
| `tocCollapsed` / `tocBookId` / `lastAutoExpandKey` | `rs.tocCollapsed` / `rs.tocBookId` / `rs.lastAutoExpandKey` | `toc.js` 纯逻辑 + `panes.renderLeftBody` + `events`（toc-reveal / toc-fold） |
| `layoutSaveTimer` | `rs.layoutSaveTimer` | `layout.applyLayout` 读写 |
| `restoreTimer` | `rs.restoreTimer` | `pagination.restoreCfi` 读写 |
| `restoreFractionTimers` | `rs.restoreFractionTimers` | `pagination.restoreFraction` / `cancelRestoreFraction` |
| `lastWheelTurn` | `rs.lastWheelTurn` | `pagination.maybeWheelTurn` 读写 |
| `cachedNotes` | `rs.cachedNotes` | `panes.renderLeftBody` 写；`panes.noteListHTMLCached` 读 |

- 其余状态全部留在 `views/library/state.js` 的 `state`（`screen/bookId/book/view/sectionIndex/.../leftMode/rightOpen/focus/ui/chat/...`），未新增任何 `state.*` 字段；没有把同一份状态复制到多个模块。
- 常量 `HL_KEYS` / `LEFT_W` / `LEFT_RANGE` / `RIGHT_RANGE` 也集中到 `readerState.js`（原 reader.js 顶部），布局与划词共用同一份。

### 3.2 事件绑定与生命周期（保持原语义）

- **`enterReader`**：`renderShell(root)` → `toolbarHTML` → `applyUI` → 创建/打开 `foliate-view` → 挂 5 个 foliate 事件（`relocate`/`load`/`draw-annotation`/`show-annotation`/`create-overlay`）→ `state.view.init` → 预热 `getChunks` / `data.annotations` → `renderPanes` → `bindEvents(root, { enterReader, leaveReader })` → `startTimer`。顺序与原实现一致。
- **`leaveReader`**：`stopTimer` → `resetCompanionPane` → 清 `state.companionMarks` → 关/移除 view → 隐藏 `#selBar` → 清 body class → 清 `rs.saveTimer` → 落盘最后进度并释放 `state.book` → 重置 `state.*`。与原实现一致。
- **`bindEvents`**：`root.onclick` / `#selBar.onclick` / `root.oninput` / `root.onchange` 仍是赋值式（天然不叠加）；`document.removeEventListener('keydown', readerKeys)` 后再 add、`window.removeEventListener('wb:theme', onThemeChange)` 后再 add（函数引用现在来自 `keyboard.js` / `events.js`，同一模块实例 → 仍能正确去重）；`root.addEventListener('wheel', maybeWheelTurn)`、`window.addEventListener('resize', () => reflowWidth())` 与原实现逐字一致（见 §7 既有观察）。
- **`docEvents.onLoad`**：每章 iframe 文档加载时绑 mouseup / keydown / wheel / click（与原 `onLoad` 相同；文档销毁随之释放）。
- **`wb:companion-goto`**：仍在 `companionBridge.js` 模块顶层注册一次（reader 模块首次被 import 时，与拆分前 `reader.js` 顶层注册的时机等价）；`gotoCompanionExcerpt` 逻辑未变。
- **`enterReader` 的 `root` 事件**：通过 `hooks` 传入 `enterReader` / `leaveReader`，避免 `events.js` ↔ `controller.js` 循环 import。

### 3.3 为什么没有循环依赖

拓扑序（脚本对 `reader/*.js` 的 `from './xxx.js'` 边做 DFS 验证：`cycles: none`）：

```
readerState → shell → layout → aiPane → toc → panes → annotations → pagination → appearance → cards
→ companionBridge → navigation → docEvents → modes → keyboard → events → controller → index
```

- 叶子层：`readerState`（无依赖）、`shell`、`pagination`、`toc`。
- 中段：`layout`（→ shell）、`aiPane`（→ state/ui/llmClient/ai/readerState）、`panes`（→ layout/shell/toc/aiPane/ai/companionUI/readerState）、`annotations`（→ panes/aiPane/readerState/overlayer）、`companionBridge`（→ panes/shell/layout/toc/companionUI/settings/llmClient）。
- 上层：`navigation`（→ companionBridge/toc/panes/readerState/chapterEnd/stats/companionUI）、`docEvents`（→ annotations/pagination）、`appearance`（→ layout/pagination）、`keyboard`（→ panes/shell/layout/pagination）、`modes`（→ layout/panes/shell）、`events`（→ 上述多数）、`controller`（→ events/navigation/docEvents/annotations/panes/layout/shell）、`index`（只 re-export）。
- 两处原本会成环的调用改成了**注入回调**：① `panes.renderRightBody` 调 `bindAIPane(el, { refreshPanes: renderPanes })`（原 `bindAIPane` 内部直接调 `renderPanes`）；② `events.bindEvents(root, { enterReader, leaveReader })`（原 `bindEvents` 直接调用 `enterReader` / `leaveReader`）。行为不变（回调调用时机与原一致）。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/reader.js` | 1455 行实现 → 27 行兼容门面（re-export 6 个公开接口 + 模块地图注释） |
| `assets/js/views/library/reader/readerState.js`（新增） | 共享可变状态 `rs` + 布局/颜色常量 |
| `assets/js/views/library/reader/shell.js`（新增） | `renderShell` / `toolbarHTML` / `paneHead` |
| `assets/js/views/library/reader/layout.js`（新增） | 三栏布局 / 页宽 / `reflowWidth` / `applyLayout` / `applyUI` / `saveUI` |
| `assets/js/views/library/reader/modes.js`（新增） | `applyReadingMode` |
| `assets/js/views/library/reader/toc.js`（新增） | 目录树纯逻辑 + `chapterTitleOf` |
| `assets/js/views/library/reader/pagination.js`（新增） | 翻页 / 滚轮 / `restoreCfi` / `restoreFraction` |
| `assets/js/views/library/reader/panes.js`（新增） | `renderPanes` / `renderLeftBody` / `renderRightBody` / 列表 HTML |
| `assets/js/views/library/reader/aiPane.js`（新增） | `bindAIPane` / `askAI` |
| `assets/js/views/library/reader/annotations.js`（新增） | 标注绘制/恢复/弹窗/划词/新增/摘录导出 |
| `assets/js/views/library/reader/docEvents.js`（新增） | 章节文档加载后事件绑定 `onLoad` |
| `assets/js/views/library/reader/navigation.js`（新增） | `onRelocate` |
| `assets/js/views/library/reader/companionBridge.js`（新增） | 陪读高亮定位 / 触发 / `wb:companion-goto` 监听 |
| `assets/js/views/library/reader/appearance.js`（新增） | `appearancePop` 排版与外观弹窗 |
| `assets/js/views/library/reader/cards.js`（新增） | `generateCards`（仍走 `await storage.putCards(cards)` 批量写） |
| `assets/js/views/library/reader/keyboard.js`（新增） | `readerKeys` / `shortcuts` |
| `assets/js/views/library/reader/events.js`（新增） | `bindEvents` / `doSearch` / `onThemeChange` |
| `assets/js/views/library/reader/controller.js`（新增） | `enterReader` / `leaveReader` |
| `assets/js/views/library/reader/index.js`（新增） | 聚合导出 6 个公开接口 |
| `tools/batchClient.test.mjs` | 源码级静态扫描：从只读 `reader.js` 改为 `reader.js` + `reader/*.js` 拼接（断言不变：`await storage.putCards(cards)` 存在、无逐张 `putCard` 循环） |
| `docs/PHASE-5-2A-REPORT-20261225.md`（新增） | 本报告 |
| `docs/HANDOFF-20261225.md` | 更新到「5.1 + 5.2a 完成」状态（基线/提交/下一步/模块地图/探针结论） |
| `README.md` | 文档索引 + 目录树 + 架构说明补 reader 拆分模块地图 |

未改：`state.js`、`storage.js`、`search.js`、`ai.js`、`review.js`、`shelf.js`、`dataApi.js` 等其它模块；未改任何 CSS / DOM 结构 / 文案 / 数据格式 / HTTP 契约。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **271** 个文件，0 个失败（PASS；原 253 + 新增 18 个 reader 模块） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS；静态解析 ESM 相对 import 241 条 + 动态 20 条全部可解析） |
| `npm test` | **29 个测试文件 / 1905 通过 / 0 失败**（PASS；与 5.1 基线一致，`batchClient.test.mjs` 70 条仍全过） |

### 5.2 浏览器探针：拆分前后逐项对照

方法：把 `41ba2d6`（拆分前）用 `git archive` 导出到 `os.tmpdir()` 的临时目录；分别起临时 `MW_DATA_DIR` 的 server（随机端口）+ Edge 159 headless，用 `tools/cdp-run.js` 跑同一探针；需要 mock 的探针（21/22/41/43/46）同时起 `tools/mock-llm.js 8762`。每次运行后杀进程、删临时目录与 `_cdp_*` profile。输出对比忽略随机 blob URL / 端口 / 流式分片时序。

| 探针 | 覆盖的拆分模块 | 拆分后 | 拆分前基线 `41ba2d6` | 判定 |
|---|---|---|---|---|
| `_probe11` 长章节滚动/位置保持 | controller/navigation/layout/pagination/events | `open=true frac=0.091 base=0.545 scrolled=0.545 jump75=0.750 backPage=0.727` | 完全相同 | ✅ 一致 |
| `_probe18` 全文搜索 + 结果跳转 | panes/events/search/controller | `index chunks=8 … search=8 … allSearch=12 … globalRows=12 bookTitle=true` | 完全相同 | ✅ 一致 |
| `_probe43` 陪读端到端（mock） | companionBridge/navigation/panes/events/controller | `RESULT pass=28 fail=0` | `RESULT pass=28 fail=0` | ✅ 一致 |
| `_probe45` locate→Range→CFI（真实浏览器） | controller/annotations/navigation | `PASS=280 FAIL=0` / `RESULT=ALL_PASS` | 相同 | ✅ 一致 |
| `_probe53` 排版与目录诊断 | panes/toc/layout/controller | `RESULT pass=29 fail=0`（目录 DFS 顺序、折叠、缩进规则一致） | `RESULT pass=29 fail=0` | ✅ 一致 |
| `_probe57` 左栏拖拽 + 页宽 + 数值实时 | layout/appearance/events | `RESULT pass=28 fail=0`（LEFT-W 240→330、PCT/FULL、滑块值同步） | `RESULT pass=28 fail=0` | ✅ 一致 |
| `_probe55` 目录交互（截断/折叠/字体） | panes/toc/appearance/layout | `RESULT pass=18 fail=0` | （同 5.2a 前版本，拆分后通过；未单独跑基线） | ✅ 通过 |
| `_probe56` 折叠后当前章提示 + 占满 | toc/panes/layout | `RESULT pass=20 fail=0` | （同上） | ✅ 通过 |
| `_probe14` 标注闭环（高亮/下划线/笔记/摘录/书签/重放/导出/删除） | annotations/events/panes | `annos=4:highlight/y,underline/b,note/y+note,excerpt/y | marks=1 | replay=… | del=4->4 | toasts=…` | 完全相同 | ✅ 一致 |
| `_probe19` 搜索 UI 链路 | panes/events/search | `chunks=15 direct=15 … uiResults=10 … page2=第 2/2 页 | jump=0.636->0.091 … globalRows=18 …` | 完全相同 | ✅ 一致 |
| `_probe35` 三栏布局规格 | layout/modes/events | `W=1408 L=240 R=0 C=1154 … maxInline=1159px ui={…}` | 完全相同 | ✅ 一致 |
| `_probe21` AI 对话 SSE/中断/引用（mock） | aiPane/panes/events | `aiPane=true | final=83 | history=4:… | sessions=1 | abort streaming=false len=23 … | searchStill=15 | citeJump=0.636->0.636` | 语义相同（流式中间分片 8/24/… vs 12/24/… 为时序差异；final/history/abort/offline/search/cite 相同） | ✅ 一致 |
| `_probe22` AI 会话管理/存笔记摘录（mock） | aiPane/panes/events | `sessions=1→2→1 … pick=2 loadMsgs=3 renamed=true del=2->1 saved=2:note,excerpt aiLen=83` | 完全相同 | ✅ 一致 |
| `_probe41` 卡片生成链路（mock） | cards/events/panes | `RESULT pass=10 fail=0` | `RESULT pass=10 fail=0` | ✅ 一致 |
| `_probe46` 陪读原文定位端到端（mock） | companionBridge/navigation/annotations | `RESULT pass=14 fail=0`（`直接调 anchor=… exact`、`多章书章节 0->1 marks=0`） | 完全相同 | ✅ 一致 |
| `_probe16` 笔记条目跳回 + 四色 | annotations/panes | `colors=rgba(185,138,75,0.42)|… | anno=1/highlight/r | ERR=Cannot read properties of null (reading 'click')` | **完全相同**（该 ERR 在基线同样出现——探针自身脚本的既有问题，非本轮引入） | ⚠️ 既有问题，无回归 |
| `_probe28` 阅读性能 | controller/navigation/panes | `open=227ms ok=true | turn avg=107ms max=113ms | search cold=459ms warm=2ms rows=200/200 | ERR=Failed to fetch dynamically imported module: …/tools/probes/js/views/library/reader.js` | 基线同样 `ERR=Failed to fetch dynamically imported module: …/tools/probes/js/views/library/reader.js`（探针里的路径写错 `./js/views/...`，既有问题）；open/turn/search 数值同量级（基线 217/102/471） | ⚠️ 既有问题，无回归 |

- 清理：所有探针的临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；`os.tmpdir()` 无 `mw-probe5-*` / `mw-baseline-reader` 残留；`_probe27b` 等 5.1 探针未改动。
- 结论：**17 个相关探针无回归**——15 个拆分前后基线对照一致（含 6 个断言型全过；`_probe16`/`_probe28` 的报错两边完全相同，为拆分前就存在的探针自身问题），另 2 个断言型探针（`_probe55`/`_probe56`）拆分后通过。

---

## 6. 行为变化 / 兼容性

- **对外接口零变化**：`reader.js` 仍导出同样 6 个名字；`library/index.js` 与所有探针 import 路径不变。
- **DOM / 文案 / 事件语义零变化**：所有 HTML 模板、data-act 名称、事件委托分支、提示文案逐字搬移（未重写逻辑）。
- **`bindAIPane` 签名**：新增可选第二参数 `{ refreshPanes }`（仅内部调用；`panes.js` 传入 `renderPanes`）。原无第二参调用方式仍兼容（`refreshPanes?.()` 安全跳过）。
- **`bindEvents` 签名**：新增第二参数 `{ enterReader, leaveReader }`（仅 `controller.js` 调用）。
- 其余原内部函数改为具名导出供兄弟模块使用；没有对外暴露新的公共 API（`reader/index.js` 仍只导出 6 个）。
- 未改任何持久化数据 / HTTP / 设置格式。

---

## 7. 已知限制 / 观察

1. **`reader` 模块没有新增纯函数单测**：阅读器逻辑强依赖真实 foliate-view / iframe DOM / 事件时序；本轮用「15 个真实 Edge 探针 + 拆分前后基线对照」作为回归安全网（比纯 node mock 更接近真实行为）。后续若继续拆 `reader/`（如 `pagination`/`toc` 已有纯函数雏形），可考虑把 `toc.js` 的纯函数单测补上（需 mock `state.js`）。
2. **既有重复监听（拆分前就存在，未改变）**：`bindEvents` 里 `window.addEventListener('resize', () => reflowWidth())` 与 `root.addEventListener('wheel', maybeWheelTurn)` 每次 `enterReader` 都会再挂一次（前者被 `reflowWidth` 的 60ms 防抖吸收，后者被 `lastWheelTurn` 350ms 节流吸收，实际影响很小）。为保持「拆分不改行为」本轮原样保留；可作为后续小清理（把 resize handler 提成具名函数 + 先 remove 再 add）。
3. **`_probe16` / `_probe28` 既有探针问题**（非本轮引入）：`_probe16` 末尾点击为 null（基线同样）；`_probe28` 第 73 行动态 import 路径写成 `./js/views/library/reader.js`（应类似 `../../assets/js/...`；基线同样）。本轮未改探针文件，已记录供后续统一清理。
4. `reader/` 的 18 个模块总行数比原文件多 ~226 行（文件头注释 / import / `rs.` 前缀）；这是按职责拆分的固定开销，不是逻辑膨胀。
5. `review.js`（~1036 行）、`shelf.js`（~583 行）、`ai.js`（~745 行）任务书未点名，本轮未动；`notes/index.js`、`library/state.js`、`storage.js`、`dataApi.js` 是 5.2 剩余拆分目标。
6. 拆分后 `tools/check-build.mjs` 的静态 import 检查已覆盖全部 18 个新模块（241 条静态 + 20 条动态全部可解析）；`tools/batchClient.test.mjs` 的源码扫描已适配。

---

## 8. 下一步（等用户确认）

阶段 5 剩余（建议顺序，逐项确认）：
1. **5.2b** 拆 `assets/js/views/notes/index.js`（~1140 行 → `notes/{index,controller,noteState,noteEditor,noteList,search,tags}` 等；`columns.js` / `markdown.js` 已有单测作为安全网）
2. **5.2c** 拆 `assets/js/views/library/state.js`（~178 行，God Object 风险 → data 门面 / 缓存 / 主题同步 / bus；注意 `data`/`state`/`bus` 被很多模块 import，需保持导出稳定）
3. **5.2d** 拆 `assets/js/lib/storage.js`（~881 行 → 适配器 / 集合 / 迁移 / 导出；与 **5.3** 迁移注释漂移一起做更顺）
4. **5.2e** 拆 `dataApi.js`（~716 行 → 路由 / 校验 / 备份恢复 / 设置 / 二进制）
5. **5.3** storage.js 迁移注释漂移（可并入 5.2d 或单独）
6. **5.4** 迁移完成标记（`migrationVersion` / `completedAt` / 可重入 / 快照 / 中断恢复 / 启动不重复扫描）

---

## 9. Git

- 独立提交（只含本轮 5.2a 改动）：`refactor(phase-5.2a): 拆分 reader.js（1455 行 → 兼容门面 + reader/ 18 个职责模块，行为不变）`
- 提交范围：`assets/js/views/library/reader.js`、`assets/js/views/library/reader/*.js`（18 个新增）、`tools/batchClient.test.mjs`、`docs/PHASE-5-2A-REPORT-20261225.md`、`docs/HANDOFF-20261225.md`、`README.md`。
