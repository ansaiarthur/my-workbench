# 图书馆 UI 优化验证报告

- 任务：task-5「UI 截图矩阵与回归验证」
- 日期：2026-12-10（17:49–17:58，Asia/Shanghai）
- 结论：**可以交付**。30/30 截图通过横向溢出检查，6 个关键探针通过，535/535 单测通过，矩阵期间 0 个 JS 异常 / 0 条 error 级日志。仅存少量 P3 级视觉打磨项与一条测试数据残留备注，详见第 5、6 节。

## 1. 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-10 |
| 分支 / HEAD | `ui/library-optimization-20261210` / `de2bb3978ad3ace6cb5678ac3fce515b9847f895` |
| 应用服务 | <http://127.0.0.1:8761>（HTTP 200，首页 HTML 2,829 bytes，已包含 library-ui / shelf / review / stats / skills-settings 五个新 CSS） |
| 被测地址 | <http://127.0.0.1:8761/#/library>（真实应用壳，非 `tools/probes`） |
| Node | v26.12.1 |
| 浏览器 | Microsoft Edge 158.0.4370.61（`--headless=new`，独立随机调试端口 + 独立 user-data-dir） |
| 系统 | Windows 10 家庭中文版 10.0.19045 |

> HEAD 读取自 `.git/refs/heads/ui/library-optimization-20261210`；验证针对 task-1~4 完成后的工作区。按任务要求未执行任何 git 命令。

## 2. 截图矩阵与横向溢出

- 新增工具：`tools/cdp-ui-matrix.js`（零依赖：Node 内置 `http` + `WebSocket`，无第三方包）。
- 矩阵规模：宽度 **1280 / 1440 / 1920** × 主题 **chenwu（浅色）/ shentan（深色）** × Tab **shelf / review / stats / skills / settings** = **30 屏**，视口高度统一 900。
- 输出目录：`screenshots/ui-optimization/`，文件名 `{width}-{theme}-{tab}.png`；30 个 PNG 已逐张校验，实际尺寸均等于「宽度 × 900」。
- 判定口径（每屏）：
  - `.view`：`scrollWidth <= clientWidth + 1`
  - 文档：`document.documentElement.scrollWidth <= window.innerWidth + 1`
  - 同时确认当前激活 Tab 的 `data-tab` 与目标一致。

### 2.1 每屏溢出检查结果（30/30 PASS）

表格单元格为 `PASS  scrollWidth/clientWidth`；最后一列为 `documentElement.scrollWidth/window.innerWidth`。

| 宽度 | 主题 | shelf | review | stats | skills | settings | documentElement |
|---|---|---|---|---|---|---|---|
| 1280 | chenwu | PASS 1055/1055 | PASS 1064/1064 | PASS 1055/1055 | PASS 1064/1064 | PASS 1055/1055 | PASS 1280/1280 |
| 1280 | shentan | PASS 1055/1055 | PASS 1064/1064 | PASS 1055/1055 | PASS 1064/1064 | PASS 1055/1055 | PASS 1280/1280 |
| 1440 | chenwu | PASS 1215/1215 | PASS 1224/1224 | PASS 1215/1215 | PASS 1224/1224 | PASS 1215/1215 | PASS 1440/1440 |
| 1440 | shentan | PASS 1215/1215 | PASS 1224/1224 | PASS 1215/1215 | PASS 1224/1224 | PASS 1215/1215 | PASS 1440/1440 |
| 1920 | chenwu | PASS 1704/1704 | PASS 1704/1704 | PASS 1695/1695 | PASS 1704/1704 | PASS 1695/1695 | PASS 1920/1920 |
| 1920 | shentan | PASS 1704/1704 | PASS 1704/1704 | PASS 1695/1695 | PASS 1704/1704 | PASS 1695/1695 | PASS 1920/1920 |

**横向溢出失败项：0。** 所有屏 `scrollWidth === clientWidth`，页面级 `scrollWidth === innerWidth`，未出现横向滚动条。

截图路径（30 张）：

```text
screenshots/ui-optimization/1280-chenwu-shelf.png     … 1920-shentan-settings.png
命名规则：{1280|1440|1920}-{chenwu|shentan}-{shelf|review|stats|skills|settings}.png
```

脚本重复运行验证：连续执行两轮 `node tools/cdp-ui-matrix.js`，两轮均为 `SHOTS: 30/30 / CHECKS: 30/30 PASS / JS ERRORS: 0`，退出码 0。

## 3. 关键探针结果

执行方式：`node tools/cdp-run.js "<url>" <timeout>`，探针页 `/tools/probes/` 只加载 `main.css + library.css`（不加载新增页面 CSS），验证目标是行为与结构，不是最终视觉，此为预期。

| 探针 | 超时 | RESULT | 判定 |
|---|---|---|---|
| `_probe2.html` | 200000 | 见下方 OUT（该页按约定不设 `__probeDone`，跑满 200s 后输出） | 全部关键值符合预期 |
| `_probe52.html` | 180000 | `RESULT pass=27 fail=0` | PASS |
| `_probe52d.html` | 180000 | `RESULT pass=22 fail=0` | PASS |
| `_probe77.html` | 180000 | `RESULT pass=10 fail=0` | PASS |
| `_probe83.html` | 180000 | `RESULT pass=14 fail=0` | PASS |
| `_probe85.html` | 180000 | `RESULT pass=21 fail=0` | PASS |

`_probe2` 完整 OUT：

```text
base=1 | afterImport=2 | detail=深读练习册（示例）/idx,夜航手记（测试）/idx |
dupTest=2 | menuBtnFound=true | menuOpen=true | clickInsideKeeps=true |
renamed=夜航手记·改名测试 | faved=true | listView=true/true | gridBack=true |
favFilter=1本/true | search=1 | dupDemo=2 |
toasts=已导入 1 本；《夜航手记（测试）》已建好全文索引（2 块）；
《夜航手记（测试）》已在书库，跳过重复导入；已保存；
《深读练习册（示例）》已在书库，跳过重复导入
```

`_probe2` 关键点：导入后 1→2 本、两本书均建索引、重复导入数量不变（2）、书籍菜单可打开且点击弹窗内部不会误关、重命名/收藏生效、网格↔列表切换正常、收藏筛选 1 本、搜索 1 条、手动导入示例书命中去重（仍 2 本）、Toast 文案正确。

> 说明：`_probe83` 首轮与其它探针并行运行时曾只读到 `OUT: start`（多个 headless Edge 并发时的 CDP 端口竞争），单独重跑得到 `RESULT pass=14 fail=0`；探针本身无失败。

## 4. 单元测试（SESSION-HANDOFF 4.1 全部）

逐条 `node <file>` 执行，10/10 文件通过，合计 **535 passed / 0 failed**。

| # | 测试文件 | 通过 | 失败 | 退出码 |
|---|---|---|---|---|
| 1 | `assets/js/views/notes/columns.test.mjs` | 85 | 0 | 0 |
| 2 | `assets/js/views/notes/markdown.test.mjs` | 68 | 0 | 0 |
| 3 | `assets/js/views/library/study/scheduler.test.mjs` | 11 | 0 | 0 |
| 4 | `assets/js/views/library/study/reviewStats.test.mjs` | 19 | 0 | 0 |
| 5 | `assets/js/views/library/study/chapterEnd.test.mjs` | 14 | 0 | 0 |
| 6 | `assets/js/views/tasks/taskStore.test.mjs` | 11 | 0 | 0 |
| 7 | `assets/js/lib/lruCache.test.mjs` | 56 | 0 | 0 |
| 8 | `tools/dataStore.test.mjs` | 91 | 0 | 0 |
| 9 | `tools/zipStore.test.mjs` | 69 | 0 | 0 |
| 10 | `tools/dataApi.test.mjs` | 111 | 0 | 0 |
| **合计** |  | **535** | **0** |  |

`dataApi.test.mjs` 实际启动 `http://127.0.0.1:14521/`（临时 dataDir），111 条 HTTP 回归全部通过。运行过程中仅有 Node `MODULE_TYPELESS_PACKAGE_JSON` 类型提示（项目未声明 `"type": "module"` 的性能提示），不影响测试结果。

## 5. JS 错误汇总

| 来源 | 数量 | 详情 |
|---|---|---|
| `Runtime.exceptionThrown` | 0 | 无未捕获异常 |
| `Log.entryAdded`（level=error） | 0 | 无脚本错误 / 资源加载错误 |

矩阵脚本在 `Page.navigate` 之前即启用 `Runtime` 与 `Log` 域，覆盖整轮 30 屏的加载与切换过程；两轮运行均为 0。

## 6. 发现的视觉 / 布局问题

按严重程度列出，未粉饰：

### P1 / P2（阻断级、较严重）：无

未发现内容遮挡、错位、横向滚动、暗色主题文字不可读等问题。30 屏逐张人工检查：侧栏、顶栏、Tab、卡片、表单控件布局均正常；浅色（chenwu）与深色（shentan）两套主题色变量均生效，切换主题后页面背景分别变为 `rgb(250,249,247)` 与 `rgb(22,31,32)`。

### P3（轻微，不阻断交付）

1. **统计页空数据图表留白偏大**：`stats` 页「近 14 天复习次数」「学习时长（近 14 天）」在数据全为 0 时只渲染日期轴与基线，没有「暂无数据」空态提示；且图表 SVG（viewBox 720×172）按宽度等比放大，宽屏下更高：推算可视区约 144px（1280）/ 169px（1440）/ 241px（1920），1920 下是一大片空白。截图为 `1280-*-stats.png` / `1440-*-stats.png` / `1920-*-stats.png`。建议：加零数据空态文案，或给 `svg` 设 `max-height`，不影响功能与验收。
2. **设置页首屏信息密度（观察项）**：在 900px 视口高度下，1280/1440 首屏只能看到「连接链路 / 对话模型 / 联网搜索 / AI 陪读」开头，索引与隐私、备份与恢复需滚动。属于内容长度自然结果，不是布局错误；若产品希望一屏总览，可考虑分组折叠或右侧锚点导航。

### 数据 / 环境备注（非 UI 缺陷，但影响截图观感）

- 当前服务端数据中存在 **两本同名《深读练习册（示例）》**：`imxepmzj8ge0x2`（unread）与 `imx78hnto67ift`（reading，进度约 55%）。书架截图中会出现两个重复封面；这是历史测试/导入残留，不是 task-1 书库改动引入的回归。建议正式验收前清理重复数据。
- 技能页当前真实数据只有 1 个技能，刚好走「技能数 <3 → 单列 + 变量参考置底」分支；≥3 技能时的「主列表 + 右侧变量参考」双栏布局本次未能在真实数据下截到（代码已实现 `sk-layout`，建议后续造数补一张视觉验收）。
- 书库当前没有分组文件夹，`folder-card` 与书卡底边对齐只由 `_probe85` 的结构断言与 CSS 复核覆盖，未进入本次截图矩阵。

## 7. 结论

**可以交付。**

依据：

- 截图矩阵 **30/30** 通过，横向溢出失败 **0**，两轮重复运行结果一致；
- 6 个关键探针全部通过（_probe2 关键值全部符合预期；52/52d/77/83/85 合计 94 条断言 0 失败）；
- 单测 **535/535** 通过；
- 矩阵期间 **0 JS 异常 / 0 error 日志**；
- 仅存在 1 个实质 P3 视觉问题（统计页空数据图表留白）、1 个观察项（设置页首屏信息密度）和一条测试数据残留（重复示例书），均不影响功能与交付。

建议（非阻塞）：
1. 清理服务端重复的示例书数据后再做一次最终视觉留档；
2. 统计页补零数据空态提示或限制图表最大高度；
3. 造数补测：≥3 技能的双栏布局、书库分组文件夹卡片对齐、复习页空状态。

## 8. 复现命令

```powershell
# 1) 截图矩阵（30 屏，自动清理 Edge 进程树与临时 profile）
node tools/cdp-ui-matrix.js

# 2) 关键探针
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe2.html" 200000
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe52.html" 180000
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe52d.html" 180000
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe77.html" 180000
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe83.html" 180000
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe85.html" 180000

# 3) 单测（SESSION-HANDOFF 4.1 全部）
node assets/js/views/notes/columns.test.mjs
node assets/js/views/notes/markdown.test.mjs
node assets/js/views/library/study/scheduler.test.mjs
node assets/js/views/library/study/reviewStats.test.mjs
node assets/js/views/library/study/chapterEnd.test.mjs
node assets/js/views/tasks/taskStore.test.mjs
node assets/js/lib/lruCache.test.mjs
node tools/dataStore.test.mjs
node tools/zipStore.test.mjs
node tools/dataApi.test.mjs
```

## 9. 最终复验补记（交付前）

在首轮验证之后，主智能体又做了两处收尾并复验：

1. **统计页零数据空态**：`stats.js` / `library-stats.css` 增加「暂无复习记录」「暂无学习记录」提示。复跑 `_probe77.html` → `RESULT pass=10 fail=0`。
2. **超宽屏布局**：`library-ui.css` 将所有页面改为居中（书库/统计最大 1600，复习 1400，技能 1280，设置 1120；≥2000px 时复习 1600 / 技能 1440 / 设置 1280），避免 2560 / 2840 宽屏上右侧出现大片空白。重跑完整矩阵 → `SHOTS: 30/30 / CHECKS: 30/30 PASS / JS ERRORS: 0`；另做 2560px 宽专项检查 10/10 PASS、无横向溢出。
3. 最终截图以 `screenshots/ui-optimization/` 下最新 30 张为准；截图目录为本地验证产物，已加入 `.gitignore`（可由 `node tools/cdp-ui-matrix.js` 随时重建）。

## 10. 追加：文件夹展开浮层与最近阅读排序（待验收）

- 文件夹展开改成类手机桌面文件夹：24px 圆角、磨砂半透明面板、轻遮罩 + 2px 背景模糊；从被点击文件夹位置缩放淡入（约 200ms），关闭时反向缩小淡出。
- 浮层顶部只保留分组名、数量和关闭按钮；内部默认 4 列网格（窄屏 3/2 列），每本只显示封面和最多两行书名；大量书籍时面板限高并在内部滚动。
- 支持点击遮罩、关闭按钮、Esc 关闭；点击书籍仍打开阅读器；浮层打开时锁定背景滚动。
- 根层未分组书籍按 `lastOpen` 倒序排列，最近点击阅读的书排在最前面（新书用 `addedAt` 兜底）；浮层内书籍同样按最近阅读排序。
- `_probe85` 已扩展浮层打开/关闭、遮罩/Esc/关闭按钮、拖出、大组内部滚动与 4 列、最近排序断言：`RESULT pass=32 fail=0`。
- **已提交并在 `main` 分支（`a4c3651` / `d69e1e5`），等待用户实机验收。**

