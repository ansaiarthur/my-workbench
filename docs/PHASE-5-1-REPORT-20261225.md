# 阶段 5 · 小任务 5.1 报告：补齐 `library/study/` 纯函数单测（先测后拆）+ Web Worker 可行性评估

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.1
> 前置：阶段 0–3、4.1–4.7 全部完成（HEAD 进入本轮前为 `24322eb`；4.7 报告见 `docs/PHASE-4-7-REPORT-20261225.md`）
> 本轮只做 5.1（阶段 5 的第一个小任务）；5.2 拆分大文件、5.3 注释漂移、5.4 迁移完成标记待逐项确认。
> 数据安全：所有测试 / 探针使用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`）或纯内存假 DOM；不触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 新增单测文件 | **6 个**：`locate.test.mjs`（37）、`anchor.test.mjs`（68）、`cardGen.test.mjs`（51）、`cardManage.test.mjs`（81）、`companion.test.mjs`（81）、`quality.test.mjs`（59） |
| 扩展既有单测 | `scheduler.test.mjs`：11 → **20** 个用例（+9 条边界：HARD/grade=3 分支、答错后重来、interval 取整/非有限、ease 兜底、非法 now、非对象 card、跨月/跨年/闰年、dueLabel 非法输入） |
| `study/` 覆盖率 | 9 个模块 **全部** 有可复现单测：scheduler · locate · anchor · cardGen · cardManage · companion · quality · chapterEnd · reviewStats |
| `library` 套件 | 4 文件 / 100 断言 → **10 文件 / 486 断言**（+386） |
| 全量回归 | 23 文件 / 1519 → **29 文件 / 1905 通过 / 0 失败**；lint 253 文件 / contracts 102 / build:check 27 全 PASS |
| 测试发现的缺陷 | 修了 **2 个小缺陷**（均与代码自身注释的意图不符，行为更正确）：① `anchor.js` 遇到 emoji/代理对时坐标错位（原本直接返回 null 导致无法高亮）；② `companion.js` 数字题「后置」只在前 `want` 条内生效，会把后面的非数字题挤掉 |
| Web Worker 评估 | **暂不迁**：2000 章大书 `buildIndex` 2515ms 中 **DOM 解析（`createDocument`）占 ~97%（2440ms）**，切词 `tokens` 只占 **3%（86ms）**、存储写入 2%（59ms）、让出 1%（28ms）；Worker 里没有 DOMParser，迁切词收益极小、迁 DOM 解析需重写 EPUB 解析器。详见 §6 |
| 文档 | 新增本报告；`docs/HANDOFF-20261225.md` 已更新到「4.7 完成 + 5.1 完成」状态；`README.md`、`tools/README.md` 同步 |
| 运行时代码改动 | 仅 `anchor.js`（代理对偏移映射，+8 行）与 `companion.js`（数字题后置收齐后再分流，+7 行）；其余为测试 / 探针 / 文档 |

---

## 2. 任务书要求对照

| 任务书 5.1 要求 | 本轮覆盖 |
|---|---|
| `scheduler` 复习调度边界条件 | 原有 11 用例保留不动；新增 9 个边界用例（见 §3.2） |
| `locate` / `anchor` 的 CFI 定位与回退逻辑 | `locate.test.mjs` 37 条：normalizeText、exact→prefix→fuzzy 三级降级、阈值/上限/文末窗口/拒绝假位置；`anchor.test.mjs` 68 条：归一化→DOM Range（跨节点/边界/标点/emoji/越界/错章）→ CFI 全链路 |
| `cardGen` / `cardManage` 的卡片去重与状态流转 | `cardGen.test.mjs` 51 条（Prompt 携带已出题去重 ≤40、归一化、数字题过滤、错误分支）；`cardManage.test.mjs` 81 条（resume 推断 / 编辑白名单 / 暂停恢复幂等 / 新建 / 已掌握） |
| 评估大书全文索引构建迁入 Web Worker 的可行性 | 新增 `tools/probes/_probe27b.{html,js}` 做耗时拆解 + Worker 文本往返实测；跑 `_probe27` 复核端到端；结论见 §6 |
| 先测后拆 | 本轮只补测试 + 评估，**没有拆任何文件**；5.2 的拆分将以此套测试为安全网 |

> **「卡片去重」的现状说明**：`cardGen` 没有程序化去重（不比对已出题文本）；去重是 **Prompt 级** 的——调用方（`reader.js`）先 `confirmBox` 提示同章已有卡片，再把已有 `question` 作为 `existingQuestions` 传入，`buildMessages` trim / 去空 / 最多取 40 条拼进「这一章已经出过的题，不要重复」段。本轮测试锁定了这一契约（含 40 条上限、空值过滤、不传时不带该段）。如果以后要程序化去重（归一化题干后比对、避免换个说法重复），建议单列小任务，不混进 5.1。

---

## 3. 新增 / 修改的测试

全部零依赖：`node assets/js/views/library/study/<name>.test.mjs`；已登记进 `tools/run-tests.mjs` 的 `library` 套件。

### 3.1 纯函数直接导入（无依赖，静态 import）

| 文件 | 断言 | 覆盖要点 |
|---|---:|---|
| `locate.test.mjs`（新增） | 37 | **normalizeText**：去空白（含全角空格/换行）、直/弯引号、书名号、中英文标点；保留英文大小写/数字；null/undefined/数字；幂等。**exact**：标点/空格/引号不敏感；重复出现取首个；返回归一化坐标而非原始 offset；原始文本与已归一化文本结果一致。**prefix**：前 12 字命中、后半句被改写 → 只返回 12 字；不足 6 字不试前缀。**fuzzy**：局部改写命中（≥0.6）、倒序拒绝（连续子串而非字符计数）、无关拒绝、<8 字不模糊（7 字相似 → null，8 字相似 → fuzzy:0.88）、>10 万字正文跳过 fuzzy（exact 仍可用）、>300 字摘录只取前 300、文末窗口补测（start=1037）。**空值**：空正文/空摘录/纯空白/纯标点/null/undefined → null。 |
| `anchor.test.mjs`（新增） | 68 | 最小假 DOM（FakeText / TreeWalker / Range / Document）真跑 `rangeFromPlainOffset`：单节点、跳过前导标点、跨节点（含中间逗号）、终点在节点末尾收标点、起点在节点边界落到下一节点、终点在全文末尾、跳过纯标点节点、**emoji 代理对（UTF-16 offset=2）**、代理对中间 → null。越界/负数/NaN/Infinity/空文档/无文本节点/错章 plainText（最后一道归一化校验）→ null 不抛错。`cfiFromExcerpt`：成功返回 `{cfi, method, range}`、prefix/fuzzy method 透传、空摘录/非法 chapterIndex/view 无 getCFI/doc 无 body/getCFI 返回空或抛错/错章 → null。 |
| `quality.test.mjs`（新增） | 59 | `looksNumericQuestion`：15 个数字词、16 个数量疑问词、裸数值（7.1% / 500 元 / 1993 年 / 3 倍 / 2/3）、章节引用「第 N 章/节/段/页/条/课」不误判、含「几乎」不误判、空值/null/undefined/数字输入；`splitNumericCards`：kept/dropped 保序、不丢引用、无 question 的条目原样归 kept（不误杀）、非数组/空数组。 |
| `scheduler.test.mjs`（扩展） | 11 → 20 | 原 11 用例原样保留。新增 9 条：HARD(2) 走答错分支（ease 2.5→2.18）、grade=3 走答对分支（ease 2.5→2.36、第二次 6 天）、答错后重新答对 1→6→round(6×ease)、interval 取整与 `'abc'`/Infinity/负数/超大值兜底、ease `'abc'`/Infinity/0 的 2.5/1.3 兜底与负 reps/lapses 压 0、now 非法回退 `Date.now()`、非对象 card 默认值、dueLabel 跨年/闰年/跨月、dueLabel 非法 due/now 与数字字符串。 |

### 3.2 带叶子依赖替身（`node:module` `registerHooks`，仅替换 llmClient / ui / state；被测模块与 quality 真跑）

| 文件 | 断言 | 覆盖要点 |
|---|---:|---|
| `cardManage.test.mjs`（新增） | 81 | **resumeTargetState**：pausedFrom（new/learning/review）优先、非法 pausedFrom（suspended/mastered/空/数字/大写）忽略、reps=0 → new（优先于 lastGrade）、lastGrade<3 → learning、≥3 → review、负数/小数/字符串/空串。**applyEdit**：7 个白名单字段更新 + trim、keyPoints 清洗（去空/非字符串转字符串/非数组→[]）、调度/身份字段全部保留（patch 里塞 due/interval/ease/reps/state/id/bookId 等一律忽略）、updatedAt=editedAt 落在时间窗、不改入参、返回新对象、未知字段忽略、不校验必填。**pauseCard**：记 pausedFrom、幂等（重复暂停不覆盖来源）、三种来源状态、不改入参。**resumeCard**：恢复推断、删除 pausedFrom 键（非 undefined/null）、旧数据按历史推断、非法 pausedFrom 回退。**newCard**：必填校验文案、默认值对齐 cardGen、数字 chapterId → 第 N 章 / 空或非数字 → 通用、显式标题优先、uid 来自 ui.uid、manual 来源、时间字段一致。**isMastered**：21 边界、字符串 '21'、suspended 不算、缺失/非数字。 |
| `cardGen.test.mjs`（新增） | 51 | 用 mock llmClient（记录 calls、按队列返回/抛错）、mock ui.uid（确定性）、mock state（sections / renderer 实时文档）。成功路径：归一化（trim、截断 500/2000/500/300、keyPoints ≤8×200、丢弃模型多余字段）、新卡默认调度字段、createdAt=due=updatedAt、id 递增；Prompt：书名/章节/正文/已出题（trim、去空、≤40 条、不传不带）、空白折叠、6000 字截断与「原文过长」、schemaHint、signal 透传、onProgress 顺序与 chars/truncated；`{cards}` 与顶层数组两种结构；缺问题/缺答案/非对象条目丢弃；数字题过滤（保留非数字、dropped 带出；全数字 → LLMError kind=json 且 raw 透传；全无效/空 → LLMError）；错误分支：无 sections / 空正文 / createDocument 抛错 / 缺 bookId / 模型抛错 / 实时文档优先 / createDocument 回退；chapterIndex 字符串 '2'、非数字回退 0、越界夹到最后一章；不传 onProgress。 |
| `companion.test.mjs`（新增） | 81 | startCompanion：asking→awaiting、count 夹到 2–3（9 组输入）、**数字题后置**（先收齐再分流；非数字优先、不够补位、足够时只取前 want）、题目归一化（300/120 省略号、excerpt 空白折叠且 >200 丢弃/=200 保留、keyPoints ≤8、q 字段兜底、空题丢弃）、错误分支（缺 bookId/无 sections/空正文/模型抛错/无题/全无效/createDocument 抛错）均退回 idle 且不卡 asking、实时文档优先；assessAnswer：assessing→feedback、hit 去掉 missed 项、feedback ≤120、gradeSuggestion 夹 0–5 或 null（含 grade 兜底、2.5 四舍五入）、要点清单优先级（调用方 > 题目 keyPoints > focus）、Prompt 含问题/考点/摘录/要点/用户解释、空回答/无题 → LLMError、失败退回 awaiting；状态流转：nextQuestion 仅 feedback 生效、最后一题不动、finishCompanion 在 idle/aborted 不生效、endCompanion 记 reason、resetCompanion 全清；**中断后迟到的出题/评估结果作废**（phase 保持 aborted、不写入）；历史题（同章最近 3 轮）进 Prompt、换章不带；anchor 段落窗口（在 3000 字后 / 已在主干 / 找不到 / state.pending.text 回退）；onPhase 回调抛错被吞、状态机照常推进。 |

### 3.3 测试写法说明

- 纯函数文件（locate / anchor / quality / scheduler）直接 `import`，无需替身。
- 依赖浏览器模块的文件（cardGen / cardManage / companion）用 `node:module` 的 `registerHooks` **只替换叶子依赖**（`llmClient.js` / `ui.js` / `state.js`），被测模块与 `quality.js` 都是真代码；`MODULE_TYPELESS_PACKAGE_JSON` 警告静音（同 `tools/cacheRegistryWiring.test.mjs`）。
- `anchor.test.mjs` 的假 DOM 覆盖 `createTreeWalker / nextNode / createRange / setStart / setEnd / collapsed / toString`，与 anchor.js 实际用到的 API 一一对应；不需要 jsdom。
- 断言计数格式统一为 `N 通过，M 失败`（scheduler 沿用 `通过 N/M 个用例`），`run-tests.mjs` 可解析。

---

## 4. 测试发现并修复的两个缺陷

> 两个都是**既有代码的小 bug**，且与代码自己的注释意图相矛盾；修复很小（共 +15 行），测试锁定新行为。若用户希望保持旧行为，可回退这两处（测试会红）。

### 4.1 `anchor.js`：emoji / 代理对导致归一化坐标映射错位（`boundaryAt`）

- **原代码**（`anchor.js:108-109`）：`const k = target - it.start; if (k < slots.length) return { node: it.node, offset: slots[k].at };`
- **问题**：`k` 是节点归一化文本里的 **UTF-16 单元偏移**，而 `slots` 是 `for...of` 按**码点**生成的数组。遇到 emoji 这类代理对（`norm.length === 2` 但只占 1 个 slot）时 `slots[k]` 整体后移。实测：`'😀你好世界'` 里定位「你好」（归一化 start=2）→ 旧代码取 `slots[2]`（「好」）→ 框出「好世」→ 最后一道归一化校验失败 → 返回 `null`（emoji 段落永远无法高亮）。注释里写的正是「遇到 emoji 这类代理对时两者不等，混用会差一位」。
- **修复**：逐码点累计 `norm.length` 找落点（`acc === k`）；`k` 落在代理对中间（不是码点边界）时返回 `null`，不给错位高亮。非 emoji 文本行为完全不变（每 slot `norm.length===1`，等价于原 `slots[k]`）。
- **测试**：`anchor.test.mjs` 的「代理对」组：`start=2`、`range.toString()==='你好'`、`startOffset=2`、`endOffset=4`；`k=1`（代理对中间）→ `null`。
- **影响面**：仅影响含非 BMP 字符（emoji、部分生僻字/符号）的章节摘录定位；此前这些位置直接定位失败（返回 null），现在可正常高亮。无 API/结构变化。

### 4.2 `companion.js`：数字题「后置」只在前 `want` 条内生效（`normalizeQuestions`）

- **原代码**：循环里 `if (out.length >= want) break;` 之后才 `filter` 数字题。模型返回 `[数字题, 非数字题, 数字题, 非数字题]`、`want=3` 时只收前 3 条 → 得到 `[非数字, 数字, 数字]`，第 4 条非数字题被直接忽略；与注释「非数字题优先，不够再拿数字题补位」不符。
- **修复**：先把所有有效题收进 `out`，再分 `clean / numeric`：`clean.length >= want ? clean.slice(0, want) : clean.concat(numeric).slice(0, want)`；返回前重新编号 `q1..qN`（保证 id 连续）。
- **测试**：`companion.test.mjs` 的「数字题后置」组：4 题混排 `want=3` → `[非数字1, 非数字2, 数字1]`；1 非数字 + 1 数字 `want=2` → 非数字优先、数字补位；非数字足够时只取前 want。
- **影响面**：只在「模型返回条数 > want 且前 want 条里混有数字题」时改变选中的题目（更符合原意）；`want` 2–3、题目归一化与 id 连续性不变。`quality.js` 未改。

> 另：`normalizeFeedback` 不会对 `hitPoints` 内部去重（只去掉同时出现在 missed 里的项）；这不在原注释承诺内，本轮只用测试记录现状（`hitPoints` 不含 missed 项），未改行为。

---

## 5. Web Worker 可行性评估（任务书 5.1 附带要求）

### 5.1 现状

- 全文索引构建在 `assets/js/views/library/search.js` 的 `buildIndex(bookId, file, onProgress, parsedBook)`：
  `makeBook(file)`（foliate 解压 + DOMParser 解析）→ 逐章 `sec.createDocument()` + `doc.body.textContent` 取文本 → `sliceText(text, 500)` 切片 → `tokens(part)`（中文单字 + 相邻双字、英文词，≤160 个）→ `storage.clearChunks + putChunks`（server 模式一次 `PUT /api/data/library/index/<id>`）→ `chunkCache.set`。
- 已有让出：每章末尾 `await new Promise(r => setTimeout(r, 0))`；`shelf.js` 的 `enrich()` 先 `makeBook(file)` 再 `buildIndex(..., b)`（避免重复解析）。
- 既有基线（`SELF-TEST.md` / `PERF-CONTRACT.md`）：2000 章 / 1.77MB 导入 + 建索引约 **4s**、主线程最大停顿 **105ms**；契约要求 >50ms 的任务进 Worker（明确列为未达标项）。
- CSP：`server.js` 的 `worker-src 'self' blob:` **已允许** Worker（不是阻碍）。

### 5.2 实测（本机 Windows 10 · Edge 159.0.4402.78 headless · 临时 `MW_DATA_DIR`）

**A. `tools/probes/_probe27.html`（既有端到端探针，复核）**

```
file=1.77MB | added=0s | indexed=4s | chunks=2000 | chapters=2000 | words=288000 | maxGap=81ms
```
（历史记录 4s / maxGap 105ms；本次 4s / 81ms，同量级。）

**B. `tools/probes/_probe27b.html`（本轮新增：只拆 `buildIndex`，并模拟 Worker 文本往返）**

| 阶段 | 实测 | 占 buildIndex |
|---|---:|---:|
| `makeBook(file)` 解析（单独量，不含在 buildIndex 内） | **104 ms** | —（导入路径里另算） |
| 逐章 `createDocument()` + 取文本（2000 章；单章最大 45.2ms） | **2440 ms** | **~97%** |
| `tokens` + `sliceText` 切词（复刻纯函数直接量，切出 2000 块 = 真实块数 ✓） | **86 ms** | **~3%** |
| `storage.putChunks`（1.5MB JSON / 2000 chunks，一次 PUT） | **59 ms** | ~2% |
| 每章 `setTimeout(0)` 让出等待（2000 次，实际等待合计） | **28 ms** | ~1% |
| **`buildIndex` 总耗时**（传入已解析 `b`；251 次进度回调） | **2515 ms** | 100% |
| `buildIndex` 期间事件循环最大停顿 `maxGap` | **26 ms** | — |
| Worker 文本往返：`postMessage` 全部章节文本 333,786 字 → Worker 回一个数字 | **8.4 ms** | — |
| 文本总量 / 块数 / 字数 | 333,786 字 / 2000 块 / 288,000 字 | — |

> 拆解口径：`domMs` 在探针自己的循环里量（与 buildIndex 同 API）；`tokenizeMs` 用复刻自 `search.js` 的 `sliceText`/`tokens` 纯函数跑同一批文本（块数 2000 与真实一致）；`yieldWaitMs` 在 `buildIndex` 期间包一层 `window.setTimeout` 量 0ms 定时器的实际等待。各项之和与 `buildTotalMs` 差 ~4%（测量噪声），结论不受影响。

### 5.3 分析

1. **瓶颈是 DOM 解析，不是切词**：`createDocument()`（foliate 用 DOMParser 把每章 XHTML 变成 DOM）占 ~97%；纯 JS 的切词只占 ~3%（86ms / 2515ms）。
2. **Worker 里没有 DOM / DOMParser**：
   - 把整个 `buildIndex` 搬进 Worker → 必须先有一个 Worker 可用的 EPUB/XHTML 解析器（重写/复制 foliate 的解析，或引入第三方库），复杂度和回归风险高，违背「不随意换技术栈 / 零依赖」。
   - 只把切词搬进 Worker（主线程 DOM 取文本 → `postMessage` → Worker `sliceText/tokens` → 回传 chunks）→ 理论上只省 **~86ms（3%）**；而 333,786 字往返 structured clone 已要 **8.4ms**，还要加 Worker 生命周期、取消/切书、进度/错误处理与测试。**收益极小、复杂度明显上升**。
   - 让出成本只有 28ms（2000 次），`buildIndex` 期间 `maxGap=26ms` 已在 50ms 内；端到端 `maxGap=81ms` 主要来自导入路径里的 `makeBook`（~104ms 的同步解析，主线程）等，而不是切词。
3. **若将来要真正降低主线程停顿**，更高杠杆的是 `makeBook` / `createDocument` 这一段：例如服务端建索引（server 端 Node 解析 EPUB → 直接写 index 文件）、或引入 Worker 兼容的 EPUB 解析器；这属于架构级改动（且涉及 Node 无 DOM 的解析库选择），不应塞进 5.1/5.2 的拆分任务。

### 5.4 结论与建议

- **本阶段不迁 Web Worker**（收益有限，记录结论供后续推进）。
- 保留现有 `buildIndex` 的逐章让出；若后续真实用户反馈大书导入卡顿，优先立项「`makeBook` 解析移出主线程 / 服务端建索引」的专项评估，而不是只迁切词。
- 复现命令（临时 dataDir，不碰真实 `data/`）：起一个 `MW_DATA_DIR=<tmp>` 的 `node server.js <port>`，用 `node tools/cdp-run.js "http://127.0.0.1:<port>/tools/probes/_probe27b.html" 150000`；`_probe27` 同法。探针 27b 文件已入库：`tools/probes/_probe27b.html`、`tools/probes/_probe27b.js`。

---

## 6. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/views/library/study/locate.test.mjs`（新增） | 37 条断言 |
| `assets/js/views/library/study/anchor.test.mjs`（新增） | 68 条断言（假 DOM） |
| `assets/js/views/library/study/quality.test.mjs`（新增） | 59 条断言 |
| `assets/js/views/library/study/cardManage.test.mjs`（新增） | 81 条断言（mock ui.uid） |
| `assets/js/views/library/study/cardGen.test.mjs`（新增） | 51 条断言（mock llmClient / ui / state） |
| `assets/js/views/library/study/companion.test.mjs`（新增） | 81 条断言（mock llmClient / state） |
| `assets/js/views/library/study/scheduler.test.mjs`（修改） | 原 11 用例保留；新增 9 个边界用例（共 20） |
| `assets/js/views/library/study/anchor.js`（修改） | `boundaryAt`：按码点累计 `norm.length` 定位（修 emoji 代理对偏移）；+8 行 |
| `assets/js/views/library/study/companion.js`（修改） | `normalizeQuestions`：收齐有效题后再按「非数字优先」分流并重编号；+7 行 |
| `tools/probes/_probe27b.html` / `_probe27b.js`（新增） | 大书 `buildIndex` 耗时拆解 + Worker 文本往返探针（5.1 评估证据） |
| `tools/run-tests.mjs` | `library` 套件加入 6 个新测试文件（4 → 10 个） |
| `docs/PHASE-5-1-REPORT-20261225.md`（新增） | 本报告 |
| `docs/HANDOFF-20261225.md`（更新） | 4.6 → 当前状态：4.7 完成、5.1 完成、阶段 5 剩余拆分计划、基线/提交/架构不变量/已知限制全部刷新（用户要求「开始下一步时一并更新」） |
| `README.md` | 文档索引加 5.1 报告；测试数字更新为 29 文件 / 1905 断言；`test:library` 描述补 study 全部纯函数；架构说明加「study 纯函数单测（阶段 5.1）」 |
| `tools/README.md` | `test:library` 行更新；探针区补 `_probe27b` 说明 |

未改：`dataApi.js`、`collectionRepository.js`、`storage.js`、`reader.js`、`notes/index.js`、`library/state.js`（5.2 才动）；未改数据格式 / HTTP 契约 / 备份格式。

---

## 7. 测试与验证（实际执行）

| 命令 / 操作 | 结果 |
|---|---|
| `npm run test:library` | **10 文件 / 486 通过 / 0 失败**（0.6s） |
| `npm run check` | lint **253** 文件 0 失败 · contracts **102** · build:check **27** · **29 个测试文件 / 1905 通过 / 0 失败**（PASS） |
| `_probe27`（临时 dataDir + Edge headless） | `file=1.77MB · added=0s · indexed=4s · chunks=2000 · chapters=2000 · words=288000 · maxGap=81ms` |
| `_probe27b`（临时 dataDir + Edge headless） | 见 §5.2 表；`matchChunks=true`、`lastFinished=true`、`worker=true` |
| 临时目录清理 | 探针结束已删 `MW_DATA_DIR` 临时目录与 `_cdp_*` profile；`os.tmpdir()` 无 `mw-probe5-*` 残留 |
| 浏览器探针 | 只跑了 `_probe27` / `_probe27b`（本轮评估需要）；未跑其它 101 个历史探针（与 4.7 同样受限，非本轮改动面） |

> 新增的 6 个 study 测试在 `npm run check` 的 `library` 套件中全部通过；原有 23 个测试文件未改动、全部通过。`anchor.js` / `companion.js` 的修复由新测试覆盖（修复前 `anchor.test.mjs` 的 emoji 组、`companion.test.mjs` 的数字题后置组会失败）。

---

## 8. 已知限制 / 后续

1. **cardGen 无程序化去重**：去重只在 Prompt 层（`existingQuestions` ≤40 条 + 调用方 `confirmBox`）。同义改写/换说法重复仍可能发生；如需程序化去重另立项。
2. **companion 的 `hitPoints` 内部不去重**（仅去掉与 missed 重叠的项）；现状由测试记录，未改行为。
3. **`anchor.js` 仅支持逐字符可分解的归一化规则**：`boundaryAt` 里仍有「逐字符 joined !== 整节点 norm → null」的保护（若未来 `normalizeText` 改成会折叠字符的规则，会安全失败而不是错位）。emoji 落在代理对中间时返回 null（不能切半个代理对）。
4. **Web Worker 未实施**（评估结论：暂不迁，见 §5）；`makeBook` 主线程同步解析 ~104ms 的停顿仍在，`PERF-CONTRACT.md` 的「>50ms 进 Worker」未达标项保留。
5. **`companion.js` 与 `cardGen.js` 的 `readChapterText` 仍是两份实现**（`companion` 保留段落换行、`cardGen` 折叠空白）；拆分/去重留待 5.2 按职责处理，本轮未动。
6. 浏览器探针只跑了 `_probe27`/`_probe27b`；其余探针（`_probe43` 陪读、`_probe45` 定位等）未跑（本轮只改 `anchor.js` 的 emoji 分支与 `companion.js` 数字题选序，正常文本路径不变；如有 Edge 时间建议后续补跑 `_probe43` / `_probe45`）。
7. 阶段 5 剩余：5.2 拆分大型 JS（reader.js / notes/index.js / library/state.js / storage.js / dataApi.js）、5.3 修 storage.js 迁移注释漂移、5.4 迁移完成标记 —— 均**未开始**，等用户确认下一个。

---

## 9. 文档更新 / 下一步

- 已更新：`docs/HANDOFF-20261225.md`（用户要求在本轮一并更新）、`README.md`、`tools/README.md`、本报告。
- 下一步（等用户确认后再开始）：按阶段 5 顺序，建议先做 **5.2 拆分 `reader.js`**（或先做 5.3 注释漂移 / 5.4 迁移标记，由用户定顺序）。拆分将遵守：单一职责、减少循环依赖、公开接口/DOM/行为不变、每拆一个模块跑对应测试、先梳理状态所有权/事件绑定/生命周期。
- 建议的阶段 5 小任务拆分（供确认）：
  1. **5.1** study 纯函数单测 + Web Worker 评估 ✅（本轮）
  2. **5.2a** 拆分 `views/library/reader.js`（1372 行 → `reader/` 目录；建议先抽 `readerState` / `navigation` / `annotations` / `selection` / `keyboard` / `dialogs`，再抽 `pagination` / `view`；每步跑 `test:library` + 相关探针）
  3. **5.2b** 拆分 `views/notes/index.js`（1140 行 → controller / noteState / editor / list / search / tags）
  4. **5.2c** 拆分 `views/library/state.js`（178 行，God Object 风险 → 按职责拆 data 门面 / 缓存 / 主题同步 / bus）
  5. **5.2d** 拆分 `lib/storage.js`（881 行 → 适配器/集合/迁移/导出）
  6. **5.2e** 拆分 `dataApi.js`（716 行 → 路由/校验/备份恢复/设置/二进制）
  7. **5.3** `storage.js` 迁移注释漂移修复（可与 5.2d 相邻）
  8. **5.4** 迁移完成标记（migrationVersion / completedAt / 可重入 / 快照 / 中断恢复）
  9. 阶段 5 收尾验收 + 交接更新

---

## 10. Git

- 独立提交（只含本轮 5.1 改动）：`test(phase-5.1): 补齐 study 纯函数单测（+386 断言）+ Web Worker 可行性评估`（含 2 处小缺陷修复与 HANDOFF 更新）
- 提交范围：6 个新测试文件、`scheduler.test.mjs`、`anchor.js`、`companion.js`、`tools/probes/_probe27b.{html,js}`、`tools/run-tests.mjs`、`docs/PHASE-5-1-REPORT-20261225.md`、`docs/HANDOFF-20261225.md`、`README.md`、`tools/README.md`。
