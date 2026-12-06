# 第六阶段契约 · 随手记模块（已完成 MVP）

> 承接 `STAGE5-CONTRACT.md`。本阶段**新增第二个一级功能模块**：随手记。
> 完成于 2026-12-06 傍晚，标签 `v0.8-notes`。
> 规格来源：`随手记功能规格说明.md`（用户提供）。
> 业务代码 6438 → 7120 行（+682），CSS 1536 → 1733 行（+197）。

---

## 0. 与规格的四处偏差（用户已确认）

规格写于「只有图书馆一个模块」的假设下，与本项目现状有冲突。逐条确认后按下表执行：

| 冲突点 | 规格说法 | 实际做法 | 理由 |
|---|---|---|---|
| 主题基调 | 「对齐夜间·深潭深色主题」「强调色用薄荷绿」 | **跟随全局 16 套主题**，强调色用 `var(--accent)` | 项目有 12 浅 + 3 深主题，默认浅色晨雾。固定深色会和图书馆视觉割裂 |
| 存储实现 | 三种适配器（IndexedDB / FileSystemBrowser / FileSystemNative） | **本期只做 IndexedDBAdapter**，接口按规格 5.1 设计并预留 | File System Access API 只能 Chromium 桌面、需用户手势授权、刷新后权限失效、headless 探针无法自动测。等打包桌面版再做 |
| 备份归属 | （未明确） | **完全独立**：全局「备份与导出」不含便签 | 规格 1.2 要求「数据、界面、搜索互不打通」。独立 DB 让隔离成为结构保证 |
| 搜索 | 只检索自身（4.1-4） | 独立搜索框，**不接入 Ctrl K 全局搜索** | 同上 |

其余 7 个待确认项（规格 10.2）按 MVP 默认执行：要颜色+标签、用弹窗、默认便签墙、做导出不做回收站、不做待办勾选、默认目录名「我的便签」、不限定浏览器。

---

## 1. 存储层设计（最关键的决定）

### 1.1 为什么用独立 IndexedDB

**独立 DB 名 `my-workbench-notes`**，与图书馆的 `my-workbench` 完全分开。

这不是洁癖，是隔离的结构保证：

```js
// 图书馆的 exportAll 遍历自己的 STORES
for (const s of STORES) out.tables[s] = await all(s);
```

如果便签塞进同一个 DB，`STORES` 里加一个 `notes`，备份就会把便签一起导出——**隔离就破了**。独立 DB 让「备份不含便签」变成不可能违反的事实，而不是靠每个调用点记得过滤。

同理，图书馆删书时的级联清理也不会碰到便签。

### 1.2 StorageAdapter 接口（规格 5.1）

`assets/js/lib/noteStore.js` 的结构：

```
IndexedDBAdapter（当前唯一实现）
  ├── init()            打开 DB
  ├── listNotes()       读全部（已排序）
  ├── getNote(id)       读单条
  ├── saveNote(note)    新建/更新
  ├── deleteNote(id)    删除
  ├── info()            存储概况（条数/占用/位置）
  └── changeLocation()  更换位置（IDB 模式明确拒绝）

noteStore（对外门面，视图层只认这个）
  ├── 上述全部
  ├── exportAll(fmt)    md / json
  └── importJSON(text)  导入备份
```

将来加 `FileSystemNativeAdapter` 时，只需实现同样签名并注册到 `ADAPTERS`，**上层视图代码一行不改**。

### 1.3 数据模型

```js
{
  id: string,          // 必填，缺失直接抛错
  title: string,       // 可选，最长 200
  content: string,     // 正文
  color: string,       // 'moss'|'sand'|'slate'|'plum'|'teal'
  tags: string[],      // 去重、去空白、最多 20 个
  pinned: boolean,
  createdAt: string,   // ISO
  updatedAt: string,   // ISO
  fileName: string     // 仅文件目录模式用，IDB 模式留空串保持模型形状一致
}
```

**字段收口放在 `normalizeNote()`**，写入前统一处理：颜色不在白名单降级为 `moss`，标签去重 trim，缺失字段兜底。渲染层不再兜底——那时已经晚了。

### 1.4 排序规则

```
置顶在前 → 其余按 updatedAt 倒序
```

放在 `noteStore.sortNotes()` 而不是各视图自己排：便签墙、列表、搜索结果是同一套顺序，三处各写一遍迟早出现「搜索里的顺序和墙上不一样」。

---

## 2. 与图书馆的隔离（规格 1.2）

| 维度 | 图书馆 | 随手记 |
|---|---|---|
| IndexedDB | `my-workbench`（v2，10 store） | `my-workbench-notes`（v1，1 store） |
| 备份 | 侧边栏「备份与导出」 | 设置页自己的导出 md/json |
| 搜索 | Ctrl K 全库搜索 | 独立搜索框 |
| 状态 | `views/library/state.js` | 模块内 `view` 对象 |
| 路由 | `#/library` | `#/notes` |

**没有共享任何 store、任何状态对象、任何事件。** 只共用 CSS 变量（主题）。

探针 `_probe58` 有两条断言直接验证这点：

```js
check('library-export-has-no-notes', !('notes' in libExport.tables));
check('notes-db-separate', names.includes('my-workbench-notes'));
```

---

## 3. UI 实现

### 3.1 便签墙用 CSS 多列而不是 grid

```css
.notes-wall { column-count: 4; column-gap: 14px; }
.notes-wall > * { break-inside: avoid; margin-bottom: 14px; }
```

**为什么不用 grid**：便签高度随内容变化，grid 会把同一行高度拉齐，出现大片空白，失去「随手贴」的观感。多列布局天然瀑布流，且不需要 JS 计算位置。

响应式：≥1600 四列 / ≥1200 三列 / ≥768 两列 / 其余单列。

### 3.2 便签底色：色相固定 + 主题变量控制饱和度明度

```css
:root { --note-s: 26%; --note-l: 92%; }
[data-theme="yehang"], [data-theme="moye"], [data-theme="shentan"] { --note-s: 16%; --note-l: 20%; }

.note-card[data-color="moss"] { background: hsl(140 var(--note-s) var(--note-l)); }
```

**为什么不在 JS 里拼 HSL 字符串**：切主题时 JS 拼好的字符串不会更新，深色下会变成刺眼亮块。书架封面踩过同样的坑（交接文档 4.4）。

实测：浅色 `rgb(229,240,233)` → 深色 `rgb(43,59,48)`，亮度 236 → 53。

### 3.3 外壳只建一次，后续只重绘 body

搜索框在 `render()` 里创建。如果每次输入都 `render()`，搜索框会被重建，**焦点和光标位置都会丢**。

所以：`render()` 建外壳，`onInput` 只调 `renderBody()`，带 140ms 防抖。

### 3.4 悬停操作 + 触屏常显

```css
.note-card-ops { opacity: 0; }
.note-card:hover .note-card-ops { opacity: 1; }
@media (hover: none) { .note-card-ops { opacity: 1; } }
```

规格 8-7 要求触屏可达，`@media (hover: none)` 让无悬停设备常显按钮。

---

## 4. 表单与自动保存（规格 6.4）

### 4.1 自动保存的语义

- 输入后 500ms 防抖落盘，底部提示「正在保存…」→「已自动保存」
- **空便签不落盘**：新建后什么都没写就关掉，不应该在墙上留空白卡
- 「取消」的语义是**丢弃本次编辑**（自动保存已经落盘了）：
  - 新建的 → 删掉
  - 编辑的 → 恢复成打开前的样子

`draftIsNew` 标记用来区分这两种情况，落盘成功后置 `false`。

### 4.2 删除 + 撤销（规格 8-8）

删除用 `confirmBox` 二次确认。确认后删除，同时弹一个 5 秒的 Toast 带「撤销」按钮。

撤销 = 把原记录用**原 id** 写回，等于原地恢复。比回收站轻，也不会让「删除」变成假动作。

---

## 5. 测试

### 5.1 探针

| 探针 | 断言 | 覆盖 |
|---|---|---|
| `_probe58` | 56 | 存储 CRUD / 数据规范化 / 排序 / 模块隔离 / 墙⇄列表 / 搜索 / 标签筛选 / 自动保存 / 空便签不落盘 / 删除撤销 / 导出 md+json / 导入回环 / 存储信息 |
| `_probe58b` | 18 | **真实 app.js 路由链路**：侧边栏三入口 / 点导航 → hash → 模块挂载 / 页面标题 / 切走卸载 / 切回重挂 / 主题跟随（深浅底色亮度差） |

`_probe58b` 单独存在的原因：`_probe58` 是直接 `mount()` 模块，绕过了 `app.js` 的路由。项目踩过「测了函数，没测入口」的坑（交接文档 5.5），所以必须验证真实链路。

### 5.2 截图脚本

`tools/cdp-notes-shot.js <prefix> <theme>` —— 一次拍四张（墙/列表/表单/设置），可指定主题。

已拍：`preview-notes-*`（晨雾浅色）、`preview-notes-dark-*`（深潭深色）。

---

## 6. 踩坑记录

### 6.1 内联 `<script type="module">` 被 CSP 静默禁用

`_probe58b.html` 最初把 `import` 写在 HTML 里的内联 script 中，探针完全不执行、输出停在 `start`。

原因：CSP 是 `script-src 'self'`，不含 `'unsafe-inline'`。内联脚本被静默阻止，控制台才有提示。

修法：拆出 `_probe58b-entry.js` 外部文件。

### 6.2 `renderFilter()` 重建胶囊会让缓存的 DOM 引用失效

探针里缓存了 `chips` 数组，点击后 `renderFilter()` 重建整行胶囊，旧引用已从 DOM 摘掉，点击无效。

这是**探针自身的问题**，但也提醒：任何 `renderXxx()` 之后都不能沿用之前的元素引用。

### 6.3 `loadNotes()` 只重绘 body 会让标签列表停留在旧数据

真实 bug（不是探针问题）：`loadNotes` 完成后只调 `renderBody()`，筛选行的标签胶囊和计数依赖 `view.notes`，没有刷新。

表现为：新加带标签的便签后，标签筛选行里看不到新标签。

修法：`loadNotes` 的 `finally` 里同时调 `renderFilter()` 和 `renderBody()`。

---

## 7. 第二轮增强（用户试用后反馈）

用户试用 MVP 后提出四点，其中第 2 点明确要求「保持不变」：

| 需求 | 实现 |
|---|---|
| ① 列数可设 4–7 | 墙按钮**二次点击**弹面板（贴按钮下方），带列数预览 |
| ② 取消语义 | **保持不变**（丢弃本次编辑） |
| ③ 便签可拖拽排序 | 墙与列表都可用；顺序**仅按手动**，不按时间线 |
| ④ 底部回收站 | 拖入即回收 + 自动打 `#已回收` 标签，可恢复 / 彻底删 / 清空 |

### 7.1 数据模型新增两个字段

```js
order: number,        // 手动排序位置，缺失时 MAX_SAFE_INTEGER
recycledAt: string,   // 非空 = 在回收站
```

**为什么 `order` 用数字而不是数组下标快照**：重排时只需改受影响的两条，不用重写全表。

**为什么 `recycledAt` 用时间戳而不是布尔**：以后要做「回收站保留 30 天自动清理」不用再改模型。

### 7.2 排序规则改为「手动优先」

```
置顶 → order 升序 → updatedAt 倒序兜底
```

`updatedAt` 只在 `order` 相同时兜底。没排过序的老数据 `order` 全是 `MAX_SAFE_INTEGER`，此时按时间倒序看着才不怪。

`noteStore.ensureOrder()` 在首次拖拽时把老数据按当前显示顺序补齐编号，否则新拖的位置永远排在它们前面，看起来像没生效。

### 7.3 为什么用 HTML5 draggable 而不是 pointer 事件

便签里有可点击的正文与按钮。pointer 方案要自己区分「点击」与「拖拽」，拖 3px 就变成拖拽会让便签点不开。

HTML5 拖拽自带拖影、自动滚动、跨容器语义。代价是触屏不支持——用 `@media (hover: none)` 降级，移动端本来也不适合拖便签墙。

### 7.4 回收站的设计取舍

**回收 = 打标签 + 记时间，不是真删。** 两者都要有：标签是用户可见的显式标记，`recycledAt` 是内部状态。

**回收站视图里不显示投放区**：避免「把回收站里的东西再拖进回收站」这种无意义操作。

**回收站行的操作按钮常显**，不像主列表那样悬停才出：回收站是低频页面，用户进来就是要做「恢复/彻底删」，藏起来会让人找不到入口。

### 7.5 本轮修的三个真 bug

| bug | 根因 | 修法 |
|---|---|---|
| 列数面板点击完全没反应 | 面板挂在 `document.body` 上，而 `onClick` 监听在 `root` 上，事件不冒泡到 root | 面板单独绑 `click` |
| 恢复后仍停在回收站视图 | `restoreNote` 没清 `view.tag` | 恢复后 `view.tag = ''` |
| **自动保存过的半成品取消不掉** | `persistDraft` 里把 `draftIsNew` 置 `false`，取消时判断不出「这是本次新建的」 | `draftIsNew` 在打开表单时定下，整个会话内不再变 |

第三个最隐蔽：它只在「新建 → 输入 → 等自动保存落盘 → 点取消」这条路径上出现，而这条路径正是最常用的。根因是**把「本次编辑的性质」和「有没有落盘过」混成了一个变量**。

### 7.6 探针

| 探针 | 断言 | 覆盖 |
|---|---|---|
| `_probe59` | 53 | 列数面板（二次点击/4–7/预览/持久化/范围夹取）、拖拽（墙+列表/持久化/**手动顺序胜过时间**）、回收站（拖入/标签/恢复/彻底删/清空）、取消语义回归 |

拖拽用合成的 `DragEvent` + 手造 `dataTransfer`（浏览器原生拖拽才有，合成事件没有，而代码里会调 `setData`）。

---

## 8. 未做（下一阶段候选）

按规格 4.2 增强功能与 5.1 适配器清单，以下明确留到后续：

| 项 | 为什么留后 |
|---|---|
| `FileSystemBrowserAdapter` | 只能 Chromium 桌面、需手势授权、刷新后权限失效、探针无法自动测 |
| `FileSystemNativeAdapter` | 需先打包桌面应用 |
| 回收站 | 当前用「删除 + 5 秒撤销」，够用 |
| 待办勾选 | 用户确认首版不做，保持纯笔记 |
| 时间线/按日期分组 | 便签墙 + 相对时间已能表达，等用户反馈 |
| 颜色/标签之外的分类 | 规格明确「不做多级分类」 |

---

## 9. 硬约束（后续开发必须遵守）

1. **便签存独立 DB `my-workbench-notes`** —— 塞进主 DB 会让图书馆备份把便签一起导出，隔离破掉。
2. **颜色只存 key，色值交给 CSS** —— JS 拼色值在切主题时不会更新。
3. **`renderFilter()` 之后不能沿用旧 DOM 引用**。
4. **`loadNotes()` 必须同时刷新 filter 与 body** —— 否则标签列表停在旧数据。
5. **搜索框不重建** —— 每次输入只重绘 body，否则焦点丢失。
6. **空便签不落盘** —— 避免便签墙上出现空白卡。
7. **探针 HTML 里不能写内联 `<script>`** —— CSP `script-src 'self'` 会静默禁用。
8. **挂在 `document.body` 上的浮层要自己绑事件** —— 事件不冒泡到 `root` 上的监听器。
9. **`draftIsNew` 描述「本次编辑的性质」，不是「有没有落盘」** —— 两者混用会让取消删不掉半成品。
10. **排序只认 `order`** —— 用户要求「仅以手动拖拽为主，不按时间线」；`updatedAt` 只作同序兜底。
