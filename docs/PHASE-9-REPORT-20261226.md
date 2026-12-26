# 阶段 9 报告：CSS 按模块加载

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 9（P3，「CSS 按模块加载」）
> 前置：阶段 0–8 全部完成（进入本轮前 HEAD `c1c6d4f`，阶段 8 桌面端 UI）
> 数据安全：`_probe89` / `cdp-ui-matrix8` / 回归探针全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）与临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增运行时依赖，没有引入 CSS 构建工具。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 首屏 CSS | `index.html` 从 10 个 `<link>`（168,041 B）→ **2 个公共样式** `main.css` + `shell.css`（46,689 B，27.8%）；其余 8 个模块 CSS 按需注入 |
| 加载器 | 新 `assets/js/shell/styles.js`：`ensureStyles(files)` / `styleHref(file)` / `STYLE_ORDER` / `PUBLIC_STYLES` / `LOAD_TIMEOUT_MS` |
| 声明 | `manifest.styles`（library：`library.css` + `library-ui.css`；notes：`notes.css`；tasks：`tasks.css`；home：`[]`）+ `library.manifest.tabStyles`（5 Tab → 4 个 Tab 专属 CSS，skills/settings 共用 `library-skills-settings.css`） |
| 加载时机 | `registry.loadModule()` 在 `entry.load()` 之后 `await ensureStyles(manifest.styles)` 才返回 → `app.js` 拿到模块时 CSS 已就绪 → **mount 前样式到位**；图书馆 `redraw()` 改 async：先 await 当前 Tab 的 CSS 再写 DOM |
| 防重复 | 同一 href 只建一个 `<link>`（并发 `ensureStyles` 共用同一个 Promise；页面已有 link 直接复用）；`performance` 资源计数：全模块访问完恰好 10 个 CSS 请求，回访不再增加 |
| 顺序 | 新 link 按 `STYLE_ORDER`（= 阶段 9 之前 `index.html` 的加载顺序）插入，**与访问顺序无关** → 跨文件同名选择器的级联结果与改前一致（72 组重名，见 §3.5） |
| 稳定性 | `styleHref()` 用 `import.meta.url` 解析绝对 URL（http 与 file:// 都成立，`/tools/probes/` 下也解析到 `/assets/css/`）；失败只 `console.warn` + `data-mw-style-error` 不 reject，3s 超时兜底，不阻断渲染 |
| 验证 | `npm run check` 全绿：lint **317** / contracts **107** / build:check **53** / **33 个测试文件 / 2245 断言**（新增 `tools/styleLoader.test.mjs` **84**）；新 `_probe89` **50/0**；`cdp-ui-matrix8` **90/90**（0 JS 异常 / 0 log error）；回归 `_probe88` 44/0、47 15/0、70 18/0、58 56/0、58b 22/0、59 56/0、63 33/0、87 39/0、71 16/0、86 33/0、75 39/0、78 15/0、80 28/0 等 |
| 提交 | 独立提交 `feat(phase-9): CSS 按模块加载（manifest.styles + shell/styles.js + 图书馆 Tab 级 CSS）`（见 §8） |

---

## 2. 任务书逐条对照

| 任务书要求 | 落地 | 验证 |
|---|---|---|
| 1. 公共样式继续统一加载 | `index.html` 只留 `main.css`（主题变量 + 基础控件）与 `shell.css`（外壳 + 首页）；`PUBLIC_STYLES` 固化这两个名字 | `_probe89` A1–A7（link / styleSheets / performance 资源三层）；单测 A 段；`check-build` 新增「公共 CSS 仍由 index.html 静态加载」 |
| 2. 模块专属样式由模块入口负责加载 | `manifest.styles` 由模块自己声明，`registry.loadModule()` 在模块加载链路里 `await ensureStyles(...)`；图书馆 5 个 Tab 的 CSS 在 `library/index.js` 的 `redraw()` 里按 Tab await（`manifest.tabStyles` 声明） | 单测 C1–C3（loadModule 等 CSS 才 resolve）；`_probe89` B0/B1/C1–C5/D1–D2 |
| 3. 避免重复加载同一个 CSS 文件 | `pendingByDoc`（WeakMap<Document, Map<href, Promise>>）同 href 共用一个 Promise / 一个 `<link>`；页面已有 `<link>`（探针页自己写的）也复用；`ensureStyles(['x.css'])` 单文件直接返回同一个 Promise | 单测 B2/B4/B5；`_probe89` C4（skills+settings 只 1 个 link）/ C5（8 个请求）/ D2（10 个请求）/ E1–E2（回访不增加） |
| 4. 页面渲染前确保必要样式已加载 | 模块级：`loadModule` await 完才返回 → app.js 才 mount；Tab 级：`redraw()` 先 `await ensureStyles(TAB_STYLES[screen])` 再 `innerHTML = …` | 单测 C1/C2；`_probe89` 的 MutationObserver 断言：`#libTabs` / `.review-shelf-top` / `.stats-kpi-band` / `.sk-page` / `.set-page` 第一次出现时 `link.sheet` 已非空（B0 / C1–C4） |
| 5. 避免切换模块出现明显闪烁 | 同上（渲染前 await）；已加载的 link 留在 `<head>` 不删 → 回访同步完成；Tab 切换 await 期间保留旧 DOM（不先清空），加载完一次性替换 | `_probe89` B0/C1–C4（sheet 就位才出现内容）；`cdp-ui-matrix8` 90/90 |
| 6. 尽量减少全局 CSS 污染 | 首屏只加载公共样式；未访问模块的 CSS 不进 `<head>`；已加载样式不重复插入；选择器**不做重命名**（避免行为变化），改为把跨文件重名固化成快照并保证级联顺序 | `_probe89` A1–A4/B7（未访问的 Tab CSS 不加载）；单测 D1/D2 |
| 7. 评估样式命名冲突 | 静态扫描 10 个 CSS 的顶层选择器（含 `@media` 内）：1,188 个不同选择器，**72 组跨文件重名**，分 9 个「同一条覆盖链」的组（表见 §3.5）；快照写进 `tools/styleLoader.test.mjs` 的 `ALLOWED_OVERLAPS`，新增冲突会让测试失败 | 单测 D1/D2；`_probe89` 计算样式抽检（review gap 16px vs 旧 14px 等） |
| 8. file:// / 缓存 / 路径稳定性 | `styleHref()` = `new URL(file, new URL('../../css/', import.meta.url))` → 绝对 URL（http(s) 与 file 均可，不依赖 `document.baseURI`）；加载失败 warn 不 reject + 3s 超时；`data-mw-style` 标记便于排查 | 单测 B6/B7/B8；`_probe89` H1（探针页在 `/tools/probes/` 下仍解析到 `/assets/css/notes.css`）；`_probe89` 无 `data-mw-style-error` |
| 暂时不要求引入复杂 CSS 构建工具 | 未引入任何依赖 / 构建；纯浏览器 `<link>` 注入 | `package.json` 未改 |

---

## 3. 技术方案

### 3.1 新 `assets/js/shell/styles.js`（约 140 行）

```js
export const STYLE_ORDER = Object.freeze([
  'main.css', 'library.css', 'library-ui.css', 'library-shelf.css', 'library-review.css',
  'library-stats.css', 'library-skills-settings.css', 'notes.css', 'tasks.css', 'shell.css'
]);
export const PUBLIC_STYLES = Object.freeze(['main.css', 'shell.css']);
export const LOAD_TIMEOUT_MS = 3000;
export function styleHref(file) { return new URL(file, CSS_BASE).href; }   // CSS_BASE = new URL('../../css/', import.meta.url)
export function ensureStyles(files, doc = document) → Promise<void>;        // 永不 reject
```

- `ensureOne(doc, file)`：
  1. href 已有 pending → 返回同一个 Promise；
  2. 页面已有同 href 的 `<link rel=stylesheet>` → 复用（`sheet` 已存在则立即 resolve；否则等它自己的 load/error）；
  3. 否则 `createElement('link')` → `rel=stylesheet`、`href`、`dataset.mwStyle=file` → `insertInOrder()` → 等 `load`；
  4. `error` / 3 秒超时 → `console.warn('[mw-styles] …')` + `link.dataset.mwStyleError='1'`，Promise 仍然 resolve（**不阻断渲染**）。
- `insertInOrder(doc, link, file)`：在现有 `link[rel~="stylesheet"]` 里找第一个「`STYLE_ORDER` 排在它后面」的样式（按 href 文件名比较，包含 index.html / 探针页已有的 link），插到它前面；找不到就 append 到 head 末尾。
  这样不管先访问 notes 还是先访问 library，最终 `<head>` 顺序都等于阶段 9 前的 index.html 顺序（`main.css` 第一、`shell.css` 最后）。
- `pendingByDoc` 用 `WeakMap<Document, Map>`：测试里每换一个假 document 就是干净状态；生产只有一份 document。

### 3.2 声明：`manifest.styles` + `library.manifest.tabStyles`

```js
// library/manifest.js
styles: ['library.css', 'library-ui.css'],
tabStyles: {
  shelf: ['library-shelf.css'], review: ['library-review.css'], stats: ['library-stats.css'],
  skills: ['library-skills-settings.css'], settings: ['library-skills-settings.css']
}
// notes/manifest.js  styles: ['notes.css']
// tasks/manifest.js  styles: ['tasks.css']
// home/manifest.js   styles: []
```

- 每个模块自己声明 CSS，壳不需要知道模块名（和 manifest 驱动的模块清单一致）。
- `tools/check-build.mjs` 新增 [5]：manifest.styles / tabStyles 是字符串数组、引用的文件存在、不是公共样式、`assets/css` 下每个 CSS 都有归属（公共或 manifest 声明）；`tools/check-module-contracts.mjs` 新增 `manifest.styles` 数组断言（4 条）+ `tabStyles` 值全为字符串数组（1 条）。

### 3.3 `registry.loadModule()` 在返回前 await 模块 CSS

```js
const mod = await entry.load();
await ensureStyles(entry.manifest.styles || []);   // 阶段 9
return mod;
```

`app.js` 的 `route()` 是 `const mod = await loadModule(entry); … mod.mount(root)` → mount 时样式已到位。
`mw:module-first-load` 的计时现在也包含模块 CSS（`finally` 里 mark/measure 不变）。

### 3.4 图书馆 Tab 级 CSS：`redraw()` 改 async + `drawToken`

```js
let drawToken = 0;
async function redraw(root) {
  if (!root) return;
  state.screen = state.screen === 'reader' ? 'shelf' : state.screen;
  const screen = state.screen;
  const token = ++drawToken;
  await ensureStyles(TAB_STYLES[screen] || []);
  if (token !== drawToken || viewRoot !== root || state.screen !== screen) return;   // 连点 Tab / 卸载 / 进阅读器
  root.className = 'view lib-view';
  root.innerHTML = `…${screen === k ? 'on' : ''}…lib-page-${screen}`;
  … mountShelf / mountReview / mountStats / mountSkills / mountSettings(body) …
  $('#libTabs').onclick = e => { … state.screen = t.dataset.tab; void redraw(root); };
}
```

- 之前 `redraw` 同步；现在「先 await CSS 再写 DOM」。await 期间**不动旧 DOM**（不先清空）→ 看不到无样式闪烁。
- `drawToken` 防乱序（连点两个 Tab 只有最后一次生效）；`viewRoot !== root` 防卸载后写入；`state.screen !== screen` 防 await 期间进入阅读器（`enterReader` 会把 screen 设为 `'reader'`）后又被旧 redraw 覆盖。
- `unmount()` 不变（`viewRoot = null`）；`mount()` 调 `void redraw(root)`。

### 3.5 命名冲突评估（72 组跨文件重名，全部是「同一条覆盖链」）

静态扫描：去掉注释 → 顶层选择器（含 `@media` 里的）→ 按顶层逗号拆 → 统计出现在 >1 个文件的（规范化前不做任何处理；`@keyframes` 等 at-rule 内的百分比不计）。

| 文件组 | 数量 | 典型 / 说明 |
|---|---:|---|
| library-review.css + library.css | 29 | 复习页增量层覆盖 library.css 的旧复习书架规则（`.review-shelf*` / `.review-cover*`） |
| library-shelf.css + library.css | 21 | 书库页增量层覆盖旧书架规则（`.shelf-hero` / `.book*` / `.section-title` …） |
| library-skills-settings.css + library-ui.css | 1 | `.lib-page-settings` |
| library.css + notes.css | 4 | **`.note-card` / `.note-card:hover` / `.chip` / `.chip:hover`**（notes.css 在 library.css 之后 → notes 赢，改前就是如此） |
| library.css + main.css | 5 | `.kv` / `.kv:last-child` / `.kv .k` / `.skill-card` / `.skill-card:hover` |
| library.css + main.css + notes.css | 3 | `[data-theme="yehang"|"moye"|"shentan"]` 主题变量覆盖 |
| library.css + main.css + notes.css + shell.css | 1 | `:root` |
| main.css + shell.css | 6 | `.sidebar` / `.brand` / `.brand-text` / `.nav-item` / `.topbar` / `.view`（shell.css 的 ≤1023 媒体查询必须最后） |
| main.css + notes.css | 2 | `.notes-list` / `.notes-body` |
| **合计** | **72** | 1,188 个不同选择器 |

处理：
- **不改任何选择器 / 不删旧规则**（会改行为，且超出阶段 9 范围）。
- 用 `STYLE_ORDER` 保证级联顺序与改前完全一致（`main` → library 族 → notes → tasks → `shell`）。
- 把「允许的重名分组 + 数量」写成 `tools/styleLoader.test.mjs` 的 `ALLOWED_OVERLAPS` 快照；以后新增 CSS 若引入新的跨文件重名（或数量变化）→ 单测失败，提示先评估级联顺序。
- 另加 4 条关键顺序断言（notes 在 library 后、Tab CSS 在 library/library-ui 后、shell 最后、main 第一）。
- `_probe89` 用计算样式抽检：`.review-shelf-top` gap=16px（旧 library.css 是 14px → 证明确实由 review CSS 生效）、`.shelf-tools` flex-direction=column、`.stats-kpi-band` display=grid、`.sk-title`/`.set-title` 20px、`.notes-page` / `.tasks-page` padding-top 18px、`.view.lib-view` padding-top 24px、`.lib-page .card` padding-top 20px。

### 3.6 路径 / file:// 稳定性

- `CSS_BASE = new URL('../../css/', import.meta.url).href` → `http://127.0.0.1:8761/assets/css/…` 或 `file:///…/assets/css/…`；**不用** `document.baseURI` 拼相对路径（探针页在 `/tools/probes/` 下会解析错）。
- `_probe89` H1 在 `/tools/probes/_probe89.html` 里 `import('/assets/js/shell/styles.js')` 后 `styleHref('notes.css') === location.origin + '/assets/css/notes.css'`。
- 失败语义：只 warn、标 `data-mw-style-error`、Promise 仍 resolve；3 秒超时兜底 → 路由不会被 CSS 永远卡住。样式表请求由同源 `<link>` 走浏览器缓存；服务端仍 `Cache-Control: no-store`（未改）。

### 3.7 未做的（有意）

- 不拆 `library.css` 本身（53.6KB，含阅读器 / 旧书架等规则）：本阶段只做「模块 / Tab 粒度按需加载」；再拆要逐条判断选择器归属，风险大、收益低。
- 不引入 CSS `@layer` / `@import` / 构建工具；不改 CSS 选择器命名。
- 未加「hover 预取」「首屏后 idle 预加载其它模块 CSS」——本地服务加载是毫秒级，await 即可保证无闪烁；避免无谓请求。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/shell/styles.js`（新） | CSS 按需加载器：`STYLE_ORDER` / `PUBLIC_STYLES` / `styleHref` / `ensureStyles` / `LOAD_TIMEOUT_MS` |
| `index.html` | 删 8 个模块 CSS `<link>`，只留 `main.css` + `shell.css`（+ 注释说明） |
| `assets/js/views/library/manifest.js` | `styles` + `tabStyles` |
| `assets/js/views/notes/manifest.js` | `styles: ['notes.css']` |
| `assets/js/views/tasks/manifest.js` | `styles: ['tasks.css']` |
| `assets/js/views/home/manifest.js` | `styles: []` |
| `assets/js/shell/registry.js` | `loadModule()` 在返回前 `await ensureStyles(manifest.styles)` |
| `assets/js/views/library/index.js` | 引 `ensureStyles` / `manifest`；`TAB_STYLES`；`redraw` 改 async + `drawToken` + 卸载/阅读器竞态守卫 |
| `tools/styleLoader.test.mjs`（新） | 84 条：声明 / 加载器（假 DOM）/ loadModule await / 冲突快照 |
| `tools/probes/_probe89.html` / `_probe89.js`（新） | 50 条：iframe 加载真实 index.html 的端到端按需加载验收 |
| `tools/run-tests.mjs` | `tools` 套件加入 `tools/styleLoader.test.mjs` |
| `tools/check-build.mjs` | 新增 [5] manifest.styles / tabStyles / CSS 归属 26 条检查；静音 MODULE_TYPELESS 警告 |
| `tools/check-module-contracts.mjs` | `manifest.styles` 数组 + `tabStyles` 值 5 条 |
| `docs/PHASE-9-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 9 完成 / 新基线 / 下一步 |
| `README.md` | 目录结构（css / shell/styles.js）、新增模块 CSS 的约定、阶段 9 摘要 |
| `tools/README.md` | `styleLoader.test.mjs` / `_probe89` / check-build 说明 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、所有 `assets/css/*.css` 内容、`assets/js/app.js`、`views/library/{shelf,review,stats,ai}.js`、`views/notes/*`、`views/tasks/index.js`、`data/`、`.desktop-userdata/`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **317** 个文件，0 失败（314 → +`shell/styles.js` +`styleLoader.test.mjs` +`_probe89.js`） |
| `npm run test:contracts` | **107** 通过 / 0 失败（102 → +4 `manifest.styles` +1 `tabStyles`） |
| `npm run build:check` | **53** 通过 / 0 失败（27 → +26：index 少 8 条 CSS ref，新增 [5] 34 条） |
| `npm test` | **33 个测试文件 / 2245 通过 / 0 失败**（32 → +1；2161 → +84 `styleLoader.test.mjs`；tools 套件） |

### 5.2 `_probe89`（真实 Edge + 临时 `MW_DATA_DIR`，iframe 里加载真实 index.html）

**50 passed / 0 failed**（`node tools/cdp-run.js http://127.0.0.1:<port>/tools/probes/_probe89.html 150000`）：

- A1–A7：首屏 stylesheet 只有 `main.css` + `shell.css`（link / styleSheets=2 / performance 资源=2）；`shell.css` 生效（`.home-page` max-width 1120px）；真实 index.html 只有 2 个 CSS link。
- B0–B8：`#libTabs` 第一次出现时 `library-shelf.css` 的 `sheet` 已非空；顺序 `main, library, library-ui, library-shelf, shell`；5 个 CSS 请求；计算样式（library.css `--overlayer-highlight-opacity=1`、`.view.lib-view` padding-top 24px、`.shelf-tools` column、`.lib-page .card` padding-top 20px）；其余 Tab CSS 未加载。
- C1–C5：5 个 Tab 各自专属 CSS 在内容出现那一刻已 load（MutationObserver 回调里读 `sheet`）；skills/settings 共用 1 个 link；8 个请求；顺序 `main, library, library-ui, library-shelf, library-review, library-stats, library-skills-settings, shell`。
- D1–D2：notes.css / tasks.css 按需加载 + 计算样式生效；全部访问后 stylesheet 顺序 == `STYLE_ORDER`、请求恰好 10 个、无 `data-mw-style-error`。
- E1–E2：回图书馆 / 再切复习 Tab → 不新建 link、不重复请求（仍 10）。
- G1：`location.reload()` 直链冷启动 `#/notes` → 只加载 `main.css + notes.css + shell.css`（3 个请求），不加载 library/tasks CSS。
- H1：`/tools/probes/` 页面里 `styleHref('notes.css')` 仍解析到 `origin/assets/css/notes.css`。

### 5.3 `cdp-ui-matrix8.js` 回归（真实 Edge + 临时 server/数据）

```
ROWS: 90 · PASS: 90/90
SHOTS: 0 · JS ERRORS: 0 exception(s), 0 log error(s)
CHECK [ctrlK-from-notes] PASS
FINAL FAIL COUNT: 0
FAIL BODIES: []
```
- 全量 90 屏（1920/1440/1280/1024/900 × chenwu/shentan × 9 屏，`--no-shots`）：**90/90 PASS**，0 JS 异常 / 0 log error。
- `--quick --no-shots`（900）：第一次 18/18 但出现既有 Windows EPERM（见 §5.5）；重跑 **18/18、0 log error**。
- 阶段 8 的 `--widths=720`（200% 缩放等效）本轮未重跑（本轮未改布局 CSS / 宽度逻辑）。

### 5.4 回归探针（同一临时 server + mock-llm 8762）

| 探针 | 结果 |
|---|---|
| `_probe88`（阶段 8 交互：弹窗/统计空态/撤销/角标/Ctrl+K/主题/搜索闪烁） | **44/0** |
| `_probe47` 陪读设置 | **15/0** |
| `_probe70` 备份 UI（app.js 壳） | **18/0** |
| `_probe58` / `58b`（app.js 路由）/ `59` / `63` 随手记 | **56/0** / **22/0** / **56/0** / **33/0** |
| `_probe20` AI 设置页（预填 / 链路 / 测试连接 / 未配置引导） | 输出与阶段 8 一致（token ok / settingsOpen=true / prefill=true / net / auth / model / ok / empty / direct / proxy / preset） |
| `_probe87` AI 上下文徽标 | **39/0** |
| `_probe71` 首页汇总（registry） | **16/0** |
| `_probe86` 迁移完成标记 | **33/0** |
| `_probe75` 备份端到端 | **39/0** |
| `_probe78` 设置同步 | **15/0** |
| `_probe80` 数据接口 / 集合 | **28/0** |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；无残留 server / mock-llm / Edge 进程。
- 未重跑全部 100+ 历史探针（本轮改动面：shell CSS 加载方式 / library 入口 redraw 时序 / manifest 字段）。

### 5.5 异常记录（既有，未改）

`cdp-ui-matrix8 --quick` 第一次：`POST /api/data/migration/complete` 500，body `原子写入失败（manifest.json）：EPERM` → 随后 `[WAIT-TIMEOUT] initial migration settled (30000ms)`、`seeded home ready` 超时，但 18 行仍 PASS。这是阶段 8 已记录的既有 Windows `dataStore.atomicWrite` 并发 rename 边界（空态迁移与后续写入撞车），不在本轮改动面；**重跑 quick 18/18 / 0 log error，全量 90/90 / 0 log error**。本轮未改 `dataStore`。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- 首屏只请求 2 个 CSS（`main.css` + `shell.css`）；进入模块时才会请求该模块的 CSS（图书馆还按 Tab 细分）。
- 首次进入模块 / 首次切某 Tab 的渲染要等对应 CSS 的 `load` 事件（本地服务毫秒级；`mw:module-first-load` 计时含 CSS）。
- `library/index.js` 的 `redraw()` 变为 async（内部函数，不导出）；`mount()` 仍同步返回。
- manifest 多 `styles`（4 个模块都有）、library 多 `tabStyles`。

**差异说明（以代码为准）**
- 任务书示意目录（`app/base.css`、`library/library.css`…）与现仓库 `assets/css/*.css` 平铺结构不同：**不改文件位置**（避免无意义的大搬家），只做加载边界与声明。
- 「模块入口负责加载」的落地：manifest 声明 + `registry.loadModule()` 在模块加载链路里 await；图书馆 Tab 由 `library/index.js` 的 `redraw` 直接 await。没有让每个 `views/*/index.js` 顶层写 `await ensureStyles(...)`（会绕过 registry 的统一计时，且 Node 侧导入这些入口会碰 DOM）。
- 「尽量减少全局 CSS 污染」：本轮没有重命名/删减选择器（会改行为），只做到未访问模块样式不加载 + 重名冲突快照 + 固定顺序。
- 任务书提到「Electron file://」：桌面壳实际加载 `http://127.0.0.1:<port>/`（electron/main.js），并非 file://；`styleHref()` 仍用 `import.meta.url` 解析绝对 URL 以便两种协议都成立（单测 + `_probe89` H1 验证）。

**已知限制 / 未解决**
- 样式加载失败时页面「能用但难看」（warn + `data-mw-style-error` + 3 秒超时），没有重试按钮；刷新可重试。
- 已加载的 link 永不卸载（切换模块不回退 `<head>`）→ 访问过所有模块后 `<head>` 里仍是 10 个 link（与改前数量相同，只是按需到达）。
- `library.css`（53.6KB）仍是图书馆整体样式，未再按阅读器/旧书架拆。
- 未在 Electron 真窗口验证；未重跑 `--widths=720`；未重跑所有历史探针。
- 既有 `dataStore.atomicWrite` Windows EPERM 并发边界仍在（§5.5）。
- 既有小问题：`library-ui.css` 的 `.lib-page .tabbar` / `.lib-page .tab` 规则因 DOM 里 `.tabbar` 不在 `.lib-page` 内而不生效（改前即如此，本轮未动）；`_probe89` 没有依赖它。

---

## 7. 阶段 9 验收标准

| 验收标准 | 结论 |
|---|---|
| 公共样式继续统一加载 | ✅ `index.html` 只有 `main.css` + `shell.css`；`_probe89` A1–A7 |
| 模块专属样式由模块入口负责加载 / 不重复 / 渲染前到位 / 无闪烁 | ✅ manifest.styles + `loadModule` await + Tab 级 `redraw` await + pending 去重；单测 84 + `_probe89` 50/0 |
| 尽量减少全局 CSS 污染 / 评估样式命名冲突 | ✅ 未访问 CSS 不加载；72 组重名已评估并固化为快照；顺序与改前一致 |
| 若动态加载有 file:// / 缓存风险，优先稳定性 | ✅ 绝对 URL（import.meta.url）、失败 warn 不 reject、3 秒超时；未引入新依赖/构建工具 |
| 不改变原有业务行为 | ✅ 90 屏 UI 矩阵 90/90 + 回归探针（88/47/70/58/58b/59/63/87/71/86/75/78/80 等）通过 |

**下一步**：工程优化任务书阶段 0–9 全部完成。可回到《图书馆 AI 学习体验重构需求文档》阶段 1+，或用户指定其它任务。

---

## 8. Git

- 独立提交：`feat(phase-9): CSS 按模块加载（manifest.styles + shell/styles.js + 图书馆 Tab 级 CSS）`
- 提交范围：`index.html`、`assets/js/shell/{styles.js,registry.js}`、`assets/js/views/{home,library,notes,tasks}/manifest.js`、`assets/js/views/library/index.js`、`tools/styleLoader.test.mjs`、`tools/probes/_probe89.{html,js}`、`tools/{check-build,check-module-contracts,run-tests}.mjs`、`docs/PHASE-9-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`、`tools/README.md`。
