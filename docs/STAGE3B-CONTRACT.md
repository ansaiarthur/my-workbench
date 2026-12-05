# 第三阶段 B 接口契约（CFI 高亮定位）

> 承接 `STAGE3A-CONTRACT.md`。第三阶段 A 已完成并打标签 `stage3a-done`。
> 本阶段做：**把陪读问题锚定到原文段落，支持点击跳回并高亮**。
> 生成时间：2026-12-05

---

## 0. 前置实验结论（已实测，是本阶段设计依据）

探针 `_probe44` 用 96 个用例测了「摘录 → 正文定位」的成功率：

| 用例类型 | 成功率 |
|---|---|
| 原样 / 加省略号 / 去尾标点 / 换引号 | 8/8 |
| 半句前缀 / 截断尾部 | 8/8 |
| 改同义词（的→之、是→为） | 8/8 |
| 掺入改写（中间插「大意如此」）/ 跨句拼接 / 只改开头 | 8/8 |
| **完全编造**（原文不存在） | **0/8** |
| **倒序** | **0/8** |

**结论**：
1. 模型正常摘录的定位率接近 100%，方案可行
2. 失败集中在「原文里根本没有这段话」，必须显式处理，不能假装成功
3. **模糊匹配不能用字符计数**：中文里「夜晚的灯下最适合记事」与它的倒序字符完全相同，纯计数会给出 1.0 的错误高分。必须用「最长公共连续片段」占比，顺序错就断
4. `view.getCFI(index, range)` 能生成 CFI，`view.resolveCFI(cfi)` 能回解，`epubcfi.fromRange` 可用

---

## 1. 定位模块（任务 A）

新建 `assets/js/views/library/study/locate.js`，**纯函数，不碰 DOM、不碰 storage**。

```js
// 在纯文本里定位摘录，返回归一化字符区间
export function locateExcerpt(plainText, excerpt)  // → { start, len, method } | null

// 归一化：去空白、去引号类、去标点
export function normalizeText(s)
```

**三级降级策略**（照实验验证过的顺序）：

1. `exact`：归一化后精确 `indexOf`
2. `prefix`：取摘录前 12 字做前缀查找（模型常多写尾巴或改后半句）
3. `fuzzy`：滑窗 + **最长公共连续片段（LCS）** 占比 ≥ 0.6

**模糊匹配必须用 LCS，不能用字符集合计数**。原因见第 0 节第 3 条——这是实验实测出来的真缺陷，字符计数会把倒序判成满分。

`method` 返回值用于统计与调试：`'exact'` / `'prefix'` / `'fuzzy:0.85'`。

**匹配失败返回 `null`**，不要返回一个勉强的位置。

---

## 2. DOM 映射与 CFI（任务 B）

新建 `assets/js/views/library/study/anchor.js`。

```js
// 把归一化区间映射回 DOM Range，再生成 CFI
export function rangeFromPlainOffset(doc, plainText, start, len)
// → Range | null

// 完整链路：摘录 → CFI
export function cfiFromExcerpt(view, chapterIndex, doc, plainText, excerpt)
// → { cfi, method, range } | null
```

**核心难点：归一化偏移 → 原始 DOM 偏移**。

`plainText` 是归一化后的文本（去掉了空白和标点），而 DOM 里的原始文本含这些字符。映射时：
- 遍历文本节点，累计归一化字符数
- 找到目标区间落在哪个文本节点
- 在节点内逐字符走一遍，跳过被归一化丢弃的字符，换算出原始 offset

**边界要求**：
- 区间跨越多个文本节点时，`setStart` 和 `setEnd` 要分别定位到不同节点（不能假设同一节点）
- 原始 offset 不能越界（`Math.min(node.length, offset)`）
- 找不到时返回 `null`，不抛错

---

## 3. 高亮与跳转（任务 C）

### 3.1 高亮

复用现有的 overlayer 机制（`reader.js` 已有 `onDrawAnnotation`、`onCreateOverlay`）。

**不要**把陪读高亮写进 `annotations` store——它是临时的，不属于用户标注。用一个独立的内存集合：
```js
state.companionMarks = []   // [{ cfi, questionIndex }]
```
渲染时通过 `state.view.addAnnotation({ value: cfi, key: 'b', kind: 'highlight' })` 画出来，但**不落库**。

### 3.2 点击跳转

陪读面板里每个问题旁边加一个「看原文」按钮：
- 有 CFI → `state.view.goTo(cfi)` 跳转，并高亮
- 无 CFI（匹配失败）→ 按钮不显示，或显示为禁用并提示「这段原文没找到」

**匹配失败必须让用户知道**，不能给一个假位置。

### 3.3 章节切换清理

切章时清空 `state.companionMarks` 并移除已画的高亮，避免上一章的高亮残留在新章。

---

## 4. Prompt 调整（任务 D）

`companion.js` 的提问 prompt 里，`excerpt` 字段的要求要加强：

**现状**：要求「从原文里摘一句能支撑答案的话，原样摘录，不要改写」

**要改成**：
- 明确要求**逐字复制原文**，不要改写、不要拼接、不要加省略号
- 长度控制在 15–60 字（太短定位不准，太长容易跨段）
- 如果实在无法确定原文，`excerpt` 留空字符串，**不要编造**

最后一条是关键：**宁可没有摘录，也不要假摘录**。实验证明编造的摘录定位率是 0。

---

## 5. 文件归属

| 任务 | 独占文件 |
|---|---|
| A | `assets/js/views/library/study/locate.js`（新建） |
| B | `assets/js/views/library/study/anchor.js`（新建） |
| C | `assets/js/views/library/companionUI.js`（加「看原文」按钮） |
| D | `assets/js/views/library/study/companion.js`（prompt 调整）、`assets/js/views/library/reader.js`（高亮渲染与跳转接线）、`assets/css/library.css` |

**A 和 B 可以并行**（都是纯函数模块，互不依赖，B 依赖 A 的 `normalizeText` 但可以先按签名写）。
**C 依赖 A+B 完成**。**D 依赖 A+B+C**。

---

## 6. 硬约束

1. 业务代码禁止 `indexedDB` / `dexie` / `file://` / 绝对路径
2. 中文注释，只写「为什么」
3. 零依赖
4. 所有用户可见文本 `esc()` 转义
5. 样式只用主题变量
6. **模糊匹配必须用 LCS**，不能用字符集合计数
7. **匹配失败不能伪造位置**，必须返回 null 并让 UI 体现
8. 陪读高亮**不写库**，不进 `annotations` store
9. 不破坏既有探针（probe35/38/39/40/41/43）

---

## 7. 验证

- `_probe45`：定位模块单测（复用 probe44 的 96 用例，断言各级成功率与失败场景）
- `_probe46`：端到端（陪读出题 → 摘录定位 → 生成 CFI → 点击跳转 → 高亮可见 → 切章清理）
- 回归：probe43 / 41 / 40 / 39 / 35 / 38
