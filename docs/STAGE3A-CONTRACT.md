# 第三阶段 A 接口契约（AI 陪读）

> 承接 `STAGE2-CONTRACT.md`。第二阶段已完成并打标签 `stage2-done`。
> 本阶段做：**章节末主动提问 + 费曼追问**，**不含 CFI 高亮定位**（留给第三阶段 B）。
> 生成时间：2026-12-05

---

## 0. 本阶段决策（用户 2026-12-05 确认）

| 决策点 | 结论 |
|---|---|
| 章节结束判据 | 「翻到下一章 + 上一章进度 > 80%」，**但必须做成可替换策略**（见 1.1） |
| 陪读 UI 位置 | 右侧面板**第三个 Tab「陪读」**（现有：AI 对话 / 笔记） |
| 阶段拆分 | 拆成 A（提问+追问，无 CFI）与 B（CFI 高亮定位） |
| 每日调用上限 | **不加**（用户明确不要） |
| CFI 高亮 | 本阶段**不做**，问题只显示原文摘录 |

---

## 1. 章节结束判定（本阶段最关键的架构点）

### 1.1 必须是可替换策略，不能写死

用户明确要求「保留以后更改判据的冗余」。因此判定逻辑**不得内联在 `reader.js` 的 `onRelocate` 里**，必须抽成独立模块：

`assets/js/views/library/study/chapterEnd.js`

```js
/* 判定策略注册表：新增判据只要加一个函数，不改调用方 */
export const STRATEGIES = {
  nextChapter:  { name: '翻到下一章', check(ctx) },
  progressDone: { name: '本章读完',   check(ctx) },
  scrollBottom: { name: '滚动到底',   check(ctx) },
  dwellTime:    { name: '停留够久',   check(ctx) }
};

/* 主入口：由 reader 在每次 relocate 时调用 */
export function onChapterRelocate(ctx)   // → { ended: boolean, chapterIndex, reason }
```

`ctx` 结构（由 reader 组装，字段固定）：

```js
{
  prevIndex,        // 上一次的章节 index（首次为 null）
  currIndex,        // 本次章节 index
  prevFraction,     // 上一次的整书进度 0-1
  currFraction,     // 本次整书进度 0-1
  prevDwellMs,      // 在上一章停留的毫秒数
  flow,             // 'paginated' | 'scrolled'
  settings          // { trigger: {...}, ... }，见 1.3
}
```

**返回值约定**：
- `ended: true` 时才触发陪读
- `reason` 是策略名，用于日志与去重
- 同一章只触发一次（去重由调用方按 `chapterIndex` 记录）

### 1.2 默认策略（`nextChapter`）的实现

```
ended = prevIndex !== null
     && currIndex > prevIndex            // 向后翻章，不是往前
     && prevFraction > 0.8               // 上一章确实读过，过滤「直接跳章」
```

**为什么要求 `currIndex > prevIndex`**：往回翻（复习前文）不该触发提问。

**为什么要求 `prevFraction > 0.8`**：用户从目录直接跳到第 10 章时，`prevIndex` 是第 9 章但 `prevFraction` 可能只有 0.1，不该认为「读完了第 9 章」。

**注意**：`prevFraction` 是整书进度不是单章进度。单章进度需要额外计算，本阶段先用整书进度近似——**在注释里写明这个近似**，留给第三阶段 B 或后续改进。

### 1.3 配置项（`settings.study.trigger`）

```js
{
  chapterEnd: { enabled: true, count: 3 },   // 章节末提问，数量 2-3
  everyNSections: { enabled: false, n: 8 },  // 每 N 段
  dwellTime: { enabled: false, ms: 90000 },  // 停留超时
  strategy: 'nextChapter'                    // 当前使用的判据，便于将来切换
}
```

`strategy` 字段让用户/未来可以切换判据而不改代码。

### 1.4 本阶段只实现 `nextChapter`

其余三个策略函数**留空壳并写明 TODO**，不要假装实现。这样将来加判据只需填函数体。

---

## 2. 陪读会话（任务 B）

### 2.1 数据存储

**不新增 store**。陪读会话是短生命周期的，存在 `state` 与 `studySessions` 的 `companion` 字段即可。

理由：新增 store 要改 DB 版本、要改备份、要处理迁移，而陪读会话的价值主要在「当下这一章」，跨会话恢复的需求弱。

如果要保留历史，写进 `studySessions` 现有结构（它已有 `chapterIds`、`startedAt`、`durationMs`）。

### 2.2 会话状态机

```
idle → asking（AI 出题中）
     → awaiting（等你作答）
     → assessing（AI 评估中）
     → feedback（显示讲解与遗漏）
     → asking（下一题）或 done（本章结束）
任意状态 → aborted（你切章 / 关闭面板 / 手动中断）
```

状态存 `state.companion = { phase, chapterIndex, questions, current, answers, feedback }`。

**切章时必须重置**：`currIndex` 变化且不是「翻到下一章触发」时，清空 `state.companion`，避免上一章的问题残留在新章节。

### 2.3 三个 Prompt（照方案附录 A）

**A.1 陪读提问**
- 输入：章节标题、小节标题、正文片段（上限 3000 汉字）、最近三轮对话
- 输出 JSON：`{ questions: [{ question, focus, excerpt }] }`
- 要求 2–3 个，围绕核心概念、因果逻辑、可迁移的例子，**避免直接复述原文**

**A.2 费曼评估**
- 输入：用户解释 + 要点清单
- 输出 JSON：`{ hitPoints, missedPoints, feedback, gradeSuggestion }`
- **不要替用户补写完整答案**，feedback 限 120 字

**A.3 复习提问与评分** —— 本阶段不做（属第二阶段已完成部分）

复用 `llmClient.chatJSON()`（第二阶段已实现），不要新写调用逻辑。

### 2.4 上下文上限

方案 3.3：约 3000 汉字。超长章节按段落窗口切分，逐窗口提问，**不整章送入模型**。

本阶段简化：取当前章正文的前 3000 字 + 当前段落前后各 1–2 段。**在注释里写明这是简化**。

---

## 3. UI（任务 C）

### 3.1 右侧第三个 Tab

`reader.js` 的 `renderPanes()` 里：
```js
paneHead([['ai', 'AI 对话'], ['companion', '陪读'], ['notes', '笔记']], state.rightTab)
```
`state.rightTab` 新增合法值 `'companion'`。

### 3.2 陪读面板内容

按状态机渲染：
- `idle`：显示「读完这一章后，我会问你几个问题」，若有可手动触发的按钮「现在问我」
- `asking`：显示 spinner「正在准备问题…」
- `awaiting`：显示问题 + 输入框 + 「提交」按钮；顶部显示「第 1 / 3 题」
- `assessing`：spinner「正在评估…」
- `feedback`：显示命中要点（绿）、遗漏要点（红）、讲解、按钮「下一题」/「结束」
- `done`：显示本次完成情况

**必须支持手动中断**：任何阶段都能点「结束陪读」。

### 3.3 样式

`library.css` 末尾追加 `companion-` 前缀，只用主题变量。

---

## 4. 文件归属

| 任务 | 独占文件 |
|---|---|
| A | `assets/js/views/library/study/chapterEnd.js`（新建）、`assets/js/lib/settings.js`（加 study 默认配置） |
| B | `assets/js/views/library/study/companion.js`（新建） |
| C | `assets/js/views/library/companionUI.js`（新建）、`assets/css/library.css`（仅追加 `companion-` 段） |
| D | `assets/js/views/library/reader.js`、`assets/js/views/library/state.js`、`assets/js/views/library/index.js`、文档 |

**B 不得改 reader.js**（接线由 D 做）。**C 不得改 reader.js**（Tab 注册由 D 做）。

---

## 5. 硬约束

1. 业务代码禁止 `indexedDB` / `dexie` / `file://` / 绝对路径
2. 中文注释，只写「为什么」
3. 零依赖
4. 所有模型返回的文本、用户输入必须 `esc()` 转义
5. 样式只用主题变量
6. **章节结束判定不得写死在 reader.js**，必须走 `chapterEnd.js` 的策略表
7. 本阶段不调 `overlayer`、不碰 CFI 定位
8. 不破坏既有探针（probe35/38/39/39a/39b/40/41）

---

## 6. 验证

- `_probe42`：章节结束策略（翻章触发 / 往回翻不触发 / 跳章不触发 / 同章只触发一次 / 切换策略生效）
- `_probe43`：陪读会话状态机（出题 → 作答 → 评估 → 反馈 → 下一题 → 结束 / 中断 / 切章重置）
- 回归：probe39 / 40 / 41 / 35 / 38
