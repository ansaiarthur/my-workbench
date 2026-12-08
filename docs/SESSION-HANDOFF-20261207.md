# 本会话交接 · 模块化底座（P0–P1）

> **2026-12-08 状态说明：项目已回退到本文件所在的 P3 基线 `5d63b62`；TXT/PDF/Electron 预览已从 main 移除，最新交接见 `docs/SESSION-HANDOFF-20261208.md`。**

> **P2 完成补记（2026-12-07 晚）**：第 6 节的任务管理模块已按本计划从零实现并验收。
> 新增 `_probe73`（26 项）/ `_probe74`（54 项），现有探针更新后仍全过；
> 当前基线 **22 个探针 544 条断言 + 单测 175 条**（原 164 + 任务 `taskStore.test.mjs` 11）。
> 实现与验收细节见 `README.md` 的「任务管理」节和 `变更说明.md` 的 P2 条目。
>
> **P0 完成补记（2026-12-07 深夜）**：新增 `_probe75`（39 项）完成图书馆 / 随手记 / 任务管理三模块备份端到端回归；当前基线 **23 个探针 583 条断言**。
>
> **P1 完成补记（2026-12-07 深夜）**：阅读计时写入 `studySessions`、AI 陪读写 `studySessions(kind:'companion')`、`reviewLogs` 读取聚合与统计页「学习与复习」区块完成；新增 `_probe76`（14 项）与 `reviewStats.test.mjs`（15 条）。当前基线 **24 个探针 597 条断言 + 单测 190 条**。
>
> **P2 完成补记（2026-12-07 深夜）**：`chapterEnd` 改用章内进度 `sectionFraction`（`foliate/view.js` 输出），保留旧整书 `prevFraction` 回退；补 `progressDone` / `dwellTime` 策略与 `chapterEnd.test.mjs`（14 条）。当前基线 **24 个探针 597 条断言 + 单测 204 条**。
>
> **P3 完成补记（2026-12-07 深夜）**：统计页扩展为「复习统计」面板（复习次数 / 正确率 / 平均耗时 / 卡片状态 / 近 14 天复习与学习柱状图 / 按书复习）；新增 `_probe77`（10 项），`reviewStats.test.mjs` 扩到 19 条。当前基线 **25 个探针 607 条断言 + 单测 208 条**。

> **写给下一个接手开发的 Agent / 新会话。**
> 生成时间：2026-12-07 晚
> 起点提交：`7a2b6b5`（随手记第四轮）
> 终点提交：`5bbabf9`（P1-2 左下角外观设置）
> 本会话新增 6 个提交：`0235017` + `b01b61d` `a899e15` `4ce09fb` `a719eb9` `5bbabf9`
> 新增标签：`v0.9.1-bugfix` `v0.10.0-modular-shell` `v0.10.1-settings-split`
> `v0.10.2-backup-split` `v0.10.3-home-summary` `v0.10.4-appearance`
> 分支：`main` 与 `origin/main` 同步

---

## 0. 一句话

本会话把「写死三个模块的壳」改成了**注册表驱动的模块化工作台**，完成五步地基：
模块契约 / 设置分层 / 备份下沉 / 首页汇总 / 左下角外观。
后续（同日）已完成 P2 任务管理试点与 P0 备份端到端回归。

---

## 1. 当前项目状态

| 项 | 值 |
|---|---|
| 项目 | `my-workbench` 本地优先工作台，零依赖原生 JS ESM + Node 静态服务 |
| 端口 | 8761（8733 是旧的 personal-workbench，别混） |
| 模块 | 首页 / 图书馆 / 随手记 / 任务管理 |
| 测试基线 | **25 个回归探针 607 条断言 + 单测 208 条**（原 20/461/164；P2 新增 _probe73/_probe74 + taskStore 11；P0 新增 _probe75 39；P1 新增 _probe76 14 + reviewStats 15；P2 新增 chapterEnd 14；P3 新增 _probe77 10 + reviewStats +4） |
| 服务 | `node server.js`（或双击 start.bat） |
| 规模 | 业务 JS 约 8300 行，CSS 约 1800 行 |

### 本会话的提交时间线

| # | 提交 | 内容 | 标签 |
|---|---|---|---|
| 1 | `0235017` | 修复两个用户反馈 bug：EPUB 遮罩误弹 / 标签筛选不刷新（+ 顺带修回收站混回主列表） | `v0.9.1-bugfix` |
| 2 | `b01b61d` | **P0-1 模块契约 + 注册表 + unmount** | `v0.10.0-modular-shell` |
| 3 | `a899e15` | **P0-2 设置分层 + 旧数据迁移** | `v0.10.1-settings-split` |
| 4 | `4ce09fb` | **P0-3 备份下沉到各模块 + 文件名规范** | `v0.10.2-backup-split` |
| 5 | `a719eb9` | **P1-1 首页模块汇总** | `v0.10.3-home-summary` |
| 6 | `5bbabf9` | **P1-2 左下角全局外观设置** | `v0.10.4-appearance` |

> 注：本文档与 `.topbar-bare` 样式归位会在本文档提交时一并入库，届时 HEAD 会再前进一个「文档」提交。

---

## 2. 现在的架构（最重要的一节）

### 2.1 模块契约

每个模块是一个目录，必须包含：

```
views/<module>/
  manifest.js      # 元信息（无业务代码）
  index.js         # mount(root) / unmount()
  data.js          # 可选：data.summary() 只读投影（首页汇总用）
  settings.js      # 可选：createSettingsStore('mw.module.<key>', 默认值)
  <其它业务文件>
```

`manifest.js` 字段：

```js
export default {
  key: 'tasks',
  title: '任务管理',
  sub: '待办与计划',
  icon: 'task',            // shell/icons.js 里的 key
  group: '工作区',          // 侧栏分组；只有一个分组时不显示组名
  order: 40,               // 侧栏排序
  version: '0.1.0',        // 功能版本（进备份文件名）
  schemaVersion: 1,        // 数据格式版本（导入迁移用）
  status: 'ready',         // ready | planned（planned 灰色不可点）
  hideTopbarTitle: false,  // true = 内容区已有大标题，顶栏不重复
  globalSearch: false      // true 才显示全局搜索并响应 Ctrl K
};
```

`index.js` 契约：

```js
export function mount(root) {}
export function unmount() {}   // 必须清掉自己注册的全局监听与定时器
```

`data.js` 契约（跨模块唯一只读入口）：

```js
export const data = {
  async summary() {
    return {
      primary: { label: '待办', value: '7 项' },
      secondary: '今天到期 2 项',
      updatedAt: new Date().toISOString()   // 没有就 null
    };
  }
};
```

### 2.2 注册表与壳

| 文件 | 职责 |
|---|---|
| `shell/registry.js` | `ENTRIES`：manifest 静态引入 + `load` / `loadData` 动态 import；`modules()` / `find()` / `defaultModule()` |
| `shell/chrome.js` | `renderNav()` 侧栏；`applyChrome(manifest)` 顶栏标题、搜索可见性、离线徽标、active 态 |
| `shell/icons.js` | 导航图标 SVG 集中管理 |
| `shell/appearance.js` | 左下角「外观设置」面板（主题色板） |
| `app.js` | 异步路由：先 `unmount()` 旧模块，再 `await entry.load()` 挂新模块；`navToken` 防竞态 |

**新增模块只需要两处改动**：
① 建目录写文件；② 在 `registry.js` 的 `ENTRIES` 加一行：

```js
{
  manifest: tasksManifest,
  load: () => import('../views/tasks/index.js'),
  loadData: () => import('../views/tasks/data.js')   // 要上首页才需要
}
```

壳、侧栏、路由、首页都不用改。

### 2.3 设置分层

| key | 内容 | 归属 |
|---|---|---|
| `mw.shell` | `theme`、`privacyNoticeShown` | 工作台外壳 |
| `mw.module.library` | `linkMode`、`chat`、`layout`、`ui`、`webSearch`、`study` | 图书馆 |
| `mw.module.notes` | `wallColumns`、`viewMode` | 随手记 |

- 工厂：`lib/settingsStore.js` 的 `createSettingsStore(key, defaults)`（get/save/replace/raw/onChange/clear）。
- 迁移：`lib/settings.js` 的 `runSettingsMigration()` 在模块加载时执行一次：
  读旧 `mw.settings` → 拆分 → 只在目标 key 不存在时写 → 写 `mw.settings.migrated=2` → **旧 key 保留**可回滚。
- 兼容门面：`lib/settings.js` 仍导出 `settings`，`get()` 返回旧版大对象，`save/replace` 按 key 路由。
  **这是临时兼容层**，新代码必须直接 import 模块自己的 `settings.js`；等旧调用点迁移完可删。

### 2.4 备份（每模块各备各的）

- 全局「备份与导出」按钮已删除，`app.js` 不再有 `initBackup()`。
- 公共机制：`lib/moduleBackup.js`
  - 文件名：`模块名-v模块版本-YYYYMMDD-HHmm.扩展名`
  - 信封：`{ __app:'my-workbench', module, moduleVersion, schemaVersion, exportedAt, payload }`
  - `exportBackup()` / `readBackupFile()`（含跨模块归属校验）/ ZIP 读写
- 图书馆：`lib/backupProvider.js`（模块级），入口在「图书馆 → 设置 → 备份与恢复」，payload = `{ tables, settings }`；兼容旧版无 `module` 字段的备份。
- 随手记：设置里导出 JSON / Markdown，文件名走同一规则；导入仍是 `noteStore.importJSON`。

### 2.5 首页汇总

- `views/home/index.js`：`modules().filter(loadData)` → `Promise.allSettled` 并发调 `data.summary()` → 通用卡片。
- 失败隔离：一个模块 reject 只在它自己的卡片显示「— / 读取失败」。
- 性能：图书馆用 `storage.summaryStats()`（IndexedDB `count()`），**不读带 Blob 的 books 记录**。
- 新增模块只要提供 `data.js` + `loadData`，首页零改动。

### 2.6 左下角外观

- `index.html` 侧栏底部：`#appearanceBtn`（外观设置）+ `#safeBadge`（本机存储 · 离线）
- 顶栏**不再有** `#themePick` 主题下拉
- `shell/appearance.js`：面板 fixed 在按钮上方，主题按「恬淡 / 清朗 / 夜间」三组渲染 15 个圆点；点选 `applyTheme()`（持久化 + `wb:theme` 事件）
- `lib/theme.js` 的 THEMES 增加 `color` 字段（取自各主题 `--accent`），供色板使用
- `.topbar-bare` 样式已归位到 `assets/css/shell.css`

### 2.7 目录速览

```
assets/js/
├── app.js                 壳：路由 / 主题初值 / 全局搜索
├── shell/
│   ├── registry.js        模块注册表
│   ├── chrome.js          侧栏 + 顶栏
│   ├── icons.js           图标
│   └── appearance.js      左下角外观面板
├── lib/
│   ├── settings.js        全局设置 + 迁移 + 兼容门面
│   ├── settingsStore.js   设置 store 工厂
│   ├── moduleBackup.js    模块备份公共机制
│   ├── backupProvider.js  图书馆模块备份
│   └── ...（storage / noteStore / llmClient / theme / ui / fontProvider / fileSource）
└── views/
    ├── home/              manifest + index（汇总卡片）
    ├── library/           manifest + data + settings + index + ...
    └── notes/             manifest + data + settings + index + ...
```

---

## 3. 关键决策与理由

### D1 数据访问用「每模块一个 data 门面」，不用「全局统一数据访问层」

全局 DAL 会把所有模块的表结构知识集中到一个文件，最终变成第二个 `storage.js`——每次改动都要碰它，且容易波及其他模块。选每模块门面 + 共享工具库（`settingsStore`/`moduleBackup`/存储工厂）：**统一的是机制，不是实例**。

### D2 模块设置放 localStorage 命名空间，暂不搬进模块 DB

原因：改动小、迁移可控、备份时显式带上即可。代价是「删模块 DB 不等于删设置」。若以后要彻底，可把模块设置挪进各自 DB 的 `meta` store——需要在各模块 `data.js` 补 `getSettings/putSettings`。

### D3 备份信封分两个版本号

- `moduleVersion`：功能版本，进文件名，给人看
- `schemaVersion`：数据格式版本，导入时决定迁移
混成一个数字，将来「加功能」和「改表结构」就分不清。

### D4 首页 summary 固定形状

`{ primary:{label,value}, secondary, updatedAt }`。首页只认这个形状，新增模块/新增指标不需要改首页。

### D5 外观入口放左下角

主题是全局能力，不该挂在每个模块的顶栏上下文里。参考衔枝复盘的左下角色板。

### D6 `settings` 兼容门面是临时债

`lib/settings.js` 为了兼容几百处旧调用和探针，反向 import 了两个 view 的 settings，属于**分层倒置**。新代码不要再用它；等搜索确认无调用后删除。

---

## 4. 踩过的坑（本会话新增，按类型）

### 4.1 模块生命周期

**① document 级 drag 监听跨模块泄漏（真实用户 bug）**

- 现象：用 start 启动后，在随手记拖便签会弹出「松手把 EPUB 放进书架」全屏遮罩；刷新后又正常。
- 根因：`shelf.js` 在 `document` 上绑 `dragenter/dragleave/dragover/drop`，只用 `hint.__bound` 防重复绑定，**离开图书馆从不解绑**。只要进过一次图书馆，之后任何页面拖东西都会触发，`z-index:700` 的遮罩把拖拽挡住。刷新后直接落在 `#/notes`、图书馆未挂载，所以正常。
- 修法：每个 document 处理器先判断「当前是否图书馆路由」；`hashchange` 时收掉遮罩。见 `views/library/shelf.js`。
- 教训：**document/window 级监听必须自己判断路由**，不能依赖「模块卸载会解绑」——当时根本没有 unmount。

**② 动态 import 的竞态**

路由改成 `await entry.load()` 后，快速点两个导航时，先发起的加载可能后返回并挂载到已被替换的 DOM。
修法：`app.js` 用自增 `navToken`，每次路由自增，加载后比对，过期直接丢弃。

**③ 模块卸载不彻底**

P0-1 之前全项目 0 个 `unmount`。现在：
- 随手记：解绑 Ctrl+J / resize，清搜索与自动保存定时器、关闭列数面板、清草稿引用。
- 图书馆：解绑 4 个 bus 事件与全局搜索；阅读器状态下 `leaveReader()` 关闭 foliate 视图。
- 注意：`bus.on` 原来不返回解绑函数，P0-1 改成返回 `() => removeEventListener`。

### 4.2 弹窗 / 事件

**④ 用 ✕ 或点遮罩关闭表单时，调用方不知道**

- 现象：编辑便签加标签后，筛选栏不出现新标签。
- 根因：点「完成」会走 `refreshAfterForm()`；点 **✕ / 遮罩空白** 时，`ui.js` 的全局处理器直接 `closeModal()`，不通知表单。标签其实已自动保存，只是列表没刷新。
- 修法：`modal()` 增加第 4 个参数 `{ onClose }`，回调挂在**当前遮罩元素**上（不是模块变量，避免打开新弹窗时误触发）；表单在 `onClose` 里补保存再刷新；「完成/取消」用 `finalized` 标记跳过重复刷新。
- 教训：**表单类弹窗必须覆盖所有关闭路径**（完成 / 取消 / ✕ / 点遮罩 / Esc）。

**⑤ 挂 body 上的浮层点击不冒泡到模块 root**

- 列数面板、外观面板都挂在 `document.body`：不能依赖 root 上的事件委托，必须自己绑；点外部关闭要用捕获阶段 + `contains` 判断。

### 4.3 数据

**⑥ `listNotes()` 返回含回收站的全量数据**

- 现象：编辑任意便签后，回收站里的便签重新出现在主列表；`#已回收` 变成普通标签胶囊（截图里同时出现「#已回收」和「🗑 已回收 1」）。
- 根因：`refreshAfterForm()` 里 `view.notes = await noteStore.listNotes()` 少了 `filterRecycled`。
- 修法：表单刷新 / 撤销删除 / 导入 JSON 三处统一 `filterRecycled` + `filterTrash`。
- 教训：**给 `view.notes` 赋值一律过 `filterRecycled`**。

**⑦ 设置迁移会覆盖新值**

只应在目标 key 不存在时写；迁移标记 `mw.settings.migrated=2` 保证幂等；旧 key 保留一个版本。

**⑧ 首页汇总不能读全表**

`storage.listBooks()` 会反序列化带 `file` Blob 的书籍记录（一本几十 MB）。首页显示藏书数必须用 `count()`；为此加了 `storage.summaryStats()`。

**⑨ 备份兼容旧格式**

`readBackupFile()` 只认新信封（带 `module`）。`backupProvider.import()` 捕获校验失败后再读一次原始 JSON，若顶层有 `tables` 就按旧格式处理，避免用户手上的旧备份作废。

### 4.4 样式 / 布局

**⑩ 面板被侧栏 overflow 裁掉**

侧栏是 flex + `overflow-y:auto`。外观面板必须 `position:fixed` 挂 body，不能用 absolute 放 sidebar 内。

**⑪ 壳样式散落**

`.topbar-bare` 原来写在 `notes.css`（随手记专用），现已移到 `shell.css`。以后壳相关样式只进 `shell.css`。

### 4.5 测试

**⑫ 一次串跑 20 个探针偶发 NO-RESULT**

`tools/cdp-run.js` 每个探针都会启动一个完整 Edge，串行跑 20 个时某些探针会超过 150s 被记成 NO-RESULT；单独重跑均通过。
建议：分批跑（每批 6–8 个），或放后台任务并耐心等待；**看到 NO-RESULT 先单独重跑确认，不要直接判定功能坏了**。

**⑬ 探针页要复刻壳 HTML**

测 `app.js` 的探针（68/69/70/71/72）必须在页面里放齐 `#nav` / `#pageTitle` / `#searchTrigger` / `#safeBadge` / `#appearanceBtn` 等壳节点，否则 `applyChrome()` 会因节点缺失报错。

**⑭ CSP 禁止内联脚本**

`script-src 'self'`，所以「在 app.js 之前写入 localStorage」的种子脚本必须是外部 `.js`（见 `tools/probes/_probe69-seed.js`），不能写内联 `<script>`。

**⑮ 兼容门面让旧探针继续能用**

旧探针大量使用 `settings.save({ theme, layout, chat, notes })`。P0-2 的 `settings` 兼容门面按 key 拆派，所以它们不用改。新增测试请直接用 `shellSettings` / `librarySettings` / `notesSettings`。

### 4.6 历史坑索引（不重复展开）

| 主题 | 文档 |
|---|---|
| 拖拽抖动（两次误判、FLIP、layoutBox、占位块 pointer-events） | `docs/BUG-20261206-drag-jitter.md` |
| 阅读排版 / 目录 / CSP `blob:` | `docs/STAGE5-CONTRACT.md` |
| 随手记模块与隔离 | `docs/STAGE6-CONTRACT.md` |
| 上一会话 18 条硬约束 | `docs/SESSION-HANDOFF-20261206.md` 第 6 节 |
| 模块化架构评估与决策 | `docs/ARCHITECTURE-MODULES.md` |

---

## 5. 测试体系现状

### 5.1 回归探针（25 个，607 条断言）

| 探针 | 断言 | 覆盖 |
|---|---|---|
| `_probe52` / `_probe52d` | 27 / 22 | 书架层 / 状态推导边界 |
| `_probe53`~`_probe57` | 29/14/18/8/20/28 | 排版、CSP、目录、页宽、左栏拖拽 |
| `_probe58` / `_probe58b` | 56 / 22 | 随手记存储与路由 |
| `_probe59` | 56 | 列数 / 拖拽 / 回收弧 / 回收站 |
| `_probe63` / `_probe64` / `_probe65` | 33 / 11 / 6 | 分列 / 推开 / 抖动复现 |
| `_probe67` | 13 | EPUB 遮罩泄漏 / 标签刷新 / 回收站混列表 |
| `_probe68` | 19 | **模块化壳契约**：导航、懒加载、unmount、监听解绑 |
| `_probe69` | 33 | **设置分层与迁移** |
| `_probe70` | 18 | **备份下沉 + 文件名 + 跨模块校验** |
| `_probe71` | 16 | **首页汇总 + 失败隔离**（P2 后含任务管理卡片） |
| `_probe72` | 15 | **左下角外观设置** |
| `_probe73` | 26 | **任务管理 CRUD / 排序 / 筛选 / 完成切换 / 空状态** |
| `_probe74` | 54 | **任务模块契约 / 独立 DB / 设置 / 备份 / 首页卡片** |
| `_probe75` | 39 | **P0 备份端到端：图书馆 / 随手记 / 任务管理往返** |
| `_probe76` | 14 | **P1 学习埋点：studySessions 写入 / reviewLogs 读取聚合 / 统计页区块** |
| `_probe77` | 10 | **P3 复习统计面板：卡片状态 / 复习趋势 / 学习时长 / 按书复习** |

### 5.2 跑法

```powershell
cd "E:\Own projects\个人工作台\my-workbench"
node server.js                     # 8761
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe72.html" 150000
```

单测：

```powershell
node assets/js/views/notes/columns.test.mjs    # 85
node assets/js/views/notes/markdown.test.mjs   # 68
node assets/js/views/library/study/scheduler.test.mjs   # 11
node assets/js/views/library/study/reviewStats.test.mjs # 19
node assets/js/views/library/study/chapterEnd.test.mjs  # 14
node assets/js/views/tasks/taskStore.test.mjs  # 11
```

### 5.3 回归范围策略（2026-12-07 确定）

- 只改 `views/<模块>/` 内部代码、模块 CSS 或该模块 DB：跑该模块探针 + 模块单测；若模块接首页，再跑 `_probe71` 冒烟。
- 改共享壳/公共库（`shell/`、`lib/`、`app.js`、`index.html`、`moduleBackup`、`settingsStore`、基础主题样式）：跑全量或至少 `_probe68`~`_probe72` 这组壳/设置/备份/首页/外观探针。
- 改数据 schema 或备份格式：必须跑该模块「导出→清空→恢复」回归，并确认跨模块导入拒绝。
- 发版本、打 tag、合并大改动前：跑全量 25 个探针。

### 5.4 截图

```powershell
node tools/cdp-notes4-shot.js "preview-notes4" "chenwu"   # 随手记 6 态
node tools/cdp-dragshot.js "preview-drag" "chenwu"
```

---

## 6. 下一会话任务：任务管理模块（P2）

### 6.1 目标

用新契约从零建一个模块，验证「新增模块只改两处」是否真的成立。

### 6.2 建议文件

```
assets/js/views/tasks/
  manifest.js     # key:'tasks', title:'任务管理', icon:'task', group:'工作区', order:40,
                  # version:'0.1.0', schemaVersion:1, hideTopbarTitle:true
  settings.js     # createSettingsStore('mw.module.tasks', { defaultView:'list', hideDone:false })
  taskStore.js    # 独立 DB my-workbench-tasks v1，store 'tasks'
  data.js         # summary(): primary 待办 N 项 / secondary 今天到期 N · 已完成 N
  backup.js       # 用 lib/moduleBackup.js，payload={tasks,settings}
  index.js        # mount/unmount + 列表 UI
```

### 6.3 数据模型建议

```js
{
  id: string,
  title: string,
  note: string,
  due: string,        // 'YYYY-MM-DD' 或 ''
  priority: 'low' | 'normal' | 'high',
  done: boolean,
  doneAt: string,     // ISO 或 ''
  createdAt, updatedAt
}
```

排序：未完成在前 → `due` 升序（空的排后）→ 优先级降序 → `updatedAt` 降序。

### 6.4 UI 最小集

- 顶部：标题「任务管理」+「＋ 新建任务」+ 模块设置（齿轮）
- 筛选：全部 / 今天 / 已完成
- 列表行：勾选框、标题、到期日、优先级、编辑、删除
- 新建/编辑弹窗：标题、备注、到期日、优先级；保存
- 删除 = 二次确认（与随手记不同：任务没有回收站需求，先按确认删除）
- 空状态

### 6.5 接入

在 `shell/registry.js` 的 `ENTRIES` 加：

```js
{
  manifest: tasksManifest,
  load: () => import('../views/tasks/index.js'),
  loadData: () => import('../views/tasks/data.js')
}
```

首页会自动出现「任务管理」卡片，**首页一行不改**。

### 6.6 验收清单

- [x] `_probe73`：CRUD / 排序 / 筛选 / 完成切换 / 空状态
- [x] `_probe74`：模块契约（mount/unmount、独立 DB、settings key `mw.module.tasks`）
- [x] 备份：文件名 `任务管理-v0.1.0-YYYYMMDD-HHmm.zip`，跨模块导入被拒
- [x] 首页卡片出现且数字正确
- [x] 侧栏出现「任务管理」，与图书馆/随手记互不影响
- [x] 全量回归（20 + 新增）

---

## 7. 原待办（模块化之后）

| 优先级 | 事项 | 说明 |
|---|---|---|
| P0 | 备份端到端回归 | ✅ 已完成（`_probe75`，图书馆 + 随手记 + 任务管理真实往返） |
| P1 | 补学习埋点 | ✅ 已完成（阅读计时 + AI 陪读写 `studySessions`；`reviewLogs` 读取聚合进统计页） |
| P2 | 修 `prevFraction` 近似 | ✅ 已完成（`sectionFraction` + 旧值回退；`progressDone` / `dwellTime` 策略补齐） |
| P3 | 复习统计面板 | ✅ 已完成（统计页复习统计区块 + `_probe77`） |

### 开放问题（2026-12-07 已拍板）

- ❌ 不做「主题不变、只换背景色」的独立背景设置（当前只有主题色板）
- ❌ 不做账号密码模块，因此不引入 WebCrypto + 主密码方案
- ⏸ 模块设置暂不从 localStorage 搬进各模块 DB 的 `meta` store；触发条件：模块数量明显增加，或需要「设置与数据同事务恢复」
- ⏸ `tools/new-module.mjs` 模块脚手架暂缓；任务管理模块作为当前模板，连续新增 2 个以上模块时再补

---

## 8. 新会话开场清单

1. 读本文件 + `docs/ARCHITECTURE-MODULES.md`
2. `git log --oneline -6` 确认在 `5bbabf9`（或之后）
3. `git status` 应只有 `开发过程中的问题.xlsx`
4. `node server.js`，先跑 2–3 个关键探针确认基线：
   `_probe68`（壳）、`_probe71`（首页）、`_probe72`（外观）
5. 再开 P2 任务管理

**不要提交的文件**：`开发过程中的问题.xlsx`（用户个人笔记，工作区常有改动）。

---

## 9. 一句话提醒

**这个项目最大的资产不是功能，是「每条约束都有理由、每个 bug 都有复现器」。**
新增模块时先照抄契约，不要绕过 `data.summary()` 直接读别人的库；改壳之前先跑 `_probe68`。
