# 阶段 7 报告：明确 AI 陪读产品能力、上下文徽标及隐私提示

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 7（P2，任务 7.1 / 7.2）
> 前置：阶段 0–6 全部完成（进入本轮前 HEAD `858df3c`，阶段 6 ZIP 安全增强）
> 数据安全：测试 / 探针只用 `os.tmpdir()` 临时目录（浏览器探针 `MW_DATA_DIR=<tmp>/data`）并清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增运行时依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 上下文模型（纯函数） | 新增 `assets/js/lib/aiContext.js`：`AI_PRIVACY_NOTE`（任务书建议文案原文）、`AI_MODE_LABELS` / `AI_MODE_NOTES`（三种模式）、`providerLabel()`（baseUrl 主机 → 服务商）、`modelInfo()`、`buildChatContext()`（由本轮真实参数生成徽标）、`contextPromptSection()`（同一份 ctx 生成 system 的「本轮上下文」段） |
| AI 对话区 | `aiPaneHTML` 顶部新增 `#aiCtxPanel`：模型服务商 + 模型名（如 `本地模型 · mock-chat`）、本轮模式（普通对话 / 当前内容辅助）、**上下文徽标**（`仅书名/元信息` / `选中段落 · N 字` / `当前章节 · N 字` / `联网搜索：开/关`）、隐私提示原文、`<details>` 三种模式说明（整本书检索写明「尚未实现」）。每条用户消息下方持久显示该轮实际徽标（`m.context`） |
| 划词浮条「问 AI」 | 浮条新增 `将发送：选中段落 N 字 · <服务商 · 模型>` 徽标提示；「问 AI」按钮 `title` 带完整隐私提示；标注弹窗「问 AI 这段」同样加 title |
| 陪读面板 | 加一行 `本轮上下文：当前章节节选 · <模型> · 不联网`（title = 隐私提示），与对话区同一口径 |
| payload 对齐 | `sendQuestion` 用**同一份 `ctx`** 同时：① 生成 system prompt 的【本轮上下文】段；② 作为 `onMeta.context` / 返回值 `context` 写入 `state.chat` 的 user / ai 消息；③ UI 徽标读取它。探针 87 直接读 mock-llm `/__log` 的真实请求逐项对照 |
| 提示词修正 | system 明确「本轮没有附带正文片段」/「选中段落 N 字」/「当前章节正文 N 字」/「联网搜索：已/关」；写明**不具备整本书检索能力**（没有跨章节检索、原文定位、来源展示），不要声称已读整本书。删除「粘贴的文本」等不存在的上下文表述 |
| 文案修正 | 设置页「索引与隐私」旧文案「首次提问前会提示『书籍片段 N 段…』」不实 → 换成隐私提示原文 + 徽标说明；技能变量 `context` 的说明「检索到的书籍片段」→「当前章节正文（最多 6000 字，不是检索结果）」；思维导图预设「检索片段」→「用户问题」 |
| 测试 | 新增 `tools/aiContext.test.mjs` **60 条**（library 套件 486 → 546）；全量 **32 文件 / 2161 断言 / 0 失败**（原 31 / 2101）；lint **310**（原 307）；contracts 102；build:check 27 |
| 浏览器探针 | 新增 `_probe87` **39/0**（真实 Edge + mock-llm `/__log` 对照）；回归 `_probe32` / `_probe31` / `_probe23` / `_probe30` / `_probe33`（23 的 `ctx=false`、30 的 `offTools=false` 在 `858df3c` 基线 worktree 复跑结果一致 → 既有探针问题，非本轮引入） |
| 新增运行时依赖 | 无 |

---

## 2. 任务书逐条对照

### 2.1 任务 7.1 · 区分三种 AI 使用模式

| 模式 | 本轮怎么落地 | 验证 |
|---|---|---|
| **普通对话** | `buildChatContext()` 在「没有选段、没有章节正文」时 `mode:'chat'` → 模式徽标「普通对话」、上下文徽标「仅书名/元信息」；system prompt 的【本轮上下文】写明「本轮没有附带正文片段」；payload 只含元信息（书名/作者/当前章节名与序号/目录 ≤80 条）+ 历史 + 问题 + `read_chapter` 工具定义，**不含章节正文** | probe87 B：system 不含章节正文样本；`toolNames === 'read_chapter'`；`ctx.mode === 'chat'`；DOM `.ai-msg-ctx` 含「仅书名/元信息」「普通对话」 |
| **当前内容辅助** | 选中段落 → `buildChatContext({selection})` → `mode:'content'`、徽标「选中段落 · N 字」；带 context 变量的技能 → `chapterChars` → 徽标「当前章节 · N 字」；user 消息原样带选段 / 当前章节正文（≤6000 字）；system 的【本轮上下文】同步写明字数 | probe87 C（选段原文进了 user 消息，`selectionChars` 一致）；probe87 D（mindmap 技能：user 含章节正文，`chapterChars > 0`） |
| **整本书检索** | **未实现，不宣传**：面板 `<details>` 明写「整本书检索（未实现）」「没有跨章节检索、原文定位和来源展示，也不会把整本书发送给模型」；system prompt 明写「你不具备「整本书检索」能力…不要声称已经阅读或检索了整本书」；UI 无任何「已检索整本书」文案；`chunks` 索引仍只用于书内搜索 | probe87 A6/A7/A8：面板文本含「整本书检索」「尚未实现」；`AI_MODE_NOTES.book` 单测；system 段单测 |

### 2.2 任务 7.2 · 上下文徽标与隐私边界

| 要求 | 落地 | 验证 |
|---|---|---|
| AI 对话区域与浮条「问 AI」都有清楚、简洁的上下文徽标与提示 | 对话区 `#aiCtxPanel`（每轮实时徽标 + 每条消息徽标）+ 浮条 `.selbar-ctx` 提示 + 「问 AI」按钮 title + 标注弹窗 title + 陪读面板一行 | probe87 A/C/D/E/F |
| 隐私提示（建议文案） | `AI_PRIVACY_NOTE` 原文 = 「本地数据不会自动上传。发送 AI 请求时，本轮输入及主动选择的上下文将发送到你配置的模型服务。请根据实际使用的模型服务了解其数据处理政策。」；显示在 AI 面板 `.ai-ctx-privacy`；浮条按钮 title 同文 | 单测 `AI_PRIVACY_NOTE` 含三个关键短语；probe87 A3/F3 |
| 当前模型服务商 + 模型名 | `modelInfo(chat)` → `providerLabel(baseUrl)`（DeepSeek / OpenAI / OpenRouter / 本地模型 / 未知主机原样 host）+ 模型名；面板显示「模型：本地模型 · mock-chat」；浮条 hint 同显 | probe87 A2/F2；单测 12 条 provider/model |
| 本轮上下文徽标（仅书名/元信息、选中段落、当前章节） | `buildChatContext().badges`：`仅书名/元信息`（无正文时）或 `书名/元信息`；`选中段落 · N 字`；`当前章节 · N 字`；每条带 detail（title 提示） | 单测 keys/text 断言；probe87 B5/C5/D4 |
| 是否使用联网搜索或网页抓取 | 徽标 `联网搜索：开` / `联网搜索：关`；detail 说明开=提供 web_search / web_fetch 工具、关=未提供；`ctx.webEnabled` 与 tools 构造同源 | probe87 E：web on → `toolNames` 含 web_search+web_fetch，徽标开；off → 关；单测 |
| UI 与真实 payload 一致 | 同一份 `ctx` 生成 prompt 段 + UI；`sendQuestion` 返回 `context`；探针直接读 mock-llm `/__log` 的真实请求做断言（不是只查 UI 文本） | probe87 B–E |
| 不宣传没实现的隐私保护，不笼统承诺「所有数据都不离开本机」 | 隐私文案用建议原文（「发送 AI 请求时…将发送到你配置的模型服务」）；没有「数据不会离开本机」类表述；把旧的不实文案（「首次提问前会提示 N 段」）删掉 | 全文搜索 + probe87 A3 |

---

## 3. 技术方案

### 3.1 `assets/js/lib/aiContext.js`（新增，纯函数）

```js
export const AI_PRIVACY_NOTE = '本地数据不会自动上传。……请根据实际使用的模型服务了解其数据处理政策。';
export const AI_MODE_LABELS = { chat: '普通对话', content: '当前内容辅助', book: '整本书检索' };
export const AI_MODE_NOTES = { chat: '…只附带…元信息…不含正文…read_chapter…', content: '…选中段落…当前章节…', book: '…尚未实现…' };
export const AI_CHAPTER_LIMIT = 6000;
providerLabel(baseUrl) → 'DeepSeek' | '本地模型' | host | '未配置模型服务' | '自定义端点'
modelInfo(chat) → { provider, model, label: '本地模型 · mock-chat' }
buildChatContext({ selection, chapterChars, webEnabled }) → {
  mode: 'chat'|'content', modeLabel, badges:[{key,text,detail}], hasSelection, selectionChars, chapterChars, webEnabled
}
contextPromptSection(ctx) → system prompt 里的【本轮上下文】段
```

- 徽标顺序：`selection` → `chapter` → `meta` → `web`；无选段无章节时 `meta.text = '仅书名/元信息'`，有上下文时改称 `书名/元信息`（元信息始终发送）。
- `badges[].detail` 用于 `title` 提示（如「选中的文字会原样随本轮用户消息发送给模型」）。
- 负数 / 非数字 `chapterChars` 归 0；无副作用、不读 state / DOM，可 node 直接单测。

### 3.2 `sendQuestion`（`assets/js/views/library/ai.js`）

- 先算 `needCtx` / `context = needCtx ? await chapterText() : ''`，再 `const ctx = buildChatContext({ selection, chapterChars: context.length, webEnabled })`；
- 在 system prompt 的元信息之后插入 `${contextPromptSection(ctx)}`：
  - 「始终附带：书名、作者、当前章节名与序号、目录摘要（最多 80 条）等元信息。」
  - 有选段：`用户本轮选中的段落（N 字）已附在用户消息里。`；有章节：`当前章节正文（N 字）已附在用户消息里。`
  - 都没有：`本轮没有附带正文片段（仅元信息 + 你的问题 + 最近的历史消息）。`
  - `联网搜索：已开启（可用 web_search / web_fetch）` / `已关闭`
  - `你不具备「整本书检索」能力……不要声称已经阅读或检索了整本书；需要某章原文时用 read_chapter 按章读取（每次最多 6000 字）。`
- `onMeta`（两处）与返回值都带 `context: ctx`；`aiPane.askAI` 把 `context` 写到本轮 `userMsg.context` / `aiMsg.context`（存进 `state.chat`，随会话持久化）。
- 保留 probe32 依赖的原句（「三层来源」「可能过期」「web_fetch」「不要为了显得严谨」）；把「用户给的上下文（选中的文字、当前章节、粘贴的文本）」改成「本轮用户消息里实际附带的上下文（见上方【本轮上下文】）」（删除不存在的「粘贴的文本」）。
- `CHAPTER_LIMIT = AI_CHAPTER_LIMIT`（同源 6000）。

### 3.3 UI

- `aiPaneHTML()`：`linkline` 之后插入 `aiContextPanelHTML()`（`#aiCtxPanel`）；`refreshAiContextPanel()` 重画（`events.js` 的 ask-sel 设置 `state.__pendingSelection` 后、`aiPane` 的 chat-send 发送后调用）。
  - 徽标基于 `pendingChatContext()` = `buildChatContext({ selection: state.__pendingSelection || '', chapterChars: 0, webEnabled: settings.get().webSearch?.enabled })` → 选段后立即从「仅书名/元信息 / 普通对话」变「选中段落 · N 字 / 当前内容辅助」。
- `renderChat()`：user 消息在正文后渲染 `contextBadgesHTML(m.context, 'ai-msg-ctx')`（旧会话消息无 context → 不显示）。
- 浮条（`reader/annotations.js` 的 `onDocMouseup`）：`<span class="selbar-ctx">将发送：选中段落 N 字 · 本地模型 · mock-chat</span>`，`ask-sel` 按钮 `title` 带隐私提示；`onShowAnnotation` 的「问 AI 这段」加 title。
- 陪读（`companionUI.js`）：`companionHTML()` 包一层 `.companion-page`，底部一行 `.companion-ctx`「本轮上下文：当前章节节选 · <模型> · 不联网」（title=隐私提示）。CSS 调整 `.companion-wrap` 为 flex 填充，不改其它布局。
- CSS（`library.css`）：`.ai-ctx-panel` / `.ai-ctx-badge(.on)` / `.ai-ctx-privacy` / `.ai-ctx-modes` / `.ai-msg-ctx` / `.selbar-ctx` / `.companion-page` / `.companion-ctx`（全部用主题变量，深浅色自动跟随）。

### 3.4 与任务书「现状不符」的差异说明（以代码为准）

- 任务书说「模式一：普通对话」；本项目的对话一直是 **Agent 模式**：`tools` 永远带 `read_chapter`，模型可自行决定读某一章（每次 ≤6000 字，最多 4 轮），联网开关另算。**本轮没有改行为**，而是在模式说明里如实写清：「普通对话：只附带元信息 + 你的问题；不含正文。模型可按需调用 read_chapter 读取某一章」。不把它称作「整本书检索」。
- 「整本书检索」任务书要求只有真正实现跨章节检索、原文定位、来源展示后才能宣传 —— 当前没有实现：本轮只加「未实现」标注与 system 约束，**不实现该功能**（也不把 chunks 索引接入 AI）。
- 任务书列举的「`仅书名/元信息`、`选中段落`、`当前章节`」徽标名已原样采用；有上下文时元信息仍随请求发送，所以此时 meta 徽标改称「书名/元信息」以免「仅」字失实。
- 旧设置页文案提到的「首次提问前提示书籍片段 N 段」在代码里并不存在 → 删除并换成真实的隐私提示原文 + 徽标说明。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/lib/aiContext.js`（新） | 隐私文案、三模式文案、provider/model、`buildChatContext`、`contextPromptSection` |
| `assets/js/views/library/ai.js` | import aiContext；`sendQuestion` 用 ctx 生成 prompt 段并回传 `context`；`#aiCtxPanel` / `contextBadgesHTML` / `aiContextPanelHTML` / `refreshAiContextPanel`；renderChat 每轮徽标；设置页隐私文案、`SKILL_VARS.context`、MINDMAP_SYSTEM 文案 |
| `assets/js/views/library/reader/aiPane.js` | `askAI` 把 `context` 写入 userMsg / aiMsg；发送后 `refreshAiContextPanel()`；选段 notice 文案改「本轮附带：选中段落（N 字）」 |
| `assets/js/views/library/reader/events.js` | ask-sel 设置 `state.__pendingSelection` 后 `refreshAiContextPanel()` |
| `assets/js/views/library/reader/annotations.js` | 浮条 `.selbar-ctx` 徽标 + ask-sel/ann-ask title 隐私提示 |
| `assets/js/views/library/companionUI.js` | `.companion-page` 包裹 + `.companion-ctx` 一行（模型 / 当前章节节选 / 不联网 / title 隐私提示） |
| `assets/css/library.css` | 阶段 7 的徽标 / 隐私 / 模式说明 / 浮条 hint / 陪读 ctx 样式 |
| `tools/aiContext.test.mjs`（新） | 60 条纯函数单测：隐私文案、三模式名与说明、provider 12 例、modelInfo、默认/选段/章节/两者/联网的徽标、`contextPromptSection` 与 ctx 同源、边界值 |
| `tools/run-tests.mjs` | library 套件加 `tools/aiContext.test.mjs`（486 → 546 断言） |
| `tools/probes/_probe87.html` / `_probe87.js`（新） | 真实浏览器探针：39 条断言（A–F，见 §6.2） |
| `docs/PHASE-7-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 7 完成 / 新基线 / 下一步 |
| `README.md` | 测试数、阶段 7 说明 |

未改：`llmClient.js`（payload 结构没动）、`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`study/companion.js`（陪读请求内容没动）、其它模块 / CSS / 数据格式。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`（2026-12-26）

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **310** 个文件，0 失败（PASS；307 + `aiContext.js` + `aiContext.test.mjs` + `_probe87.js`） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS） |
| `npm test` | **32 个测试文件 / 2161 通过 / 0 失败**（PASS；原 31 / 2101；library 套件 486 → 546） |
| `node tools/aiContext.test.mjs` | **60 通过，0 失败** |

### 5.2 `_probe87`（真实 Edge headless + 临时 `MW_DATA_DIR` + mock-llm 8762）

**39 passed / 0 failed**（首跑 36/3 是探针自己的断言写法：`panelText` 把 `<details>` 里的「选中段落」也算进去了；改成只读 `.ai-ctx-current` 徽标行 / 用全部 system 消息后 39/0；产品代码未改）。断言分组：

- **A 初始面板**：`#aiCtxPanel` 存在；显示 `本地模型 · mock-chat`；隐私提示含「本地数据不会自动上传」「数据处理政策」；默认 `普通对话` + `仅书名/元信息` + `联网搜索：关`；`整本书检索` 与 `尚未实现` 可见；三模式说明齐全。
- **B 普通对话**：system 含 `【本轮上下文`、`本轮没有附带正文片段`；system/user 均不含章节正文样本；`toolNames === 'read_chapter'`；`lastUser.context.mode === 'chat'`，徽标含 `仅书名/元信息` + `联网搜索：关`；DOM `.ai-msg-ctx` 含 `仅书名/元信息` + `普通对话`；`ai-note` 来源标签仍正常。
- **C 选中段落**：设 `state.__pendingSelection` 后 `refreshAiContextPanel()` → 徽标 `选中段落 · N 字` + `当前内容辅助`；发送后真实 user 消息含选段原文、system 有 `用户本轮选中的段落（N 字）`；`selectionChars === N`；发送后面板恢复 `仅书名/元信息`。
- **D 当前章节（mindmap 技能带 context 变量）**：真实 user 消息含章节正文样本；system 有 `当前章节正文（…）`；`chapterChars > 0`；徽标 `当前章节`。
- **E 联网开关**：webSearch.enabled=true → 面板 `联网搜索：开`，真实 `toolNames` 含 `web_search` + `web_fetch`；改回 false → `联网搜索：关`。
- **F 划词浮条**：`#selBar` 可见，文本含 `将发送` + `选中段落` + `mock-chat`；`ask-sel` 的 title 含「本地数据不会自动上传」。

### 5.3 回归探针（同一 mock-llm / 临时 server）

| 探针 | 本轮输出（摘要） | 结论 |
|---|---|---|
| `_probe32` 三层来源 | `P policy=true tools=read_chapter,web_search,web_fetch`；A/B/C/D/E 的 mode 与 notice 与既有语义一致 | 通过（原断言全满足） |
| `_probe31` Agent 工具 | read_chapter 2 轮、web_search、关联网后 tools=read_chapter、不支持工具降级 全部如常 | 通过 |
| `_probe23` 技能/变量 | 与 `858df3c` 基线 worktree 复跑逐项一致（含 `vars … ctx=false` —— 既有，不是本轮引入） | 一致 |
| `_probe30` Agent loop | 与 `858df3c` 基线 worktree 复跑逐项一致（含 `offTools=false` —— 既有 mock 行为，非本轮引入） | 一致 |
| `_probe33` 多轮角色 | A/B/C/D 输出如常（assistant 角色、无 `ai`、回退） | 通过 |

清理：临时 `MW_DATA_DIR`、基线 worktree、`_cdp_*` profile 均已删；无残留 server / mock-llm / Edge 进程。

---

## 6. 行为变化 / 已知限制

**行为变化**
- `state.chat` 的 user / ai 消息多一个 `context` 字段（`{mode, modeLabel, badges, hasSelection, selectionChars, chapterChars, webEnabled}`），随会话保存；旧会话没有 → 不显示徽标（正常）。
- 选中段落时的 notice 文案：`已附带选中的 N 字作为上下文锚点` → `本轮附带：选中段落（N 字）`。
- system prompt 多出【本轮上下文】段（约 5 行）；删去「粘贴的文本」表述；设置页隐私文案改写。其它请求结构 / tools / `mode` 值未变。
- 新增 AI 面板 `#aiCtxPanel` 及徽标样式（占少量高度；`.chat-list` 仍 flex:1 滚动）。

**已知限制**
- 「整本书检索」未实现（本阶段只做到「不宣传」+ prompt 约束）。
- 「普通对话」在本项目里仍是 Agent 模式：`read_chapter` 工具始终可用（模型按需读一章，每次 ≤6000 字）——模式说明已如实写；不是「整本书检索」。
- `#aiCtxPanel` 的「本轮上下文」预览只实时反映 `state.__pendingSelection`（选段）；带 context 变量的技能在点击那一刻直接发请求，所以预览不显示章节徽标，但该轮消息下方会显示真实徽标（`m.context`）。
- 逐请求徽标只覆盖「AI 对话区 + 划词浮条 + 陪读面板」；卡片生成（`generateCards`）仍用当前章节正文但未单独加徽标（不在任务书 7.2 的两个位置内）。
- 陪读评估请求（题目 / 回答 / 要点）的上下文没有单独徽标；陪读面板只写了「当前章节节选 · 模型 · 不联网」。
- 只回归了 5 个 AI 相关探针；未重跑 100+ 历史探针；未做真实公网 / electron-builder 验证。

---

## 7. 阶段 7 验收标准

| 验收标准 | 结论 |
|---|---|
| 用户能够明确区分普通对话、内容辅助和整本书检索 | ✅ 模式徽标 + `<details>` 三模式说明（整本书检索标「未实现」）+ system 约束；probe87 A/C/D 验证 |
| 用户能够理解 AI 请求中哪些内容可能发送给外部服务 | ✅ 隐私提示原文 + 上下文徽标（仅书名/元信息 / 选中段落 / 当前章节）+ 联网开关；probe87 A3/F3 |
| UI 展示的模型、上下文徽标、范围和联网状态与实际请求 payload 一致 | ✅ 同一份 `ctx` 驱动 prompt 与 UI；probe87 直接读 mock-llm `/__log` 的真实请求做断言（B–E） |

**下一步**：阶段 7 完成，可进入阶段 8（桌面端 UI 响应式与交互体验）或用户指定其它。

---

## 8. Git

- 独立提交：`feat(phase-7): AI 上下文徽标 / 隐私提示 / 三种模式（aiContext 纯函数 + AI 面板/浮条徽标 + payload 对齐）`
- 提交范围：`assets/js/lib/aiContext.js`（新）、`assets/js/views/library/ai.js`、`assets/js/views/library/reader/{aiPane,events,annotations}.js`、`assets/js/views/library/companionUI.js`、`assets/css/library.css`、`tools/aiContext.test.mjs`（新）、`tools/run-tests.mjs`、`tools/probes/_probe87.{html,js}`（新）、`docs/PHASE-7-REPORT-20261226.md`（新）、`docs/HANDOFF-20261226.md`、`README.md`。
