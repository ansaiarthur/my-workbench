# 本会话交接文档 · 阅读排版修复 + 随手记模块

> ⚠️ **这是上一会话的交接。最新进度请看 `docs/SESSION-HANDOFF-20261207.md`（模块化底座 P0–P1）。**
> 本文保留作为阅读排版与随手记模块的历史依据。

> **写给下一个接手开发的 Agent。**
> 本文件覆盖**本会话（2026-12-06 下午 → 傍晚 → 晚上）的改动**，不含项目更早的历史。
> 项目全局背景请先读 `docs/HANDOFF-20261206.md`；逐阶段技术契约见 `docs/STAGE5-CONTRACT.md` 与 `docs/STAGE6-CONTRACT.md`。
>
> | 项 | 值 |
> |---|---|
> | 起点提交 | `2812f94`（文档：项目进度总结） |
> | 已提交终点 | `9785a10`（随手记第二轮增强） |
> | 文档提交 | `f59bdda`（本交接文档） |
> | 第三轮基线 | `v0.8.2-baseline`（`f59bdda`，拖拽推开感改造前） |
> | 本会话提交 | **6 个已提交** + 第三轮改动待提交（见第 10 节） |
> | 新增标签 | `v0.6-typeset` `v0.6.1-toc` `v0.6.2-fold` `v0.7-panel` `v0.8-notes` `v0.8.1-notes-plus` `v0.8.2-baseline` |
> | 分支状态 | `main` 与 `origin/main` 同步（`f59bdda`），第三轮改动在工作区 |
> | 规模变化 | 业务 JS 6089 → **7775** 行（+1686）；CSS 1536 → **1703** 行（+167） |

> ## ⚠️ 有一个曾经的未修复 bug，已于第四轮修复
>
> **拖拽便签时目标卡持续抖动** —— 第四轮重构拖拽时解决（单一决策者 + 占位块 `pointer-events:none` + 布局坐标命中）。
> 完整排查过程：**`docs/BUG-20261206-drag-jitter.md`**（含两次误判）· 复现器：`tools/probes/_probe65.html`（现 6/6 通过）
>
> **教训**：不要只看断言绿了就交付 —— `_probe64` 全绿但用户仍复现，因为探针派发事件的**目标元素**与真实操作不一致。

---

## 0. 一句话概括本会话做了什么

两件事：

1. **修复用户抱怨的「阅读功能做得非常差劲」** —— 查明根因**不是排版代码写得糙，而是一行 CSP 配置把书的整个样式表挡掉了**，外加目录渲染顺序错误。顺带把三栏布局做成可拖、页宽做成三种模式。
2. **新增第二个一级功能「随手记」** —— 独立的本地便签本，与图书馆在数据/搜索/备份上完全隔离，含拖拽排序与回收站。

---

## 1. 六个提交逐条说明

### 1.1 `68cad1a` 排版与目录修复（tag `v0.6-typeset`）

**用户原话**：「我的工作台的阅读功能做的非常差劲，首先是目录做的不完整，正文部分也没有首行缩进，排版也没按照 epub 原文内容排布」

#### 根因一：CSP 缺 `blob:`（这是本会话最重要的发现）

foliate 加载书的样式表时不是把 `<link href="style.css">` 交给浏览器，而是：

1. 读出 CSS 文本
2. 把其中的 `url()` 重写为 `blob:` URL
3. 用 `createURL()` 挂回 `<link>`

书页本身也是 `blob:` 文档，相对路径在里面解析不了，所以这一步无法省略。

原来的 `style-src 'self' 'unsafe-inline'` 不含 `blob:` → **样式表加载失败 → 书里所有排版声明整份丢失**，只剩本项目的主题 CSS。

实测证据（同一本书、同一份代码，只改 CSP）：

| 检测项 | 改前 | 改后 |
|---|---|---|
| 正文 `text-indent` | `0px` | `32px`（正好 2em） |
| `h2` 颜色（书里写 `#03C`） | `rgb(51,49,46)` 主题色 | `rgb(0,51,204)` |
| `h2` 对齐（书里写 center） | `start` | `center` |
| `h2` 字重（书里写 800） | `700` | `800` |

**修法**（`server.js` 第 36/38 行）：

```js
"style-src 'self' 'unsafe-inline' blob:",
"font-src 'self' data: blob:",
```

`font-src` 同理：书用 `@font-face` 内嵌的字体也是 blob: URL。

#### 根因二：目录广度优先拼接

原实现「先列本层全部，再列下一层全部」，而真实 NCX 把子章节嵌在父项内部，导致顺序错乱：

```
错（原）                        对（现）
前言                            前言
第一部分 基础                    第一部分 基础
第二部分 进阶  ← 错位            　第1章 入门
　第1章 入门                    　　1.1 小节甲
　1.1 小节甲                     　　1.2 小节乙
　1.2 小节乙                    　第2章 大众疯狂
　第2章 大众疯狂                 第二部分 进阶
```

改为深度优先 `flattenToc()`，同时补了折叠、当前章高亮、当前章自动滚到可视区中部。

#### 排版语义：改为「尊重原书」（用户选定方案 A）

**靠 CSS 层叠而不是 JS 判断**：书的类选择器（`.calibre2`）特异性高于本项目的元素选择器（`p`），所以：

- 不写 `!important` → 书赢（书的排版优先）
- 书没声明该属性 → 我们的普通声明才生效（正好是「兜底」）
- 用户勾选「强制」→ 加 `!important` 反压

不需要任何 if-else 判断。

#### 顺带修的隐藏 bug：字号基准位置

书的字号几乎都是 em（`.calibre { font-size: 0.875em }`），em 相对父级计算。

基准放 `body` 会被书的 body 规则顶掉 → **字号滑块失灵**。必须放 `html`。

### 1.2 `67df985` 目录交互修正（tag `v0.6.1-toc`）

用户反馈三点，其中第 2 点是**我上一轮引入的 bug**：

| 问题 | 根因 | 修法 |
|---|---|---|
| 子标题显示不全 | 左栏仅 240px，长小节名必然截断 | 每行加原生 `title`，悬停看全文 |
| **读子章节时父章节收不起来** | `renderLeftBody` 每次重绘都调 `expandTocAncestors` 按当前章展开，把用户手动折叠的节点顶回来 | 加 `lastAutoExpandKey`，自动展开只在「当前章变了」时执行一次 |
| 切换字体后正文没变化 | 书的 `.calibre2 { font-family }` 类选择器压过我们的 `body` 元素选择器 | `font-family` 一律 `!important`，并把选择器扩到正文常见容器 |

**为什么用原生 `title` 而不是自绘浮层**：左栏是 `overflow:auto` 的滚动容器，自绘浮层会被裁掉；原生提示不受裁剪影响，也不需要额外 JS。

**字体为什么是例外（始终强制）**：字号/行距/缩进可以「书优先」（那是书的版式设计），但字体是用户在设置面板里主动挑的——选了没反应不叫「尊重原书」，叫功能坏了。这个取舍与 SageRead 一致（它默认 `overrideLayout: false` 但 `overrideFont: true`）。

注意：只写 `body` 不够，书的类规则会盖住继承值，必须扩到：

```css
body, p, li, dd, dt, blockquote, td, th, figcaption, section, article,
div:not(:has(pre)) { font-family: <用户选的> !important; }
pre, code, kbd, samp, tt { font-family: <mono> !important; }
```

代码块保留等宽——那是语义，不是排版偏好。

### 1.3 `9aa28ed` 折叠可见性 + 页宽上限（tag `v0.6.2-fold`）

用户反馈两点：

**① 收起父章节后看不出当前读的是哪一节**

试了两版才定稿（两次都被截图否掉）：

| 方案 | 结果 |
|---|---|
| 左侧竖线 + 三角变色 | 太隐晦 |
| 父章节名后跟 `· 当前章名` | 240px 左栏放不下两个标题，父章节名被挤成「第一部…」 |
| **提示独立成一行小字** ✅ | `↳ 1.1 小节甲`，父章节名完整保留 |

点这一行直接展开（`toc-reveal`）。

**② 页宽上限 900 太窄**

滑块 900 → 1800，并新增「占满可用宽度」开关。

**关键实现约束**：`max-inline-size` 必须是**绝对 px**。因为 foliate 会把它乘进 CSS 变量算网格：

```css
--_max-width: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
```

**百分比会让 `calc` 失效**。「占满」的实现是传一个远大于容器的值（`99999px`），它的网格中间列是 `minmax(0, --_max-width)`、两侧 `1fr`，给足够大的值后中间列自然收敛到容器宽度、两侧归零。

### 1.4 `487e677` 左栏可拖 + 页宽三模式 + 数值实时显示（tag `v0.7-panel`）

用户反馈三点：

**① 左栏也要能拖动改宽** —— 原来只有右栏有把手，左栏写死 240。

新增 `#leftResizer` 与 `ui.leftWidth`（180–420，默认 240），松手落盘。

只在 `open` 态显示把手：图标条（56px）与隐藏态没有可调宽度，留着是「拖了没反应」的假把手。

拖动时临时关掉左栏的 `.16s` 过渡，否则把手跟不上鼠标。

**② 页宽改成百分比**

原来只有 `widthFull` 布尔值，改为 `widthMode: 'pct' | 'px' | 'full'`，默认 `pct` 100%。

`widthPct`（40–100）与 `width`（夹取 **720–1800**，滑块 min 显示 480）两个值都保留，切换单位不互相覆盖。旧 `widthFull: true` 自动迁移为 `'full'`。

**新增 `textAvailWidth()` / `effectiveInlineSize()`**：求正文可用宽度（整行宽 − 左右栏 − 拖拽条）再折算。这样**拖动左右栏时 pct 模式的正文自动跟着变**，不会出现「页宽 1140 但只剩 800 可用」。

**新增 `reflowWidth()`**：只改 `max-inline-size` 一个属性，不重建文档、不重放标注、不重写工具栏，带 60ms 合并。拖拽与窗口缩放走它，`applyLayout()` 只负责参数变更。

为什么分开：`applyLayout` 会触发 `setStyles` 导致文档重排，拖动时每帧都做太重、手感发涩。

**③ 排版面板数值不随拖动更新（bug）**

根因：数值写死在 label 文本里（`字号（17px）`），而 `modal()` 只渲染一次，`input` 事件只改了 `state.layout`、没碰 DOM。

修法：每个 label 里放独立的 `<b id="layXxxVal">`，`syncLayVals()` 统一刷新。

页宽那行同时显示百分比、折算 px 与可用宽度：`60% · 约 923px（可用 1539px）`。

### 1.5 `a838043` 新增随手记模块（tag `v0.8-notes`）

按用户提供的《随手记功能规格说明.md》实现第二个一级功能。

**与规格的四处偏差（已逐条与用户确认）**：

| 冲突点 | 规格说法 | 实际做法 | 理由 |
|---|---|---|---|
| 主题基调 | 固定「深潭深色 + 薄荷绿」 | 跟随全局 16 套主题 | 项目有 12 浅 + 3 深，默认浅色晨雾；固定深色会与图书馆视觉割裂 |
| 存储实现 | 三种适配器全做 | 本期只做 `IndexedDBAdapter`，接口按规格 5.1 预留 | File System Access API 只能 Chromium 桌面、需手势授权、刷新后权限失效、headless 探针无法自动测 |
| 备份归属 | 未明确 | **完全独立**，全局备份不含便签 | 规格 1.2 要求「数据互不打通」 |
| 搜索 | 只检索自身 | 独立搜索框，不接入 Ctrl K | 同上 |

其余 7 个待确认项（规格 10.2）按 MVP 默认执行：要颜色+标签、用弹窗、默认便签墙、做导出不做回收站、不做待办勾选、默认目录名「我的便签」、不限定浏览器。

**核心决定：便签存独立 IndexedDB（`my-workbench-notes`）**

这不是洁癖，是隔离的**结构保证**。图书馆的 `exportAll()` 遍历自己的 `STORES`——如果便签塞进同一个 DB 并加进 `STORES`，备份就会把便签一起导出，隔离立刻破掉。独立 DB 让「备份不含便签」变成不可能违反的事实，而不是靠每个调用点记得过滤。

**StorageAdapter 抽象层**（规格 5.1）：`noteStore.js` = `IndexedDBAdapter` + 注册表 + 对外门面。将来加 `FileSystemNativeAdapter` 只需实现同样签名并注册，上层视图代码一行不改。

**三处 UI 取舍**：

| 取舍 | 理由 |
|---|---|
| 便签墙用 CSS 多列而非 grid | 便签高度随内容变，grid 会拉齐行高产生大片空白，失去「随手贴」观感 |
| 颜色只存 key，色值交给 CSS | JS 拼 HSL 字符串在切主题时不会更新（书架封面的同款教训） |
| 外壳只建一次，输入只重绘 body | 每次 `render()` 会重建搜索框，焦点和光标位置都会丢 |

### 1.6 `9785a10` 随手记第二轮增强（tag `v0.8.1-notes-plus`）

用户试用 MVP 后提四点，其中第 2 点「取消语义」**明确要求保持不变**：

| 需求 | 实现 |
|---|---|
| ① 列数可设 4–7 | 墙按钮**二次点击**弹面板（贴按钮下方），带列数预览 |
| ② 取消语义 | **保持不变**（丢弃本次编辑） |
| ③ 便签可拖拽排序 | 墙与列表都可用；顺序**仅按手动**，不按时间线 |
| ④ 底部回收站 | 拖入即回收 + 自动打 `#已回收` 标签，可恢复 / 彻底删 / 清空 |

**数据模型新增两个字段**：

```js
order: number,        // 手动排序位置，缺失时 MAX_SAFE_INTEGER
recycledAt: string,   // 非空 = 在回收站
```

- `order` 用数字而非数组下标快照：重排时只需改受影响的两条。
- `recycledAt` 用时间戳而非布尔：以后做「保留 30 天自动清理」不用改模型。

**排序规则改为「手动优先」**：`置顶 → order 升序 → updatedAt 倒序兜底`。

`ensureOrder()` 在首次拖拽时把老数据按当前显示顺序补齐编号，否则它们全是 `MAX_SAFE_INTEGER`，新拖的位置永远排在后面，看起来像没生效。

**为什么用 HTML5 `draggable` 而不是 pointer 事件**：便签里有可点击的正文与按钮，pointer 方案要自己区分「点击」与「拖拽」，拖 3px 就变成拖拽会让便签点不开。HTML5 拖拽自带拖影、自动滚动、跨容器语义。代价是触屏不支持——用 `@media (hover: none)` 降级。

**回收站的设计取舍**：

- 回收 = 打标签 + 记时间，不是真删。两者都要：标签是用户可见标记，`recycledAt` 是内部状态。
- 回收站视图**不显示投放区**：避免「把回收站里的东西再拖进回收站」这种无意义操作。
- 回收站行的操作按钮**常显**，不像主列表悬停才出：这是低频页面，用户进来就是要做「恢复/彻底删」，藏起来找不到入口。

---

## 2. 本会话修的 5 个真 bug（都有明确根因）

| # | bug | 根因 | 提交 |
|---|---|---|---|
| 1 | 书的排版整份丢失（缩进/居中/字重全失效） | CSP `style-src` 缺 `blob:`，foliate 重写后的样式表 URL 被拦 | `68cad1a` |
| 2 | 目录层级错乱 | 广度优先拼接，子章节被挪到所有父章节之后 | `68cad1a` |
| 3 | 读子章节时父章节收不起来 | 每次重绘都按当前章展开祖先，把用户折叠顶回来 | `67df985` |
| 4 | 切换字体没反应 | 书的类选择器压过 `body` 元素选择器 | `67df985` |
| 5 | 排版面板数值不更新 | 数值写死在 label 文本里，`modal()` 只渲染一次 | `487e677` |

**第二轮随手记又修了 3 个**：

| # | bug | 根因 |
|---|---|---|
| 6 | 列数面板点击完全没反应 | 面板挂在 `document.body` 上，`onClick` 监听在 `root` 上，事件不冒泡到 root |
| 7 | 恢复后仍停在回收站视图 | `restoreNote` 没清 `view.tag` |
| 8 | **自动保存过的半成品取消不掉** | `persistDraft` 把 `draftIsNew` 置 `false`，取消时判断不出「这是本次新建的」 |

第 8 个最隐蔽：只在「新建 → 输入 → 等自动保存落盘 → 点取消」这条路径上出现，而它正是最常用的路径。根因是**把「本次编辑的性质」和「有没有落盘过」混成了一个变量**。

---

## 3. 本会话的 6 次误判（记录以免重犯）

这几次都是「看起来像 A，实际是 B」，值得下一个 Agent 特别警惕。

### 3.1 用 `measureText` 量中文字宽判断字体是否生效

四种字体栈全部得到 `192.0`，差点得出「本机没有这些字体」的错误结论。

**实际是中日韩字形天然全角等宽，宽度无法区分中文字体。**

改用 canvas 绘制后比对像素指纹，才测出四种字体 4/4 完全不同。

**教训**：判断「字体有没有变」只能看 `computedStyle.fontFamily` 或像素，不能看宽度。

### 3.2 截图里正文两侧留白大，疑似页宽失效

实测 2248px 窗口下 `#readerHost` 宽度正好等于 `layout.width`（760px），**留白是页宽设置本身的效果，不是 bug**。

### 3.3 自造测试书 CSS 没生效

原因是忘了把 `style.css` 登记进 `content.opf` 的 `<manifest>`，不是 CSP 问题。

foliate 的 `loadHref` 只重写 manifest 里登记过的 href，未登记则保留相对路径，在 blob 文档里加载失败。**这会伪装成「书 CSS 不生效」，与真正的 CSP 问题混淆。**

### 3.4 探针里缓存 DOM 引用

`renderFilter()` 会重建整行胶囊，缓存下来的按钮引用已从 DOM 摘掉，点击无效。

**教训**：任何 `renderXxx()` 之后都不能沿用之前的元素引用。

### 3.5 探针 HTML 里写内联 `<script type="module">`

CSP 是 `script-src 'self'`（不含 `'unsafe-inline'`），内联脚本被**静默禁用**，探针完全不执行、输出停在 `start` 且无报错。

**教训**：探针必须走外部 `.js` 文件。`ui.js` 的注释里也记着同一个坑。

### 3.6 折叠父章节的提示挤掉了父标题

第一版把「当前章名」塞在父章节名后面，240px 左栏放不下两个标题，父章节名被压成「第一部…」。

**教训**：窄容器里两个标题不能抢同一行，必须分行。

---

## 4. 数据层现状（最重要的一节）

### 4.1 两个完全独立的 IndexedDB

| | 图书馆 | 随手记 |
|---|---|---|
| DB 名 | `my-workbench` | **`my-workbench-notes`** |
| 版本 | v2 | v1 |
| store 数 | 10 | 1 |
| store 清单 | `books, annotations, bookmarks, sessions, skills, chunks, meta, cards, reviewLogs, studySessions` | `notes` |
| 备份 | 侧边栏「备份与导出」 | 设置页自己的导出 md/json |
| 搜索 | Ctrl K 全库搜索 | 独立搜索框 |
| 状态 | `views/library/state.js` | `views/notes/index.js` 模块内 `view` 对象 |
| 路由 | `#/library` | `#/notes` |

**没有共享任何 store、任何状态对象、任何事件。** 只共用 CSS 变量（主题）。

### 4.2 便签数据模型

```js
{
  id: string,          // 必填，缺失直接抛错
  title: string,       // 可选，最长 200
  content: string,
  color: string,       // 'moss' | 'sand' | 'slate' | 'plum' | 'teal'
  tags: string[],      // 去重、去空白、最多 20 个
  pinned: boolean,
  order: number,       // 手动排序位置
  recycledAt: string,  // 非空 = 在回收站
  createdAt: string,   // ISO
  updatedAt: string,   // ISO
  fileName: string     // 仅文件目录模式用，IDB 模式留空串保持模型形状一致
}
```

**字段收口统一在 `normalizeNote()`**：颜色不在白名单降级为 `moss`、标签去重 trim、缺失字段兜底。渲染层不再兜底——那时已经晚了。

### 4.3 `noteStore` 完整 API

```js
import { noteStore } from './lib/noteStore.js';

// 常量
noteStore.COLORS            // ['moss','sand','slate','plum','teal']
noteStore.RECYCLE_TAG       // '已回收'
noteStore.isRecycled(n)     // → boolean
noteStore.filterRecycled(list)
noteStore.filterTrash(list)

// StorageAdapter 接口（规格 5.1）
await noteStore.init()
await noteStore.listNotes()          // 已排序
await noteStore.getNote(id)
await noteStore.saveNote(note)       // 内部 normalizeNote
await noteStore.deleteNote(id)
await noteStore.info()               // { count, recycledCount, bytes, location, locationEditable, label }
await noteStore.changeLocation(h)    // IDB 模式明确抛错

// 手动排序
await noteStore.reorder(orderedIds)  // 传拖完之后的完整 id 顺序
await noteStore.ensureOrder()        // 老数据补齐 order

// 回收站
await noteStore.recycle(id)          // 打 #已回收 标签 + 记 recycledAt
await noteStore.restore(id)          // 清 recycledAt + 移除 #已回收 标签
await noteStore.purge(id)            // 彻底删除
await noteStore.purgeAll()           // 清空回收站

// 导出导入
await noteStore.exportAll('md'|'json')  // → { fileName, mime, content }
await noteStore.importJSON(text)
```

### 4.4 `settings` 新增/改动的字段

```js
layout: {
  fs: 17, lh: 1.9, font: 'serif', para: 10, indent: 2, columns: 1, mode: 'paginated',
  overrideLayout: false,        // 新增：默认 false＝尊重原书
  widthMode: 'pct',             // 新增：'pct' | 'px' | 'full'，替代旧的 widthFull 布尔
  width: 760,                   // px 模式宽度
  widthPct: 100                 // pct 模式百分比（40–100）
},
ui: {
  left: 'open', leftWidth: 240, // leftWidth 新增（180–420）
  rightOpen: true, rightWidth: 380, reading: 'compare'
},
notes: {                        // 新增整个键
  wallColumns: 4,               // 便签墙列数 4–7
  viewMode: 'wall'              // 'wall' | 'list'
}
```

**旧设置迁移**：`layout.widthFull === true` 且无 `widthMode` → 迁移为 `'full'`（在 `enterReader` 里做）。

---

## 5. 本会话新增/修改的文件清单

### 5.1 新增文件

| 文件 | 非空行 | 作用 |
|---|---|---|
| `assets/js/lib/noteStore.js` | 301 | 随手记数据层：独立 DB + StorageAdapter + 门面 |
| `assets/js/views/notes/index.js` | 717 | 随手记全部 UI（便签墙/列表/表单/设置/拖拽/回收站） |
| `assets/css/notes.css` | 224 | 随手记样式（含主题感知便签底色） |
| `docs/STAGE5-CONTRACT.md` | — | 第五阶段契约：排版修复完整分析 |
| `docs/STAGE6-CONTRACT.md` | — | 第六阶段契约：随手记完整分析 |
| `assets/_typeset-book.epub` | 7.2KB | 仿 calibre 排版测试书（class 缩进 + em 字号链 + 三级嵌套目录 + 30 字长标题） |
| `tools/_gen-typeset-book.mjs` | — | 重建上面那本测试书 |
| `tools/cdp-{toc,width,panel,notes,notes2}-shot.js` | — | 5 个截图脚本 |

### 5.2 修改文件

| 文件 | 改动 |
|---|---|
| `server.js` | CSP 加 `blob:`（style-src / font-src），附大段注释说明原因 |
| `assets/js/views/library/reader.js` | 目录 DFS + 折叠 + `↳ 当前章名`；左栏拖拽；页宽三模式；`reflowWidth()`；排版面板数值实时化 |
| `assets/js/views/library/state.js` | `readerCSS()` 重写：拆「兜底」与「强制」两层，字号基准挪到 `html` |
| `assets/js/lib/settings.js` | `layout` 新增 `overrideLayout`/`widthMode`/`widthPct`；`ui` 新增 `leftWidth`；新增 `notes` 键 |
| `assets/css/library.css` | `.toc-caret`/`.toc-n`/`.toc-holds-row`/`.pane-resizer.left` |
| `assets/js/app.js` | 路由表加 `notes` |
| `index.html` | 侧边栏加「随手记」入口；引入 `notes.css` |
| `.gitignore` | 放行 `tools/_gen-*.mjs` |
| `README.md` / `SELF-TEST.md` / `变更说明.md` / `HANDOFF-20261206.md` | 同步更新 |

### 5.3 探针（本会话新增 12 支，共 69 支）

| 探针 | 断言 | 覆盖 |
|---|---|---|
| `_probe53` | 29 | CSP 生效（书 CSS 加载）+ 目录 DFS 顺序 + 折叠 + 缩进层级 |
| `_probe54` | 14 | 尊重原书语义（书缩进不被兜底盖掉、标题不污染、字号随 html 缩放、overrideLayout 反压、深色不漏白底） |
| `_probe55` | 18 | 长标题 title 完整 / 父章节可收起 / 字体切换生效 |
| `_probe55e` | 8 | 页宽滑块生效 / `pre/code` 保持等宽 / 三种字体两两不同 |
| `_probe56` | 20 | 折叠后定位（竖线 + 提示行 + 父标题不被挤压 + 点提示展开）/ 页宽占满 |
| `_probe57` | 28 | 左栏拖拽 + 范围夹取 + 落盘 + 三种页宽折算 + 拖动侧栏后 pct 跟随 + 四滑块数值实时更新 |
| `_probe58` | 56 | 随手记：存储 CRUD / 规范化 / 排序 / **模块隔离** / 墙⇄列表 / 搜索 / 标签 / 自动保存 / 空便签不落盘 / 删除撤销 / 导出导入回环 |
| `_probe58b` | 18 | **真实 `app.js` 路由链路** + 主题跟随（深浅底色亮度 236→53） |
| `_probe59` | 53 | 列数面板（二次点击/4–7/预览/持久化/范围夹取）、拖拽（墙+列表/持久化/**手动顺序胜过时间**）、回收站（拖入/标签/恢复/彻底删/清空）、取消语义回归 |

`_probe58b` 单独存在的原因：`_probe58` 直接 `mount()` 绕过了路由。项目踩过「测了函数，没测入口」的坑。

**全量回归**：19 个探针 + 单测 11/11 全绿。

---

## 6. 硬约束（下一个 Agent 必须遵守，违反会静默出错）

### 6.1 阅读器相关

1. **`style-src` / `font-src` 必须含 `blob:`** —— 去掉会静默丢失所有书的排版，且没有任何报错。
2. **`max-inline-size` 必须是绝对 px** —— 百分比让 foliate 的 `calc` 失效，正文会塌成窄条。
3. **字号基准必须写在 `html` 上** —— 写 `body` 会被书的 body 规则顶掉，字号滑块失灵。
4. **目录折叠 key 用 `item.id`，不用 label** —— 真实书里「小结」「前言」这类标题会重复。
5. **折叠权高于自动定位** —— 自动展开只在换章时执行一次，否则用户收不起父章节。
6. **背景色/文字色/字体始终 `!important`** —— 前两个是主题契约（16 套主题下不能闪白纸），字体是用户明确指令。
7. **自造测试书的 CSS 必须登记进 `content.opf` 的 `<manifest>`** —— 否则伪装成「书 CSS 不生效」。

### 6.2 随手记相关

8. **便签存独立 DB `my-workbench-notes`** —— 塞进主 DB 会让图书馆备份把便签一起导出，隔离破掉。
9. **颜色只存 key，色值交给 CSS** —— JS 拼 HSL 字符串在切主题时不会更新。
10. **`renderFilter()` 之后不能沿用旧 DOM 引用** —— 它重建整行胶囊。
11. **`loadNotes()` 必须同时刷新 filter 与 body** —— 否则标签列表停在旧数据（真实 bug）。
12. **搜索框不重建** —— 每次输入只重绘 body，否则焦点丢失。
13. **空便签不落盘** —— 避免便签墙上出现空白卡。
14. **`draftIsNew` 描述「本次编辑的性质」，不是「有没有落盘」** —— 两者混用会让取消删不掉半成品。
15. **排序只认 `order`** —— 用户要求「仅以手动拖拽为主，不按时间线」；`updatedAt` 只作同序兜底。
16. **挂在 `document.body` 上的浮层要自己绑事件** —— 事件不冒泡到 `root` 上的监听器。

### 6.3 测试相关

17. **探针 HTML 里不能写内联 `<script>`** —— CSP `script-src 'self'` 会静默禁用，探针根本不执行。
18. **判断字体是否变化不能看文本宽度** —— 中日韩字形天然全角等宽。

---

## 7. 环境与命令

```powershell
cd "E:\Own projects\个人工作台\my-workbench"

# 启动（或双击 start.bat）
node server.js            # http://127.0.0.1:8761

# 两个模块入口
# http://127.0.0.1:8761/#/library
# http://127.0.0.1:8761/#/notes

# 跑单个探针
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe59.html" 180000

# 截图（可指定主题）
node tools/cdp-notes2-shot.js "preview-x" "shentan"
node tools/cdp-toc-shot.js "preview-toc"

# 重建排版测试书
node tools/_gen-typeset-book.mjs

# 单测
node assets/js/views/library/study/scheduler.test.mjs

# 语法检查（ESM 项目无 "type":"module"，要复制成 .mjs 再 check）
# 见 SELF-TEST.md 的完整脚本
```

**端口说明**：8761 是本项目；**8733 是旧的 `personal-workbench` 项目，别混**。

---

## 8. 已知未做 / 下一步候选

用户在本次会话末尾明确指示：**P0–P3 先不做**，优先做随手记；「如果能在不影响随手记开发的前提下并行，也可以做」。随手记已完成，所以现在可以回头做这些。

### 8.0 当前状态（2026-12-06 深夜，第四轮完成后）

**抖动 bug 已修复**（第四轮重构拖拽时顺带解决）。详见 `docs/BUG-20261206-drag-jitter.md` 第 8 节。

第四轮还完成了用户提出的 9 项随手记改造，详见第 11 节。当前待办顺序：

1. ✅ 抖动 bug —— 已修复，`_probe65` 6/6
2. ✅ 随手记第四轮 9 项改造 —— 已完成
3. ⏳ 用户试用反馈
4. ⏳ 之后回到 P1–P4（备份回归 / 学习埋点 / prevFraction / 复习统计）

### 8.1 待办清单（已核实代码，不是猜的）

| 优先级 | 事项 | 核实结果 |
|---|---|---|
| ~~P0~~ | ~~拖拽抖动修复~~ | ✅ 已修复（第四轮） |
| **P1** | **备份端到端回归** | 两个具体隐患：① `exportAll()` 仍是 `version: 1`（DB 已 v2）；② `importAll()` 的 `cache.clear()` 在写入**之后**，恢复中途失败会残留「部分新+部分旧」的缓存状态。**本项目所有数据只在本机 IndexedDB，从未实测过「导出→清空→恢复」** |
| **P2** | **补学习埋点** | `studySessions` 是空 store：`putStudySession` 全项目**零调用点**，只有删书时在读它。`reviewLogs` 只写不读（除删书级联清理）。统计面板要做得先补埋点 |
| **P3** | **修 `prevFraction` 近似** | `chapterEnd.js` 的 `prevFraction` 是**整书**进度不是单章进度，导致「从目录跳章漏触发」「短书后段误触发」。`progressDone`/`scrollBottom`/`dwellTime` 三个策略仍是返回 `false` 的空壳 |
| **P4** | **复习统计面板** | 等 P2 埋点跑一段时间、有数据之后再做 |

### 8.2 随手记的后续候选（规格 4.2 增强项 + 5.1 适配器）

| 项 | 为什么留后 |
|---|---|
| `FileSystemBrowserAdapter` | 只能 Chromium 桌面、需手势授权、刷新后权限失效、探针无法自动测 |
| `FileSystemNativeAdapter` | 需先打包桌面应用 |
| 时间线/按日期分组 | 便签墙 + 相对时间已能表达，等用户反馈 |
| 待办勾选 | 用户确认首版不做，保持纯笔记 |
| 回收站自动清理 | 用户尚未要求；`recycledAt` 用时间戳已为此预留 |

### 8.3 两个待用户确认的设计细节（本会话末尾提出）

1. **拖拽落点语义**：现在是「插到目标卡片后面」。用户可能期望「插到前面」或按鼠标在卡片上半部/下半部决定。
2. **回收站是否设自动清理**：现在不会自动删。若担心堆积可加「超过 30 天自动清空」。

> **2026-12-06 第三轮已确认并实现（见第 10 节）**：
> ① 落点语义 → **按指针上下半区决定插前/插后**，并实现「推开感」；
> ② 回收站 → **不自动清理，保持现状**（用户明确选择）。

---

## 9. 给下一个 Agent 的三条建议

### 9.1 先问用户试用发现了什么

本会话最有价值的两个提交（`68cad1a` 修 CSP、`487e677` 修数值不更新）**都不是计划出来的，而是用户试用后反馈的**。用户的原话往往指向一个完全没预料到的根因——比如「排版没按原文」的真实原因是 CSP，而不是排版 CSS 写得不好。

### 9.2 修 bug 前先做定向实验，不要靠猜

本会话有 6 次误判（见第 3 节），全部发生在「看一眼觉得是 A 就直接改」的时候。有效的做法是写一个**只验证单一变量的最小探针**：

- 怀疑 CSP → 同一本书同一份代码，只改 CSP 头，量 `text-indent`
- 怀疑字体没生效 → 往书页注入一条 `.calibre2 { font-family: KaiTi }` 看切换是否被挡
- 怀疑页宽失效 → 直接量 `#readerHost` 的 `getBoundingClientRect().width` 对比 `layout.width`

### 9.3 视觉结论必须看截图，不能只看断言

本会话有 2 个设计（折叠提示的两种方案）是**被截图否掉的**——断言全过，但截图一看就知道不行（竖线太隐晦 / 父标题被挤成「第一部…」）。

断言能证明逻辑对，不能证明看起来对。

---

## 10. 第三轮：拖拽「推开感」（2026-12-06 晚）

> 起点 `f59bdda` · 基线 tag `v0.8.2-baseline` · 本轮未产生新提交（改动待提交）

### 10.1 用户需求原话

> 「拖一张便签到另一张便签上时，随着拖着的便签的移动，它周围的便签自动向外移动，整体视觉动画呈现出一种推开感」

同时确认：**回收站不自动清理**，保持现状。

### 10.2 最关键的事实：这个需求与 CSS 多列不兼容

**上一轮把便签墙从 grid 改成 `column-count`，理由是「grid 会拉齐行高」。这一轮为了推开感又把 `column-count` 换掉了。**

三次实验（`_probe60/61/62`）的数据：

| 布局 | 插入占位后周围卡片 | 推开是否平滑 | 列底参差 |
|---|---|---|---|
| `column-count` 4 列 | `moved=10, colJump=2, **maxDx=269px**` | 4 列勉强、7 列一次跳位 | 0 |
| JS 分列 · 最短列贪心 | `colJump=1, maxDx=20`（无跨列） | ✅ `distinct=12` | **220px**，且行优先打乱顺序 |
| JS 分列 · 列优先 + DP | `crossed=0` | ✅ `distinct=11~12` | **与 column-count 完全一致** |

根因：`column-count` 的**列高平衡算法**在插入元素时会重新分配整面墙的卡片。`maxDx=269px` 就是卡片从第 3 列跳到第 2 列——那不是「推开」，是「乱飞」。

**教训**：CSS 多列是「只读布局」。一旦需要「插入时只影响局部」，就必须自己控制分列。

### 10.3 实现要点

| 文件 | 改动 |
|---|---|
| `assets/js/views/notes/columns.js` | **新增**。纯函数：`columnBreaks`（列优先 + DP）、`distribute`、`effectiveColumns` |
| `assets/js/views/notes/index.js` | 便签墙改 JS 分列；占位块 + FLIP 推开；落点上下半区；resize 重新分列 |
| `assets/css/notes.css` | `.notes-wall` 改 flex；新增 `.notes-wall-col` 与 `.note-placeholder`；删除 `column-count` 与三档媒体查询 |

**为什么用 DP 而不是最短列贪心**：贪心是行优先（第 1 张进第 1 列、第 2 张进第 2 列…），阅读顺序与 `column-count` 的列优先不一致。DP 在列优先约束下最小化最高列高，实测参差与 `column-count` 完全相同，且 n=400 只要 2.5ms。

**为什么用 FLIP 而不是 CSS transition**：没有任何 CSS 属性可以 transition「一个元素因为兄弟节点变化而移动」的距离。FLIP 是唯一办法：记录旧位置 → 改 DOM → `transform` 反向位移 → 下一帧归零。

**只补间纵向位移**：`dx≠0` 说明卡片被重排到别的列，硬补间会让它斜着飞过另一列，很怪。

### 10.4 本轮五个 bug

| bug | 根因 | 状态 |
|---|---|---|
| **拖到目标卡上时目标卡不断抖动** | 占位块挡住光标 | ✅ **第四轮已修复**（见 `docs/BUG-20261206-drag-jitter.md`） |
| **下半区永远判成上半区** | `!!dataset.before` —— `dataset` 只存字符串，`!!'false'` 恒为 `true` | ✅ 已修 |
| **被拖卡片叠在补位上来的卡片上** | 用 `position:absolute` 保留源卡可见，它留在原坐标与补位卡片重叠 | ✅ 已修（截图发现） |
| **只有 1 条便签时卡片占满整行** | `columnBreaks` 只建 `min(列数, 卡片数)` 列，flex 把剩下的卡拉宽 | ✅ 已修（真实浏览器发现） |
| 悬停回收站后占位块高度不还原 | `hidePlaceholder` 置 0，移回墙时没人恢复 | ✅ 已修 |

### ⚠️ 抖动的两次误判（留档，避免重犯）

**第一次判断（错）**：以为是「事件冒泡让卡片与墙两个处理器打架」，加 `e.stopPropagation()`。用户试用后问题依旧。

**真实根因**：占位块插进列里后**光标底下就是占位块自己**（它与被拖卡片等高）。此时 `event.target` 是 `.note-placeholder` 而非 `.note-card`，卡片处理器根本不触发，只有墙处理器在跑并把它搬到列末；搬走后光标落回目标卡，卡片处理器又搬回来 —— `A,END,A,END…` 无限交替。

**`_probe64` 为什么全绿却没用**：它只向 `.note-card` 派发事件，从未向 `.note-placeholder` 派发过。探针构造的事件流与真实操作不一致。

**第四轮最终修法**（三件一起做）：
1. 删掉每张卡的 `dragover`/`drop` 监听，只在便签墙保留一个 —— 单一决策者
2. `.note-placeholder { pointer-events: none }` —— 占位块永不参与命中测试
3. 命中判定改用布局坐标 `layoutBox()`（`offsetLeft/offsetTop`）—— `getBoundingClientRect` 含 FLIP 动画的 transform，动画期间会判到隔壁卡片

### 10.5 新增测试

| 探针/单测 | 断言 | 覆盖 |
|---|---|---|
| `_probe63` | 33 | 分列结构 / 列优先顺序 / 占位块等高 / 只动两列 / **推开逐帧连续** / 上下半区落点 / 收尾清理 / 列数变更 / **卡片少于列数时仍建满列** |
| `_probe64` | 10 | 向 `.note-card` 派发 dragover 时的落点归属与稳定性 ⚠️ **覆盖不全，测不出抖动**（见 10.4） |
| `_probe65` | 6 | ⚠️ **抖动复现器，当前预期 2 个 FAIL**。向 `.note-placeholder` 派发 dragover，验证光标落在占位块上时是否被搬走 |
| `columns.test.mjs` | 85 | 断点覆盖性与列数 / DP 不劣于均分 / 列优先 / 空列在右侧 / 性能 |
| `_probe60/61/62` | 实验 | 三份布局可行性测量（保留作依据，不是回归） |
| `tools/cdp-dragshot.js` | — | 拍「静态墙」与「拖拽中」两态，支持指定主题 |

**关于 `_probe64` 的教训**：它全绿但用户仍复现，因为它只向 `.note-card` 派发事件，而真实拖拽时光标会落在 `.note-placeholder` 上。**拖拽类探针必须覆盖「光标落在每一个可能的最上层元素上」，先用 `document.elementFromPoint(x,y)` 确认光标底下是谁，再派发事件。**

**`_probe63` 的推开断言写法值得复用**：它采样被挤开那张卡的 `top`，要求出现 ≥4 个不同值。实测序列：

```
461,428,395,375,362,355,350,347,345,345
```

逐帧递减并收敛——这才是补间，一次跳位只会得到 1–2 个值。

**写这支探针时踩了两个坑**（都是观察对象选错）：
1. `$$` 只接受一个参数，`$$('.note-card', col)` 会忽略 `col` 返回全文档的卡 → 必须先加一个 `qsa(sel, el)` 作用域查询。
2. 测「被推开的卡」时选了列内第一张（前面没东西，不动）和列末那张（占位块搬到它后面，也不动）。必须选**占位块下方、且不是列末**的那张。

### 10.6 新增的硬约束（补进第 6 节）

19. **便签墙不能用 `column-count`** —— 它的列高平衡会在插入时重排整面墙（跨列位移 269px），推开感做不出来。
20. **`dataset` 只存字符串** —— `!!el.dataset.flag` 对 `'false'` 也是真，必须与 `'true'` 比较。
21. **被拖元素不能靠 `position:absolute` 保留可见** —— 它会与补位上来的元素重叠，看起来像故障。用 `display:none`，拖影交给浏览器。
22. **FLIP 只补间纵向位移** —— 跨列（`dx≠0`）硬补间会让元素斜飞。
23. **`$$(sel)` 不支持作用域** —— 作用域查询要自己写 `el.querySelectorAll(sel)`。
24. **分列必须建满请求的列数** —— 用 `min(列数, 卡片数)` 会让 flex 把剩余卡片拉宽（1 条便签占满整行）。
25. **空列补在右侧** —— `column-count` 的行为是内容靠左、留白在右；补到左边会把卡片挤到右半边。
26. **DP 层数取 `min(C, n)`** —— 列比卡片多时，多余的层只能装 0 张，推进它们会让回溯从空层开始、一张都分配不出去。
27. **布局改动必须验 0 / 1 / 等于列数 / 远多于列数 四个边界** —— 只验「有很多条」会漏掉最典型的 bug。
28. **嵌套 drag 处理器必须有唯一决策者** —— 同一件事（占位块该在哪）只能有一个函数决策。两处各自决策必然打架，加 `stopPropagation` 只是掩盖。
29. **FLIP 动画最怕「同一位置反复重启」** —— 落点没变时必须早退，否则每秒几十次 `dragover` 会让元素在两个位置间反复补间，表现为高频抖动。
30. **拖拽类探针必须覆盖光标落在「每一个可能的最上层元素」上** —— 卡片、占位块、列容器、墙、回收站。先用 `document.elementFromPoint(x,y)` 确认光标底下是谁再派发事件。只测卡片会漏掉「光标在占位块上」这条真实路径（`_probe64` 就是这么漏的）。
31. **交付前必须先看到探针变红** —— 没复现就修，等于不知道在修什么。`_probe65` 的注释里写明了「当前预期失败」，修好后去掉标注并入回归。
32. **排序规则 = 置顶 → updatedAt 倒序**（第四轮，第 15 条作废）。拖拽落位靠「在落点前后两张便签的 updatedAt 之间插中间时间戳」实现，不要改成「拖完设成 now」（那样拖到中间也会弹回最前）。
33. **拖拽只能有一个决策者** —— 只在便签墙容器上监听 `dragover`/`drop`，卡片只负责 `dragstart`/`dragend`。两处各自搬占位块必然打架。
34. **占位块必须 `pointer-events: none`** —— 它和被拖卡片等高，会盖住光标，参与命中测试就会形成「搬走→光标落回卡片→搬回」的无限循环。
35. **拖拽命中必须用布局坐标** —— `getBoundingClientRect()` 包含 FLIP 动画的 `transform`，动画期间会把指针算到隔壁卡片。用 `layoutBox()`（`offsetLeft/offsetTop`）。
36. **`offsetTop` 是相对 `offsetParent` 的，不是相对页面** —— 卡片的 `offsetParent` 是 `#notesBody`，取错基准会整体偏移一百多像素。
37. **回收弧命中区只用坐标判定，弧本身 `pointer-events:none`** —— 外扩别超过 16px，否则屏幕最下面那张卡的下半部会被误判成「拖进回收站」。

### 10.7 待办（本轮没做）

> **拖拽抖动已在第四轮修复**（见 11.9 与 `docs/BUG-20261206-drag-jitter.md`）。下文是历史记录。

- 触屏拖拽仍不支持（HTML5 拖拽在触屏不触发），用 `@media (hover:none)` 降级为不可拖。要做需要换 pointer 事件方案，代价是要自己区分「点击」与「拖拽」。
- 拖拽跨列时，源列会留一个空档直到松手（占位块在目标列）。这是有意的：空档表示「它原来在这」。

---

## 11. 第四轮：随手记 9 项改造（2026-12-06 深夜）

### 11.1 需求逐条与实现

| # | 用户要求 | 实现 | 文件 |
|---|---|---|---|
| 1 | 标题重复两遍，去掉顶部栏、保留内容区大标题 | `syncChrome()` 按路由收敛：随手记页清空 `pageTitle/pageSub`、加 `.topbar-bare`（44px），**保留主题选择器**（用户二选一时选的这版） | `app.js` `notes.css` |
| 2 | 搜索框重复，全局搜索只留图书馆 | `#searchTrigger` 仅在 `#/library` 显示；Ctrl+K 也只在图书馆生效。随手记只留模块内搜索框 | `app.js` |
| 3 | 离线文案矛盾，改「本机存储 · 离线」并核对远程请求 | 侧栏徽标**按路由**给文案：图书馆「按需联网」、其余「离线」。代码核对：随手记模块 `fetch/XHR/WebSocket/llmClient` **零命中**，纯本地 | `index.html` `app.js` |
| 4 | Markdown 符号不要裸露 | 新增 `views/notes/markdown.js` 纯函数层（标题/加粗/斜体/列表/引用/行内代码/`->`→`→`），先转义再 token 化，**不会命中标签名** | `markdown.js` |
| 5 | 拖动时其它便签提前让位、松手准确吸附 | 重构拖拽：单一决策者 + 占位块 `pointer-events:none` + 布局坐标命中。详见 11.9 | `notes/index.js` |
| 6 | 标签功能落地 + 过滤动画 | 标签胶囊全部来自真实数据；`applyTagFilter()` 带 `renderBody({animate:true})`，FLIP 位移 + 新卡淡入 | `notes/index.js` |
| 7 | 回收站改弧形、页面底部居中、半宽、平时隐藏、接近才高亮、不弹警告 | `.notes-trash-arc` 绝对定位在 `.notes-page` 底部居中、`width:50%`、`opacity:0`；拖拽接近（外扩 16px）才 `.show.hot`；无 confirm | `notes.css` `notes/index.js` |
| 8 | 置顶固定最前、图钉清晰、置顶优先级低于标签选中 | 排序改为 `置顶 → updatedAt 倒序`；置顶卡加 `is-pinned` 描边 + 「📌 置顶」文字；标签过滤在排序**之前**，所以不含该标签的置顶卡不会出现 | `noteStore.js` `notes/index.js` |
| 9 | 搜索同时匹配标题和正文 + 命中高亮 | `visibleNotes()` 已同时匹配标题/正文/标签；渲染时 `highlightPlain()` 高亮标题、`renderNoteMarkdown({highlight})` 高亮正文；`.note-hl` 用 `--amber-soft` 底 + `--amber` 下划线（纯底色在浅色便签上看不清） | `notes/index.js` `notes.css` |
| 10 | 设置入口放标签墙和列表右侧，只做存储位置 | `.notes-setbtn` 在筛选行最右；弹窗只剩「存储位置」段（当前位置/方式/条数/占用 + 不可更改说明）+ 导出导入 | `notes/index.js` `notes.css` |

### 11.2 排序规则的第二次变更（重要）

上一轮用户要求「排序仅以手动拖拽为主，不按时间线」（硬约束 15）。
本轮明确改为「置顶固定最前；非置顶按更新时间倒序」。

**两者冲突，已与用户确认**，选定第三条路：**拖拽 = 把该便签「更新」了一遍**。

实现不是「拖完把 updatedAt 设成 now」——那样拖到中间也会弹回最前，拖拽没意义。
而是**在落点前后两张便签的 updatedAt 之间插一个中间时间戳**：

```
落点前一张：10:00，落点后一张：09:00  →  新时间戳 09:30
```

排序键仍然只有 `updatedAt`，「按更新时间倒序」是唯一规则，但落点被精确表达出来。
`order` 字段保留但不再参与排序（老数据不用迁移，随时可回退）。

**硬约束 15 已作废**，替换为第 32 条。

### 11.3 顶栏与搜索的最终形态

用户先问「去掉顶部栏」是否整条隐藏，二选一时选了「只隐文字，保留主题选择器」。所以：

| 路由 | pageTitle/pageSub | 主题选择器 | 全局搜索 |
|---|---|---|---|
| `#/home` | 首页 / 暂未规划 | 显示 | 隐藏 |
| `#/library` | 图书馆 / 本地书库 · AI 可对话 | 显示 | **显示** |
| `#/notes` | **空** | 显示 | 隐藏 |

内容区 `.notes-title` 是随手记唯一的标题来源。

### 11.4 本轮修的两个真 bug（都是自己引入的）

| bug | 根因 | 怎么发现 |
|---|---|---|
| **拖拽抖动**（第三轮遗留） | 占位块挡住光标，卡片处理器不触发、墙处理器把它搬到列末，搬走后光标落回卡片 → 无限交替 | 用户两次反馈 + `_probe65` |
| **拖拽命中在动画期间打偏** | 命中判定用 `getBoundingClientRect()`，它包含 FLIP 的 transform；动画中会把指针算到隔壁卡片 | `_probe64` 的上下半区断言稳定失败 |

第二个很隐蔽：`layoutBox()` 一开始基准也取错了（用 `.notes-page` 算，实际 `offsetParent` 是 `#notesBody`，整体偏移 100+px）。**教训：`offsetTop` 是相对 `offsetParent` 的，不是相对页面。**

### 11.5 新增/修改文件

| 文件 | 改动 |
|---|---|
| `assets/js/views/notes/markdown.js` | **新增**。轻量 Markdown 渲染 + 搜索高亮，纯函数层 |
| `assets/js/views/notes/markdown.test.mjs` | **新增**。68 条单测 |
| `assets/js/views/notes/index.js` | 大幅改造：顶栏/筛选/设置入口/回收弧/Markdown/高亮/拖拽重构/排序提交 |
| `assets/css/notes.css` | 回收弧、Markdown 块级样式、`.note-hl`、`.notes-setbtn`、`.is-pinned`、`.topbar-bare` |
| `assets/js/app.js` | `syncChrome()` 按路由收敛顶栏/搜索/徽标；Ctrl+K 限定图书馆 |
| `index.html` | 侧栏徽标加 `id="safeBadge"`，默认文案改「本机存储 · 离线」 |
| `assets/js/lib/noteStore.js` | `sortNotes()` 改为置顶 → updatedAt 倒序（`order` 退出排序） |
| `tools/cdp-notes4-shot.js` + `tools/probes/_probe66shot.*` | **新增**。一次拍 6 态（墙/列表/标签筛选/拖拽中/回收弧/设置） |

### 11.6 测试

| 探针/单测 | 断言 | 覆盖 |
|---|---|---|
| `markdown.test.mjs` | 68 | 六级标题 / 粗斜体 / 列表 / 引用 / 箭头规范化（代码内不转）/ **XSS 转义** / 高亮（多命中、大小写、正则特殊字符、不破坏加粗） |
| `_probe59` | 56 | 列数面板 / 拖拽排序 / **回收弧显示与高亮** / 回收站增删恢复 / 更新时间为准的排序 |
| `_probe64` | 11 | 冒泡下占位块归属 / 60 次重复 dragover 不重启动画 / **上下半区真的交替** |
| `_probe65` | 6 | **抖动复现器**（现已全绿） |

**全量回归：14 个探针 350 条断言 + 单测 164 条（markdown 68 + columns 85 + scheduler 11），全部通过。**

### 11.7 截图

```powershell
node tools/cdp-notes4-shot.js "preview-notes4" "chenwu"      # 浅色 6 态
node tools/cdp-notes4-shot.js "preview-notes4-dark" "shentan" # 深色 6 态
```

人工核对过：标题只出现一次、标签胶囊齐全、Markdown 正常渲染、置顶有「📌 置顶」、
回收弧在页面底部居中约半宽且默认不可见、设置弹窗只有存储位置。

### 11.8 本轮硬约束变化

- **15 作废**：不再「排序只认 order」。
- 新增 32–35 条，见第 6 节。

### 11.9 拖拽重构的技术要点（下次改拖拽必读）

```
❌ 每张卡片各自监听 dragover/drop   → 两个决策者打架
✅ 只让便签墙一个容器监听            → 单一决策者
❌ 占位块参与命中测试                → 光标在它上面时判定抖动
✅ .note-placeholder{pointer-events:none}
❌ getBoundingClientRect() 做命中     → 含 FLIP transform，动画期打偏
✅ layoutBox()：offsetLeft/offsetTop（相对 offsetParent，减其滚动量）
```

另外：指针落在占位块自己矩形内时**直接 return**，这是稳态的关键。

## 12. 第五轮：两个用户反馈 bug 修复（2026-12-07）

用户试用第四轮后报了两个问题，都已修复，并顺带修掉一个衍生 bug。

### 12.1 ① 进过图书馆后，随手记拖便签弹出「松手把 EPUB 放进书架」

**现象**：用 start 脚本启动后拖便签出现 EPUB 导入遮罩；刷新网页后又正常。

**根因**：`shelf.js` 在 `document` 上绑了 `dragenter/dragleave/dragover/drop`，
只用 `hint.__bound` 防重复绑定，**离开图书馆从不解绑**。所以只要进过一次图书馆，
之后在随手记拖任何东西都会触发它，全屏遮罩（`z-index:700`）把拖拽整个挡住。
刷新后直接落在 `#/notes`、图书馆从未 mount，所以正常。

**修法**：每个 document 级处理器都先判断「当前是不是图书馆路由」；
再加 `hashchange` 监听，离开图书馆时把遮罩收掉。图书馆内的行为不变（探针有回归断言）。

### 12.2 ② 编辑便签加标签后，筛选栏不出现新标签

**根因**：点「完成」会刷新；但用 **✕ 或点遮罩空白**关闭时，`ui.js` 的全局处理器
直接 `closeModal()`，**不通知调用方**。此时自动保存已经把标签落库了，但列表没刷新。

**修法**：`modal()` 新增第 4 个参数 `{ onClose }`，回调挂在当前遮罩元素上
（打开新弹窗会替换 innerHTML，旧回调随之消失，不会误触发）。
随手记表单在 `onClose` 里补一次保存再刷新；「完成 / 取消」路径用 `finalized` 标记跳过重复刷新。

### 12.3 ③ 衍生 bug：编辑后回收站便签混回主列表

`refreshAfterForm()` 里 `view.notes = await noteStore.listNotes()` 少了 `filterRecycled`。
后果：编辑任意便签后，回收站里的便签会重新出现在主列表，`#已回收` 还会变成一个普通标签胶囊
（用户截图里同时出现「#已回收」和「🗑 已回收 1」就是这个）。

同类问题在「撤销删除」和「导入 JSON」两处也有，一并修掉。

### 12.4 测试

新增 `_probe67`（13 项）：

- 图书馆里拖入仍弹遮罩、离开后不弹
- 进过图书馆再切随手记，拖便签时遮罩保持隐藏
- 加标签点「完成」→ 胶囊出现
- 加标签点 **✕** 关闭 → 胶囊也要出现（用户实际路径）
- 编辑后回收站便签不混回主列表、不产生「#已回收」普通胶囊

**全量回归：15 个探针 363 条断言，全部通过。**

### 12.5 新增硬约束

38. **document 级 drag 监听必须自己判断路由** —— 模块卸载不会解绑 document 监听。
39. **表单类弹窗必须用 `onClose` 兜底** —— ✕ / 点遮罩走全局 `closeModal`，调用方的「点完成才刷新」假设不成立。
40. **给 `view.notes` 赋值一律过 `filterRecycled`** —— `listNotes()` 返回含回收站的全量数据，直接赋值会让回收站内容混回主列表。

> 用户一次性提了 9 项，分三类：清理冗余（3）、卡片排版（2）、功能补齐（5）。
> 其中「拖动便签时其它便签提前让位，松手后再准确吸附」直接要求修掉第三轮的抖动 bug。
