# 第二阶段接口契约（AI 陪读与复习）

> 承接 `STAGE1-CONTRACT.md`。第一阶段已完成并打标签 `stage1-done`。
> 本阶段做：**章节末卡片生成 + 按书归总的复习文件夹 + AI 提问式复习**。
> 生成时间：2026-12-05

---

## 0. 本阶段的三个新决策（用户 2026-12-05 确认）

| 决策点 | 结论 | 说明 |
|---|---|---|
| 卡片生成入口 | **阅读器工具栏** | 不做右侧面板入口，避免与 AI 对话 Tab 混在一起 |
| 复习页组织方式 | **按书归总**，每本书一个「文件夹」 | 打开某本书的文件夹，看到的全是这本书的卡片 |
| 全局复习 | 保留，作为文件夹列表之外的入口 | 跨书混合复习仍然有用（考前突击、每日通勤） |

### 0.1 「按书归总」的具体含义

复习 Tab 的**首屏改为书籍文件夹列表**，每本书显示：书名、卡片总数、待复习数、最近复习时间。点进去才是这本书的卡片队列。

这改变了第一阶段的交互模型（原来是直接进入全局待复习队列）。第一阶段实现保留为「全部书籍」这个特殊入口。

```
复习 Tab
├── 文件夹列表（首屏）
│   ├── 《书名 A》 12 张 · 今日待复习 3 张 · 上次复习 2 天前   [复习] [看全部卡片]
│   ├── 《书名 B》  8 张 · 今日待复习 0 张
│   └── 全部书籍（跨书混合）          → 第一阶段的全局队列
└── 点进某本书后
    ├── 卡片列表（问题 + 章节 + 状态 + 下次到期）
    └── 开始复习（只复习这本书的到期卡）
```

---

## 1. 存储扩展（任务 A）

### 1.1 新增查询（追加到 `storage`）

```js
// 按书统计卡片，用于文件夹列表。返回 Map 或数组，由实现决定，但必须一次查询完成
listCardsByBook()          // → [{ bookId, total, dueCount, lastReviewedAt }]

// 按书取卡片（含未到期的），用于「看全部卡片」
listCards(bookId)          // 已有，复用

// 按书的到期卡片（文件夹内复习用）
listDueCardsByBook(bookId, now, limit?)
countDueCardsByBook(bookId, now)
```

**实现要求**：

- `listCardsByBook` 遍历 `cards` 全表一次即可（书数量远小于卡片数），在内存里聚合。**不要**为每本书单独查一次索引（N+1 查询）。
- `listDueCardsByBook` 用 `bookId` 索引取出该书的卡片，再按 `due <= now` 过滤排序。**不要**用 `due` 索引扫描全表再筛 bookId（那样书越多越慢）。
- `countDueCardsByBook` 同理，基于 `listDueCardsByBook` 的长度，**不要**新开索引。

### 1.2 cards 字段追加

| 字段 | 类型 | 说明 |
|---|---|---|
| generatedBy | string | `manual` / `ai`，标记卡片来源，便于将来区分质量 |
| updatedAt | number | 最近修改时间（评分、编辑都会更新） |

旧卡片没有这两个字段时按 `manual` / `createdAt` 兜底，**不要**做数据迁移脚本。

---

## 2. 卡片生成（任务 B）

### 2.1 入口

阅读器工具栏加一个按钮（`data-act="gen-cards"`），位置在「AI」按钮左侧。点击后：

1. 若模型未配置 → 提示去设置，不弹窗
2. 若当前章节已生成过卡片（按 `bookId + chapterId` 判断）→ 弹确认框「这一章已有 N 张卡片，继续生成会追加」
3. 弹出生成中状态（可用 toast + 禁用按钮），调模型
4. 成功后写入 cards，派发 `wb:cards-changed`，toast 提示「生成了 N 张卡片」
5. 失败按 `LLMError.kind` 给中文提示

### 2.2 上下文

- 章节正文：复用 `ai.js` 的 `readChapterTool({ index })`，**不要重复实现章节读取**
- 上限：`CHAPTER_LIMIT`（6000 字），超长章节截断并在 prompt 里说明「以下为节选」
- 携带书名、章节标题、已生成卡片的问题列表（避免重复出题）

### 2.3 输出结构

```json
{ "cards": [
  { "question": "一两句话可答的问题",
    "answer": "参考答案",
    "keyPoints": ["要点1", "要点2"],
    "excerpt": "原文摘录一句",
    "cfiHint": "可选，原文定位提示" }
] }
```

数量：3–5 张。要求模型只输出 JSON。

### 2.4 llmClient 扩展（任务 B）

在 `lib/llmClient.js` 新增：

```js
async chatJSON({ messages, schemaHint, signal, temperature })
// → { data, raw }   data 是解析后的对象，raw 是原始文本（解析失败时用于排错）
```

要求：
- 优先用 `tools` + `tool_choice` 强制结构化（复用现有 `stream()` 的 toolCalls 解析）
- 模型不支持工具时**自动回退**：改用提示词要求只输出 JSON，从文本里提取 ```json 块或第一个 `{...}`
- 解析失败重试一次，仍失败抛 `LLMError('模型返回的内容不是有效 JSON', 'json')`
- **不新增网络出口**，复用 `streamOnce` 的链路

### 2.5 Mock 场景（任务 B）

`tools/mock-llm.js` 新增 `card-gen-mock`：返回合法的卡片 JSON；再新增 `card-gen-bad`：返回无法解析的文本，用于验证重试与报错。

---

## 3. 复习页改造（任务 C）

### 3.1 两种视图

`review.js` 内部用 `view` 状态区分：`'folders'`（首屏）与 `'cards'`（书内队列）。

```js
let view = 'folders';   // folders | cards
let activeBookId = null; // view==='cards' 时有效，null 表示「全部书籍」
```

### 3.2 文件夹列表（首屏）

每行显示：书名（从 `storage.getBook` 取，书已删除时显示「已删除的书」）、卡片总数、今日待复习数、上次复习时间（从 `reviewLogs` 取最近一条，没有则显示「还没复习过」）。

操作：
- 「复习」→ 进入该书队列（只取到期卡）
- 「看全部卡片」→ 进入该书全部卡片列表（含未到期，显示下次到期时间）
- 顶部保留「全部书籍」入口 → 第一阶段的全局队列

空状态：一张卡都没有时，提示「在阅读器里读完一章后，点工具栏的『生成卡片』」。

### 3.3 书内卡片列表

显示问题、章节标题、状态（新卡/学习中/复习中/已暂停）、下次到期。可点开看答案。此列表**只读展示**，本阶段不做编辑/删除（留到后续）。

### 3.4 书内复习

复用第一阶段的卡片队列 UI 与评分逻辑，区别是队列来源改为 `listDueCardsByBook(activeBookId, now)`。

**评分逻辑不要复制粘贴**：把第一阶段的 `applyGrade` 抽成可复用的函数，两个入口共用。

---

## 4. 文件归属

| 任务 | 独占文件 |
|---|---|
| A | `assets/js/lib/storage.js` |
| B | `assets/js/lib/llmClient.js`、`assets/js/views/library/study/cardGen.js`（新建）、`tools/mock-llm.js` |
| C | `assets/js/views/library/review.js`、`assets/css/library.css`（仅追加 `review-` 段） |
| D | `assets/js/views/library/reader.js`（工具栏按钮）、`assets/js/views/library/index.js`、文档 |

**任务 B 不得修改 `reader.js`**（工具栏按钮由 D 接），**任务 C 不得修改 `storage.js`**（接口由 A 提供）。

---

## 5. 硬约束

1. 业务代码禁止 `indexedDB` / `dexie` / `file://` / 绝对路径
2. 所有用户可见文本中文；注释只写「为什么」
3. 零依赖，不引入任何库
4. 所有来自卡片/书籍的文本必须 `esc()` 转义
5. 样式只用主题变量，不写死颜色
6. 不破坏第一阶段已通过的探针（probe39/39a/39b）
7. 卡片生成必须手动触发，**不要**在章节切换时自动调用模型

---

## 6. 验证

- `_probe40`：文件夹列表聚合正确、按书过滤正确、书内队列只含该书卡片
- `_probe41`：卡片生成（用 mock）、重复生成提示、解析失败重试、未配置模型提示
- 回归：`_probe39`（全局复习）、`_probe39a`、`_probe39b`、`_probe35`、`_probe38`
