# 第一阶段接口契约（AI 陪读与复习）

> 本文是**分派并行任务的唯一依据**。任何实现与本文冲突时，先改本文再改代码。
> 生成时间：2026-12-04 · 对应方案：《AI陪读与复习功能技术方案》表 6 第一阶段

---

## 0. 已确认的决策（不要改）

| 决策点 | 结论 | 原因 |
|---|---|---|
| 复习页位置 | **图书馆内第 5 个 Tab**，不新增 `#/review` 路由 | 交接文档 4.4：hash 路由只有 `#/home`、`#/library`，模块内切换不走 hash |
| 每日上限 30 张 | **软提示**，不硬拦 | 学习场景硬拦体验差；超限只显示提示，仍可继续 |
| 卡片生成时机 | **手动触发**（章节末按钮），不自动 | 一本 200 章的书自动生成会产生 600–1000 张卡，token 不可控 |
| 备份功能 | **最后做**，本阶段不动 | 用户决定；但新增 store 必须进 `STORES` 常量，备份届时自动覆盖 |
| 本阶段是否调模型 | **不调**。纯存储 + 调度 + 自评 UI | 方案表 6 第一阶段 |

---

## 1. 存储契约（任务 A 实现，任务 C 依赖）

### 1.1 版本与 store

`DB_NAME` 保持 `my-workbench`，版本号 **1 → 2**。

`STORES` 常量扩展为（顺序即导出顺序）：

```js
const STORES = ['books', 'annotations', 'bookmarks', 'sessions', 'skills',
                'chunks', 'meta', 'cards', 'reviewLogs', 'studySessions'];
```

**索引配置必须按 store 分别声明**，不能再沿用「除 books/meta/skills 外一律建 bookId」的统一逻辑（现状见 `storage.js:17`）：

| store | keyPath | 索引 |
|---|---|---|
| cards | id | `bookId`、`due`、`state` |
| reviewLogs | id | `cardId`、`ts` |
| studySessions | id | `bookId`、`startedAt` |

### 1.2 迁移规则

`onupgradeneeded` 中判断 `oldVersion`：

- `oldVersion < 2`：创建三个新 store 及索引，**不动现有 7 个 store 的结构**
- 迁移异常时**保留 v1 数据**，向上抛出可识别的错误，由 UI 提示「只读，可重建」
- 现有 7 个 store 的创建逻辑保持原样，不能因为改造而漏建

### 1.3 字段定义

**cards**（问答卡片）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | UUID 主键 |
| bookId | string | 所属书籍 |
| chapterId | string | 章节 index 或 href |
| chapterTitle | string | 章节标题（复习页展示用，避免每次查书） |
| cfi | string | 原文定位锚点，可空 |
| question | string | 问题，要求一两句话可答 |
| answer | string | 参考答案 |
| keyPoints | string[] | 评分要点列表 |
| excerpt | string | 原文摘录 |
| createdAt | number | 创建时间戳 |
| due | number | 下次到期时间戳 |
| interval | number | 当前间隔天数，初始 0 |
| ease | number | 难度系数，初始 2.5 |
| reps | number | 连续答对次数，初始 0 |
| lapses | number | 遗忘次数，初始 0 |
| state | string | `new` / `learning` / `review` / `suspended`，初始 `new` |
| lastGrade | number | 最近评分，初始 null |

**reviewLogs**（复习记录）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | UUID |
| cardId | string | 关联卡片 |
| ts | number | 复习时间戳 |
| grade | number | 0–5 |
| mode | string | `ai` / `self` |
| latencyMs | number | 作答耗时 |

**studySessions**（学习会话）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | UUID |
| bookId | string | 所属书籍 |
| chapterIds | string[] | 本次覆盖的章节 |
| startedAt | number | 开始时间戳 |
| endedAt | number | 结束时间戳，未结束为 null |
| durationMs | number | 净时长 |
| cardsGenerated | number | 本次生成的卡片数 |

> P1 追加（2026-12-07）：`studySessions` 可选 `kind: 'reading' | 'companion'`；陪读记录可额外带 `questions` / `answers` / `reason`。这是 JSON 记录字段扩展，不改 store 版本。

### 1.4 storage 访问器（任务 A 必须导出这些名字）

```js
// cards
listCards(bookId?)          // bookId 省略则全部
getCard(id)
putCard(rec)
deleteCard(id)
listDueCards(now, limit?)   // 见下：必须用索引范围查，不能全量读出再过滤
countDueCards(now)

// reviewLogs
listReviewLogs(cardId?)
putReviewLog(id)
deleteReviewLog(id)

// studySessions
listStudySessions(bookId?)
putStudySession(rec)
deleteStudySession(id)
```

**`listDueCards` 的实现要求**：使用 `due` 索引 + `IDBKeyRange.upperBound(now)` 查询，再按 `state !== 'suspended'` 过滤、按 `due` 升序、截断到 `limit`。**禁止** `getAll()` 全量读出后 `filter`（卡片上万时会卡主线程，与现有性能问题同源）。

**`countDueCards`** 必须与 `listDueCards` 使用**同一套过滤条件**（排除 `state === 'suspended'`）。

> **实现教训（2026-12-04 实测）**：初版用 `index('due').count(upperBound(now))`，索引 count 无法过滤非键字段，把 suspended 卡片也数了进去，导致「今日待复习 3 张」点进去只有 2 张。已改为游标扫描计数（只计数不取全量记录，仍比 `getAll` 省内存）。

---

## 1.6 实测发现的探针陷阱

写探针验证迁移时，**不要**用不带版本号的 `indexedDB.open('my-workbench')` 先开库——这会先创建一个空的 v1 数据库，之后模块的 v2 升级逻辑就没有机会执行，表现为「version=1、store 数=0」。

正确做法：先 `await storage.listBooks()` 让模块自己完成迁移，再开库检查。

### 1.5 清理规则

`data.removeBook(id)` 需级联删除该书的所有 cards、reviewLogs、studySessions，否则删书后卡片成为孤儿。**任务 A 只提供 storage 层函数，级联逻辑由任务 D 在 `state.js` 的 `data.removeBook` 里接入。**

---

## 2. 调度契约（任务 B 实现，任务 C 依赖）

`assets/js/views/library/study/scheduler.js`，**纯函数，无副作用，不碰 storage**。

```js
// 返回新对象，不修改入参
export function schedule(card, grade, now = Date.now())

// grade: 0-5 整数
// 返回 { ...card, ease, interval, reps, lapses, due, state, lastGrade }
```

规则（严格照方案 4.3）：

```
ease = max(1.3, ease + (0.1 - (5-grade) * (0.08 + (5-grade) * 0.02)))
if grade < 3:  reps = 0; interval = 1; lapses += 1; state = 'learning'
else:          reps += 1
               interval = reps === 1 ? 1 : reps === 2 ? 6 : round(interval * ease)
               state = 'review'
due = now + interval * 86400000
```

**边界要求**：

- `grade` 传入非整数或越界时，钳到 `[0,5]` 的整数
- `ease` 下限 1.3，不设上限
- `interval` 必须是正整数，最小 1
- 首次调度（`reps=0, interval=0`）走 `grade>=3` 分支时 `reps=1 → interval=1`，不能出现 `interval=0`

另需导出：

```js
export const GRADE = { AGAIN: 0, HARD: 2, GOOD: 4, EASY: 5 };  // 自评四档映射
export function dueLabel(due, now)  // '今天' / '明天' / 'N 天后'，用于 UI
```

---

## 3. UI 契约（任务 C 实现）

### 3.1 位置

- `index.js` 的 `TABS` 增加 `['review', '复习']`
- `redraw()` 增加 `else if (state.screen === 'review') mountReview(body)`
- 新文件 `assets/js/views/library/review.js`，导出 `mountReview(root)`
- **不要**新增 hash 路由，**不要**改 `app.js` 的 `views` 映射

### 3.2 自评模式交互（本阶段唯一模式）

1. 进入 Tab 后查到期卡片，无卡片时显示空状态（引导去阅读）
2. 逐张展示：`question` 优先，`excerpt` 作语境提示（可折叠）
3. 用户心中作答后点「显示答案」→ 展开 `answer` 与 `keyPoints`
4. 四档自评按钮：重来 / 困难 / 良好 / 容易，映射 `GRADE.AGAIN/HARD/GOOD/EASY`
5. 评分后：`schedule()` 更新卡片 → `putCard` → 写 `reviewLog`（`mode:'self'`）→ 下一张
6. 队列结束显示：完成数、正确率（grade>=3 占比）、明日预计复习量
7. 顶部显示「今日待复习 N 张」，超过 30 张时附软提示文案，**不禁止继续**

### 3.3 事件

派发 `wb:cards-changed`（新增/修改卡片后）、`wb:review-due`（`detail: { count }`）。
监听 `wb:data-restored` 清缓存。

### 3.4 样式

加到 `assets/css/library.css`，类名前缀 `review-`，只用主题变量（`--surface`、`--border`、`--text`、`--accent` 等），**不写死颜色**，保证 15 套主题都能用。

---

## 4. 文件归属（避免并行冲突）

| 任务 | 独占文件 | 禁止触碰 |
|---|---|---|
| A | `assets/js/lib/storage.js` | 其他全部 |
| B | `assets/js/views/library/study/scheduler.js`（新建） | 其他全部 |
| C | `assets/js/views/library/review.js`（新建）、`assets/css/library.css`（仅追加 review- 段） | `index.js`、`storage.js`、`scheduler.js` |
| D | `index.js`、`state.js`、文档 | — |

**任务 C 不得修改 `index.js`**：Tab 注册与 `mountReview` 接线由任务 D 统一做，避免与 D 冲突。

---

## 5. 硬约束（违反即返工）

1. 业务代码**禁止出现** `indexedDB`、`dexie`、`file://`、绝对路径（交接文档 4.2）
2. 新增 store **必须**同时改：`STORES` 常量、`openDB()` 索引配置、storage 访问器。漏一处备份就会静默丢数据
3. 注释只写「为什么」，不写「做了什么」；界面与注释用中文
4. 不改 `backupProvider.js`（本阶段不动备份）
5. 不改 `llmClient.js`（本阶段不调模型）
6. 不引入任何依赖，保持零依赖
7. 每个新文件写完用 `node --check` 验证（ESM 项目无 `type:module`，需复制成 `.mjs` 再检查）

---

## 6. 验证方式

- 任务 B：自带单元测试 `study/scheduler.test.mjs`，用 `node` 直接跑，覆盖 grade 0/3/4/5、连续答对、答错重置、ease 下限
- 任务 A + C + D：写探针 `tools/probes/_probe39.js`，验证迁移后三个 store 可读写、`listDueCards` 走索引、复习页渲染与评分落库
- 全部通过后跑 `_probe38`、`_probe35` 确认无回归
