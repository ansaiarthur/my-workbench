# 图书馆 AI 学习体验重构 · 阶段 5 报告：复习入口融入首页和阅读器

> 日期：2026-12-26
> 对应文档：《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 5（需求 8.1–8.3）
> 前置：工程优化 0–9（`921a60c`）；图书馆 AI 阶段 1（`8e4259c`）、阶段 2（`52ba085`）、阶段 3（`f917998`）、阶段 4（`f5fc406`）
> 数据安全：`_probe94` 等全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）+ 临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 首页「今天的学习」 | 新 `study/todayLearning.js`（纯函数）+ `data.todayLearning()` 只读投影；首页顶部新 `#homeToday` 区：**今日到期数**、**今日建议 1–3 个**（沿用阶段 4 的 `buildDailyQueue` 优先级）、**继续上次阅读**、**上次留下的待理解问题**、**近 7 天进展**、**今天真正理解了哪个知识点** |
| 明确行动 | 「**开始今天的回忆**」→ `setLibraryIntent({type:'today-review'})` → `#/library` → 图书馆挂载后直接进入今日重点队列（不用先找复习 Tab）；「**继续上次阅读**」→ `open-book` 意图 → 直接打开阅读器 |
| 一次性意图 | 新 `lib/libraryIntent.js`（sessionStorage `mw.library.intent`，用完即删；同 `crossSearch` 的做法，只传类型/ id） |
| 阅读器轻量入口 | 工具栏新「**复习**」按钮（`data-act="quick-review"`）→ 弹窗：**本书待复习知识点列表**（只给问题；显示到期总数/每日重点上限）+「**开始回忆 1 张**」 |
| 阅读间隙复习 1 张 | 新 `reader/quickReview.js`：弹窗内单张主动回忆（答案默认隐藏 → 文字回忆 → 逐级提示 → AI 评估 → 参考答案 → 5 档自评 → 阶梯调度）→ `storage.putCard` + `putReviewLog` →「回到阅读」；不离开阅读器、不改阅读位置；一次只 1 张 |
| 划词 → 理解练习 | 划词浮条新「**转为理解练习**」→ `seedPracticeFromSelection` → 右栏「引导」Tab awaiting（`reference` = 选中文本，走阶段 2 的诊断 / 追问 / 卡片确认） |
| 划词 → 学习素材 | 划词浮条新「**保存素材**」→ `annotations` `kind:'material'`、`sourceKind:'book'`、`sourceLabel:'书本原文'`、`source` 带书名/章节 → **不建卡** |
| 阅读结束学习收尾 | 新 `reader/wrapUp.js`：章节结束（`navigation.onRelocate → r.ended`）后右下角**非模态**收尾条 `#readerWrap`（不抢焦点、不遮挡正文）：今天读到了哪里 / 今天真正理解了哪个知识点 / 本章卡片 N 张 / 本书到期复习 N 张 + 「复习 1 张」「理解这一章」「先这样，继续阅读」；同书同章本次会话只提示一次；`leaveReader` / 换章自动收起 |
| 待理解问题 | `guideUI.runChapterGuide` 拿到动态理解问题时写 `meta['study.lastGuideQuestion'] = {question, chapterTitle, bookTitle, createdAt}`（首页读）；完成引导（生成卡片 / 暂不生成 / 结束）清空 |
| 每日复习量 | 沿用阶段 4：`study.memory.dailyGoal` 默认 **3**（1–20，设置页「复习与记忆」可改）；首页写「每日目标 N 个」；quickReview 一次只 1 张、列表只展示 `dailyGoal` 个 |
| 验证 | `npm run check` 全绿：lint **342** / contracts **107** / build:check **53** / **41 文件 · 2457 断言**（+1 文件 / +8 断言）；新 `_probe94` **48/0**；回归 71=16/0、43=29/0、47=12/0、46=14/0、48=8/0、49=19/0、87=39/0、90=50/0、91=45/0、92=34/0、93=84/0、39=44/0、52d=22/0；`cdp-ui-matrix8 --quick` 18/18（0 log error） |
| 提交 | 独立提交 `feat(library-ai-5): 复习入口融入首页和阅读器（今天的学习 + 轻量复习弹窗 + 划词入口 + 学习收尾）` |

---

## 2. 需求逐条对照

| 需求 | 落地 | 验证 |
|---|---|---|
| 8.1 首页「今天的学习」区 | `home/index.js` `#homeToday` + `todayHTML` | `_probe94` H1–H11 |
| 8.1 今日到期重点回忆项数量 | `buildTodayLearning().dueCount`（`countDueCards`）→「今天有 N 个到期回忆」 | H2 |
| 8.1 今日建议完成的 1–3 个知识点 | `suggestions` = `buildDailyQueue` 的 `focus`（前 dailyGoal 个；逾期→重点→失败次数→due） | H3/H4（3 个，a1 第一） |
| 8.1 上次继续阅读入口 | `lastRead` = `lastOpen` 最大的书；`home-continue` → `open-book` 意图 → `enterReader` | H6/H7/H18/H19 |
| 8.1 上次留下的待理解问题 | `meta['study.lastGuideQuestion']` → `pendingQuestion` →「待理解：…」 | H8；`guideUI` 写入/清空 |
| 8.1 近期理解或复习的简短进展 | `recent.{reviewed7d,success7d,lastReviewedAt,understoodToday,todayReviewed}` →「近 7 天复习 N 次 · 成功 M 次」「今天真正理解了：…」 | H9/H10 |
| 8.1 首屏突出一个明确行动 | 「开始今天的回忆」（主按钮，仅 due>0 时）/「继续上次阅读」 | H5/H6 |
| 8.2 当前选区 → 理解练习 | 划词浮条 `data-act="sel-practice"` → `seedPracticeFromSelection` → 右栏引导 awaiting | S1–S3 |
| 8.2 当前选区 → 学习素材 | 划词浮条 `data-act="sel-material"` → annotation kind material / sourceKind book / 书本原文 | S4/S5 |
| 8.2 查看当前书籍待复习知识点 | 工具栏「复习」→ `openQuickReview` 列表（问题 + 章节 + 逾期 + ★重点；到期总数） | R1–R6 |
| 8.2 在阅读间隙完成一个到期回忆项 | quickReview 单张主动回忆 → 调度落库 →「回到阅读」 | R7–R15 |
| 8.2 不遮挡主要阅读区域 / 不频繁打断 | 复习弹窗只在点「复习」时打开；学习收尾条是非模态 fixed 小条（不抢焦点）；同章只提示一次 | W2/W5；R14/R15 |
| 8.3 阅读结束后的承接（可跳过） | `wrapUp.showChapterWrapUp`（navigation 在 `r.ended` 后调用）→ `#readerWrap`：今天读到了哪里 / 今天真正理解了哪个知识点 / 本章卡片 / 到期复习 | W1–W8 |
| 8.3 用户可以直接结束 | 「先这样，继续阅读」/ × 直接关掉；不要求完成任何项目 | W5 |
| 阶段 5 每日默认 1–3、可调 | 阶段 4 `dailyGoal` 默认 3（设置页可改 1–20）；首页「每日目标 N 个」；quickReview 只用 focus 前 N 个 | H11；I（阶段 4 探针） |

**阶段 5 验收**

| 验收标准 | 结论 |
|---|---|
| 用户无需先寻找独立复习页面就能开始复习 | ✅ 首页「开始今天的回忆」→ 直接进今日重点队列（H12–H17）；阅读器「复习」→ 单张回忆（R1–R15） |
| 不会打断正常阅读 | ✅ 首页/划词/收尾条都是用户主动或非模态；quickReview 只在点「复习」时弹窗；收尾条可「先这样」关掉、同章一次（W2/W5）；完成后仍在阅读器原处（R14/R15/W8） |
| 积压内容不会一次性压给用户 | ✅ 今日建议 = focus 前 dailyGoal 个；quickReview 一次 1 张；列表明示「还有 N 个到期留在后续队列」 |

---

## 3. 技术方案

### 3.1 新 `lib/libraryIntent.js`

- `setLibraryIntent(intent)` / `takeLibraryIntent()` / `peekLibraryIntent()` —— sessionStorage key `mw.library.intent`，一次性（take 后删）。
- 意图：`{type:'today-review'}`、`{type:'review'}`、`{type:'review-book',bookId}`、`{type:'open-book',bookId}`。

### 3.2 新 `study/todayLearning.js`（纯函数）+ `data.todayLearning()`

- `buildTodayLearning({dueCards,dueCount,books,logs,pendingQuestion,understoodToday,dailyGoal,now})` → `{dueCount, dailyGoal, focusCount, suggestions[], lastRead, pendingQuestion, recent{reviewed7d,success7d,lastReviewedAt,understoodToday,todayReviewed}}`。
  - `suggestions` 走 `buildDailyQueue(dueCards,{now,dailyGoal})` → `focus`（逾期→importance→lapses+partialCount→due→id）。
  - `lastRead` = `lastOpen` 最大的书（title/progress/lastOpen）。
  - `recent`：近 7 天（`ts >= now-7d`）`reviewed7d` / `success7d`（`grade>=3`，与 reviewStats 同口径）；`lastReviewedAt`；`todayReviewed`。
  - `pendingQuestion` 透传（`{question,chapterTitle,bookTitle,createdAt}`）；`understoodToday` 由调用方给（最近一条今日成功回忆的卡片问题）。
- `latestSuccessCardId(logs, now)`：今日（本地 0 点起）最近一条 `grade>=4` 的 `cardId`（没有 → null）。
- `data.todayLearning()`：并行读 `listDueCards(now,300)` / `countDueCards(now)` / `listBooks` / `listReviewLogs` / `getMeta('study.lastGuideQuestion')`；再按 `latestSuccessCardId` 取卡片问题；`dailyGoal = librarySettings.get().study.memory.dailyGoal`。`summary()` 形状未动（契约 107 不变）。

### 3.3 `home/index.js` + `shell.css`

- `#homeTodayBox` 在 hero 与模块卡之间；`loadToday(root, entries)` 只调 `library.loadData().data.todayLearning()`（不 import store）。
- `todayHTML(t)`：`home-today` 两栏（主区：标题/副标题/建议列表；侧栏：开始今天的回忆 / 继续上次阅读 / 去复习页 / 上次读到 / 待理解 / 近 7 天 / 今天真正理解了）。
- 事件：`root.onclick = onHomeClick` → `home-start-review` / `home-open-review` / `home-continue` → `setLibraryIntent` + `location.hash='#/library'`；`unmount` 清 `root.onclick`。
- 失败隔离：`loadToday` 独立 try/catch（读不到就留空，不影响模块卡）。
- 样式（shell.css，+28 行）：`.home-today*`（主题变量；≤900px 纵向）。

### 3.4 图书馆挂载消费意图（`library/index.js` + `review.js`）

- `mount()` 里 `takeLibraryIntent()`：`open-book` → `enterReader(root, bookId)`；`today-review` / `review-book` → `state.screen='review'` + `requestReviewAutoStart({bookId})`；`review` → `state.screen='review'`。
- `review.js` 新导出 `requestReviewAutoStart({bookId})`：`mountReview` 看到一次性请求 → 不 `openFolders()`，直接 `startQueue(bookId)`（null=全局今日重点队列）。

### 3.5 阅读器轻量复习（`reader/quickReview.js` + `reader/shell.js` + `reader/events.js` + `library.css`）

- `toolbarHTML` 加 `data-act="quick-review"` 按钮「复习」。
- `openQuickReview()`：`listDueCardsByBook(bookId, now, 100)` + `countDueCardsByBook` → `buildDailyQueue(rows,{now,dailyGoal})` → `modal('《书名》待复习', ...)`；列表只展示 `focus` 前 N 个问题（无答案）；「开始回忆 1 张」。
- 单张流程（同一套阶段 4 规则）：`recall` → `assessing` → `feedback` → `done`；`qrv-*` data-act；`assessRecallAnswer`；`combineRecallOutcome`；`scheduleDecision` / `scheduleRecall`；`buildReviewLog`；`putCard` + `putReviewLog`；`wb:cards-changed`。
- `document.addEventListener('input')` 记住 `#qrvAnswer`（重绘不丢字）；完成后「回到阅读」/「再复习 1 张」。
- CSS（library.css，+57 行）：`.qrv-*` 全套（AI 评估块、5 档按钮、完成面板…）。
- 不做 elaboration（保持轻量）；写同一套 reviewLogs（`mode:'recall'` / `'peek'`）。

### 3.6 划词入口（`reader/annotations.js` + `reader/events.js` + `study/chapterGuide.js`）

- 浮条加 `<button data-act="sel-practice">转为理解练习</button>`、`<button data-act="sel-material">保存素材</button>`。
- `chapterGuide.seedPracticeFromSelection({text,chapter})`：`guideState.phase='awaiting'`、`guide.question='请用自己的话解释你刚才选中的这段文字。（第X章）'`、`goal`、`reference=clamp(text,1500)`（诊断 prompt 的【参考解释】）。
- `sel-practice`：`hideSel()` → seed → `state.rightTab='guide'` / `rightOpen=true` / focus 模式回 compare → `renderPanes()` → toolbar 重绘 → toast。
- `sel-material`：`view.getCFI(...)` 取 cfi（失败空）→ annotation `{kind:'material', color:'b', cfi, chapter, text≤2000, sourceKind:'book', sourceLabel:'书本原文', source:{bookId,bookTitle,chapter}}` → `data.saveAnnotation` → `bus.emit('annotations-changed')` → `renderPanes()`；不建卡。

### 3.7 阅读结束收尾（新 `reader/wrapUp.js` + `navigation.js` + `controller.js`）

- `showChapterWrapUp(chapterIndex)`：`shown` Set（`bookId:chapterIndex`）去重；读 `countDueCardsByBook` / `listCards(bookId)` / `listReviewLogs()`；算 `chapterCards`（chapterId 匹配）、今日最近成功（grade>=4）的卡片问题、进度。
- `document.body.append(#readerWrap)`：fixed 右下角小条（非模态、无遮罩、不抢焦点）；按钮 `wrap-review`（`openQuickReview`）、`wrap-guide`（`triggerChapterGuide(chapterIndex)`）、`wrap-close`（隐藏）。
- `navigation.onRelocate`：`prevIndex !== currIndex` 先 `hideChapterWrapUp()`；`r.ended` 后 `void triggerChapterGuide(r.chapterIndex)` 再 `void showChapterWrapUp(r.chapterIndex)`。
- `controller.leaveReader` 调 `hideChapterWrapUp()`。

### 3.8 待理解问题持久化（`guideUI.js`）

- `runChapterGuide` 成功后若 `guideState.phase==='awaiting'` 且有 `guide.question` → `storage.putMeta('study.lastGuideQuestion', {question, chapterTitle, bookTitle, createdAt})`。
- 完成引导（`guide-finish` / `guide-card-no` / `createCardFromGuide` 后）→ `storage.putMeta('study.lastGuideQuestion', null)`。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/lib/libraryIntent.js`（新） | 跨模块一次性意图（sessionStorage） |
| `assets/js/views/library/study/todayLearning.js`（新） | 首页「今天的学习」纯函数投影 + `latestSuccessCardId` |
| `assets/js/views/library/study/todayLearning.test.mjs`（新） | 8 条单测 |
| `assets/js/views/library/data.js` | 新增 `todayLearning()` 只读投影（`summary()` 未动） |
| `assets/js/views/home/index.js` | `#homeTodayBox` + `todayHTML` + 点击意图 + `unmount` 清理 |
| `assets/js/views/library/index.js` | 挂载时消费 `takeLibraryIntent` |
| `assets/js/views/library/review.js` | 导出 `requestReviewAutoStart`，`mountReview` 直接开队列 |
| `assets/js/views/library/reader/quickReview.js`（新） | 轻量复习弹窗（列表 + 单张主动回忆） |
| `assets/js/views/library/reader/wrapUp.js`（新） | 章节结束学习收尾条 |
| `assets/js/views/library/reader/shell.js` | 工具栏「复习」按钮 |
| `assets/js/views/library/reader/events.js` | `quick-review` / `sel-practice` / `sel-material` 分派 |
| `assets/js/views/library/reader/annotations.js` | 划词浮条两个新按钮 |
| `assets/js/views/library/reader/navigation.js` | 换章收起收尾条；`r.ended` → `showChapterWrapUp` |
| `assets/js/views/library/reader/controller.js` | `leaveReader` → `hideChapterWrapUp()` |
| `assets/js/views/library/study/chapterGuide.js` | 新 `seedPracticeFromSelection` |
| `assets/js/views/library/guideUI.js` | 待理解问题写/清 `meta['study.lastGuideQuestion']` |
| `assets/css/shell.css` | `.home-today*` 样式（+28 行） |
| `assets/css/library.css` | `.qrv-*` + `.reader-wrap*` 样式（+57 行） |
| `tools/probes/_probe94.html` / `_probe94.js`（新） | 48 条端到端探针 |
| `tools/run-tests.mjs` | library 套件 + `todayLearning.test.mjs` |
| `docs/LIBRARY-AI-PHASE-5-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 5 完成 / 新基线 / 下一步阶段 6 |
| `README.md` | 阶段 5 摘要 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`storage/*`、`views/notes/*`、`views/tasks/*`、`study/recallSchedule.js` / `recallAssess.js` / `recallHints.js` / `elaboration.js`、`data/`、`.desktop-userdata/`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **342** 个文件，0 失败（336 → +4 源文件 +1 测试 +`_probe94.js`） |
| `npm run test:contracts` | 107 通过 / 0 失败（未变；`data.summary()` 形状未动） |
| `npm run build:check` | 53 通过 / 0 失败（未变） |
| `npm test` | **41 个测试文件 / 2457 通过 / 0 失败**（40→41；2449→2457 = +8 `todayLearning.test.mjs`；library 750→758） |

### 5.2 新 `_probe94`（真实 Edge + 临时 `MW_DATA_DIR` + mock-llm 8762）

**48 passed / 0 failed**：

- **H1–H11** 首页「今天的学习」区：到期数 5、建议 3 个（a1 第一）、「开始今天的回忆」/「继续上次阅读」按钮、`上次读到：《…》42%`、`待理解：为什么先回忆再看答案？`、`近 7 天复习 2 次 · 成功 1 次`、`今天真正理解了：P94-A1 …`、`每日目标 3 个`。
- **H12–H17** 点「开始今天的回忆」→ `mw.library.intent` 为 `today-review` → `#/library` → 图书馆挂载后**直接进入今日重点队列**（`.review-q`，今日重点 1 / 3 张，第一张 a1）→ 意图已消费。
- **H18–H19** 回首页点「继续上次阅读」→ `open-book` 意图 → 图书馆直接进阅读器（`state.screen='reader'`，书是 p94-book）。
- **R1–R15** 工具栏「复习」→ 弹窗「待复习」→ 3 个问题 / 5 个到期 / 「开始回忆 1 张」→ 答案隐藏 → 输入 → 提交 → AI 评估 good → 参考答案 → 5 个自评 → 点「基本想起」→ 完成面板 → 卡片 `lastOutcome good / interval 3 / ladderStep 1` → 新 reviewLog（回答/自评/AI/intervalAfter）→ 「回到阅读」→ 仍在阅读器原处（`foliate-view` 仍在）。
- **S1–S5** 划词「转为理解练习」→ `state.rightTab='guide'` / `guideState.phase='awaiting'` / `reference` 含选中文本 / 右栏显示问题；划词「保存素材」→ annotation `kind:'material'` / `sourceKind:'book'` / `sourceLabel:'书本原文'`，**不建卡**。
- **W1–W8** `showChapterWrapUp(0)` → `#readerWrap` 出现（无 `.modal-mask`，非模态）→ 今天读到了 / 本章卡片 / 本书到期复习 → 三个按钮 → 「先这样」关掉 → 下一章再次出现 → 「复习 1 张」打开轻量复习弹窗 → 关掉后仍在阅读器。

### 5.3 回归

| 项 | 结果 |
|---|---|
| `_probe71` 首页模块汇总卡 | **16/0**（`.home-card` 仍 3 张，图书馆 2 本，不受 `#homeToday` 影响） |
| `_probe43` / `_probe47` 右栏 Tab / 引导文案 | **29/0** / **12/0** |
| `_probe46` / `_probe48` / `_probe49` 阅读 / 陪读 | **14/0** / **8/0** / **19/0** |
| `_probe87` AI 上下文徽标 | **39/0** |
| `_probe90` 阶段 1 引导 | **50/0** |
| `_probe91` 阶段 2 费曼 | **45/0** |
| `_probe92` 阶段 3 卡片 | **34/0** |
| `_probe93` 阶段 4 记忆强化 | **84/0** |
| `_probe39` 复习队列 | **44/0** |
| `_probe52d` 复习书架边界 | **22/0** |
| `cdp-ui-matrix8 --no-shots --quick` | **18/18**（0 exception / 0 log error） |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge。
- **未**重跑全部历史探针 / 全量 90 屏矩阵 / Electron 真窗口。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 首页顶部新增「今天的学习」区（有数据时显示）；首页点击「开始今天的回忆」→ 直接进图书馆复习队列（不再停在书架 Tab）；「继续上次阅读」直接打开书。
- 阅读器工具栏多一个「复习」按钮；划词浮条多「转为理解练习」「保存素材」两个按钮。
- 章节结束时（`r.ended`）除既有「引导」外，右下角出现非模态的学习收尾条；「先这样」关掉；同章只一次。
- 章节引导生成的问题会写入 `meta['study.lastGuideQuestion']`（首页「待理解」）；引导完成后清空。
- 新增 CSS 在 shell.css / library.css（未新增 CSS 文件，manifest.styles 不变）。

**差异说明（以代码为准）**
- 首页「待理解问题」来自 `meta['study.lastGuideQuestion']`（章节引导的问题）；没有引导问题时为 null（不显示）。不是 AI 对话或自由提问。
- 「今天真正理解了哪个知识点」取「今天最近一次成功回忆（grade>=4）的卡片问题」；没有则显示「今天还没有成功回忆的记录」。
- 阅读器「复习」弹窗只列 `focus` 前 dailyGoal 个（最多 3）并显示到期总数；不是全部到期列表（"还有 N 个到期留在后续队列"）。没有「去复习页」跳转按钮（保持轻量；用户可用侧栏/返回）。
- quickReview 不做 elaboration（保持轻量），仍写完整 reviewLog（含 outcome/selfRating/aiAssessment/interval 等）。
- 学习收尾条由 `navigation.onRelocate` 在 `r.ended` 时调用；`_probe94` 直接调 `showChapterWrapUp` 验证内容与交互（没有模拟翻章触发）。同书同章 `shown` 去重是本次页面会话级（刷新后会再提示一次）。
- 划词「转为理解练习」的 `guide.question` 固定为「请用自己的话解释你刚才选中的这段文字。（章节名）」，`reference`=选中文本（≤1500 字）；不是 AI 生成的问题。
- 划词「保存素材」的 `sourceKind:'book'` / `sourceLabel:'书本原文'`（与 AI 回答保存的 `sourceKind:'ai'` 区分）。
- 「每日复习量」仍为阶段 4 的 `study.memory.dailyGoal`（默认 3，1–20），设置页入口不变。

**已知限制**
- 首页「今天的学习」在 home 挂载时一次性读取；不随复习实时刷新（重新回首页才会更新）。
- 首页 `todayLearning()` 的 `listDueCards(now,300)` 只取前 300 张做建议（`dueCount` 仍用 countDue 真实总数）；>300 到期时「建议」只来自前 300 张。
- `latestSuccessCardId` / `understoodToday` 依赖 `reviewLogs.grade`（阶段 4 新日志有 grade 映射；旧日志只有 grade 也能用）。
- quickReview 的 `listDueCardsByBook(...,100)` 上限 100；列表 focus 只取 dailyGoal 个。
- wrapUp 收尾条是 `document.body` 上的 fixed 元素，弹窗（z-index 更高）打开时会被遮住——正常。
- 划词按钮只在有文字选区时出现（原浮条逻辑不变）；`_probe94` 用 `state.pending` + 直接触发按钮验证（未模拟真实鼠标划词）。
- 未跑全量 90 屏矩阵 / 全部历史探针 / Electron 真窗口。

---

## 7. 阶段 5 验收标准

| 验收标准 | 结论 |
|---|---|
| 用户无需先寻找独立复习页面就能开始复习 | ✅ 首页「开始今天的回忆」直接进今日重点队列（H12–H17）；阅读器「复习」→ 单张回忆（R1–R15） |
| 不会打断正常阅读 | ✅ 非模态收尾条（W2/W5）、弹窗只在点击后打开、同章一次、完成后仍在阅读器原处（R14/R15/W8） |
| 积压内容不会一次性压给用户 | ✅ 首页建议 focus 前 dailyGoal 个；quickReview 一次 1 张；明示还有多少到期 |

**下一步**：阶段 6「个人学习档案与每周总结」——记录阅读、解释、延迟回忆和迁移证据；展示每本书的知识点状态；生成每周总结和下周复习建议；所有判断可回溯到具体学习记录。

---

## 8. Git

- 独立提交：`feat(library-ai-5): 复习入口融入首页和阅读器（今天的学习 + 轻量复习弹窗 + 划词入口 + 学习收尾）`
- 提交范围：`assets/js/lib/libraryIntent.js`、`assets/js/views/library/study/todayLearning.{js,test.mjs}`、`assets/js/views/library/data.js`、`assets/js/views/home/index.js`、`assets/js/views/library/index.js`、`assets/js/views/library/review.js`、`assets/js/views/library/reader/{quickReview.js,wrapUp.js,shell.js,events.js,annotations.js,navigation.js,controller.js}`、`assets/js/views/library/study/chapterGuide.js`、`assets/js/views/library/guideUI.js`、`assets/css/{shell.css,library.css}`、`tools/probes/_probe94.{html,js}`、`tools/run-tests.mjs`、`docs/LIBRARY-AI-PHASE-5-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
