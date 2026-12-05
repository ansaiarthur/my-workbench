# 第四阶段 A 接口契约（卡片管理 + 书内层改造）

> 承接 `STAGE3B-CONTRACT.md`。第三阶段 B 已完成并打标签 `stage3b-done`。
> 本阶段做：**卡片编辑 / 暂停（可恢复）/ 批量操作 / 手动加卡 / 书内层章节分组**。
> **书架视觉改造（封面网格）不在本阶段**，用户已确认分两步。
> 生成时间：2026-12-05

---

## 0. 用户确认的决定（2026-12-05）

| 决策点 | 结论 |
|---|---|
| 编辑后复习进度 | **保留** `interval` / `ease` / `due` / `reps` / `lapses`，只改内容字段 |
| 删除的性质 | **暂停**（`state = 'suspended'`），卡片保留，可恢复。**不是硬删除** |
| 批量操作 | **复选框多选** |
| 状态筛选 chips | **不要**（文档 5.2 那套不做） |
| 手动加卡 | 可以**不属于任何章节**（通用卡片） |
| 阶段划分 | 分两步：本阶段做功能，书架视觉之后做 |

### 0.1 与建议文档的冲突及处置（重要）

用户给的 `复习界面书架化改造建议.md` 有三处与上述决定冲突，**以用户口头决定为准**：

| 冲突点 | 文档说法 | 实际做法 |
|---|---|---|
| 删除 | 5.5.3「删除后不可恢复」 | **暂停，可恢复**。确认弹窗文案必须改写，不能写「不可恢复」 |
| 状态枚举 | 6.1 `learning/reviewing/mastered` | 沿用 SM-2 的 `new/learning/review/suspended`；`mastered` 是**派生展示态**，见 1.3 |
| 评分档位 | 5.4 三档（生疏/模糊/记得） | **保留现有四档**（重来/困难/良好/容易 = GRADE 0/2/4/5） |

---

## 1. 数据层（任务 A）

### 1.1 不新增 store

`cards` 已有 `state` 字段，暂停就是 `state = 'suspended'`，恢复就是回到 `new` / `learning` / `review`。

**恢复时的目标状态怎么定**：按复习历史推断——`reps === 0` 回 `new`；`lastGrade < 3` 回 `learning`；否则回 `review`。

### 1.2 新增字段（可选，不强制迁移）

| 字段 | 类型 | 说明 |
|---|---|---|
| `pausedFrom` | string | 暂停前的 `state`，恢复时优先用它；旧数据没有则按 1.1 推断 |
| `editedAt` | number | 最近编辑时间，用于列表显示「已编辑」 |

旧卡片缺这两个字段时按 undefined 处理，**不要写迁移脚本**。

### 1.3 「已掌握」是派生态，不落库

`mastered` 不写进 `state` 字段，而是展示时计算：

```js
// interval 到 21 天（3 周）视为已掌握。这是 Anki 的常用口径，
// 因为 SM-2 本身没有「掌握」概念，interval 长到一定程度实际就是记住了
function isMastered(card) { return Number(card.interval) >= 21 && card.state !== 'suspended'; }
```

### 1.4 storage 层新增（任务 A 实现）

```js
// 批量改状态，一次事务完成，避免 N 次 put 的延迟
setCardsState(ids, state)        // → { updated: number }
// 按 id 批量取，用于编辑后刷新单张
getCards(ids)                    // → cards[]
```

**实现要求**：
- `setCardsState` 在**同一个事务**里遍历写入，不要 for 循环里每次开事务
- 失败要整体不生效（事务本身保证），返回实际写入数
- 不存在的 id 跳过，不抛错

---

## 2. 卡片管理逻辑（任务 B，纯函数 + 存储编排）

新建 `assets/js/views/library/study/cardManage.js`。

```js
// 编辑：只改内容字段，复习进度原样保留（用户明确要求）
export function applyEdit(card, patch)   // → 新对象
// 暂停 / 恢复
export function pauseCard(card)          // → 新对象，state='suspended', pausedFrom=原state
export function resumeCard(card)         // → 新对象，state=恢复目标
// 手动新建
export function newCard({ bookId, question, answer, keyPoints, excerpt, chapterId, chapterTitle })
// 是否已掌握（派生）
export function isMastered(card)
// 恢复目标状态推断
export function resumeTargetState(card)
```

**`applyEdit` 的字段白名单**（只允许改这些，其余原样返回）：

```
question, answer, keyPoints, excerpt, chapterId, chapterTitle, cfi
```

**绝对不允许**通过编辑改动：`id`、`bookId`、`due`、`interval`、`ease`、`reps`、`lapses`、`state`、`createdAt`。这些是调度状态，改了会破坏 SM-2。

**`newCard` 的默认值**：
- `state: 'new'`、`interval: 0`、`ease: 2.5`、`reps: 0`、`lapses: 0`、`lastGrade: null`
- `due: Date.now()`（立即到期，加完就能复习）
- `generatedBy: 'manual'`
- `chapterId` 允许为空字符串（通用卡片），此时 `chapterTitle` 存 `'通用'`

---

## 3. 书内层改造（任务 C）

`review.js` 的 `renderCardList` 改为**按章节分组**。

### 3.1 分组规则

- 按 `chapterId` 分组，组内按 `due` 升序
- 组间按 `chapterId` 数字升序（章节顺序），空 `chapterId` 的「通用」组排最后
- 组标题：`第 N 章 · 标题` + `本章待复习 M`；「通用」组标题就是「通用」
- 章节名不再在每张卡片上重复

### 3.2 复选框批量操作

- 每张卡左侧一个复选框
- 顶部出现批量工具条（有选中项时才显示）：`已选 N 张` + 操作按钮
- 操作：**暂停** / **恢复** / **全选本章** / **清空选择**
- 批量操作后刷新列表与统计

### 3.3 卡片操作按钮

每张卡右侧：`看答案`（高频，靠前）+ `编辑` + `暂停/恢复`（低频）

**暂停的确认文案**（按用户决定改写）：

```
标题：暂停这张卡片？
正文：暂停后它不会再出现在复习队列里，卡片和复习进度都保留，随时可以在「已暂停」里恢复。
按钮：取消 / 暂停
```

### 3.4 「已暂停」的可见性

暂停的卡片默认**不在主列表显示**。顶部加一个开关：`显示已暂停（N）`，打开后暂停的卡片以灰色显示并带「恢复」按钮。

---

## 4. 表单（任务 C）

新建 / 编辑共用一个模态表单。

| 字段 | 控件 | 必填 | 说明 |
|---|---|---|---|
| 问题 | textarea | 是 | |
| 答案 | textarea | 是 | |
| 要点 | textarea（每行一条） | 否 | 存为 `keyPoints` 数组 |
| 原文摘录 | input | 否 | |
| 所属章节 | select | 否 | 选项来自该书已有章节 + 「通用」；从章节行进入时预选 |

- 校验失败在字段下方红字提示，**不关闭表单**
- 保存成功后 toast + 刷新列表
- 编辑时预填全部字段

---

## 5. 文件归属

| 任务 | 独占文件 |
|---|---|
| A | `assets/js/lib/storage.js` |
| B | `assets/js/views/library/study/cardManage.js`（新建） |
| C | `assets/js/views/library/review.js`、`assets/css/library.css`（仅追加 `card-` 前缀段） |
| D | 集成、探针、文档 |

**C 不得改 storage.js**，**B 不得碰 DOM**。

---

## 6. 硬约束

1. 业务代码禁止 `indexedDB` / `dexie` / `file://` / 绝对路径
2. 中文注释，只写「为什么」
3. 零依赖
4. 所有用户可见文本与卡片内容 `esc()` 转义
5. 样式只用主题变量
6. **编辑绝不能改动调度字段**（due/interval/ease/reps/lapses/state）
7. **暂停不是删除**，文案不能出现「不可恢复」「永久删除」
8. 不破坏既有探针（probe39/40/41/43/46/47/48/49）

---

## 7. 验证

- `_probe50`：cardManage 纯函数（编辑白名单、暂停恢复、新建默认值、isMastered）
- `_probe51`：书内层端到端（章节分组、复选框批量、编辑表单、暂停恢复、手动加卡）
- 回归：probe39 / 40 / 43 / 46 / 47 / 48 / 49
