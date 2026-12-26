# 图书馆 AI 学习体验重构 · 阶段 1 报告：降低学习启动阻力

> 日期：2026-12-26
> 对应文档：《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 1（需求 3.2 / 3.3 / 4.1–4.3）
> 前置：工程优化任务书阶段 0–9 全部完成（HEAD `921a60c`）；图书馆重构阶段 0 现状审查已交付（`docs/PHASE-0-REPORT-20261224.md` §7）
> 数据安全：`_probe90` 等全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）+ 临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 取消章节默认三问 | 章节结束不再自动开始 2–3 题的「陪读」；改为打开右栏新 Tab「引导」，**只出 1 个动态理解问题**（`triggerChapterGuide`）。多题「陪读」保留为「陪读」Tab 的手动「现在问我」入口（非默认） |
| 动态理解引导 | 新 `study/chapterGuide.js`（状态机 / Prompt / 归一化）+ `guideUI.js`（右栏「引导」Tab）：`idle → asking → awaiting → assessing → feedback`；没有值得验证的点时 `question` 留空 → `summary`（只给一句章节总结，不硬出题） |
| 动态上下文 | 引导 prompt 真实带上「读者关注」：本章高亮/划线（≤6）、笔记/摘录（≤4）、学习素材（≤4）、本轮问过的问题（≤5）；`guideState.signals` 记录本轮实际带上的内容，UI 徽标显示计数（`本轮上下文：本章正文节选 + 本章标注 N · 笔记 N · 素材 N · 你的提问 N · 模型 · 不联网`） |
| 可跳过 | 问题卡片有「跳过」「稍后再想」；`skipGuide()` → phase `skipped`，不惩罚、不重复请求；没有 30–60 秒强制计时（只给「可以花 30–60 秒想一想」的提示文字） |
| 保留自由问答 | 右栏「AI 对话」Tab 与 `sendQuestion` 未改；`_probe90` I1–I3 实测 `askAI` 正常返回 |
| 回答后入口 | 每条 AI 回答下新增「转为理解练习」「保存为学习素材」两个按钮（原有「存为笔记」「存为摘录」保留） |
| 转为理解练习 | 用该条回答当参考（`guide.reference`）切到「引导」Tab → awaiting：「请用自己的话解释…」→ 提交 → `assessGuideAnswer` 评估（prompt 带【参考解释】）→ feedback |
| 保存为学习素材 | 存 `annotations`（`kind:'material'`，复用已有存储/备份/删除链路）+ `sourceKind:'ai'`、`sourceLabel:'AI 延伸讨论'`、`source:{bookId,bookTitle,chapter}`；**不创建待复习卡片**；右栏「笔记」列表显示「学习素材 · AI 延伸讨论」 |
| 设置 | 「高级：章节理解引导（章节结束时一个问题）」+ `#compEnabled`「章节结束时显示理解引导」（默认开）；旧的「每次提问数量」`#compCount` select 已取消（`chapterEnd.count` 旧值保留，不删旧配置） |
| 顺带修复 | `reader/companionBridge.js` 原来用了 `$` 却没 import（阶段 0 报告里的「章节结束自动触发」实际会 `ReferenceError: $ is not defined`，此前探针只测了 `onChapterRelocate` 纯逻辑，没走真实触发）→ 本轮 `import { $, toast }` |
| 验证 | `npm run check` 全绿：lint **321** / contracts **107** / build:check **53** / **34 文件 · 2305 断言**（新增 `chapterGuide.test.mjs` **60**）；新 `_probe90` **50/0**；回归 43=29/0、47=12/0、46=14/0、48=8/0、49=19/0、87=39/0；`cdp-ui-matrix8 --quick` 18/18 |
| 提交 | 独立提交 `feat(library-ai-1): 降低学习启动阻力（章节动态理解引导 + 回答后入口）`（见 §8） |

---

## 2. 需求逐条对照

| 需求 | 落地 | 验证 |
|---|---|---|
| 4.1 取消默认三个固定问题（或改为非默认可选入口） | `reader/navigation.js` 章节结束 → `triggerChapterGuide(r.chapterIndex)` → 右栏「引导」Tab 的一个问题；`triggerCompanion`（多题陪读）不再被自动调用，只留「陪读」Tab 的「现在问我」 | `_probe90` B3/B4/B6（只 1 个 `.companion-q`，没有旧的多题提交框）；`_probe47`（旧 `#compCount` 取消、开关默认开） |
| 4.2 一个动态理解引导：AI 根据可用信息选一个最值得理解的问题（章节核心 / 用户问过的问题 / 高亮标注笔记 / 学习素材 / 薄弱点） | `buildGuideSignals({annotations, chat, chapterTitle})`：本章 highlight/underline、note/excerpt、material、本轮 user 消息；`buildGuideMessages` 把信号写进【读者关注（本轮实际可用的上下文）】；Prompt 要求「只提 1 个问题」「优先选与读者关注相关的内容」「没有值得问的点 question 留空只写 summary」 | 单测：signals 过滤/截断、prompt 含四类信号；`_probe90` C1–C7（信号进入 `guideState.signals` + mock-llm `/__log` 请求正文 + UI 徽标计数） |
| 4.3 交互：一次一个问题；鼓励用自己的话；30–60 秒建议但不强制；文字输入；可跳过/稍后/关闭；没有明显知识点只给简短总结 | 问题卡片：问题 + 考点 + 「可以花 30–60 秒想一想…不想答可以跳过」+ textarea + 提交 + 「稍后再想」/「跳过」；`summary` 阶段只显示一句总结 + 「知道了」；不显示语音按钮（未实现前不放假按钮） | `_probe90` D1–D3（跳过 → skipped、不再请求）、E2–E8（输入→反馈→完成）、F1–F3（summary 模式不出题） |
| 3.1 保留现有自由问答 | 未改 `sendQuestion` / `runAgent` / AI 面板 | `_probe90` I1–I3：`askAI('P90 自由问答')` 正常返回；`_probe87` 39/0 |
| 3.2 回答后入口：转为理解练习 / 保存为学习素材 / 继续讨论 / 暂不处理 | 每条 AI 消息下加 `data-act="answer-practice"`「转为理解练习」、`data-act="answer-material"`「保存为学习素材」（原有 存为笔记/摘录 保留；「继续讨论」= 原来的输入框） | `_probe90` H1–H11：按钮存在 → 保存素材 → 不建卡 → 转为练习 awaiting → 提交 feedback → prompt 带【参考解释】 |
| 3.3 区分知识来源（书本知识 / 延伸探索 / 用户个人理解；不能把 AI 延伸解释标成书籍原文） | 学习素材记录 `sourceKind:'ai'` + `sourceLabel:'AI 延伸讨论'` + `source`（bookId/bookTitle/chapter）；笔记列表显示「学习素材 · AI 延伸讨论」；「转为理解练习」的 prompt 把 AI 回答放【参考解释】而不是【原文摘录】 | `_probe90` H4/H5；单测 seed/assess 的 prompt 断言 |
| 3.4 上下文透明 | `guideContextHTML()`：`本轮上下文：本章正文节选 + 本章标注 N · 笔记 N · 素材 N · 你的提问 N · 模型 · 不联网`（与 `guideState.signals` 同一份） | `_probe90` C7/C8 |

---

## 3. 技术方案

### 3.1 新 `assets/js/views/library/study/chapterGuide.js`（约 250 行，纯状态机）

- `guideState`：`{ phase, chapterIndex, guide, answer, feedback, signals, reason }`；
  phase = `idle | asking | awaiting | assessing | feedback | summary | done | skipped`。
- `buildGuideSignals({annotations, chat, chapterTitle})` → `{highlights[], notes[], materials[], questions[]}`（各自截断 + 条数上限）；`guideSignalCounts()` 给 UI。
- `buildGuideMessages(...)`：system 要求「只提 1 个问题」「优先读者关注」「没有值得验证的点 question 留空 summary 写一句总结」「excerpt 逐字复制 15–60 字」「keyPoints 2–4 条」；user = 书名/章节/小节 + 章节正文窗口（复用 `companion.contextWindow`）+【读者关注（本轮实际可用的上下文）】。
- `normalizeGuide(data)`：question 300 / focus 120 / excerpt（>200 丢弃，同 companion 的 `excerptOf`）/ keyPoints ≤6 / summary 240。
- `startChapterGuide({bookId, chapterIndex, chapterTitle, bookTitle, anchor, annotations, chat, onPhase})`：
  `asking → (chatJSON) → awaiting`；question 为空 → `summary`；失败 → `idle` + 抛错；`runId` 作废迟到的结果。
- `assessGuideAnswer({answer, onPhase})`：`awaiting → assessing → feedback`（失败退回 `awaiting`）；用 `companion.buildAssessMessages` + `normalizeFeedback` + `ASSESS_SCHEMA`（同一套反馈归一化）。
- `seedPracticeFromAnswer({question, answer})`：「转为理解练习」用：`guide = { question:'请用自己的话解释…', focus, excerpt:'', keyPoints:[], summary:'', reference: answer.slice(0,1500) }`，phase 直接 `awaiting`。
- `retryGuide()` / `finishGuide()` / `skipGuide(reason)` / `resetGuide()`。
- 复用 `companion.js` 的 `readChapterBody` / `contextWindow` / `clamp` / `excerptOf` / `buildAssessMessages` / `normalizeFeedback` / `ASSESS_SCHEMA`（本轮把这些内部函数加了 `export`，并给 `buildAssessMessages` 加可选 `reference` 段：`【参考解释（只用于对照，不要把整段复述给用户）】`）。`companion.js` 的行为不变（`companion.test.mjs` 81 条仍全过）。

### 3.2 新 `assets/js/views/library/guideUI.js`（右栏「引导」Tab）

- `mountGuide(root)` / `resetGuidePane()` / `runChapterGuide({chapterIndex, chapterTitle, bookTitle})` / `openPracticeFromAnswer({question, answer})`。
- `guideHTML()` 复用 companion 的 CSS 类（`companion-page` / `companion-wrap` / `companion-q` / `companion-block` …），没有新增 CSS 文件。
- 各 phase 渲染：idle（「本章理解引导」+ 开始按钮）、asking（loading）、awaiting（问题 + 考点 + 30–60 秒提示 + textarea `#guideAnswer` + 提交 / 稍后再想 / 跳过）、assessing、feedback（答到的 / 漏掉的 / 讲解 + 再解释一次 / 完成）、summary（小结 + 知道了）、done / skipped。
- 事件：`guide-start / guide-submit / guide-skip / guide-later / guide-finish / guide-retry`；`pendingAnswer` 保草稿；`seq` 防切走后的旧回调回写。
- `runChapterGuide` 先 `await data.annotations(state.bookId)` 再 `startChapterGuide`（annotations + `state.chat` 作为 signals）。

### 3.3 接线改动

| 文件 | 改动 |
|---|---|
| `reader/panes.js` | 右栏 Tab 变 4 个：`AI 对话 / 引导 / 陪读 / 笔记`（`['ai','guide','companion','notes']`）；`renderRightBody` 加 `guide` → `mountGuide(el)`；「笔记」列表把 `kind==='material'` 显示为「学习素材 · {sourceLabel}」 |
| `reader/companionBridge.js` | `triggerCompanion` → **`triggerChapterGuide(chapterIndex)`**：开关关 / 没配模型 → 静默返回；`state.rightTab='guide'` → `renderPanes` → `runChapterGuide({chapterIndex, chapterTitle: chapterTitleOf(chapterIndex), bookTitle})`。**修 `$` 未 import 的既有 bug** |
| `reader/navigation.js` | 章节变化：`resetCompanionPane(); resetGuidePane();`；`r.ended` → `void triggerChapterGuide(r.chapterIndex)` |
| `reader/controller.js` | `leaveReader` 里 `resetGuidePane()`（与 `resetCompanionPane()` 同节奏） |
| `reader/aiPane.js` | `answer-material` → `saveLearningMaterial(lastAi)`；`answer-practice` → `openPracticeFromAnswer({question: 上一条 user, answer: lastAi.content})` → `state.rightTab='guide'` → `refreshPanes()` |
| `ai.js` | `renderChat` AI 气泡下加两个按钮；新 `saveLearningMaterial(msg)`（annotations kind material / sourceKind ai / sourceLabel 'AI 延伸讨论' / source / text ≤2000 / `bus.emit('annotations-changed')`）；设置页：`高级：章节理解引导（章节结束时一个问题）`、`#compEnabled` 文案改「章节结束时显示理解引导」、删除 `#compCount` select；`collectSettings` 不再写 `count`（保留旧值） |
| `study/companion.js` | 只加 `export`（`clamp` / `excerptOf` / `readChapterBody` / `contextWindow` / `buildAssessMessages` / `normalizeFeedback` / `ASSESS_SCHEMA`）+ `buildAssessMessages` 可选 `reference` 段。**行为不变** |
| `tools/mock-llm.js` | 新增 `guide-mock`（GUIDE_DATA）/ `guide-summary-mock`（GUIDE_SUMMARY）分支；同一模型名靠 `【用户的解释】` 区分出题 vs 评估（返回 `COMPANION_ASSESS`）；text 回退分支同步 |

### 3.4 设置默认值

- `librarySettings.study.trigger.chapterEnd.enabled` 默认仍 `true`（现在表示「章节结束时显示理解引导」）；`count` 旧字段保留（不再使用）。
- 关闭 `#compEnabled` 后章节结束不再触发（静默）；「陪读」Tab 的手动「现在问我」不受影响。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/study/chapterGuide.js`（新） | 理解引导状态机 / Prompt / 信号 / 归一化 / seedPracticeFromAnswer |
| `assets/js/views/library/guideUI.js`（新） | 右栏「引导」Tab 渲染与事件 |
| `assets/js/views/library/study/chapterGuide.test.mjs`（新） | 60 条单测（假 llmClient / state，registerHooks） |
| `tools/probes/_probe90.html` / `_probe90.js`（新） | 50 条端到端探针（mock-llm 8762） |
| `assets/js/views/library/reader/panes.js` | 右栏 4 Tab + guide 分支 + 学习素材显示 |
| `assets/js/views/library/reader/companionBridge.js` | `triggerChapterGuide`；修 `$` 未 import |
| `assets/js/views/library/reader/navigation.js` | 章节变化 reset guide + 触发 guide |
| `assets/js/views/library/reader/controller.js` | leaveReader resetGuidePane |
| `assets/js/views/library/reader/aiPane.js` | 回答后「转为理解练习 / 保存为学习素材」处理 |
| `assets/js/views/library/ai.js` | 回答气泡按钮、`saveLearningMaterial`、设置页文案 / 去掉 compCount |
| `assets/js/views/library/study/companion.js` | 导出共享函数 + `reference` 段（行为不变） |
| `tools/mock-llm.js` | guide-mock / guide-summary-mock 分支 |
| `tools/probes/_probe43.js` | 右栏 Tab 3 → 4（加「引导」断言）——阶段 1 语义变更 |
| `tools/probes/_probe47.js` | 按新语义改：`#compCount` 已取消、`#compEnabled` 文案、旧 count 仍保留 |
| `tools/run-tests.mjs` | library 套件加 `chapterGuide.test.mjs` |
| `docs/LIBRARY-AI-PHASE-1-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 图书馆 AI 阶段 1 完成 / 新基线 / 下一步阶段 2 |
| `README.md` | 阶段 1 摘要 / 新文件 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`storage/*`、`views/notes/*`、`views/tasks/*`、`data/`、`.desktop-userdata/`、所有 CSS 文件。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **321** 个文件，0 失败（317 → +`chapterGuide.js` +`guideUI.js` +`chapterGuide.test.mjs` +`_probe90.js`） |
| `npm run test:contracts` | 107 通过 / 0 失败（未变） |
| `npm run build:check` | 53 通过 / 0 失败（未变） |
| `npm test` | **34 个测试文件 / 2305 通过 / 0 失败**（33→34；2245→2305 = +60 `chapterGuide.test.mjs`；library 套件 546→606） |

### 5.2 新 `_probe90`（真实 Edge + 临时 `MW_DATA_DIR` + mock-llm 8762）

**50 passed / 0 failed**：
- A1–A6：设置页有「章节理解引导」、`#compEnabled` 默认勾选、`#compCount` 已取消、旧文案已不在；右栏 4 Tab。
- B1–B6：`triggerChapterGuide(0)` → 引导 awaiting、`state.rightTab='guide'`、DOM 只有 1 个 `.companion-q`（不是 3 题）、问题来自 mock GUIDE_DATA、keyPoints 3 条、没有旧多题提交框。
- C1–C8：本章高亮 / 用户提问进入 `guideState.signals`；mock-llm `/__log` 的 prompt 含高亮原文 + 提问原文 + 「只提 1 个问题」；UI 徽标显示「本章标注 1 · 你的提问 1 · 不联网」。
- D1–D3：点「跳过」→ `skipped`、文案「已跳过本章引导」、无新模型请求。
- E1–E8：重新触发 → awaiting → 填 textarea 提交 → feedback（hitPoints / missedPoints / feedback）→ 「答到的」渲染 → 评估请求带【用户的解释】→ 完成 → done。
- F1–F3：`guide-summary-mock` → phase summary、显示 summary、无输入框。
- G1–G2：关 `chapterEnd.enabled` → 不触发、不发请求。
- H1–H11：回答下两个新按钮；保存素材 → `kind:'material'`、`sourceKind:'ai'`、`sourceLabel:'AI 延伸讨论'`、文本=AI 回答、不建卡；「转为理解练习」→ 引导 Tab awaiting、「请用自己的话解释」、提交 → feedback、评估 prompt 带【参考解释】。
- I1–I3：自由问答输入框在；`askAI('P90 自由问答')` 正常返回、streaming 结束。

### 5.3 回归

| 项 | 结果 |
|---|---|
| `_probe43`（陪读端到端） | **29/0**（右栏 Tab 3→4 的断言按阶段 1 更新） |
| `_probe47`（理解引导开关） | **12/0**（按阶段 1 语义更新：`#compCount` 取消） |
| `_probe46` 陪读原文定位 | **14/0** |
| `_probe48` / `_probe49` | **8/0** / **19/0** |
| `_probe87` AI 上下文徽标 | **39/0** |
| `cdp-ui-matrix8 --quick --no-shots`（900 宽） | **18/18**，0 JS 异常 / 0 log error |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge。
- 未重跑全部 100+ 历史探针；未重跑全量 90 屏矩阵（本轮只改右栏 Tab/引导 UI，quick 18/18 通过）；未跑 Electron 真窗口。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 章节结束不再自动开始 2–3 题「陪读」；改为打开右栏「引导」Tab 的 **1 个动态理解问题**（可跳过 / 稍后再想）。
- 右栏新增「引导」Tab（4 个 Tab：AI 对话 / 引导 / 陪读 / 笔记）。
- 每条 AI 回答下多两个按钮：「转为理解练习」「保存为学习素材」。
- 设置页「高级：章节理解引导」：`#compEnabled` 文案改为「章节结束时显示理解引导」；`#compCount` 下拉取消。
- 学习素材存进 `annotations`（`kind:'material'`，`sourceKind:'ai'`，`sourceLabel:'AI 延伸讨论'`）→ 计入「笔记」面板列表与标注数。
- 修 `companionBridge` 的 `$` 未 import（原「章节结束自动三问」在真实浏览器里会在 `$('#readerToolbar')` 抛 ReferenceError）。

**差异说明（以代码为准）**
- 「薄弱点」信号（需求 4.2 提到的「之前理解练习暴露的薄弱点」）阶段 1 还没有数据来源（理解练习记录在阶段 2+ 才建），`buildGuideSignals` 先接 4 类真实可用的：标注、笔记/摘录、学习素材、本轮提问；薄弱点留到后续阶段。
- 「保存为学习素材」暂存在 `annotations` 集合（`kind:'material'`）而不是新集合：复用已有存储 / 备份 / 删除链路；阶段 3 做来源记录时可再评估是否独立集合。
- 「转为理解练习」用当前会话里最后一条 AI 回答（与其上一条 user 消息）作为问题与参考；不是对任意一条历史消息逐条绑定（沿用 `answer-note` / `answer-excerpt` 的「最后一条 AI 回答」约定）。
- 「继续讨论 / 暂不处理」没有新增按钮：「继续讨论」= 原输入框；「暂不处理」= 不点按钮。
- 没有语音输入按钮（需求说未实现前不得显示无效按钮）。
- 30–60 秒只是提示文字，没有计时器 / 强制。

**已知限制**
- 只有「本轮 `state.chat`」的 user 消息会作为信号（`state.chat` 在 enterReader 时清空、手动切会话才 loadSession）；历史会话里问过的问题不参与。
- 标注按 `chapter` 标题匹配（同名章节可能串；无 chapter 字段的旧标注会算进来）。
- 学习素材没有独立的删除入口（走「笔记」面板的删除 / 现有标注管理）；`summaryStats` 的标注计数包含素材。
- `guideState` 是模块级内存状态：切书 / leaveReader 会 reset；没有持久化（阶段 1 不要求）。
- 阶段 1 未做：费曼式完整诊断（阶段 2）、卡片类型/来源（阶段 3）、主动回忆引擎（阶段 4）、首页今日学习区（阶段 5）、学习档案（阶段 6）。

---

## 7. 阶段 1 验收标准

| 验收标准 | 结论 |
|---|---|
| 用户可以不做练习自由阅读 | ✅ 引导可跳过（`skipped`）/稍后再想/关闭；不强制计时；关开关后完全不触发（`_probe90` D/G） |
| AI 问答不被阻断 | ✅ 未改 `sendQuestion`/AI Tab；`_probe90` I1–I3 `askAI` 正常返回；`_probe87` 39/0 |
| 动态问题能够利用实际可用上下文 | ✅ 本章高亮 + 本轮提问进入 `signals` 与 prompt（`/__log` 对照 C4/C5），UI 徽标计数 C7/C8；无信号时写「暂无」占位 |
| 取消章节默认三个固定问题 | ✅ 章节结束 → 1 个引导问题（B3/B6）；旧「每次提问数量」控件取消（A3） |
| 增加回答后「转为理解练习 / 保存素材」入口 | ✅ H1–H11 |

**下一步**：阶段 2（费曼式理解验证：正确部分 / 一个关键盲区 / 下一步引导；一次针对性追问与重新解释；四档理解状态 + 用户可修正）。

---

## 8. Git

- 独立提交：`feat(library-ai-1): 降低学习启动阻力（章节动态理解引导 + 回答后入口）`
- 提交范围：`assets/js/views/library/{guideUI.js,ai.js}`、`assets/js/views/library/study/{chapterGuide.js,chapterGuide.test.mjs,companion.js}`、`assets/js/views/library/reader/{panes.js,companionBridge.js,navigation.js,controller.js,aiPane.js}`、`tools/mock-llm.js`、`tools/probes/_probe90.{html,js}`、`tools/probes/{_probe43.js,_probe47.js}`、`tools/run-tests.mjs`、`docs/LIBRARY-AI-PHASE-1-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
