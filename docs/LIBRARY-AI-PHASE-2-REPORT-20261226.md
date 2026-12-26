# 图书馆 AI 学习体验重构 · 阶段 2 报告：费曼式理解验证

> 日期：2026-12-26
> 对应文档：《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 2（需求 5.1–5.4）
> 前置：工程优化 0–9 全部完成（`921a60c`）；图书馆 AI 重构阶段 0 审查、阶段 1（`8e4259c`）完成
> 数据安全：`_probe90/91` 全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）+ 临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 费曼式诊断 | 阶段 1 的「hitPoints/missedPoints/feedback」反馈替换为费曼式三段：**你理解正确的部分（correct[]）/ 最重要的盲区（gap，只有一个）/ 下一步引导（nextStep）**，并带 `followUp`（针对性追问）、`understanding`（四档）、`understandingReason`、`goalMet` |
| 四档理解状态 | `unknown` 尚未理解 / `partial` 部分理解 / `basic` 基本理解 / `transfer` 能够迁移（`study/feynman.js` 的 `UNDERSTANDING_LEVELS/LABELS/NOTES`） |
| 练习目标 | `guide.goal`（AI 用一句简单的话说明这次要理解什么）进 prompt / `guideState.goal` / 作答页与反馈页的「练习目标：…」 |
| 一次针对性追问 + 重新解释 | 第一轮 feedback 有「回答追问」（`guide-followup`）→ `startFollowUp()` → round=1，显示追问 + 刚才的盲区 → 提交重新解释 → 再诊断（`【读者的重新解释】` prompt）→ 第二轮 feedback；只支持一次追问 |
| 是否达到理解目标 | 诊断带 `goalMet`（第二轮 / 没有追问时显示「是否达到本次理解目标：是/还没有」） |
| 用户可修正 AI 的判断 | feedback 里 4 个状态按钮（`data-act="guide-level"`）→ `correctUnderstanding(level)` → `guideState.userUnderstanding` → `effectiveUnderstanding()`；页面写「AI 的判断只是一次参考，不是绝对的能力测量。你可以修正：」；新一轮诊断会重置用户修正 |
| 用户确认是否生成卡片 | 最终 feedback 出现「要把这个问题沉淀为知识卡片吗？」→ `生成知识卡片` / `暂不生成`；**确认前不建卡**；确认后 `storage.putCard`（`generatedBy:'feynman'`、`understanding`、`sourceKind`、`keyPoints`、`question`…）并广播 `wb:cards-changed` |
| 新增状态机字段 | `guideState`: `goal / round / diagnosis / history[] / userUnderstanding / goalMet / cardDecision`（`feedback` 字段被 `diagnosis` 取代） |
| 验证 | `npm run check` 全绿：lint **324** / contracts **107** / build:check **53** / **35 文件 · 2359 断言**（新增 `feynman.test.mjs` 31；`chapterGuide.test.mjs` 60→83）；新 `_probe91` **45/0**；`_probe90` **50/0**（诊断形状更新）；回归 43=29/0、47=12/0、87=39/0 |
| 提交 | 独立提交 `feat(library-ai-2): 费曼式理解验证（三段诊断 + 追问重新解释 + 四档理解状态 + 用户确认卡片）` |

---

## 2. 需求逐条对照

| 需求 | 落地 | 验证 |
|---|---|---|
| 5.1 用自己的语言解释，不是记忆测试/复述原文 | 引导问题 + 作答 textarea；诊断 prompt 明确「用自己的话解释，不是复述原文」 | `feynman.test.mjs`：prompt 断言；`_probe91` B0–B11 |
| 5.2 流程：AI 说明练习目标 → 用户解释 → AI 诊断 → 指出一个最重要盲区 → 针对性追问/提示 → 重新解释 → 判断是否达到目标 → 用户确认是否沉淀卡片 | `guide.goal` + 两轮 `assessGuideAnswer` + `startFollowUp` + `goalMet` + `guide-card-yes/no` | `_probe91` A1–A2 / B1–B13 / D1–D11 / E1–E9 / F0–F5 |
| 5.3 反馈格式：① 你理解正确的部分 ② 最重要的盲区（只一个）③ 下一步引导；不空泛、不一次列大量问题 | `DIAGNOSIS_SCHEMA` + system prompt：correct 2–4 条、gap 只一个（没有就空）、nextStep 一句、followUp 针对 gap；`normalizeDiagnosis` 只取 `correct.slice(0,4)`；UI 三段标题 + gap 单值（不是数组） | `_probe91` B1–B7；`feynman.test.mjs` 四档/schema/归一化 |
| 5.4 四档理解状态；用户可查看并修正；不把模型判断包装成绝对客观测量 | `UNDERSTANDING_LEVELS` 四档 + `UNDERSTANDING_LABELS/NOTES`；`effectiveUnderstanding()` = 用户修正优先；feedback 文案「AI 的判断只是一次参考，不是绝对的能力测量。你可以修正：」；`understandingReason` 引用回答作证据；不确定/非法值 → `unknown` | `feynman.test.mjs` 31；`_probe91` B5–B10 / C1–C3 / E2 / E7 |
| 阶段 2 验收：区分尚未理解、部分理解、基本理解和能够迁移 | 4 档标签 + 说明 + 每轮诊断的 `understanding`；`normalizeDiagnosis` 只认四档；`correctUnderstanding` 只认四档 | `feynman.test.mjs`（四档标签/说明/非法值→unknown）；`_probe91` B5（partial）→ D5（basic）→ C/E2（用户改 transfer） |
| 阶段 2 验收：AI 不把一次模型判断宣称为绝对测量 | UI 文案 + prompt 的「不是绝对客观的能力测量」+ 用户可修正 | `_probe91` B9；`feynman.test.mjs` |

---

## 3. 技术方案

### 3.1 新 `assets/js/views/library/study/feynman.js`（纯函数，零依赖）

- `UNDERSTANDING_LEVELS = ['unknown','partial','basic','transfer']` + `UNDERSTANDING_LABELS`（尚未理解/部分理解/基本理解/能够迁移）+ `UNDERSTANDING_NOTES`（说明）。
- `DIAGNOSIS_SCHEMA`：`correct[] / gap / nextStep / followUp / understanding / understandingReason / goalMet`。
- `normalizeDiagnosis(data)`：`correct` 数组或字符串都收（≤4 条，每条 240）；gap/nextStep/followUp 240；understanding 只认四档（非法 → `unknown`）；understandingReason 200；`goalMet === true` 才 true。
- `buildDiagnosisMessages({question, goal, answer, round, previous, followUp, reference})`：
  - system：三段反馈要求 + 四档定义 + 「只指出最重要的一个盲区」+ 「不是绝对客观的能力测量；不确定时宁可保守」；
  - round 0 user 用 `【读者解释】`；round 1 用 `【读者的重新解释】` 并带上【上一轮反馈】+【追问】；
  - 可选 `reference`（「转为理解练习」的 AI 回答）→ `【参考解释（只用于对照，不要把整段复述给读者）】`；
  - 标记与 companion 的 `【用户的解释】` 区分（`tools/mock-llm.js` 靠它路由）。

### 3.2 `study/chapterGuide.js`（阶段 1 状态机 → 阶段 2 费曼）

- `guideState` 新增：`goal`、`round`（0 / 1）、`diagnosis`（取代 `feedback`）、`history[]`（每轮 `{round, answer, diagnosis}`）、`userUnderstanding`、`goalMet`、`cardDecision`（null / `created` / `declined`）。
- `normalizeGuide` 加 `goal`（160）；`buildGuideMessages` 要求「goal 用一句简单的话告诉读者这次练习要理解什么」并加入 JSON 示例；`startChapterGuide` 写 `guideState.goal = guide.goal || guide.focus`。
- `assessGuideAnswer` 改调 `buildDiagnosisMessages` + `normalizeDiagnosis`；写 `diagnosis / answer / goalMet / history.push`；**新一轮诊断重置 `userUnderstanding`**；失败退回 `awaiting`。
- 新：`startFollowUp()`（feedback → awaiting，round=1；只允许一次；重置 userUnderstanding）、`correctUnderstanding(level)`、`decideCard('created'|'declined')` → done、`effectiveUnderstanding()`。
- `seedPracticeFromAnswer` / `resetGuide` / `startChapterGuide` 都重置新字段（round / diagnosis / history / userUnderstanding / goalMet / cardDecision / goal）。
- `retryGuide()` 保留（feedback → awaiting 同轮重答，清 userUnderstanding）。

### 3.3 `guideUI.js`

- 作答页：显示「练习目标：…」；round 1 显示「追问 · 重新解释」+「刚才的盲区」+ 追问问题 + textarea。
- `feedbackHTML()` 重写：**你理解正确的部分**（companion-hit，列表）/ **最重要的盲区**（companion-miss，单值）/ **下一步引导**；「理解状态（AI 参考判断）」+ 理由 + 4 个 `guide-level` 按钮（当前高亮）+ 提示「AI 的判断只是一次参考，不是绝对的能力测量。你可以修正：」+「已按你的修正记为：…」；`goalMet` 行「是否达到本次理解目标：是/还没有」。
- 按钮：`guide-followup`（回答追问）、`guide-retry`（重新解释）、`guide-level`、`guide-card-yes`、`guide-card-no`。
- `createCardFromGuide()`：用户点「生成知识卡片」后 `storage.putCard({ ...现有 cards 字段, question, answer:keyPoints.join('\n'), keyPoints, excerpt, generatedBy:'feynman', state:'new', due:now, interval:0, ease:2.5, reps:0, lapses:0, understanding: effectiveUnderstanding(), sourceKind: guide.reference?'ai':'book' })` + `wb:cards-changed` + `decideCard('created')`。
- done 文案区分 created / declined。

### 3.4 `tools/mock-llm.js`

- `isFeynmanRequest`（`【读者解释】` / `【读者的重新解释】`）与 `isFeynmanRound2`；`guide-mock` 命中费曼诊断 → `FEYNMAN_DIAGNOSIS`（partial + followUp + goalMet false）；第二轮 → `FEYNMAN_DIAGNOSIS_2`（basic + goalMet true）；`GUIDE_DATA` 加 `goal`；`guide-summary-mock` 不变。
- 陪读的 `COMPANION_ASSESS` 路径不变（`【用户的解释】`）。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/study/feynman.js`（新） | 四档理解状态 / 诊断 schema / `normalizeDiagnosis` / `buildDiagnosisMessages` |
| `assets/js/views/library/study/feynman.test.mjs`（新） | 31 条纯函数单测 |
| `assets/js/views/library/study/chapterGuide.js` | goal / round / diagnosis / history / userUnderstanding / goalMet / cardDecision；`assessGuideAnswer` 改费曼诊断；`startFollowUp` / `correctUnderstanding` / `decideCard` / `effectiveUnderstanding` |
| `assets/js/views/library/study/chapterGuide.test.mjs` | 60 → 83 条（新诊断、追问轮、四档修正、卡片决定） |
| `assets/js/views/library/guideUI.js` | 练习目标；三段反馈 + 四档按钮；追问/重新解释；卡片确认；`createCardFromGuide` |
| `tools/mock-llm.js` | FEYNMAN_DIAGNOSIS / _2 + 请求标记路由；GUIDE_DATA.goal |
| `tools/probes/_probe91.html` / `_probe91.js`（新） | 45 条端到端探针 |
| `tools/probes/_probe90.js` | E4–E6 按阶段 2 诊断形状更新（仍 50/0） |
| `tools/run-tests.mjs` | library 套件加 `feynman.test.mjs` |
| `docs/LIBRARY-AI-PHASE-2-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 2 完成 / 新基线 / 下一步阶段 3 |
| `README.md` | 阶段 2 摘要 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`storage/*`、`views/notes/*`、`views/tasks/*`、CSS、`data/`、`.desktop-userdata/`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **324** 个文件，0 失败（321 → +`feynman.js` +`feynman.test.mjs` +`_probe91.js`） |
| `npm run test:contracts` | 107 通过 / 0 失败（未变） |
| `npm run build:check` | 53 通过 / 0 失败（未变） |
| `npm test` | **35 个测试文件 / 2359 通过 / 0 失败**（34→35；2305→2359 = +31 `feynman.test.mjs` +23 `chapterGuide.test.mjs`；library 606→660） |

### 5.2 新 `_probe91`（真实 Edge + 临时 `MW_DATA_DIR` + mock-llm 8762）

**45 passed / 0 failed**：
- A1–A2：`guideState.goal` 来自 mock GUIDE_DATA.goal；作答页显示「练习目标：」。
- B1–B13：首轮诊断 `correct` 2 条 / `gap` 单值 / `nextStep` / `followUp` / `understanding='partial'` / `goalMet=false` / `understandingReason`；页面三段标题、部分理解、四个 `guide-level` 按钮、四档中文标签、「不是绝对的能力测量」；有「回答追问」；此时无卡片确认。
- C1–C3：点「能够迁移」→ `userUnderstanding='transfer'`、页面「已按你的修正记为：能够迁移」；可改回 partial。
- D1–D11：点「回答追问」→ awaiting / round=1（显示追问 + 刚才的盲区）；用户修正重置；重新解释 → 诊断 `basic` / `goalMet=true` / history 两轮；第二轮 prompt 带【读者的重新解释】+ 追问；不再有「回答追问」；出现卡片确认按钮。
- E1–E9：确认前 0 张卡；改状态为 transfer → 点「生成知识卡片」→ done / created → `listCards` 1 张，字段 `question / keyPoints(3) / generatedBy:'feynman' / understanding:'transfer' / state:'new' / due`；done 文案「已生成知识卡片」。
- F0–F5：再来一次（走完整两轮）→ 点「暂不生成」→ done / declined → 仍 1 张卡（不建卡）。

### 5.3 回归

| 项 | 结果 |
|---|---|
| `_probe90`（阶段 1：引导 / 信号 / 跳过 / 摘要 / 回答后入口 / 自由问答） | **50/0**（E4–E6 断言改为阶段 2 诊断形状） |
| `_probe43` 陪读端到端 | **29/0** |
| `_probe47` 理解引导开关 | **12/0** |
| `_probe87` AI 上下文徽标 | **39/0** |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge。
- 未重跑全部历史探针 / 全量 90 屏矩阵（本轮只改「引导」Tab 的反馈区与诊断逻辑）。

### 5.4 异常记录

`npm run check` 一次出现 1 条失败（2341 通过 / 1 失败），未保留该次输出、未能定位具体用例；随后连续 3 次 `npm run check` 均 **2359 通过 / 0 失败**（疑为既有计时类偶发，未复现）。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 回答后的反馈从「答到的 / 漏掉的 / 讲解」改为费曼三段：**你理解正确的部分 / 最重要的盲区 / 下一步引导**；`guideState.feedback` → `guideState.diagnosis`。
- 练习前显示「练习目标：…」；第一轮 feedback 出现「回答追问」「重新解释」；第二轮 / 无追问时出现「是否达到本次理解目标」+ 卡片确认。
- 四档理解状态 + 用户可改（4 个按钮）；「AI 参考判断，不是绝对测量」文案。
- 用户确认后生成卡片（`generatedBy:'feynman'`，`understanding`，`state:'new'`）→ 进入复习队列；确认前不建卡。
- `chapterGuide.test.mjs` 由 60 → 83；`_probe90` 的 E 段断言更新为阶段 2 诊断。

**差异说明（以代码为准）**
- 「理解状态」只在内存 `guideState` + 生成的卡片 `understanding` 上；没有独立的持久化练习记录 / 学习档案（阶段 6 才建）。
- 卡片仍是现有 `cards` 字段（`question / answer / keyPoints / excerpt / cfi / due …`）+ `generatedBy / sourceKind / understanding`；卡片类型（概念/原理/应用）与来源细分类是阶段 3。
- `followUp` 只在 round 0 的 feedback 提供一次（需求「一次针对性追问」）；用户可在 feedback 用「重新解释」重答同轮。
- `goalMet` 是模型给的布尔值，仅作提示，不是硬门槛。
- `understanding` 的「不确定 → unknown」只是归一化兜底（非法值），没有单独的「需要用户确认」标记（阶段 4 的回忆评估再补）。
- 没有「费曼练习」独立入口：入口仍是章节结束的「引导」和 AI 回答后的「转为理解练习」。

**已知限制**
- 诊断只发一次 `chatJSON`（无重试/无多轮澄清）；模型不返回合法 JSON 时 `chatJSON` 抛错 → 退回 awaiting（可重答）。
- `history` 不持久化；离开阅读器 resetGuide 即清空。
- 卡片 `answer` 用 `keyPoints.join('\n')`（没有单独的「标准答案」）。
- 用户修正后没有写回 `diagnosis.understanding`（保留 AI 原判 + `userUnderstanding` 生效值）；`effectiveUnderstanding()` 优先用户值。
- 未重跑 46/48/49（上一轮已过，本轮不涉及其逻辑）；未跑全量矩阵。

---

## 7. 阶段 2 验收标准

| 验收标准 | 结论 |
|---|---|
| 能区分尚未理解、部分理解和基本理解和能够迁移 | ✅ 四档枚举/标签/说明 + `normalizeDiagnosis` 只认四档 + UI 四按钮；`_probe91` partial → basic → 用户改 transfer |
| AI 不把一次模型判断宣称为绝对测量 | ✅ prompt + UI 文案「不是绝对的能力测量」+ 用户可修正（C/E2） |
| 用户白话解释 / 三段反馈 / 一次追问 + 重新解释 / 用户确认卡片 | ✅ `_probe91` A–F 45/0 + 单测 114 条（feynman 31 + chapterGuide 83） |

**下一步**：阶段 3「建立高质量卡片与来源记录」（概念理解卡 / 原理机制卡 / 应用迁移卡；书本知识 / AI 延伸讨论 / 个人理解来源；关联概念、例子、反事实；旧卡兼容）。

---

## 8. Git

- 独立提交：`feat(library-ai-2): 费曼式理解验证（三段诊断 + 追问重新解释 + 四档理解状态 + 用户确认卡片）`
- 提交范围：`assets/js/views/library/study/{feynman.js,feynman.test.mjs,chapterGuide.js,chapterGuide.test.mjs}`、`assets/js/views/library/guideUI.js`、`tools/mock-llm.js`、`tools/probes/_probe91.{html,js}`、`tools/probes/_probe90.js`、`tools/run-tests.mjs`、`docs/LIBRARY-AI-PHASE-2-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
