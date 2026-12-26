# 阶段 8 报告：桌面端 UI 响应式与交互体验优化

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 8（P2，任务 8.1–8.6）
> 前置：阶段 0–7 全部完成（进入本轮前 HEAD `36db674`，阶段 7 上下文徽标）
> 数据安全：UI 矩阵 / 探针全部用 `os.tmpdir()` 临时 `MW_DATA_DIR`（合成数据）与临时 Edge profile，跑完清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增运行时依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| Electron 最小宽度 | `electron/main.js`：`minWidth 1100 → 900`（按 90 屏 UI 矩阵实测确定；`minHeight` 保持 700） |
| 窄桌面响应式 | `shell.css` 新增 `@media (max-width:1023px)`：侧栏 216px → **64px 图标栏**（导航带 `title`、隐藏文字/分组/版本号）；`.topbar`/`.view` 内边距收紧；阅读器左右栏在 ≤1023 已转浮层；**未做手机/平板布局** |
| UI 验收矩阵 | 新增 `tools/cdp-ui-matrix8.js`：**5 宽度（1920/1440/1280/1024/900）× 2 主题（chenwu 浅 / shentan 深）× 9 屏 = 90 屏全部 PASS**；90 张截图；0 JS 异常 / 0 error 日志；另有 `--widths=720`（1440 的 200% 缩放等效）18/18 PASS；Ctrl+K 跨模块检查 PASS |
| 覆盖屏 | 首页 · 图书馆 5 Tab（书库/复习/统计/技能/设置）· 随手记 · 任务管理 · 阅读器（含 AI 对话区） |
| 数据 / 状态 | 空数据（首页/随手记/任务/统计空态断言）→ 造数（3 书 · 4 卡 · 3 reviewLogs · 2 studySessions · 14 便签 · 10 任务；长书名/长便签/长任务）→ 全矩阵；`_probe88` 还覆盖 loading（首页骨架）、error（`.home-card.is-error`）、空态等 |
| 8.3 高频交互 | ① 随手记回收弧 → **5 秒撤销 Toast**（`showToastAction`，点撤销 `noteStore.restore` 还原）；② 手动排序角标（`manualSort` + `.note-sort-tag`「↕ 手动排序」，与 📌置顶 分开）；③ `Ctrl+K` 跨模块快捷跳转（全库搜索底部 `在随手记中搜索「xxx」` / `在任务中搜索「xxx」`，`lib/crossSearch.js` 只传关键词；其它模块里按 Ctrl+K 也会跳到图书馆并打开全库搜索；任务管理新增搜索框）；④ 阅读器搜索结果 Enter 跳转后 **1.2s 临时高亮**（`reader/searchFlash.js`）+ 结果条目 `tabindex=0`/Enter 可跳；⑤ 主题预览（`THEMES` 加 `bg/ink`、分组护眼标签、外观面板 `.ap-preview` 迷你阅读预览 + 悬停预览） |
| 8.4 统计页空状态 | 顶部「暂时没有复习记录。完成第一张复习卡片后，这里就会显示你的学习趋势。」；「更多统计」近 7 天 / 阅读日历空态文案；卡片状态为空时「还没有卡片…」；原有「暂无复习记录 / 暂无学习记录」保留 |
| 8.5 设置页 | 按用途重组为 5 组：**AI 模型 / 联网与工具权限 / 本地数据与隐私 / 数据备份与恢复 / 索引与性能**；高频项在前；连接链路、预填端点、温度/最大 token、AI 陪读 折叠进 `<details class="set-adv">`；备份导入加确认框；所有 id / data-act 保留（`collectSettings` 不变） |
| 8.6 操作体验 | `ui.js` 弹窗：`role=dialog` / `aria-modal` / 打开聚焦第一个输入 / Tab 焦点圈 / **Esc 关闭** / 关闭后焦点还给 opener；`_probe88` 44 条覆盖焦点、Esc、空态、loading/error、搜索高亮、撤销等 |
| 测试 | 新增浏览器探针 `_probe88` **44/0**；`cdp-ui-matrix8` **90/90**（+ 720 的 18/18 + ctrlK）；回归 `_probe20` / `47` / `70` / `58` / `58b` / `59` / `63` 全部通过；`npm run check` 全绿：lint **314**、contracts 102、build 27、**32 文件 / 2161 断言**（与阶段 7 同；本轮新增的是 UI 矩阵/探针，不是 node 单测） |

---

## 2. 任务书逐条对照

### 8.1 统一 Electron 最小窗口尺寸

| 要求 | 落地 | 验证 |
|---|---|---|
| 检查所有模块最窄可用宽度 | `cdp-ui-matrix8.js` 逐屏量 `.view.scrollWidth <= clientWidth` + `documentElement.scrollWidth <= innerWidth`，并对 900px 下各屏文字/节点就绪做断言 | 90 屏 0 横向溢出；900 下 9 屏 × 2 主题全过 |
| 重新评估 Electron 最小窗口宽度 | `minWidth: 1100 → 900`（`electron/main.js` 注释说明依据）；`minHeight` 保持 700 | 矩阵在 900 全过；1024/1280/1440/1920 也全过 |
| 窗口尺寸与响应式布局匹配 | 原来 1100 与 CSS 断点 1023 不一致；现在 ≤1023 侧栏收 64px 图标栏，正文区 900 宽从 684px → 836px | 900 屏：`view 836/836`（改前 684） |
| 按宽度切换侧栏 / 抽屉 / 单栏 | ≤1023：侧栏图标栏；阅读器右栏/左栏浮层（既有）；≤900 仍可操作 | 900/1024 矩阵 + 阅读器 AI 面板可打开（toggle-right） |
| 重要按钮可点、不重叠、不截断 | 矩阵 `overflowEls` 扫描（元素 right > innerWidth+2）；probe88 各操作可点；全库搜索、设置、备份、撤销、主题面板均有交互断言 | 0 溢出元素；probe88 44/0 |
| 实际 UI 测试定最小宽度，不随意指定 | 先跑 900/1024 发现无溢出（原来 1100 也过），改侧栏后复测；最后 5 宽度全矩阵 | 见 §5 |

### 8.2 完善 UI 验收范围

| 要求 | 落地 |
|---|---|
| 首页 / 图书馆 / 随手记 / 任务管理 / 设置页 / 重要弹窗 / AI 对话区 | 矩阵 9 屏：home · library-shelf/review/stats/skills/settings · notes · tasks · reader（AI 对话区在 reader 右栏）；`_probe88` 覆盖弹窗（modal 焦点）、外观面板、设置确认等 |
| 宽度 1920/1440/1280/1024/900 | 5 宽度 × 2 主题 × 9 屏 = 90 屏（每屏截图 `screenshots/ui-matrix8/{width}-{theme}-{screen}.png`，已 gitignore） |
| 浅 / 深主题 | chenwu（浅）与 shentan（深）全矩阵；`data-theme` 切换 + `wb:theme` 事件 |
| 有数据 / 空数据 / loading / error / 长文本 / 大量数据 / 弹窗 / 抽屉 | 空数据：矩阵先断言 home/notes/tasks/stats 空态再 seeding；有数据：3 书/4 卡/14 便签/10 任务；长文本：超长书名、超长便签、超长任务（seed 里）；loading/error：probe88 G（首页 skeleton → 加载完 → 模拟一个模块 summary 抛错出现 `.home-card.is-error`，其余卡片正常）；弹窗/抽屉：probe88 A（modal 焦点）、E（外观面板）、阅读器左右栏浮层（≤1023）；大量数据：14 便签 / 10 任务 + 矩阵渲染 |

### 8.3 高频交互细节微调

| 项 | 落地 | 验证 |
|---|---|---|
| 随手记回收站撤销 Toast | `noteActions.showToastAction(message,label,onUndo,5000)`；`recycleNote` 回收后弹 `已移到回收站 [撤销]`（5s），点撤销 `noteStore.restore(id)` → 回主列表；删除的 showUndo 复用同一 helper | probe88 C1–C4：toast 文案/撤销按钮/还原/`recycledAt` 清空 |
| 随手记排序状态提示 | `normalizeNote` 新增 `manualSort`（不参与排序键）；`commitDrop` 保存时置 `manualSort:true`；卡片 `↕ 手动排序` 角标（`.note-sort-tag`）+ title；列表行时间 title 标注；置顶仍 📌 置顶 单独显示 | probe88 C5–C7（flag 落库 / 角标元素）；probe59 拖拽仍 56/0 |
| Ctrl+K 跨模块快捷跳转 | 全库搜索弹窗底部 `#gsearchJump` 两个按钮（动态显示「在随手记中搜索「xxx」」「在任务中搜索「xxx」」）；点击 → `setCrossSearch(module, q)`（sessionStorage 只传关键词）→ `location.hash = '#/'+module`；notes `controller.mount` 取 `takeCrossSearch('notes')` 设 `view.keyword`；tasks `mount` 同 + 新增 `#tasksSearch` 搜索框/过滤（标题+备注）；`app.js` 的 Ctrl+K 在非 globalSearch 模块也生效 → 跳 #/library 并打开全库搜索 | probe88 D1–D10（按钮/标签/意图/hash/notes keyword/tasks 过滤）；matrix `ctrlK-from-notes` PASS |
| 阅读器跨书搜索跳转反馈 | 新增 `reader/searchFlash.js`：`flashSearchHit(query)` 在当前文档用 TreeWalker 找词 → `view.getCFI(range)` → 临时 `addAnnotation(highlight)` → 1.2s 后 `deleteAnnotation`（不写 annotations store）；`goto-search` 后 `flashSearchHitSoon`；搜索结果 `tabindex=0 role=button`，`root.onkeydown` 支持搜索框 Enter 跳第一条、结果 Enter 跳转 | probe88 F2–F6（add 1 → 1.5s 后 del；tabindex；Enter 触发 flash） |
| 主题卡片预览 | `THEMES` 每项加 `bg`/`ink`（与 main.css 的 --bg/--text 同值）；`THEME_GROUP_TAGS`（恬淡 低饱和·护眼 / 清朗 明亮·高对比 / 夜间 深色·夜间）；外观面板加 `.ap-preview` 迷你阅读预览（当前主题），悬停色板即预览对应主题 bg/ink，分组名后显示护眼标签，dot title 带标签 | probe88 E1–E7 |

### 8.4 统计页空状态

- 顶部空态卡：`暂时没有复习记录。完成第一张复习卡片后，这里就会显示你的学习趋势。`（`review.total` 与 `study.count` 都为 0 时）。
- 「更多统计」：近 7 天 → `暂无近 7 天阅读时长`（原来只有坐标轴）、阅读日历 → `暂无阅读日历记录`、按书分布已有空态、卡片状态 → `还没有卡片；在阅读器工具栏点「卡片」可以按章生成`。
- 原 `暂无复习记录` / `暂无学习记录` 保留。
- probe88 B1–B4 在空数据上验证。

### 8.5 优化设置页信息结构

- 5 组：**AI 模型**（Base URL / 模型名 / API Key / 测试连接 + `<details>` 高级：连接链路、一键预填、温度、最大 token、AI 陪读）→ **联网与工具权限**（webSearch 开关 / Tavily Key / read_chapter 说明）→ **本地数据与隐私**（隐私提示原文 / 上下文徽标 / API Key 只存本机）→ **数据备份与恢复**（导出 / 导入 / includeSecrets / 说明）→ **索引与性能**（全文索引只用于本地搜索，不参与 AI）。
- 高频项在前；不常用高级设置 `<details class="set-adv">` 折叠；备份导入（覆盖式替换）加 `confirmBox` 二次确认与说明；所有 id / data-act / `collectSettings` 读取逻辑不变。
- 验证：probe20（预填/链路/测试连接/未配置引导）通过；probe47（陪读开关）15/0；probe70（备份按钮）18/0；矩阵 settings 屏 10 次通过。

### 8.6 补充操作体验测试

- 弹窗：`role="dialog" aria-modal="true" aria-label`、tabindex=-1、打开聚焦第一个输入（无输入则聚焦弹窗）、Tab/Shift+Tab 焦点圈、Esc 关闭（`defaultPrevented` 时不重复）、关闭后焦点还给 opener（跳过已销毁的）。
- `_probe88` 覆盖：A 弹窗焦点/Esc；B 统计空态；C 撤销/角标；D Ctrl+K；E 主题预览；F 搜索闪烁/键盘；G 首页 loading/error。
- 200% 缩放：`cdp-ui-matrix8 --widths=720`（1440 的 200% 等效）18/18 PASS（5 主题屏 × 2 主题）。
- 长文本/长文件名：seed 的长书名/长便签/长任务进入矩阵；表单错误反馈沿用原有 toast/内联提示（probe20 等覆盖）。

---

## 3. 技术方案 / 关键实现

### 3.1 响应式（`assets/css/shell.css`、`electron/main.js`、`assets/js/shell/chrome.js`）

```css
@media (max-width: 1023px) {
  :root { --sidebar-w: 64px; }
  .sidebar { padding: 14px 8px 12px; }
  .brand-text, .nav-group, .app-version { display: none; }
  .nav-item { justify-content: center; padding: 10px 0; gap: 0; }
  .nav-item > span:not(.nav-icon) { display: none; }
  .sidebar-foot .btn-ghost.wide { font-size: 11px; ... }  /* 外观设置/检查更新 换行显示 */
  .topbar { padding: 0 14px; } .view { padding: 16px; }
}
```
- 导航 anchor 加 `title="${m.title}"`（图标栏 hover 提示）。
- `electron/main.js` `minWidth: 900`（注释记录依据：cdp-ui-matrix8 90 屏 + 720 zoom）。
- 阅读器 `≤1023` 的浮层布局是既有（5.2a 之前就有），本轮不改；窄屏默认 `rightOpen=false`，矩阵里点 `toggle-right` 打开 AI 栏后测量。

### 3.2 UI 矩阵 `tools/cdp-ui-matrix8.js`

- 参数：`--url=`、`--widths=1920,1440,...`、`--no-shots`、`--quick`。
- 流程：导航 → 空态断言（home / notes / tasks / stats）→ 等首轮迁移完成 → 用 page 内 `storage` / `noteStore` / `taskStore` 造数（3 书：`mx8-book`（demo epub + buildIndex）、长标题书、夜航手记；4 卡；3 reviewLogs；2 studySessions；14 便签含置顶/标签/长文；10 任务含长标题）→ `Page.reload`（注意：`Page.navigate` 只改 hash 不重载模块状态，第一次 1920 pass 曾因此显示空数据）→ 逐主题逐宽度逐屏（home / library 5 tab / notes / tasks / reader）量 `.view` 与 doc 溢出、主题、文本量，截图 → 结尾 Ctrl+K from notes 检查。
- 每屏判据：`v.scrollWidth <= v.clientWidth+1`、`de.scrollWidth <= innerWidth+1`、`data-theme` 正确、`textLen>20`、无 `overflowEls`。
- 诊断：`Page.addScriptToEvaluateOnNewDocument` 记录 4xx/5xx 响应体到 `sessionStorage.__mwFailBodies`；`[LOG-ERROR@rowN]` 标注发生在第几行。

### 3.3 其他

- **撤销**：`showToastAction(message,label,onUndo,ms=5000)` 生成 `.toast.show.toast-undoable` + `.toast-undo` 按钮；`recycleNote` 传 `noteStore.restore(id)`；`showUndo`（删除）改为复用它。
- **manualSort**：`noteStore.normalizeNote` 加 `manualSort: n.manualSort === true`；`commitDrop` 保存 `{...src, updatedAt, manualSort:true}`；`noteList.cardHTML` 加 `.note-sort-tag`。
- **crossSearch**：`assets/js/lib/crossSearch.js` — `setCrossSearch(moduleKey, query)` / `takeCrossSearch(moduleKey)`（sessionStorage `mw.crossSearch.<module>`，一次性消费）。
- **tasks 搜索**：`view.keyword`、`visibleTasks()` 过滤 title+note、`#tasksSearch` 输入（`onInput` → renderBody）、空态「没有匹配「…」的任务」；mount 时取 `takeCrossSearch('tasks')`。
- **searchFlash**：TreeWalker 找文本 → range → `view.getCFI(c.index, range)` → `addAnnotation({value, key:'y', kind:'highlight'})` → 1200ms `deleteAnnotation`；`flashSearchHitSoon` 260ms 起步、最多 4 次（每次 220ms）。
- **theme**：`THEMES[].bg/ink`（从 main.css --bg/--text 抄来）、`THEME_GROUP_TAGS`、`appearance.js` 的 `setPreview` 与 hover 监听；`shell.css` `.ap-preview`。
- **stats**：`stats-empty-note` / `stats-chart-empty` / `empty`。
- **ui.js modal**：`modalFocusStack`（数组）+ 全局 keydown（Esc、Tab trap）+ `setTimeout(0)` 聚焦第一输入；`closeModal` 弹栈并 `el.isConnected` 后 `focus()`。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `electron/main.js` | `minWidth 1100 → 900` + 依据注释 |
| `assets/css/shell.css` | ≤1023 紧凑图标侧栏；`.ap-preview` / `.ap-group-tag` 主题预览样式 |
| `assets/css/library.css` | `.gsearch-jump` 跨模块跳转区样式 |
| `assets/css/library-stats.css` | `.stats-empty-note` |
| `assets/css/library-skills-settings.css` | `.set-adv` / `.set-adv-body` |
| `assets/css/notes.css` | `.note-sort-tag` |
| `assets/css/tasks.css` | `.tasks-filter-row` / `.tasks-search` |
| `assets/js/shell/chrome.js` | nav 项 `title` |
| `assets/js/shell/appearance.js` | 迷你阅读预览 + 悬停预览 + 分组护眼标签 + dot title |
| `assets/js/lib/theme.js` | THEMES 加 `bg`/`ink`；`THEME_GROUP_TAGS` |
| `assets/js/lib/ui.js` | 弹窗焦点管理（聚焦/陷阱/Esc/还原/aria） |
| `assets/js/lib/noteStore.js` | `manualSort` 字段 |
| `assets/js/lib/crossSearch.js`（新） | 跨模块搜索意图（sessionStorage 只传关键词） |
| `assets/js/app.js` | 非搜索模块 Ctrl+K → #/library + 打开全库搜索；pendingGlobalSearch |
| `assets/js/views/library/index.js` | 全库搜索底部 `#gsearchJump` + 跳转按钮 + 动态标签 |
| `assets/js/views/library/ai.js` | 设置页 5 组重组 + 高级 details + 备份导入 confirmBox |
| `assets/js/views/library/stats.js` | 空态 banner + 更多统计空态 + 卡片状态空态 |
| `assets/js/views/library/reader/events.js` | goto-search 后 flash；root.onkeydown（搜索框/结果 Enter） |
| `assets/js/views/library/reader/panes.js` | 搜索结果 `role=button tabindex=0` |
| `assets/js/views/library/reader/searchFlash.js`（新） | 1.2s 临时高亮 |
| `assets/js/views/notes/noteActions.js` | 回收撤销 Toast；showToastAction；commitDrop manualSort |
| `assets/js/views/notes/noteList.js` | 手动排序角标 / 列表 title |
| `assets/js/views/notes/controller.js` | mount 消费 crossSearch('notes') |
| `assets/js/views/tasks/index.js` | 任务搜索框 + keyword 过滤 + crossSearch('tasks') 消费 |
| `tools/cdp-ui-matrix8.js`（新） | 阶段 8 UI 验收矩阵（90 屏 + 720 zoom + ctrlK + 诊断） |
| `tools/probes/_probe88.html` / `_probe88.js`（新） | 44 条交互/状态探针 |
| `.gitignore` | 加 `screenshots/ui-matrix8/` |
| `docs/PHASE-8-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 阶段 8 完成 / 新基线 / 下一步 |
| `README.md` | 测试数、阶段 8 说明 |
| `tools/README.md` | 矩阵 / 探针入口 |

未改：`server.js`、`dataApi/*`、`dataStore.js`、`zipStore.js`、`restoreEngine.js`、`llmClient.js`、`study/*`、`assets/js/views/library/reader/` 其它模块、`data/` 与 `.desktop-userdata/`。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | **314** 个文件，0 失败（PASS；310 + `crossSearch.js` + `searchFlash.js` + `cdp-ui-matrix8.js` + `_probe88.js`） |
| `npm run test:contracts` | 102 通过 / 0 失败 |
| `npm run build:check` | 27 通过 / 0 失败 |
| `npm test` | **32 文件 / 2161 断言 / 0 失败**（本轮未加 node 单测，新增为 UI 矩阵/探针） |

### 5.2 `tools/cdp-ui-matrix8.js`（真实 Edge headless + 临时 server/临时数据）

```
ROWS: 90 · PASS: 90/90
SHOTS: 90 · JS ERRORS: 0 exception(s), 0 log error(s)
CHECK [ctrlK-from-notes] PASS
FINAL FAIL COUNT: 0
```
- 空态断言：`EMPTY notes has empty-state: true`、`EMPTY tasks has empty-state: true`、`EMPTY stats has 暂无复习记录/暂无学习记录: true`。
- 矩阵 90 屏：1920/1440/1280/1024/900 × chenwu/shentan × home/library-shelf/review/stats/skills/settings/notes/tasks/reader。
- 200% 缩放等效：`--widths=720 --no-shots` → **18/18 PASS**（720 宽 × 2 主题 × 9 屏）。
- 另：`--quick --no-shots`（900）18/18；初版发现并修了两个矩阵脚本问题（`Page.navigate` 同 hash 不重载 → 改 `Page.reload`；≤1023 默认 rightOpen=false → 点 toggle-right 打开 AI 栏）；**不是产品失败**。
- 诊断中发现：造数若与首轮迁移（空态触发）并发，Windows 上 `dataStore.atomicWrite('manifest.json')` 会偶发 `EPERM` → migration/complete 500 → 客户端回退 IDB（旧库 count 变 14）。这是既有 dataStore 的 Windows 并发边界，不在阶段 8 改动面；矩阵已加「等 migration.status=completed 再 seed」避免复现。**未改 dataStore**。

### 5.3 `_probe88`（真实 Edge + 临时 MW_DATA_DIR，空数据起步）

**44 passed / 0 failed**：A 弹窗焦点（6）、B 统计空态（4）、C 回收撤销 + 手动排序（7）、D Ctrl+K 跨模块（10）、E 主题预览（7）、F 搜索闪烁/键盘（6）、G 首页 loading/error（3）等（另有前置/辅助检查）。首跑 39/1（F5 是探针自己把搜索索引当成了存在，改直接放一条结果后 41/0；加 G 后 44/0）。

### 5.4 回归探针（同一临时 server / mock-llm）

| 探针 | 结果 |
|---|---|
| `_probe20` AI 设置页（预填/链路/测试连接/未配置） | 输出与既有一致（token ok / settingsOpen / prefill / net / auth / model / ok / empty / direct / proxy / preset 全部正常） |
| `_probe47` 陪读设置 | **15/0** |
| `_probe70` 备份 UI | **18/0** |
| `_probe58` 随手记 | **56/0**；`_probe58b` **22/0**；`_probe59` **56/0**；`_probe63` **33/0** |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile、基线 worktree 等已删；无残留 server / mock-llm / Edge 进程。
- 未重跑全部 100+ 历史探针（改动面：shell CSS、设置、弹窗、notes、tasks、reader 搜索）；未跑 Electron 安装包 / 真窗口。

---

## 6. 行为变化 / 差异说明 / 已知限制

**行为变化（有意）**
- Electron 窗口可缩到 900×700；≤1023 时侧栏 64px 图标栏（文字隐藏，hover title）；`view` 内边距变小。
- 随手记回收后 toast 变「已移到回收站 [撤销]」（5 秒）；删除的撤销共用 helper；便签数据多 `manualSort` 字段（默认 false）。
- 任务管理新增搜索框（`#tasksSearch`，标题+备注）；`view.keyword` 参与过滤；空态有「没有匹配「…」的任务」。
- Ctrl+K 在非图书馆模块也可用（会先跳图书馆，再弹全库搜索）；全库搜索弹窗多底部跨模块入口（只传关键词，不跨模块读 store）。
- 设置页结构重组（5 组 + 2 个 details 折叠）；备份导入多一个确认框。
- 弹窗 Esc 可关（以前多数没有）；打开自动聚焦第一输入；Tab 圈住；关闭还焦点。
- 统计页空态文案增加；主题面板加预览/护眼标签。

**差异说明（以代码为准）**
- 任务书 8.1 说「根据宽度切换侧栏、抽屉和单栏布局」——阅读器左右栏的抽屉行为是既有（≤1023），本轮补的是**壳侧栏**的图标栏；没有做手机/平板专属布局。
- 任务书 8.2 的「大量数据」用 14 便签 / 10 任务 / 4 卡 / 3 书代表（不是 1 万条级别，那属于 4.7 的存储基准）。
- 8.3「搜索结果 Enter 跳转」原本代码没有 Enter 绑定；本轮补了搜索框 Enter → 第一条结果、结果条目 tabindex + Enter 跳转；闪烁高亮只在能定位到搜索词时出现（找不到就安静放弃，不报错不跳错）。
- 8.5 的「索引与性能」当前无独立可调项，放的是只读说明（全文索引用途/内存加载策略）。
- 200% 缩放用 720px CSS 视口等效验证（不是改浏览器 zoom 设置）。

**已知限制 / 未解决**
- Electron 真窗口未启动（本环境不能跑 GUI 安装包）；`minWidth:900` 以 Edge 视口矩阵为验证依据。
- 弹窗焦点陷阱基于可见可聚焦元素（`offsetParent !== null`）；若以后有 `position:fixed` 元素可能需调整。
- 手动排序角标只记「拖过」（manualSort=true）——之后编辑内容不会清掉它（有意，排序状态仍成立）；批量/旧数据没有该字段 → 不显示。
- Ctrl+K 在非图书馆模块：先跳转 → 再打开弹窗（约 60ms 延迟，模块加载中可能稍慢）；若模块加载失败则不会弹。
- 发现既有 `dataStore.atomicWrite` 在 Windows 并发 rename 时可能 EPERM（见 §5.2）——阶段 8 未改；属既有限制，建议后续专门处理（重试/退避）。
- 未重跑所有历史探针；未做移动端。

---

## 7. 阶段 8 验收标准

| 验收标准 | 结论 |
|---|---|
| 所有主要桌面模块在支持的窗口范围内布局正常，重要操作可以完成 | ✅ 90 屏矩阵 90/90（1920–900 × 浅/深 × 9 屏）+ 720 zoom 18/18；`_probe88` 44/0 覆盖主要交互；关键回归探针通过 |
| 手机端和平板端不属于本阶段交付范围 | 未做（只在 900+ 桌面宽度验证；720 仅作 200% 缩放等效检查） |

**下一步**：阶段 8 完成，可进入阶段 9（CSS 按模块加载）或用户指定其它。

---

## 8. Git

- 独立提交：`feat(phase-8): 桌面端 UI 响应式与交互体验（900 最小宽度 + 全模块矩阵 + 撤销/跨模块跳转/搜索闪烁/主题预览/设置重组/弹窗焦点）`
- 提交范围：`electron/main.js`、`assets/css/{shell,library,library-stats,library-skills-settings,notes,tasks}.css`、`assets/js/{app.js,shell/chrome.js,shell/appearance.js,lib/theme.js,lib/ui.js,lib/noteStore.js,lib/crossSearch.js}`、`assets/js/views/library/{index.js,ai.js,stats.js,reader/events.js,reader/panes.js,reader/searchFlash.js}`、`assets/js/views/notes/{noteActions.js,noteList.js,controller.js}`、`assets/js/views/tasks/index.js`、`tools/cdp-ui-matrix8.js`、`tools/probes/_probe88.{html,js}`、`.gitignore`、`docs/PHASE-8-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`、`tools/README.md`。
