# 图书馆 AI 学习体验重构 · 阶段 6 报告：个人学习档案与每周总结

> 日期：2026-12-26
> 对应文档：《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 6（需求 9.1–9.3）
> 前置：工程优化 0–9（`921a60c`）；图书馆 AI 阶段 1（`8e4259c`）、2（`52ba085`）、3（`f917998`）、4（`f5fc406`）、5（`00a486b`）
> 数据安全：`_probe95` 等全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）+ 临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 四档掌握状态 | 新 `study/learningProfile.js`：`MASTERY_LEVELS = ['read','explained','recalled','transfer']` → **已阅读 / 已解释 / 延迟回忆成功 / 能够迁移** + `MASTERY_LABELS/NOTES`；`cardMastery(card, logs)` 只由证据推导（解释字段 / 成功回忆 log / transfer 或 elaboration 回答），**不拿阅读时长或卡片数量当掌握程度** |
| 每本书知识点状态 | `buildBookProfiles({cards,logs,books})` → 按书分组 + 四档计数 + 每个知识点（问题 / 状态 / 成功回忆次数 / 迁移次数 / 最近时间 / logIds）；统计页新 `#studyProfile`「学习档案」区（图例 + 每本书计数 + 状态徽章列表） |
| 每周总结 | `buildWeeklySummary({cards,logs,sessions,books,now,dailyGoal})` → 近 7 个自然日：本周阅读（次数/时长/书名/章节数）、理解练习（guide 次数 + 有解释的卡片数 + 陪读次数）、延迟回忆成功、反复盲区、下周复习建议；**每条带 cardId / 次数 / 最近时间 / logIds 依据** |
| 下周复习建议 | 用阶段 4 的 `buildDailyQueue`（逾期→重点→失败次数→due）取前 `dailyGoal` 个；每条带 `reason`（已逾期 N 天 / 你标记了重点 / 今天到期） |
| 学习证据 | `studySessions` 新增 `kind:'guide'`（`guideUI.submitGuideAnswer` 每次评估成功后写入：问题 / 回答 ≤1000 / understanding / goalMet / round / 时长）；阅读计时 `kind:'reading'` 已有；`reviewLogs` outcome / elaboration 已有；cards 的 firstExplanation / finalExplanation / understanding 已有 |
| 统计页 UI | 新 `#studyProfile` + `#weeklySummary`（`stats.js` 的 `bookProfileHTML` / `weeklyHTML`）；空数据明说「本周还没有学习记录」不编造；底部「以上来自本机学习记录（reviewLogs / cards / studySessions），每条都可回溯到具体记录；没有记录的不做推断。」 |
| 验证 | `npm run check` 全绿：lint **345** / contracts **107** / build:check **53** / **42 文件 · 2469 断言**（+1 文件 / +12 断言）；新 `_probe95` **19/0**；回归 26（诊断输出一致）、76=14/0、77=10/0、88=44/0、90=50/0、91=45/0、92=34/0、93=84/0、94=48/0；`cdp-ui-matrix8 --quick` 18/18（复跑 0 log error） |
| 提交 | 独立提交 `feat(library-ai-6): 个人学习档案与每周总结（四档掌握状态 + 每本书知识点状态 + 周总结 + 可回溯）` |

---

## 2. 需求逐条对照

| 需求 | 落地 | 验证 |
|---|---|---|
| 9.1 阅读书籍与章节记录 | `studySessions kind:'reading'`（已有）+ `books.progress/lastOpen` → 每周总结「本周阅读」次数/时长/书名/章节数 | W2 |
| 9.1 用户主动提出的问题 | 已有 `sessions` / `state.chat`（本轮对话）；周总结不新造此数据，不把未记录的问题写进总结 | 不编造原则 |
| 9.1 用户对知识点的解释 | `cards.firstExplanation / finalExplanation / generatedBy:'feynman' / understanding` + 新 `studySessions kind:'guide'`（回答 ≤1000） | G1–G4；`cardMastery` 已解释 |
| 9.1 AI 反馈与用户确认结果 | `reviewLogs.aiAssessment / selfRating / outcome`；cards.understanding | 已有 + 周总结 |
| 9.1 卡片复习历史 / 不同时间点回忆表现 | `reviewLogs`（阶段 4 已扩：outcome / intervalBefore·After / dueAfter / step / overdue / hintsUsed / elaboration）；`cardMastery` 的 `evidence.logIds` | P4–P8 |
| 9.1 用户的例子、应用和反事实推演 | `reviewLogs.elaboration`（kind/question/answer）；cards.concepts/example/counterfactual | `cardMastery` transfer 证据（elaboration 回答也算） |
| 9.2 已阅读 | `cardMastery` → level 'read'（仅接触过，未解释未成功回忆） | P7（只失败过的卡仍「已阅读」） |
| 9.2 已解释 | 有 firstExplanation / finalExplanation / generatedBy feynman / understanding | P4/P5 |
| 9.2 延迟回忆成功 | reviewLogs outcome good/strong/transfer（旧日志 grade>=3 兼容） | P4/P5 |
| 9.2 能够迁移 | outcome transfer，或写了 elaboration 回答 | P5/P6 |
| 9.2 不以阅读时长 / 卡片数量冒充掌握程度 | 文案「掌握状态只看学习证据（解释 / 延迟回忆 / 迁移），不看阅读时长或卡片数量」；`cardMastery` 输入只有卡片与 logs，不看 duration / count | P2/P7/P8 |
| 9.3 本周学习主题和阅读进展 | `reading.bookTitles / chapters / durationMs / sessions` | W2 |
| 9.3 完成了哪些理解练习 | `guide.sessions` + `guide.items`（feynman 卡问题）+ companion 次数 | W3 |
| 9.3 哪些知识点在延迟复习中仍能回忆 | `recalls`（按卡汇总成功次数/迁移次数/最近时间）→「延迟回忆成功（N）」 | W4 |
| 9.3 哪些知识点反复出现盲区 | `gaps`（本周失败 ≥2 次）→「反复出现盲区（N）」 | W5 |
| 9.3 下周值得继续复习的少量内容 | `suggestions`（`buildDailyQueue` focus 前 dailyGoal 个 + reason） | W6 |
| 9.3 AI 观察必须引用具体记录作为依据 | 周总结全部由本机记录计算，带 cardId / 次数 / 最近时间 / logIds；不调 AI 编造；空数据明说没有 | W7；`learningProfile.test` 空数据 |

**阶段 6 验收**

| 验收标准 | 结论 |
|---|---|
| 不以阅读时间或卡片数量冒充掌握程度 | ✅ 文案 + `cardMastery` 仅用证据（P2/P7/P8）；周总结的「本周阅读」单列，不称掌握 |
| 总结不编造用户未提供的学习行为 | ✅ `buildWeeklySummary` 只读 records；`hasAnything=false` 时明说没有；每条带依据（W7） |

---

## 3. 技术方案

### 3.1 新 `study/learningProfile.js`（纯函数，零依赖）

- `MASTERY_LEVELS / MASTERY_LABELS / MASTERY_NOTES`。
- `logOutcome(log)`：新日志用 `outcome`；旧日志回退 `grade` 口径（>=4 good / 3 good / 2 partial / 0 again）；`isRecallSuccess` / `isRecallFailure`。
- `cardMastery(card, logs)` → `{level, label, evidence:{logIds, recalls, transfers, explained, lastTs}}`：
  - 解释：`firstExplanation` / `finalExplanation` / `generatedBy==='feynman'` / `understanding && !== 'unknown'`；
  - 成功：outcome good/strong/transfer；
  - 迁移：outcome transfer 或 `elaboration.answer` 非空；
  - 最高档：transfer > recalled > explained > read。
- `buildBookProfiles({cards,logs,books})` → 按 `bookId` 分组；`counts{read,explained,recalled,transfer}`；`points[]`（cardId/question/chapterTitle/level/label/recalls/transfers/explained/lastTs/logIds）；书缺失 → 已删除的书；按 total 降序。
- `buildWeeklySummary({cards,logs,sessions,books,now,dailyGoal})` → `{from,to,reading{...},guide{...},companion{...},recalls[],gaps[],suggestions[],counts{...},hasAnything}`：
  - 窗口：`from = startOfDay(now - 6*DAY)` 到 `now`（近 7 个自然日）；
  - reading：`kind:'reading'` sessions → sessions/durationMs/bookIds/bookTitles/chapters（chapterIds 去重）；
  - guide：`kind:'guide'` sessions 数 + 本周 feynman/有解释字段的 cards（`updatedAt||createdAt` 在窗口）；
  - recalls：窗口内成功日志按 cardId 汇总（successes/transfers/lastTs/logIds）；
  - gaps：窗口内失败（again/partial）≥2 次的卡；
  - suggestions：`buildDailyQueue(cards,{now,dailyGoal}).focus` → `{cardId,question,overdueDays,importance,reason}`。

### 3.2 统计页 UI（`stats.js` + `library-stats.css`）

- `mountStats` 里并行数据之后：`buildBookProfiles` + `buildWeeklySummary`（dailyGoal 取 `librarySettings`）。
- 新 `masteryLegendHTML()` / `bookProfileHTML(p)` / `weeklyHTML(w)`：
  - `#studyProfile`：标题「学习档案」+ 说明 + 四档图例 + 每本书（`《书名》 共 N 个 · 已解释 x · 延迟回忆成功 y · 能够迁移 z`）+ 知识点列表（`.lp-point` data-level / data-card，状态徽章 `.lp-level-*`、问题、`有解释记录 · 成功回忆 N 次 · 迁移 N 次 · 最近 MM-DD`）；每书最多 30 条；
  - `#weeklySummary`：「每周总结 · MM-DD → MM-DD」+ 本周阅读 / 理解练习 + 延迟回忆成功 / 反复出现盲区 / 下周复习建议 + 可回溯声明；空数据 → 明说「本周还没有学习记录」。
- CSS（`library-stats.css`）：`.stats-study`（两列，≤1100 单列）、`.lp-*`、`.weekly-*`（+ ~40 行，主题变量）。

### 3.3 guide 解释证据（`guideUI.js`）

- `guideStartedAt`（runChapterGuide 开始时记）；`submitGuideAnswer` 在 `assessGuideAnswer` 成功后 `recordGuideEvidence(text)`：
  `storage.putStudySession({ id: uid(), bookId: state.bookId, chapterIds:[...], startedAt, endedAt, durationMs, cardsGenerated:0, kind:'guide', question, answer:text.slice(0,1000), understanding, goalMet, round })`（try/catch 不阻断练习）。
- 周总结的「理解练习」= `guide.sessions` + 有解释记录的 feynman 卡。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/study/learningProfile.js`（新） | 四档掌握状态 + 每本书档案 + 每周总结（纯函数） |
| `assets/js/views/library/study/learningProfile.test.mjs`（新） | 12 条单测 |
| `assets/js/views/library/stats.js` | 学习档案区 + 每周总结区 + `masteryLegendHTML` / `bookProfileHTML` / `weeklyHTML` |
| `assets/js/views/library/guideUI.js` | guide 解释证据写 `studySessions kind:'guide'`（`guideStartedAt` / `recordGuideEvidence`） |
| `assets/css/library-stats.css` | `.stats-study` / `.lp-*` / `.weekly-*` 样式 |
| `tools/probes/_probe95.html` / `_probe95.js`（新） | 19 条端到端探针 |
| `tools/run-tests.mjs` | library 套件 + `learningProfile.test.mjs` |
| `docs/LIBRARY-AI-PHASE-6-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 6 完成 / 新基线 / 下一步阶段 7 |
| `README.md` | 阶段 6 摘要 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`storage/*`、`views/notes/*`、`views/tasks/*`、阶段 4/5 的 recall/quickReview/wrapUp/todayLearning 逻辑、`data/`、`.desktop-userdata/`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **345** 个文件，0 失败（342 → +`learningProfile.js` +`learningProfile.test.mjs` +`_probe95.js`） |
| `npm run test:contracts` | 107 通过 / 0 失败（未变） |
| `npm run build:check` | 53 通过 / 0 失败（未变） |
| `npm test` | **42 个测试文件 / 2469 通过 / 0 失败**（41→42；2457→2469 = +12；library 758→770） |

### 5.2 新 `_probe95`（真实 Edge + 临时 `MW_DATA_DIR` + mock-llm 8762）

**19 passed / 0 failed**：

- **P1–P8**：统计页 `#studyProfile` 出现；说明「掌握状态只看学习证据…不看阅读时长或卡片数量」；四档图例；每本书计数 `共 6 个 · 已解释 1 · 延迟回忆成功 2 · 能够迁移 1`；`.lp-point[data-level]` 计数 read 2 / explained 1 / recalled 2 / transfer 1；transfer 点带「成功回忆 1 次」；只失败过的卡仍是「已阅读」；8 天前的旧成功记录仍算累计掌握证据，但不进本周总结。
- **W1–W7**：`#weeklySummary`「每周总结 · MM-DD → MM-DD」；`1 次阅读 · 约 1 分钟 · 《阶段六学习档案书》 · 涉及 2 个章节`；`理解练习 1 次引导作答 · 1 张卡片有解释记录 · 陪读 1 次`；`延迟回忆成功（2）`；`反复出现盲区（1）`；`下周复习建议（1）` + 逾期理由 `已逾期 2 天`；可回溯声明。
- **G1–G4**：进入阅读器 → 右栏 guide → `openPracticeFromAnswer` → 提交解释 → `guideState.phase='feedback'` → `studySessions` 出现 `kind:'guide'` 记录（question / answer / understanding）→ 回统计页「理解练习 2 次引导作答」。

### 5.3 回归

| 项 | 结果 |
|---|---|
| `_probe26` 统计计时 | 诊断输出一致（无 fail 计数） |
| `_probe76` 学习埋点 | **14/0** |
| `_probe77` 按书复习 / 统计 | **10/0** |
| `_probe88` 阶段 8 UI 交互 | **44/0** |
| `_probe90` / `_probe91` 引导 / 费曼 | **50/0** / **45/0** |
| `_probe92` 阶段 3 卡片 | **34/0** |
| `_probe93` 阶段 4 记忆强化 | **84/0** |
| `_probe94` 阶段 5 入口 | **48/0** |
| `cdp-ui-matrix8 --no-shots --quick` | **18/18**（第一次 1 条既有 Windows EPERM log error → 复跑 18/18、0 log error） |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge。
- **未**重跑全部历史探针 / 全量 90 屏矩阵 / Electron 真窗口。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 统计页顶部新增「学习档案」（每本书知识点四档状态）与「每周总结」（近 7 天）两块；原有 KPI/图表/更多统计全部保留。
- 每次 guide 解释评估成功 → 往 `studySessions` 写一条 `kind:'guide'` 记录（问题/回答/understanding/goalMet/round/时长）。
- 统计页「学习时长」的 `byKind` 多一个 `guide`；总次数含 guide（原本含 companion/reading）。

**差异说明（以代码为准）**
- 「掌握状态」是**派生**（不写回卡片）：每次打开统计页从 cards + reviewLogs 现算；旧日志没有 outcome 用 grade 兼容。
- 「能够迁移」证据 = outcome `transfer` 或写了 elaboration 回答（不算卡片自带 counterfactual 字段本身）。
- 「已解释」证据 = `firstExplanation/finalExplanation/generatedBy==='feynman'` / `understanding` 非 unknown。
- 「每周总结」= **近 7 个自然日**（`startOfDay(now-6d)` 到 now），不是 ISO 周；没有调 AI 生成，全部是确定性汇总（避免编造）。
- 「本周学习主题」未单独做（无主题字段）：以「本周阅读的书名 + 章节数」代替；没有记录就不写。
- 「用户主动提出的问题」未新增统计（`sessions` 里的历史对话结构复杂），周总结不引用未汇总的对话。
- 周总结的「理解练习」用 guide sessions + feynman 卡；`studySessions` 里没有保存逐题 diagnosis（只存 understanding/goalMet）。
- 「下周复习建议」= 当前到期卡（`buildDailyQueue` 前 dailyGoal 个）而非预测未来 7 天到期；没有到期卡时提示「当前没有到期的复习项」。
- 统计页「学习档案」每本书最多显示 30 个知识点。

**已知限制**
- 掌握状态是累计证据（8 天前的成功仍算「延迟回忆成功」）；不随间隔衰减，也没有「忘记后降级」（read → explained → recalled → transfer 只升不降）。
- `cardMastery` 的 transfer 用「写了 elaboration 回答」当证据较宽松；不是人工确认。
- guide 证据每次评估写一条 `studySessions`（同一轮 round 0/1 各一条）；`studySessions` 没有去重/压缩。
- 统计页 `study` 汇总的「学习时长」现在包含 guide 会话（`byKind.guide`）。
- `_probe95` 的 guide 流用 `openPracticeFromAnswer` + `guide-mock`；未重跑全量 90 屏矩阵 / 全部历史探针 / Electron 真窗口。
- 未在统计页新增「用户主动提问」/「阅读章节清单」的单独列表。

---

## 7. 阶段 6 验收标准

| 验收标准 | 结论 |
|---|---|
| 不以阅读时间或卡片数量冒充掌握程度 | ✅ 说明文案 + `cardMastery` 只吃证据；P2/P7/P8；周总结的阅读时长单列不称掌握 |
| 总结不编造用户未提供的学习行为 | ✅ 只从 records 汇总；空数据 `hasAnything=false` 明说没有；每条带 cardId / 次数 / 时间 / logIds（W7） |

**下一步**：阶段 7「完整 UI 与回归测试」——覆盖首页今日学习区、阅读器 AI 对话、动态章节引导、费曼练习、卡片确认与编辑、主动回忆与答案反馈、到期/逾期/失败/暂停状态、空数据/加载中/AI 请求失败/离线、浅/深色、桌面窄窗口布局。

---

## 8. Git

- 独立提交：`feat(library-ai-6): 个人学习档案与每周总结（四档掌握状态 + 每本书知识点状态 + 周总结 + 可回溯）`
- 提交范围：`assets/js/views/library/study/learningProfile.{js,test.mjs}`、`assets/js/views/library/stats.js`、`assets/js/views/library/guideUI.js`、`assets/css/library-stats.css`、`tools/probes/_probe95.{html,js}`、`tools/run-tests.mjs`、`docs/LIBRARY-AI-PHASE-6-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
