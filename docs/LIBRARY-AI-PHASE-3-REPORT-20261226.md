# 图书馆 AI 学习体验重构 · 阶段 3 报告：建立高质量卡片与来源记录

> 日期：2026-12-26
> 对应文档：《my-workbench-图书馆AI学习体验重构需求文档-Agent执行版-20261223.md》阶段 3（需求 7.1–7.3）
> 前置：工程优化 0–9（`921a60c`）；图书馆 AI 阶段 1（`8e4259c`）、阶段 2（`52ba085`）
> 数据安全：`_probe92` 等全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）+ 临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 三种卡片类型 | 新 `study/cardSchema.js`：`CARD_TYPES = ['concept','mechanism','application']` → **概念理解卡 / 原理机制卡 / 应用迁移卡**（+ 说明 `CARD_TYPE_NOTES`）；`cardGen` 出题 prompt / schema 要求 `type`，`normalizeCard` 归一化（非法 → `concept`） |
| 三类来源 | `SOURCE_KINDS = ['book','ai','user','unknown']` → **书本知识 / AI 延伸讨论 / 用户个人理解 / 来源未验证**；`cardGen` 生成的卡 `sourceKind:'book'`；guide 卡 `reference ? 'ai' : 'book'`；手动新建默认 `user`；**旧卡没有 sourceKind → 有 excerpt 判 book，没有判 unknown（不冒充书籍原文）** |
| 关联结构 | 新字段 `concepts[]`（关联概念）、`example`（现实例子）、`counterfactual`（反事实 / 应用问题）——出题 prompt/schema 要求，`normalizeCardExtras` 归一化（concepts ≤6 每条 80；example/counterfactual ≤300）；UI 展开答案显示这三项 |
| 重要程度 | 新字段 `importance`（0/1，「★ 重点」），表单可勾选；阶段 4 的每日队列优先级将使用 |
| 用户确认前不入队 | `reader/cards.js` 生成卡片后 **弹确认弹窗**（勾选列表 + 「加入复习队列」/「取消」）：确认前 `listCards` 仍 0 张；取消勾选只写入勾选的；关闭 / Esc / 取消 → 不新增。`confirmBox`「这一章已有卡片」仍保留 |
| 旧卡兼容 | **不迁移、不改旧记录**：读取处用 `cardTypeOf`（缺省 concept）/ `sourceKindOf`（excerpt → book，否则 unknown）/ `cardMetaOf` 给默认值；旧卡仍渲染、可展开、可编辑、调度字段不动；`applyEdit` 只改传入字段（没传的新字段不凭空写入） |
| 卡片表单 | `review.js` 卡片编辑 / 新建表单新增：`#cfType`（类型）、`#cfSrc`（来源）、`#cfConcepts`（逗号分隔）、`#cfExample`、`#cfCf`、`#cfImp`（标为重点）；保存走 `applyEdit` / `newCard`（新字段都在 `EDITABLE_FIELDS` 白名单里，调度字段仍不可写） |
| 复习页展示 | 卡片 meta 加 `card-type-tag`（类型） / `card-source-tag`（来源） / `card-important`（★ 重点）；`answerBodyHTML` 追加 关联概念 / 例子 / 反事实·应用（旧卡没有就不显示） |
| guide 卡补字段 | `guideUI.createCardFromGuide` 新增 `type:'concept'`、`concepts/example/counterfactual`、`importance:0`、`firstExplanation`、`finalExplanation`（两轮解释留档） |
| 验证 | `npm run check` 全绿：lint **327** / contracts **107** / build:check **53** / **36 文件 · 2398 断言**（新增 `cardSchema.test.mjs` 39）；新 `_probe92` **34/0**；回归 41=10/0、51=33/0、52=27/0、52d=22/0、90=50/0、91=45/0 |
| 提交 | 独立提交 `feat(library-ai-3): 建立高质量卡片与来源记录（三类型 + 来源类别 + 关联结构 + 确认后入队）` |

---

## 2. 需求逐条对照

| 需求 | 落地 | 验证 |
|---|---|---|
| 7.2 三种卡片类型：概念理解卡 / 原理机制卡 / 应用迁移卡 | `CARD_TYPES` + 标签 + 说明；`cardGen` prompt/schema 让模型给 type；`normalizeCard` 归一化；卡片表单 `#cfType` 可改；列表显示类型标签 | `cardSchema.test.mjs`（常量/归一化）；`_probe92` A4/A7（三类型进弹窗，2 张写入 concept + mechanism）；E4 改成 application |
| 7.3 来源类别：书本知识 / AI 延伸讨论 / 个人理解 | `SOURCE_KINDS` 四档（含 unknown 来源未验证）+ 标签；`cardGen` → book；guide 卡 reference → ai；手动 → user；旧卡按 excerpt 推断（book/unknown） | `cardSchema.test.mjs`（sourceKindOf 旧卡推断）；`_probe92` A9（book）/ F3（user）/ E7–E8（旧卡 book） |
| 7.3 关联概念、例子、反事实问题 | `concepts / example / counterfactual` 三字段（生成 prompt + 归一化 + 表单 + 展示）；可选 | `_probe92` A8（写入）/ D1–D3（展开显示）/ F3（手动表单写入） |
| 7.3 用户重要程度标记 | `importance` 0/1；表单 `#cfImp`；列表「★ 重点」 | `_probe92` E4（importance=1）/ E6（★ 重点）/ F3 |
| 7.3 旧卡片兼容 | 不改旧记录；读取默认值 `cardTypeOf / sourceKindOf / cardMetaOf`；`applyEdit` 未传字段不写；旧卡仍可展开 / 编辑 / 保存 | `_probe92` C4/D4/D5/E7/E8；`cardSchema.test.mjs`「旧卡默认」「applyEdit 旧卡没传新字段 → 不凭空写入」 |
| 7.1 卡片必须经过用户确认后进入正式复习队列 | `reader/cards.js` 生成后弹「确认加入复习的卡片」勾选弹窗；确认前 `storage.listCards` 0 张；取消勾选只写勾选的；取消 → 不新增 | `_probe92` A1–A6（确认前 0 / 勾选 2 张 → 2 张 / 弹窗关闭）、B1–B2（取消 → 不新增） |
| 7.1 用户可以编辑、合并、暂停或删除卡片 | 原有编辑/暂停/恢复/删除/批量暂停保留；编辑表单新增类型/来源/结构/重点字段，调度字段不受影响 | `_probe92` E4–E8；`_probe51` 33/0 |
| 7.1 优先选择…（用户关注 / 解释不完整 / 重要） | 阶段 3 范围：`importance` 字段 + 来源/类型；「不把每个提问都自动制成卡片」由阶段 1/2 的「用户确认」保证（生成 → 确认弹窗 / guide 卡片确认） | 同确认流程 |
| 阶段 3 验收：用户确认前不会自动进入正式复习 | ✅ 同 7.1 | `_probe92` A2/A6/B1 |
| 阶段 3 验收：卡片有清晰来源 | ✅ 类型 + 来源标签 + 关联结构 | `_probe92` A9/C2/C3/D1–D3 |
| 阶段 3 验收：旧卡片不会丢失 | ✅ 无迁移、无删除；旧卡照常渲染编辑 | `_probe92` C4/E7/E8 |

---

## 3. 技术方案

### 3.1 新 `assets/js/views/library/study/cardSchema.js`（纯函数，零依赖）

- `CARD_TYPES = ['concept','mechanism','application']`、`CARD_TYPE_LABELS`（概念理解卡 / 原理机制卡 / 应用迁移卡）、`CARD_TYPE_NOTES`。
- `SOURCE_KINDS = ['book','ai','user','unknown']`、`SOURCE_KIND_LABELS`（书本知识 / AI 延伸讨论 / 用户个人理解 / 来源未验证）。
- `normalizeCardType(v)`（非法 → concept）、`normalizeSourceKind(v, fallback)`。
- `cardTypeOf(card)` / `sourceKindOf(card)`（旧卡默认：excerpt → book，否则 unknown）/ `conceptsOf(card)` / `cardMetaOf(card)`（一次给全标签 + 结构，带默认值）。
- `normalizeCardExtras(src)`：生成新卡时归一化 `type / concepts(≤6, 每条 80) / example(300) / counterfactual(300)`。

### 3.2 生成链路

- **`study/cardGen.js`**：`buildMessages` prompt 新增「每张卡必须标明 type（concept/mechanism/application）+ 可选 concepts/example/counterfactual」；`SCHEMA_HINT` 加同名字段；`normalizeCard` 调 `normalizeCardExtras(src)` 写入 `type / concepts / example / counterfactual`，并写 `sourceKind:'book'`、`importance:0`（原有字段不变）。
- **`study/cardManage.js`**：`EDITABLE_FIELDS` 加 `type / sourceKind / concepts / example / counterfactual / importance`；`applyEdit` 按类型清洗（concepts 数组、type/sourceKind 归一化、importance → 0/1）；`newCard` 新增这些可选参数（默认 concept / user / [] / '' / '' / 0）。
- **`reader/cards.js`**：`confirmGeneratedCards(cards)` 用 `modal(..., { onClose: () => finish([]) })` 展示勾选列表（每行类型标签 + 问题 + 来源标签）→ `cardgen-confirm` 收集勾选 → `closeModal` → resolve；取消 / Esc / 遮罩 / ✕ → `[]`。确认后才 `storage.putCards(cards)`（保留 1 次批量写）、`recordCardsGenerated(cards.length)`、`wb:cards-changed`；`let {cards, dropped}` 使确认后 `cards = picked` 再走 `storage.putCards(cards)`（`batchClient.test.mjs` 的静态扫描保持）。
- **`guideUI.js`**：`createCardFromGuide` 加 `type:'concept'`、`concepts:[]`、`example:''`、`counterfactual:''`、`importance:0`、`firstExplanation` / `finalExplanation`（来自 `guideState.history`）。

### 3.3 展示 / 表单（`review.js`）

- `cardRowHTML`：meta 增加 `<span class="card-type-tag" data-type="…">概念理解卡</span>`、`<span class="card-source-tag" data-source="…">书本知识</span>`、`★ 重点`（importance===1）。
- `answerBodyHTML`：在答案 / 要点后追加 `.review-extra`（关联概念 pill / 例子 / 反事实 · 应用）；空则不渲染（旧卡无感）。
- `openCardForm`：在原有字段后追加 `#cfType`（select，带 `CARD_TYPE_NOTES` title）、`#cfSrc`（select）、`#cfConcepts`（input，逗号/顿号分隔）、`#cfExample`（textarea）、`#cfCf`（textarea）、`#cfImp`（checkbox）；旧卡用 `cardMetaOf` 预填默认（concept / book）。
- `submitCardForm`：读新字段 → `applyEdit` / `newCard` 的 patch 带上（仍走白名单；调度字段不动）。

### 3.4 mock-llm

- 原 `CARD_DATA` 三张卡加上 `type / concepts / example / counterfactual`（第一张是数字题，会被 `splitNumericCards` 过滤 —— 原行为不变）。
- 新 `CARD_TYPES_DATA`（3 张无数字词的卡，type 各一）+ `card-gen-types-mock` 分支，供 `_probe92` 用（不改 `card-gen-mock` 的返回，probe41 不受影响）。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/study/cardSchema.js`（新） | 类型 / 来源 / 关联结构常量 + 默认值读取 + `normalizeCardExtras` |
| `assets/js/views/library/study/cardSchema.test.mjs`（新） | 39 条单测（常量 / 旧卡默认 / extras / cardManage 新字段） |
| `assets/js/views/library/study/cardGen.js` | prompt / schema / normalizeCard 加 type、concepts、example、counterfactual、sourceKind、importance |
| `assets/js/views/library/study/cardManage.js` | EDITABLE_FIELDS 扩展；applyEdit 类型清洗；newCard 新字段 |
| `assets/js/views/library/review.js` | 卡片 meta 标签、answerBody extras、编辑/新建表单新字段、submitCardForm 读取 |
| `assets/js/views/library/reader/cards.js` | `confirmGeneratedCards` 确认弹窗；确认后只写入勾选；取消不新增 |
| `assets/js/views/library/guideUI.js` | `createCardFromGuide` 补 type / 结构 / importance / firstExplanation / finalExplanation |
| `tools/mock-llm.js` | CARD_DATA 加结构字段；`CARD_TYPES_DATA` + `card-gen-types-mock` |
| `tools/probes/_probe92.html` / `_probe92.js`（新） | 34 条端到端探针 |
| `tools/run-tests.mjs` | library 套件加 `cardSchema.test.mjs` |
| `docs/LIBRARY-AI-PHASE-3-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 3 完成 / 新基线 / 下一步阶段 4 |
| `README.md` | 阶段 3 摘要 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`storage/*`、`views/notes/*`、`views/tasks/*`、CSS、`data/`、`.desktop-userdata/`、`study/scheduler.js`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **327** 个文件，0 失败（324 → +`cardSchema.js` +`cardSchema.test.mjs` +`_probe92.js`） |
| `npm run test:contracts` | 107 通过 / 0 失败（未变） |
| `npm run build:check` | 53 通过 / 0 失败（未变） |
| `npm test` | **36 个测试文件 / 2398 通过 / 0 失败**（35→36；2359→2398 = +39 `cardSchema.test.mjs`；library 660→699） |

### 5.2 新 `_probe92`（真实 Edge + 临时 `MW_DATA_DIR` + mock-llm 8762，`card-gen-types-mock`）

**34 passed / 0 failed**：
- A1–A11：点「卡片」生成 → 确认弹窗出现（3 张、三种类型标签、书本知识来源、确认前 0 张）→ 取消第 3 张 → 只写入 2 张（concept + mechanism）→ concepts 2 条 / example / counterfactual / sourceKind 'book' / importance 0 → 弹窗关闭。
- B1–B2：再次生成 → 「这一章已经有卡片」confirmBox → 确认 → 确认弹窗点取消 → 不新增（仍 2 张）。
- C1–C4：复习页书内列表出现；类型 / 来源标签显示；旧卡（无新字段）仍渲染。
- D1–D5：展开答案显示 关联概念 / 例子 / 反事实·应用；旧卡展开不报错、不显示空占位。
- E1–E8：编辑表单新字段（#cfType/#cfSrc/#cfConcepts/#cfExample/#cfCf/#cfImp）与预填；改 type→application + importance→1 保存后调度字段（interval/ease/reps/due/state）不变；列表出现「★ 重点」；旧卡编辑预填 concept/book、保存后调度不变并补上默认字段。
- F1–F4：手动新建表单有新字段；写入 application / user / concepts / example / counterfactual / importance=1；默认调度字段正常。

### 5.3 回归

| 项 | 结果 |
|---|---|
| `_probe41` 卡片生成 | **10/0** |
| `_probe51` 卡片管理（编辑 / 暂停 / 手动加卡） | **33/0** |
| `_probe52` / `_probe52d` 复习页 | **27/0** / **22/0** |
| `_probe90` 阶段 1 引导 | **50/0** |
| `_probe91` 阶段 2 费曼 | **45/0** |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge。
- 未重跑全部历史探针 / 全量 90 屏矩阵。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 「卡片」按钮生成后不再直接写入复习队列：先弹「确认加入复习的卡片」勾选弹窗，确认后才 `putCards`。
- 卡片新增可选字段：`type`、`sourceKind`、`concepts`、`example`、`counterfactual`、`importance`（+ guide 卡的 `firstExplanation/finalExplanation`）。
- 卡片列表显示类型 / 来源 / ★重点；展开答案显示关联结构；编辑 / 新建表单新增字段。
- 旧卡不迁移；读取时给默认值（concept / book 或 unknown）。

**差异说明（以代码为准）**
- 「用户确认」是逐张勾选 + 一次确认（不是逐张弹窗）；确认后仍 1 次 `putCards` 批量写。
- 「合并卡片」未新增专门入口（原有编辑/暂停/删除保留）；文档 7.1 的「合并」未在阶段 3 任务清单里单列，留待后续。
- `sourceKind` 旧卡推断：有 excerpt → book，无 → unknown（不是一律 book）。
- `importance` 只加字段/表单/★标记，每日队列的优先级计算属于阶段 4。
- 卡片 `type` 由模型生成 / 用户可改；没有强校验答案是否匹配类型。
- `guideUI` 的 guide 卡默认 `type:'concept'`（没有按题目语义自动分类）。

**已知限制**
- 旧卡的 `type` 缺失时一律显示 concept；不写回（除非用户编辑保存）。
- 表单新增的 `#cfExample` / `#cfCf` 是 textarea，`_probe51` 用 `textarea[0]/[1]` 仍取到问题/答案（新增的 textarea 排在后面）。
- 新 `cardSchema` 只做字段默认值与归一化，不校验 `concepts` 的语义。
- 卡片生成确认弹窗没有「全选 / 全不选」按钮；默认全选。
- 未跑全量矩阵 / 全部历史探针；未跑 Electron 真窗口。

---

## 7. 阶段 3 验收标准

| 验收标准 | 结论 |
|---|---|
| 用户确认前不会自动进入正式复习 | ✅ `_probe92` A1–A6 / B1–B2（确认前 0 张；取消勾选只写勾选；取消不新增）；guide 卡阶段 2 已确认 |
| 卡片有清晰来源 | ✅ 类型 + 来源标签（card-type-tag / card-source-tag）+ 关联结构；`_probe92` A9/C2/C3/D1–D3 |
| 旧卡片不会丢失 | ✅ 无迁移无删除；旧卡照常渲染/展开/编辑；`_probe92` C4/E7/E8；单测旧卡默认值 |

**下一步**：阶段 4「实现记忆强化引擎（核心新增阶段）」—— 答案默认隐藏的主动回忆、逐级提示、回忆难度自评 + AI 回答质量评估、1/3/7/16/35 天初始间隔、按表现动态调整、每日重点队列与逾期调度、elaboration 三类引导、保存每次复习记录。

---

## 8. Git

- 独立提交：`feat(library-ai-3): 建立高质量卡片与来源记录（三类型 + 来源类别 + 关联结构 + 确认后入队）`
- 提交范围：`assets/js/views/library/study/{cardSchema.js,cardSchema.test.mjs,cardGen.js,cardManage.js}`、`assets/js/views/library/{review.js,guideUI.js}`、`assets/js/views/library/reader/cards.js`、`tools/mock-llm.js`、`tools/probes/_probe92.{html,js}`、`tools/run-tests.mjs`、`docs/LIBRARY-AI-PHASE-3-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
