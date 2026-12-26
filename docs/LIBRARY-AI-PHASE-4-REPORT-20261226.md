# 图书馆 AI 学习体验重构 · 阶段 4 报告：实现记忆强化引擎

> 日期：2026-12-26
> 对应文档：《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 4（需求 6.1–6.4、10.1–10.3、12.1–12.10）
> 前置：工程优化 0–9（`921a60c`）；图书馆 AI 阶段 1（`8e4259c`）、阶段 2（`52ba085`）、阶段 3（`f917998`）
> 数据安全：`_probe93` 等全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）+ 临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 主动回忆流程 | `review.js` 队列重写为 **待回忆 → 回忆中 → 逐级提示 → AI 评估 → 答案反馈 → 自评 → 已完成** 状态机；**未尝试前答案默认隐藏**（`#recallAnswer` 输入框 + 提交 / 我暂时想不起来 / 看提示 / 显示答案 / 稍后再来） |
| 逐级提示 | 新 `study/recallHints.js`：方向（概念/原文语境/类型）→ 要点结构（条数 + 首条开头）→ 关键词骨架（≤3 级）；`hintsUsed` 记入复习记录；不直接给完整答案 |
| AI 回答质量评估 | 新 `study/recallAssess.js`：五档 `quality`（again/partial/good/strong/transfer）+ `covered/missed/note/uncertain/confidence`；Prompt 明确「语义正确、措辞不同也算对，不要只做关键词匹配」「不确定时 uncertain=true，不要武断判错」 |
| 自评 + AI 合成 | 新 `combineRecallOutcome`：两边都确定 → **取更保守一档（min）**；AI 不确定 → **以用户自评为准**（`needsUserConfirm`）；无 AI → 自评。不能只靠点「简单」拉长间隔 |
| 1/3/7/16/35 阶梯 | 新 `study/recallSchedule.js`：`DEFAULT_LADDER = [1,3,7,16,35]`，可在设置页改（`librarySettings.study.memory.ladder`，逗号分隔，清洗后 2–12 档）；新卡 good → 1 天 → 3 → 7 → 16 → 35 → 35 |
| 动态调整 | again → 第 1 天（0 档）；partial → 退一档；good → 进一档；strong / transfer → 进两档（封顶）；**长期逾期**（逾期 > max(7, 2×原间隔) 天）时本次最多进一档 |
| 每日重点队列 | `buildDailyQueue(cards,{now,dailyGoal})`：只选前 `dailyGoal` 张（默认 **3**，可 1–20）；排序 **逾期天数 → 重点（importance=1）→ 失败/不完整次数 → 到期时间 → id**；`rest` 原样保留、`totalDue` 如实显示（**不隐藏到期卡片**） |
| 逾期 / 延期 / 暂停 | `overdueDaysOf` 本地自然日；`snoozeCard` → due 推到明天 00:00（间隔/档位不变，记 `snoozedAt/snoozedFrom`）；暂停沿用列表里的暂停/恢复 |
| elaboration 三类 | 新 `study/elaboration.js`：**解释现象 / 已有知识的关系 / 反事实推演**；按卡片类型选优先（概念→现象、机制→反事实、应用→关系）；**只在成功回忆（good/strong/transfer）后给 1 个**，可「换一个角度」/ 跳过；`again/partial` 不给 |
| 每次复习记录 | `reviewLogs` 扩展（旧字段 `grade/mode/latencyMs` 保留）：`cardId/bookId/ts/userAnswer/selfRating/aiAssessment/outcome/intervalBefore/intervalAfter/dueBefore/dueAfter/stepBefore/stepAfter/overdueDays/overdueCap/ladder/hintsUsed/peeked/elaboration`；**独立记录**，可回溯调度依据 |
| 看过答案不算成功 | 未尝试就点「显示答案」→ 提示「这次不会记为成功回忆」→ 只能「按未记住安排（1 天后再来）」→ outcome=again、`mode:'peek'`、`peeked:true`、无自评按钮、无 elaboration；「我暂时想不起来」同理（mode:'recall'） |
| AI 失败不丢回答 | 失败 → 显示「AI 评估暂时不可用」+ 原回答仍在 + 5 个自评按钮 + 「重试 AI 评估」；重试成功继续 |
| 隐私边界 / 删除 | 回忆输入区写明「回答只保存在本机；点提交时问题、参考答案和回答会发给当前模型服务」；设置页「复习与记忆」有「删除全部复习记录…」（confirmBox，卡片与间隔不受影响） |
| 设置 | `librarySettings.study.memory = { ladder:[1,3,7,16,35], dailyGoal:3 }` 新默认；设置页新组 **「复习与记忆」**（`#memDailyGoal` / `#memLadder`，改后自动保存、非法值回填默认） |
| 顺手修复 | `serverAdapter.listReviewLogs()` 无参时拼出 `filter=cardId:undefined` → 服务端模式统计/列表永远 0 条（IDB 无参是 getAll）；改为 `cardId ? 'cardId:'+cardId : undefined` |
| 验证 | `npm run check` 全绿：lint **336** / contracts **107** / build:check **53** / **40 文件 · 2449 断言**（+4 文件 / +51 断言）；新 `_probe93` **84/0**；回归 39=44/0、41=10/0、51=33/0、52=27/0、52d=22/0、90=50/0、91=45/0、92=34/0；`cdp-ui-matrix8 --quick` 18/18（复跑 0 log error） |
| 提交 | 独立提交 `feat(library-ai-4): 实现记忆强化引擎（主动回忆 + 逐级提示 + AI 评估 + 阶梯调度 + 每日重点 + elaboration + 复习记录）` |

---

## 2. 需求逐条对照

| 需求 | 落地 | 验证 |
|---|---|---|
| 6.1 答案默认隐藏 | `recallPromptHTML` 只输出问题 + 输入框；`answerHTML` 仅在 feedback 之后出现 | `_probe93` A3/A4（未尝试前 DOM 无答案文本、无 `.review-a`）；E1 |
| 6.1 提示约 30 秒、不强制计时 | `.recall-tip` 文案「大约 30 秒，不强制计时」 | A6 |
| 6.1 用户口头/文字作答；我暂时想不起来 | `#recallAnswer` textarea（`oninput` 同步 `recall.answer`，AI 失败不丢）；「我暂时想不起来」按钮 | A5/A11；H2；G1–G3 |
| 6.1 逐级提示 → 完整答案 | `buildRecallHints` 1–3 级；「看一点提示（n/N）」→ 用完消失；`显示答案` 直接进答案 | B1–B6 |
| 6.1 看过答案不能算成功回忆 | `peekAnswer` → `peeked` → `finishUnsuccessful` 固定 outcome=again（1 天） | E2–E6；`_probe39` 同步更新 |
| 6.1 四档以上反馈 | 5 个自评按钮：想不起 / 想起一部分 / 基本想起 / 能够清楚解释 / 能举例·迁移（`OUTCOMES`） | C4/C5 |
| 6.1 语义评估不只关键词 | `buildRecallAssessMessages` system 规则 1（语义正确、措辞不同也算对） | `recallAssess.test.mjs` |
| 6.1 AI 不确定 → 需用户确认 | `normalizeRecallAssessment` → `uncertain`；`combineRecallOutcome` → 以自评；UI 标「AI 不确定，请以你的判断为准」 | F1–F5；unit |
| 6.2 初始 1→3→7→16→35 可配置 | `DEFAULT_LADDER` + `normalizeLadder`（数组/文本）；设置 `#memLadder` | `recallSchedule.test.mjs`；I3/I5 |
| 6.2 按表现动态调整 | `nextStepFor`：again 0 档 / partial 退一档 / good 进一档 / strong·transfer 进两档（封顶） | 单测「初始成功节奏」；C12–C13；F3；H6 |
| 6.2 不只凭「简单」拉长 | `combineRecallOutcome` 取 min；AI 更保守时 `aiCapped` 并提示 | 单测；C 段（AI good + 自评 good） |
| 6.2 每日重点队列 + 优先级 | `buildDailyQueue`：逾期 → importance → lapses+partialCount → due → id | 单测 4 条；A7–A9；F6–F9 |
| 6.2 每日 1–3 张、可调、不隐藏 | 默认 3；`#memDailyGoal` 1–20；`total` 用 countDue 而不是 queue.length；完成页明示「还有 N 张到期，留在后续队列…没有隐藏」 | A8/A9；F6/F7；I2/I4 |
| 6.2 迟到/漏复习不清历史；不一次性倾倒 | 不删 reviewLogs；`buildDailyQueue` 每次只取 `dailyGoal` 张；「继续复习」再取下一批 | F9；单测 |
| 6.2 允许稍后/延期/暂停 | 「稍后再来」→ `snoozeCard`（明天 00:00，档位/间隔不变）；列表暂停/恢复保留 | 单测 snoozeCard；F 段下一批 |
| 6.2 长期未复习按当前表现重定间隔 | `overdueCap`：逾期 > max(7, 2×原间隔) 时 strong/transfer 最多进一档 | 单测「逾期补偿」 |
| 6.3 elaboration 三类 | `ELABORATION_KINDS = phenomenon / connection / counterfactual` + 标签 | 单测 |
| 6.3 按卡片类型 + 按需选一种 | `PREFERRED` + `pickElaboration(card,{outcome,seed})`；成功才给 | 单测；D1–D3 |
| 6.3 不强迫三问 | 每次只渲染 `.recall-elab-q` 一个；可「换一个角度」/ 直接下一张 | D1（数量 =1）；D3 |
| 6.4 三变量协同 | 同一次复习：先回忆（提取难度）→ AI + 自评 → 阶梯调度（间隔）→ 成功后才给 elaboration（意义） | `_probe93` 全流程 |
| 12.2/12.3 独立复习记录 + 必填字段 | `buildReviewLog`：cardId / ts / userAnswer / selfRating / aiAssessment / outcome / intervalAfter / dueAfter（+ 决策快照） | C15–C19；单测 |
| 12.4 隐私边界 + 可删除学习记录 | 输入区 `.recall-boundary` 文案；设置页 `clear-review-logs`（confirmBox）→ 逐条 `deleteReviewLog` | 单测；R5–R8 |
| 12.5 明确核心要点/评分维度 | `RECALL_ASSESS_SCHEMA` 六字段 + Prompt 规则 2/3 | `recallAssess.test.mjs` |
| 12.6 不把置信当正确率 | `uncertain`/`confidence` 单独记；不确定 → 用户自评；UI「AI 的评估只是参考，不是绝对的能力测量」 | F 段；单测 |
| 12.7 透明简单规则 | 一条 `explainDecision` 文案：`基本想起：间隔 1 天 → 3 天 · 阶梯第 2/5 档`；日志存 `ladder` 快照 | C11；单测 |
| 12.8 阶梯可配置 | 设置 + `normalizeLadder`（2–12 档、1–3650 天） | I5；单测 |
| 12.9 时区 / DST / 系统时间 | `dueAtLocalDay` 用本地日历 `setDate`（跨月/跨年/DST 安全）；`dayNumber` 用 UTC 日序号算逾期（避免 23/25 小时误差） | 单测 |
| 12.10 AI 不可用仍能基础回忆/自评/看答案 | catch → feedback + `.recall-ai-error` + 自评按钮 + 重试；不丢回答 | H1–H5 |
| 10.1 复习状态（待回忆 / 回忆中 / 提示中 / 答案反馈 / 关联拓展 / 已完成） | `recall.phase = recall / assessing / feedback / done` + hints 区 + elaboration 区 | `_probe93` |
| 10.2 降低压力 | 文案不责备（「没关系，想不起来很正常」）；无红色警告；每日重点可只做 1 张；可延期/暂停 | 文案 / 单测 |
| 10.3 键盘 | 所有操作都是 `<button>`（可 Tab/Enter）；textarea 支持 Ctrl+Enter 提交 / Ctrl+Enter 下一张 | 实现（`onRecallKeydown`） |

**阶段 4 验收**

| 验收标准 | 结论 |
|---|---|
| 用户未尝试回忆前，界面不显示完整答案 | ✅ `_probe93` A3/A4（DOM 无答案、无 `.review-a`）、E1 |
| 看过答案不能被记录为成功主动回忆 | ✅ E2–E6：无自评按钮、outcome=again、`peeked:true`、1 天、无 elaboration；`_probe39` 同步 |
| 不同回忆表现会产生不同的下次复习安排 | ✅ 单测：again 1 天 / partial 退档 / good 进一档 / strong·transfer 进两档；`_probe93` C（1→3）、F（1→7）、E/G（→1） |
| 间隔可以根据记录调整，不是单纯写死日期 | ✅ `ladderStep` + `scheduleDecision`（记录 step/overdue/ladder 快照）；`explainDecision` 可读 |
| elaboration 不会每次强迫用户回答三个问题 | ✅ 只给 1 个 `.recall-elab-q`；可换角度/跳过；again/partial 不给 |
| 复习记录在关闭并重新打开应用后仍然存在 | ✅ `_probe93` J1 → `location.reload()` → R1–R4 仍在（含回答/自评/AI/间隔） |

---

## 3. 技术方案

### 3.1 新 `study/recallSchedule.js`（纯函数，零依赖）

- 常量：`DEFAULT_LADDER=[1,3,7,16,35]`（冻结）、`DEFAULT_DAILY_GOAL=3`、`MAX_DAILY_GOAL=20`、`OUTCOMES=['again','partial','good','strong','transfer']`、`OUTCOME_LABELS/NOTES`、`OUTCOME_GRADE`（again 0 / partial 2 / good 4 / strong 5 / transfer 5 → 兼容旧 reviewStats 的 `grade>=3`）。
- 配置：`normalizeLadder(value)`（数组或 `1,3,7` / 空格 / 中文逗号文本；去重升序；2–12 档；非法回退默认）、`parseLadder`、`clampDailyGoal`（默认 3；钳 1–20）。
- 本地日：`dueAtLocalDay(now, days)`（本地 00:00，`Date.setDate`）、`overdueDaysOf`（UTC 日序号差，避免 DST 偏差）。
- 档位：`ladderStepOf(card,ladder)`（显式 `ladderStep` 优先；旧卡按 interval 落「不超过它的最大档」；新卡 -1）；`nextStepFor(step,outcome,ladder)`。
- 合成：`combineRecallOutcome(selfRating, aiAssessment)` → `{outcome,basis,needsUserConfirm,aiCapped}`（min；uncertain → 自评）。
- 调度：`scheduleDecision(card,{outcome,now,ladder})` → `{stepBefore,stepAfter,intervalBefore,intervalAfter,dueBefore,dueAfter,overdueDays,overdueCap,ladder}`；`scheduleRecall` 写回卡片：`interval/due/ladderStep/state/reps/lapses/partialCount/ease/lastGrade/lastOutcome/lastReviewedAt/reviewCount/updatedAt`（并清 `snoozedAt/snoozedFrom`）；`explainDecision` 一句话解释。
- 队列：`compareQueueCards`、`buildDailyQueue`（→ `{focus,rest,totalDue,goal}`）、`failureCountOf`；`snoozeCard`。
- 日志：`buildReviewLog({...})`（见 §1 字段表）。

**规则表（透明）**

| 本次表现 outcome | 档位变化 | 新卡（step -1）→ 间隔 | 已复习（step 0..4） |
|---|---|---|---|
| again 想不起 | → 0 档 | 1 天 | 1 天 |
| partial 想起一部分 | 退一档（floor 0） | 1 天 | 例如 3→1 天 |
| good 基本想起 | 进一档 | 1 天（step 0） | 1→3→7→16→35 |
| strong 能够清楚解释 | 进两档（封顶） | 3 天（step 1） | 例如 1→7、3→16、7→35 |
| transfer 能举例/迁移 | 进两档（封顶） | 3 天 | 同 strong |
| 长期逾期（> max(7, 2×原间隔) 天） | strong/transfer 最多进一档 | — | `overdueCap=true` |

### 3.2 新 `study/recallAssess.js`

- `RECALL_ASSESS_SCHEMA = { quality, covered[], missed[], note, uncertain, confidence }`。
- `buildRecallAssessMessages({card, answer, hintsUsed})`：system（语义评估、不只看关键词、五档定义、不确定要标、只是参考）；user 带 `【问题】/【参考答案】/【关键要点】/【用户的回忆】/【提示使用】`（`【用户的回忆】` 同时是 mock-llm 的识别标记）。
- `normalizeRecallAssessment(data)`：同义词（none/wrong/basic/excellent…）→ 五档；非法 quality → partial + uncertain（不武断判错）；`confidence=low` → uncertain；covered/missed ≤4 条、note ≤300；不修改入参。
- `assessRecallAnswer({card,answer,hintsUsed})` → `llmClient.chatJSON(...)`。

### 3.3 新 `study/recallHints.js`

- `buildRecallHints(card)`：① 方向（concepts → `想一想它和这些概念的关系：…`；excerpt → 原文语境；否则类型说明）② 结构（`关键要点共 N 条。第一条的开头是「…」`；无 keyPoints → 答案开头）③ 关键词骨架（每条要点前 10 字）。
- `shownHintCount` / `hintButtonLabel`（`看一点提示（1/3）` → `没有更多提示了`）。
- 只读已有卡片字段，不调模型。

### 3.4 新 `study/elaboration.js`

- `ELABORATION_KINDS/LABELS/NOTES`；`elaborationQuestion(card,kind)`（用 concepts / counterfactual 字段，无则通用模板）；`elaborationCandidates`；`pickElaboration(card,{outcome,seed})`（非成功 → null；按类型优先 + seed 轮换）；`nextElaborationKind`（「换一个角度」循环）。

### 3.5 `review.js` 主动回忆状态机（替换原「显示答案 → 四档 SM-2 自评」）

- 新状态：`recall = { phase:'recall'|'assessing'|'feedback'|'done', answer, hintsUsed, peeked, gaveUp, ai, aiError, selfRating, outcome, needsConfirm, aiCapped, decision, log, elaboration, elaborationAnswer }`；`attemptId`（旧 AI 响应作废）、`snoozedCount`、`dailyGoal`。
- `fetchQueue`：`buildDailyQueue(rows,{now,dailyGoal})` → `queue = focus`（前 N 张）；`total = count + doneCount` 仍来自 `countDueCards`；`QUEUE_FETCH_LIMIT=300`（优先级挑选用上限，超出仍计入 total）。
- 渲染：`recallPromptHTML` / `assessingHTML` / `feedbackHTML` / `doneHTML`；`topBar` 显示「今日重点 x / N 张 · 共 M 张到期」+「还有 R 张到期留在后续队列」；`renderDone` 改成「今日重点复习完成」并明示还有 `stillDue` 张（不谎称全部完成）。
- 动作：`submitRecall` → `runAssess`（`assessRecallAnswer`；catch 保存 `aiError`，phase=feedback）；`showHint`；`cantRecall`；`peekAnswer`；`finishUnsuccessful`（again）；`rateRecall`（`combineRecallOutcome` → `scheduleDecision` → `scheduleRecall` → `buildReviewLog` → putCard + putReviewLog → done）；`nextCard`（若写了 elaboration → 把 `{kind,label,question,answer}` 回写同一条 log）；`switchElaboration`；`snoozeCurrent`；`retryAssess`。
- `oninput` 把 textarea 内容实时写进 `recall.answer` / `recall.elaborationAnswer`（重绘不丢字）；`onkeydown` Ctrl+Enter 提交 / 下一张。
- 保持：`registerCache('library.review.state')` + data-restored UI reload 监听不变（`cacheRegistryWiring.test.mjs` 36 条未改一行全过）。

### 3.6 设置 / 隐私 / storage

- `settings.js` 默认：`study.memory = { ladder: [1,3,7,16,35], dailyGoal: 3 }`。
- `ai.js` 设置页：新 `#setGroupMemory`「复习与记忆」组：`#memDailyGoal`（number 1–20）、`#memLadder`（text）；`collectSettings` 用 `clampDailyGoal` / `normalizeLadder` 清洗并写回 `study.memory`（不覆盖 `study.trigger`）；`root.onchange` 把清洗后的值回填；`clear-review-logs` 按钮 → `confirmBox` → 逐条 `storage.deleteReviewLog`。
- `serverAdapter.js`：`listReviewLogs: cardId => listAll('reviewLogs', cardId ? 'cardId:'+cardId : undefined)`（修无参 → `cardId:undefined` → 0 条的服务端 bug）。
- CSS：`library-review.css` 追加 `.recall-*` / `.review-focus-note` / `.review-overdue` 样式（主题变量，5 档自评网格窄屏两列）。

### 3.7 `tools/mock-llm.js`

- `isRecallAssessRequest`（`【用户的回忆】` 标记）；日志 `kind: 'recall-assess'`。
- 专用模型：`recall-partial-mock` / `recall-good-mock` / `recall-strong-mock` / `recall-transfer-mock` / `recall-uncertain-mock`（`uncertain:true, confidence:'low'`）；普通模型带标记 → 默认 partial。
- `recall-bad-mock`：故意不调工具也不返回 JSON（验 AI 失败 → 回答不丢 → 重试成功）。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/study/recallSchedule.js`（新） | 阶梯配置 / 档位 / 合成 / 调度 / 每日队列 / 逾期 / 延期 / 复习记录 |
| `assets/js/views/library/study/recallSchedule.test.mjs`（新） | 25 条单测 |
| `assets/js/views/library/study/recallAssess.js`（新） | AI 评估 Prompt / schema / 归一化 / 调用 |
| `assets/js/views/library/study/recallAssess.test.mjs`（新） | 10 条单测 |
| `assets/js/views/library/study/recallHints.js`（新） | 逐级提示 |
| `assets/js/views/library/study/recallHints.test.mjs`（新） | 7 条单测 |
| `assets/js/views/library/study/elaboration.js`（新） | 三类 elaboration |
| `assets/js/views/library/study/elaboration.test.mjs`（新） | 9 条单测 |
| `assets/js/views/library/review.js` | 队列 UI 状态机重写（~490 行 diff）；列表/表单部分未动 |
| `assets/js/views/library/settings.js` | `study.memory` 默认 |
| `assets/js/views/library/ai.js` | 设置页「复习与记忆」组 + `collectSettings` + `clear-review-logs` |
| `assets/js/lib/storage/serverAdapter.js` | `listReviewLogs()` 无参修复 |
| `assets/css/library-review.css` | `.recall-*` 等样式（+47 行） |
| `tools/mock-llm.js` | 回忆评估 mock + 5 个专用模型 + recall-bad-mock |
| `tools/probes/_probe93.html` / `_probe93.js`（新） | 84 条端到端探针（含刷新后持久化 → 删除学习记录） |
| `tools/probes/_probe39.js` | 队列段按阶段 4 语义更新（看答案 → 不算成功 → reviewLog） |
| `tools/run-tests.mjs` | library 套件 + 4 个新测试文件 |
| `docs/LIBRARY-AI-PHASE-4-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 4 完成 / 新基线 / 下一步阶段 5 |
| `README.md` | 阶段 4 摘要 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`storage/idbAdapter.js`、`views/notes/*`、`views/tasks/*`、`study/scheduler.js`（SM-2 与 20 条旧单测原样保留）、`study/cardSchema.js` / `cardGen` / `cardManage` / `chapterGuide` / `feynman`、`data/`、`.desktop-userdata/`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **336** 个文件，0 失败（327 → +4 模块 +4 测试 +`_probe93.js` − 0） |
| `npm run test:contracts` | 107 通过 / 0 失败（未变） |
| `npm run build:check` | 53 通过 / 0 失败（未变） |
| `npm test` | **40 个测试文件 / 2449 通过 / 0 失败**（36→40；2398→2449 = +25 +10 +7 +9；library 699→750） |

### 5.2 新 `_probe93`（真实 Edge + 临时 `MW_DATA_DIR` + mock-llm 8762）

**84 passed / 0 failed**（含 `location.reload()` 后的一轮）：

- **A1–A12** 每日重点 3 张 / 共 5 张到期 / 还有 2 张在后续队列；答案默认隐藏；输入框；先合上书不强制计时；逾期 3 天；显示答案按钮；我暂时想不起来按钮。
- **B1–B6** 逐级提示：按钮 1/3 → 1 条 → 2 条（「共 3 条」）→ 3 条 → 按钮消失；第 1 条不泄露完整答案。
- **C1–C19** 提交 → AI 评估（mock `/__log` 断言 `kind:'recall-assess'`、带【用户的回忆】/【关键要点】/用户回答）→ 参考答案出现 → 5 个自评按钮 → 点「基本想起」→ 下次 3 天后、`1 天 → 3 天`、`ladderStep=1`、`interval=3`、`due` 本地 00:00；复习记录 `userAnswer/selfRating/outcome/aiAssessment/intervalBefore/After/dueAfter/hintsUsed=3/latencyMs/ts` 齐全。
- **D1–D5** 成功后只出现 1 个 elaboration；换一个角度 → 另一种；写入的联想随同一条记录保存。
- **E1–E6** 未尝试就看答案 → 「不会记为成功回忆」→ 无自评按钮 → again / 1 天 / 0 档 / `mode:'peek'` / `peeked:true` / 无 elaboration。
- **F1–F9** AI 不确定 → 提示「AI 不确定，请以你的判断为准」→ 自评 strong → 7 天（0→2 档），log `aiAssessment.uncertain=true`；今日重点完成 → 「还有 2 张到期…没有隐藏」→「继续复习」→ 新一批今日重点 1 / 2 张。
- **G1–G3** 「我暂时想不起来」→ 看答案 → again / 1 天；log `mode:'recall'` / `peeked:false`。
- **H1–H7** AI 失败 →「AI 评估暂时不可用」+ 原回答仍在 + 5 个自评按钮 + 「重试 AI 评估」→ 切回 good 重试成功 → 自评 good → 3 天（0→1 档）→ 全部到期完成「这一轮复习完成了」。
- **I1–I7** 设置页「复习与记忆」组：默认 3 / `1, 3, 7, 16, 35`；改 `dailyGoal=1`、`ladder=2,5,10` 自动保存；恢复默认；删除全部复习记录按钮存在。
- **J1** 本轮共 5 条复习记录 → `location.reload()` →
- **R1–R8** 重新加载后记录仍在（回答/自评/AI/间隔/到期）、卡片调度仍在、5 张卡都有记录；设置页 → 确认框「删除 5 条复习记录」→ 清空；卡片 interval/ladderStep 不变。

### 5.3 回归

| 项 | 结果 |
|---|---|
| `_probe39`（阶段 1 复习队列 → 按阶段 4 语义更新） | **44/0** |
| `_probe41` 卡片生成 | **10/0** |
| `_probe51` 卡片管理 | **33/0** |
| `_probe52` / `_probe52d` 复习书架 | **27/0** / **22/0** |
| `_probe90` 阶段 1 引导 | **50/0** |
| `_probe91` 阶段 2 费曼 | **45/0** |
| `_probe92` 阶段 3 卡片来源 | **34/0** |
| `cdp-ui-matrix8 --no-shots --quick`（900 宽 × 浅/深 × 9 屏） | **18/18**（第一次 18/18 + 1 条既有 Windows EPERM `migration/complete` log error；复跑 18/18、0 log error） |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge。
- **未**重跑全部历史探针 / 全量 90 屏矩阵 / Electron 真窗口。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 复习队列不再是「显示答案 → 四档重来/困难/良好/容易」：改为主动回忆 → 提示 → AI 评估 → 参考答案 → 5 档自评 → 阶梯调度 → 完成页（下次日期 + 评价 + 间隔解释 + 可选 elaboration）。
- 进入队列只拿「今日重点」前 `dailyGoal` 张（默认 3）；完成页明示还有多少到期，可「继续复习」一批批来。
- 队列排序从「due 升序」改为优先级（逾期 → 重点 → 失败次数 → due → id）。
- 新复习记录写 `outcome/selfRating/aiAssessment/…` 并带 `grade` 映射（旧统计仍可用）；旧记录（只有 grade/ts）不改，仍参与统计。
- 卡片新增字段：`ladderStep/lastOutcome/lastReviewedAt/reviewCount/partialCount`（旧卡没有 → 读时推断；不迁移）。
- 设置页新增「复习与记忆」组；`study.memory` 新默认值。
- `serverAdapter.listReviewLogs()` 无参在服务端模式恢复为「全部记录」（原为 0 条）。

**差异说明（以代码为准）**
- 「第 1 天 → 第 3 天 …」解释为「成功复习后的下次间隔」：新卡（interval 0，step -1）good → 1 天，之后 3 → 7 → 16 → 35。strong/transfer 会一次进两档（新卡 → 3 天）。
- 「回忆难度自评」与「表现分档」合并成同一组 5 个按钮（想不起 / 想起一部分 / 基本想起 / 能够清楚解释 / 能举例·迁移），没有另设「难度 1–5」的独立滑杆。
- AI 评估只是建议：最终 `outcome = min(自评, AI)`（都确定时）；AI 不确定时以自评为主并标 `needsUserConfirm`。AI 失败时用自评（无 AI 记录）。
- elaboration 是**本地模板**（用卡片已有 concepts/counterfactual/type），不额外调模型；只给成功回忆的卡。
- 「稍后 / 延期」= 把 due 推到**明天 00:00**（间隔/档位/历史不变，记 snoozedAt/snoozedFrom）；不是自定义日期。
- 「删除学习记录」是**清空全部 reviewLogs**（设置页 confirmBox），没有逐条删除 UI；卡片与调度不受影响。
- 没有做语音输入：项目目前没有可靠的语音能力（需求 10.3 说语音是增强能力、需先确认）。
- 每日重点量限制只在「进入队列/继续复习」时按 `dailyGoal` 切片；`total` 始终是 `countDueCards` 的真实到期数。
- 旧 `study/scheduler.js`（SM-2）保留不删（20 条单测原样通过）；队列已不再调用它。

**已知限制**
- `QUEUE_FETCH_LIMIT=300`：到期卡 >300 时，优先级只在前 300 张（按 due 最早）里挑；其余仍计入 `total` 与后续轮次。
- 完成页「明日预计复习」仍用 `countDueCards(明天 00:00 的 ms)`（旧口径，按毫秒时刻）——新 due 是本地 00:00，所以边界日可能略保守。
- `ladderStep` 是派生字段：旧卡按 interval 落档；用户手工改 interval 的旧数据可能落档不精确（不写回）。
- AI 评估每次提交调一次 `chatJSON`（最多重试 2 次）；失败后「重试」手动；没有本地缓存。
- 回忆文本（`userAnswer` ≤4000 字）与 AI 评估存在 reviewLogs，不自动清理（可一键清空）；`dueBefore/dueAfter` 等快照只对新记录有。
- `reviewStats.summarizeReviewLogs` 的「正确率」仍按 `grade>=3`（good/strong/transfer 算正确，partial/again 不算），未新增按 outcome 的细分统计。
- 没有跑全量 90 屏矩阵 / 全部历史探针 / Electron 真窗口；UI 矩阵只跑 quick（900 宽）。

---

## 7. 阶段 4 验收标准

| 验收标准 | 结论 |
|---|---|
| 用户未尝试回忆前，界面不显示完整答案 | ✅ `_probe93` A3/A4/E1 |
| 看过答案不能被记录为成功主动回忆 | ✅ E2–E6；`_probe39` 44/0 |
| 不同回忆表现会产生不同的下次复习安排 | ✅ 单测 + C/F/E/G/H |
| 间隔可以根据记录调整，不是单纯写死日期 | ✅ `scheduleDecision` / `explainDecision` / 日志快照 |
| elaboration 不会每次强迫用户回答三个问题 | ✅ 每次只 1 个；成功才给；可换角度/跳过 |
| 复习记录在关闭并重新打开应用后仍然存在 | ✅ J1 → reload → R1–R4 |

**下一步**：阶段 5「复习入口融入首页和阅读器」——首页今日学习区 + 待回忆入口、阅读器轻量复习入口、阅读结束可跳过收尾、每日默认复习量 1–3 可调（`study.memory.dailyGoal` 已在阶段 4 就位）。

---

## 8. Git

- 独立提交：`feat(library-ai-4): 实现记忆强化引擎（主动回忆 + 逐级提示 + AI 评估 + 阶梯调度 + 每日重点 + elaboration + 复习记录）`
- 提交范围：`assets/js/views/library/study/{recallSchedule,recallAssess,recallHints,elaboration}.js` 及 4 个 `*.test.mjs`、`assets/js/views/library/{review.js,ai.js,settings.js}`、`assets/js/lib/storage/serverAdapter.js`、`assets/css/library-review.css`、`tools/mock-llm.js`、`tools/probes/_probe93.{html,js}`、`tools/probes/_probe39.js`、`tools/run-tests.mjs`、`docs/LIBRARY-AI-PHASE-4-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
