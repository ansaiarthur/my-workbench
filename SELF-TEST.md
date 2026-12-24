# SELF-TEST · 对照规格第十节与第十二节

> 环境：Windows 11 · Edge `--headless=new`（性能项用 `tools/cdp-run.js` 的真实时间模式）· Node **v26.12.1**
> 服务：`node server.js`（8761）· mock 模型：`node tools/mock-llm.js 8762`
> 探针页均在 `tools/probes/_probe*.html`，真实时间用 `node tools/cdp-run.js <url> [timeout]` 跑。
> 性能契约与预算目标见 [`docs/PERF-CONTRACT.md`](docs/PERF-CONTRACT.md)；数据迁移方案见 [`docs/DATA-MIGRATION.md`](docs/DATA-MIGRATION.md)。

## 一、性能硬指标（规格第十节）

| 指标 | 规格 | 实测 | 结论 |
|---|---|---|---|
| 50MB / 2000 章导入（含元数据） | < 60s，UI 不卡 | 2000 章 / **1.77MB**：入库 + 建索引 **4s**，2000 个索引块，主线程最大停顿 **105ms** | ⚠️ 结构达标；**50MB 未实测**（见说明） |
| 打开已导入书籍到可读 | < 5s | **201ms** | ✅ |
| 翻页 | < 100ms | 5 次平均 **103ms**，峰值 109ms | ⚠️ 略超 3ms |
| 切分页 ↔ 滚动 | < 100ms | 未单独计时（功能与位置保持已验证，见步 3） | 未测 |
| 书内搜索首屏 | < 300ms | 2000 块：**冷读 598ms / 热缓存 4ms**；导入后索引已进内存缓存，打开书时也会后台预热 | ⚠️ 首搜冷启动超；常态达标 |
| 10000 条标注加载 | < 500ms | 冷读 1206ms（IDB 万条一次性）/ 缓存命中 **0ms**；笔记面板首屏 **7ms**（分页 150 条） | ⚠️ 冷读超；面板达标 |
| 向量化 300 万字 | 可中断续跑 | **功能已按用户要求删除**（2026-12-03） | N/A |

**50MB 未实测说明**：生成 50MB/2000 章样本（每章约 25KB）会产出约 10 万个索引块，浏览器内存与测试时长都不可控，本轮用 2000 章 / 1.77MB 验证结构正确性与吞吐（4s），按线性外推 50MB 大概率超过 60s。**同时未实现规格要求的 Web Worker 解析**：`buildIndex` 在主线程每 8 章 `await` 让出一次，实测最大停顿 105ms，界面不冻结但谈不上“零卡顿”。这是明确的未达标项，不是已解决项。

## 二、验收清单（规格第十二节）

| # | 项 | 结果 | 验证方式 |
|---|---|---|---|
| 1 | 侧边栏仅首页 + 图书馆，进入即书库 | ✅ | headless `#/library` 关键字检查 |
| 2 | 拖拽批量导入、封面元数据、重复识别 | ✅ | 探针 2：真实 SHA-256 去重、中文提示、索引后台补全 |
| 3 | 分页可翻页、滚动可连续阅读、切换位置不丢 | ✅ | 探针 11/12：长章书 0.545→0.524→0.524；短章书“回章首”实为章节不足一屏 |
| 4 | 调字号/行距/页宽后高亮仍准确 | ✅ | 探针 12/15：字号 17→24 后 CFI 不变、`draw-annotation` 触发重绘 |
| 5 | 4 色高亮/下划线/笔记/书签/摘录，重启仍在 | ✅ | 探针 14：四类记录、书签、导出、删除、点条目跳回；重启靠 CFI + `create-overlay` 重放 |
| 6 | 选中文本问 AI、流式、引用可点跳转 | ⚠️ | 流式/中断/多轮已测（探针 21/22）；**2026-12-03 起 AI 改为直接提问，不再产生书籍引用**；浮条「问 AI」未单独点测 |
| 7 | 整书提问跨章找依据、不编造 | ❌ 已变更 | 用户决定不做书籍检索，问题直接交给模型；是否能联网取决于模型服务商 |
| 8 | 自定义技能模板、变量替换 | ✅ | 探针 23：默认两技能、开关、新建/改名/删除、5 个变量全部替换 |
| 9 | 书内/全库搜索秒开直达 | ✅ | 探针 18/19：真实索引命中、`<mark>`、分页、点击直达；跨书跳转待真机。**注**：`_probe19` 曾在三栏改版后失效（点的是旧结构的 `[data-act="tab"]`），2026-12-08 改为点 `#leftRail [data-act="rail"]` 后恢复全绿 |
| 10 | 阅读统计、切后台不计时、60s 暂停 | ✅ | 探针 26：前台 20s / 后台 0s / 空闲 80s 只计 60s；5 张主卡 + 复习统计 5 卡 + 学习时长与复习柱状图 + 7 柱 + 84 格 |
| 11 | 断网后阅读/标注/搜索/统计正常，仅 AI 不可用 | ✅ | 探针 21：断网时 AI 提示中文错误，`search()` 仍返回 15 条 |
| 12 | 连接模型成功、失败给可操作中文提示 | ✅ | 探针 20：网络/401/404/成功四类中文文案；`tools/mock-llm.js` 模拟 |
| 13 | 备份 zip 完整恢复 | ✅ | `_probe75`：图书馆 10 个 store、随手记 JSON、任务管理 ZIP 三模块往返；`storage.importAll` 改为单事务并等待 complete 后清缓存 |
| 14 | 未配置模型不崩溃、有引导态 | ✅ | 设置页与 AI 面板均有引导文案，测试连接提示「请先填写 Base URL 与模型名」 |
| 15 | 业务代码无 `indexedDB`/`dexie`/`file://` | ✅ | `grep -rn` 仅 lib 实现内出现 |
| 16 | 全文无 TTS 入口 | ✅ | 已删 `foliate/tts.js` 与 `initTTS` |
| 17 | 深色主题下 iframe 内外同步 | ✅ | 探针 17 + 截图 `screenshots/preview-theme-dark.png` |
| 18 | 学习埋点与复习统计前置 | ✅ | `_probe76`：阅读计时写 `studySessions`、`reviewLogs` 读取聚合、统计页区块；`reviewStats.test.mjs` 19 条 |
| 19 | 章节结束判定用章内进度 | ✅ | `chapterEnd.test.mjs` 14 条：跳章漏触发 / 短书误触发 / 去重 / `progressDone` / `dwellTime`；`_probe43` 28 项通过 |
| 20 | 复习统计面板 | ✅ | `_probe77`：复习次数 / 正确率 / 平均耗时 / 卡片状态 / 近 14 天复习与学习柱状图 / 按书复习 |

## 三、性能基线（对照 `docs/PERF-CONTRACT.md` 第 3 节）

> 每次版本发布前跑一次，把结果**追加**到本表。任一指标劣化超过 20% 且超出预算，视为回归。
> 目标值定义在 [`docs/PERF-CONTRACT.md`](docs/PERF-CONTRACT.md) 第 3 节，本表只记实测。

| 指标 | 目标 | 实测 | 日期 / 版本 | 备注 |
|---|---|---|---|---|
| 首页到可交互 | < 300ms | **33.5ms** | 2026-12-10 M1 | `mw:first-screen`；3 次中位数 |
| 模块首次加载 | < 500ms | **45.6ms** | 2026-12-10 M1 | 图书馆动态 import；3 次中位数 |
| 模块再次进入 | < 100ms | **1.7ms** | 2026-12-10 M1 | home→library 再进入；3 次中位数 |
| 列表滚动 / 拖拽主线程停顿 | < 50ms | 0 条 >50ms（模块切换+搜索期间） | 2026-12-10 M1 | Long Tasks；滚动/拖拽未单独采样 |
| 大书解析最长停顿 | < 50ms（Worker 化后） | **105ms** | P3 基线 | 主线程，未 Worker 化；见第一节 |
| 图书馆常驻内存 | < 150MB | **33.5MB** | 2026-12-10 M1 | `performance.memory.usedJSHeapSize` |
| 全库搜索响应（10 本书） | < 200ms | **425ms（冷读）** | 2026-12-10 M1 | 3 次中位数；热缓存另测 4ms；仍超预算 |
| 便签墙 1000 张滚动 | ≥ 50fps | ⬜ 未测 | — | 分列 DP 2.5ms@400 已知 |
| 便签墙分列 DP | — | **2.5ms @ n=400** | P3 基线 | `columns.test.mjs` `perf-400` |
| 首页 `summary()` | O(1) | ✅ 走 `count()` | P3 基线 | `storage.summaryStats()` |

**M1 基线说明（2026-12-10）**：`app.js` 已埋 `mw:boot-start` / `mw:first-screen` / `mw:route-start` / `mw:module-mount`，`shell/registry.js` 埋 `mw:module-first-load`，`views/library/search.js` 埋 `mw:search`。采集脚本为零依赖 [`tools/perf-baseline.js`](tools/perf-baseline.js)，首轮 JSON 见 [`docs/perf-baseline-20261210.json`](docs/perf-baseline-20261210.json)。

**已知超预算项（不是待优化，是明确未达标）**：
- 大书解析主线程停顿 105ms（预算 50ms）——需要 Worker 化；
- 全库搜索冷读 598ms（预算 200ms）——常态热缓存 4ms 达标，冷启动未解决；
- 10000 条标注冷读 1206ms（见第一节表）——`annCache` 无上限，属性能契约 C3 现存违规。

## 四、复现命令

```bash
cd "E:/Own projects/个人工作台/my-workbench"

# 1) 起服务与 mock（两个终端）
node server.js
node tools/mock-llm.js 8762

# 2) 全量语法检查（.js 是 ESM，临时 .mjs）
python - <<'PY'
import os, subprocess
bad=[]
for dp,_,fns in os.walk('assets/js'):
    for f in fns:
        if not f.endswith('.js'): continue
        p=os.path.join(dp,f); t=p+'.mjs'
        open(t,'w',encoding='utf-8').write(open(p,encoding='utf-8').read())
        r=subprocess.run(['node','--check',t],capture_output=True,text=True); os.remove(t)
        if r.returncode: bad.append((p,r.stderr.strip()[:200]))
print('全部通过' if not bad else bad)
PY
node --check server.js

# 3) 性能基线（M1，需 server 已启动）
node tools/perf-baseline.js docs/perf-baseline-20261210.json

# 4) 真实时间的探针（AI/统计/性能）
node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe28.html" 150000

# 5) 虚拟时间的快速探针（书库/搜索 UI）
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
"$EDGE" --headless=new --disable-gpu --no-sandbox --window-size=1440,900 \
  --user-data-dir="E:/Own projects/个人工作台/my-workbench/_p" \
  --virtual-time-budget=60000 --dump-dom "http://127.0.0.1:8761/tools/probes/_probe19.html" \
  2>/dev/null | grep -o '<div id="out">[^<]*' | head -1
rm -rf _p
```

## 五、探针一览

| 探针 | 覆盖 |
|---|---|
| `_probe.html` | 阶段①基线：书库 1 本、打开书、sections/章节/进度 |
| `_probe2/3/4` | 书库交互、modal 行为、持久化 |
| `_probe5/6/7/8/9/10/11/12` | 排版/模式/长章位置/滚动能力诊断 |
| `_probe14/15/16` | 标注闭环、重绘、四色与跳回 |
| `_probe17` | 主题同步（三套夜间主题 + 截图） |
| `_probe18/19` | 真实索引检索、书内/全库搜索 UI。**19 号 2026-12-08 修过选择器**：三栏布局后左栏是「图标条 `data-act="rail"` + 滑出面板」，原探针仍点旧的 `[data-act="tab"]`，一直取不到 `#searchInput` |
| `_probe20` | AI 设置页：预填/测试连接四类文案/链路/预设 |
| `_probe21/22` | AI 对话：流式/多轮/中断/断网/引用/会话管理 |
| `_probe23` | 技能：默认两个/迁移/开关/变量替换/CRUD |
| `_probe25` | 直接提问：请求无书籍片段、设置页无向量化、站内搜索不受影响 |
| `_probe26` | 统计：前台/后台/空闲计时、图表渲染 |
| `_probe27` | 2000 章导入耗时与主线程停顿 |
| `_probe28` | 打开/翻页/搜索/万条标注耗时 |
| `_probe29` | 初版联网搜索 + 回车发送（已被 30 取代） |
| `_probe30` | Agent loop 初版（服务端循环，已被 31 取代） |
| `_probe31` | **页面侧 Agent**：read_chapter 读当前章/非当前章、web_search、关闭联网、工具不支持降级 |
| `_probe32` | **三层来源**：内部知识 / 书中原文 / 联网检索 / 网页正文四种标签、系统提示检索门槛、web_fetch 抓取、内网地址拦截 |
| `_probe33` | **多轮角色**：请求角色必须是 `assistant`（无 `ai`）；严格角色服务商不再 400；含 `tool` 枚举的 400 不误判为不支持工具 |
| `_probe34` | **Markdown 渲染**：标题/粗体/表格/列表/引用/代码/链接，无原始符号残留；`<script>` 与 `javascript:` 链接被拦；用户消息保持纯文本 |
| `_probe35` | **三栏布局**：1468px 下 240/760/380；图标条常驻 + 再点收回；右栏拖拽与记忆；对照/专注/问答；1168px 右栏抽屉；968px 左栏浮层 |
| `_probe37` | **导入书排版**：白底 CSS 在夜航下背景 `rgb(27,32,37)`；**滚动模式 900px → 正文 765px**；旧双栏被强制单栏 |
| `_probe38` | **真实导入书**《定投十年财务自由》：旧页宽 480 被夹到 720，正文 690px、单栏、居中 |
| `_probe52` | 书架层（封面哈希、待复习角标、掌握度、深色可读） |
| `_probe53` | **排版与目录诊断**：CSP 放行 blob: 后书 CSS 生效、目录深度优先顺序、折叠、缩进层级 |
| `_probe54` | **排版「尊重原书」语义**：书缩进不被兜底盖掉、标题不污染、字号链随 html 缩放、overrideLayout 反压、深色不漏白底 |
| `_probe55` | **目录三问**：长标题截断但 title 完整、读子章节时父章节可收起、字体切换生效 |
| `_probe55e` | **页宽滑块**生效、`pre/code` 保持等宽、三种字体两两不同 |
| `_probe56` | **折叠后仍能定位**（竖线 + `↳ 当前章名` 提示行 + 父标题不被挤压 + 点提示展开）、**页宽占满**实测列宽 |
| `_probe57` | **左栏可拖**（范围夹取、落盘、图标态隐藏把手）、**页宽三模式**折算、拖动侧栏后 pct 跟随、**四个滑块数值实时更新** |
| `_probe58` | **随手记**：存储 CRUD / 数据规范化 / 排序 / **模块隔离** / 墙⇄列表 / 搜索 / 标签筛选 / 自动保存 / 空便签不落盘 / 删除撤销 / 导出 md+json / 导入回环 |
| `_probe58b` | **随手记真实路由链路**：侧边栏四入口（含任务管理）/ 点导航 → hash → 模块挂载 / 切走卸载 / 切回重挂 / **主题跟随**（深浅底色亮度 236→53） |
| `_probe59` | **随手记增强**：列数面板（二次点击 / 4–7 / 预览 / 持久化 / 范围夹取）、**拖拽排序**（墙+列表 / 持久化 / **上下半区落点**）、**回收弧**（默认隐藏 / 接近才高亮 / 松手回收）、**回收站**（`#已回收` 标签 / 恢复 / 彻底删 / 清空）、取消语义回归 |
| `_probe63` | **便签墙分列 + 推开感**：分列结构 / 列优先阅读顺序 / 占位块等高 / **只动源列与目标列**（`crossed=0`）/ **推开逐帧连续**（采样 `top` 需 ≥4 个不同值）/ 上下半区落点 / 收尾清理无残留 / 列数变更后重新分列 / **卡片少于列数时仍建满列** |
| `_probe64` | **拖拽落点稳定性**：向 `.note-card` 派发 `dragover` 时占位块归属正确、同一位置连续 12 次不重启动画、上下半区真的交替 |
| `_probe65` | **抖动复现器**（已修复，6/6 通过）：向 `.note-placeholder` 派发 `dragover`，验证「光标落在占位块自己身上」时它不会被搬走 |
| `_probe67` | **第五轮两个 bug 的回归**：进过图书馆后随手记拖便签**不得弹出 EPUB 导入遮罩**（图书馆内仍要正常弹）/ 编辑便签加标签后点「完成」或 **✕** 都要刷新筛选栏 / 编辑后回收站便签不混回主列表 |
| `_probe68` | **模块化壳契约（P0-1）**：导航由注册表渲染且顺序正确 / 路由懒加载挂载 / 切换时调用 unmount / **离开后 Ctrl+J 与全局搜索不再响应** / 反复切换不叠加 DOM / 重挂后监听能重绑 |
| `_probe69` | **设置分层与迁移（P0-2）**：旧 `mw.settings` 拆成 `mw.shell` / `mw.module.library` / `mw.module.notes` / 值不丢 / 旧 key 保留 / 迁移幂等 / 三个 store 互不影响 / 兼容门面读写正确 |
| `_probe70` | **备份下沉（P0-3）**：全局备份按钮已移除 / 图书馆设置里有备份与恢复 / 文件名符合 `模块名-v版本-YYYYMMDD-HHmm` / 外壳带 module+版本字段 / 跨模块导入被拒绝 / 图书馆 payload 含 tables 与 settings |
| `_probe71` | **首页汇总（P1-1）**：只渲染提供了 `data.summary()` 的模块 / 图书馆、随手记与任务管理数值正确 / **一个模块读取失败只影响自己的卡片** / 恢复后卡片回正 |
| `_probe72` | **左下角外观设置（P1-2）**：顶栏主题下拉已移除 / 左下角入口存在 / 色板 15 个主题三组齐全 / 点选后 `data-theme` 变化并持久化 / `wb:theme` 事件派发 / 点外部关闭 / 重开高亮当前主题 |
| `_probe73` | **任务管理（P2）**：排序规则（未完成 / due / 优先级 / updatedAt）/ 全部·今天·已完成筛选 / 勾选完成 / 新建·编辑·删除二次确认 / 空状态 |
| `_probe74` | **任务模块契约（P2）**：manifest 与注册表懒加载 / mount·unmount 与重挂不叠加 / 独立 DB `my-workbench-tasks` / 设置 key `mw.module.tasks` / `data.summary()` 数值 / 备份文件名与信封 / 跨模块导入拒绝 / 恢复 / 首页卡片与侧栏入口 |
| `_probe75` | **P0 备份端到端**：图书馆 10 个 store 的 JSON/ZIP 往返（含 Blob、设置、批注/书签/会话/技能/索引/卡片/日志/陪学）/ 随手记 JSON 清空后导入（含回收站与标签）/ 任务管理 ZIP 往返（含 doneAt、设置）/ 跨模块导入拒绝 |
| `_probe76` | **P1 学习埋点**：阅读计时停止写 `studySessions`（时长 / 章节 / 生成卡片数 / kind）/ `reviewLogs` 读取聚合（次数 / 正确率 / 按天）/ 统计页复习统计区块渲染 |
| `_probe77` | **P3 复习统计面板**：复习次数 / 正确率 / 平均耗时 / 卡片总数 / 待复习 / 近 14 天复习柱状图 / 近 14 天学习时长 / 按书复习分布 |
| `_probe78` | **设置服务端化（迁移 Stage 2）**：首次接管把本地设置上传 / 换浏览器从服务端回填 / 本地优先不覆盖 / 改设置防抖写透 / `mw.data.mode=idb` 回滚后不再写服务端 / 首页 `<html data-theme>` 注入。**注意：它会改服务端设置，已自带快照与恢复** |
| `_probe79` | **任务管理服务端化（迁移 Stage 3）**：适配器选中 server / 增删改查落盘 / 同 id 更新不重复 / `summaryCounts` 四个数字 / `replaceAll` 整体替换 / IndexedDB 存量任务整批迁移且 id 保留 / 服务端非空时不重复导入。**注意：会改服务端任务，已自带快照与恢复** |
| `_probe80` | **随手记服务端化（迁移 Stage 4）**：适配器选中 server / 增改不重复 / **排序（置顶优先 + updatedAt 倒序 + order 不参与）** / 回收自动补 `#已回收` 标签与 `recycledAt` / 恢复只移除该标签 / `purge`/`purgeAll` / 导出 JSON+MD / 导入回环 / IndexedDB 存量整批迁移。**注意：会改服务端便签，已自带快照与恢复** |
| `_probe81` | **图书馆 8 个小集合服务端化（迁移 Stage 5）**：适配器 server / 8 集合 CRUD / 卡片到期队列（排除未来与暂停、按 due 排序）/ 按书队列 / `setCardsState` 保留 SM-2 字段 / 批量取 / 按书聚合 / `reviewLogs` 按 cardId / `meta` 键值 / `summaryStats` / **`books`+`chunks` 仍走 IDB 且服务端无对应文件** / `exportAll` 带 `__partial` / IndexedDB 存量标注迁移。**注意：会改服务端集合，已自带快照与恢复** |
| `_probe82` | **图书馆书籍与索引服务端化（迁移 Stage 6）**：`putBook` 元数据为 URL 且二进制真的上传 / `listBooks` 封面是带令牌 URL 不含 Blob / **`getBook` 返回带 name 的 File**（裸 Blob 会让 foliate 报 `endsWith` 错误）/ `chunks` 读写清空 / **删书级联三处 404** / `exportAll` 带书籍 Blob 与平铺 chunks（无 `__partial`）/ `importAll` 回环 / IndexedDB 旧书连同文件迁移 / **合并式迁移（服务端已有书时仍补上 IDB 里别的书）**。**注意：会改服务端数据，已自带快照与恢复** |
| `_probe83` | **字体管理**：内置字体可删除并持久化（`fontsHidden`）、新模块实例 restore 后仍生效、**只剩一个字体时拒绝删除**、`restoreDefaults()` 恢复、`css()` 在被删后有兜底。只测内置分支，自定义字体需要真实字体文件（见 Stage 6 说明） |
| `_probe84` | **释放旧数据（迁移 Stage 7）**：idb 模式拒绝释放 / 服务端条数不足时拒绝并报缺口 / 补齐后允许 / `releaseLegacy` 先备份再删三个库与遗留 key / 在用设置 key 不被误删 / 释放后再 inspect 无旧库。**注意：会删除本 profile 的 IndexedDB，符合预期** |
| `_probe85` | **书架分组与标签**：`book.group` 聚成文件夹卡片 / 未分组书单独显示 / 点文件夹进入组内与面包屑返回 / 标签 pill 平铺筛选与清除 / **拖书到另一本书弹框起名后两本一起进组** / 拖到已有文件夹卡片加入该组 / **内部拖书不得弹出 EPUB 导入遮罩，而真拖文件时必须弹**（遮罩是全屏 `position:fixed`，误弹会挡住所有落点）。全程 IndexedDB 模式，不碰服务端 |
| `_probe60` `_probe61` `_probe62` | **布局可行性实验**（不是回归断言，保留作依据）：`column-count` 插入时跨列位移 269px → 分列贪心参差 220px → 列优先 + DP 与 `column-count` 参差完全一致 |

### 纯函数单测

```powershell
node assets/js/views/notes/columns.test.mjs    # 85 条：断点覆盖性 / DP 不劣于均分 / 列优先 / 性能
node assets/js/views/notes/markdown.test.mjs   # 68 条：标题/粗斜体/列表/引用/箭头 / XSS 转义 / 搜索高亮
node assets/js/views/library/study/scheduler.test.mjs # 11 条：SM-2 调度 / 边界
node assets/js/views/library/study/reviewStats.test.mjs # 19 条：复习正确率 / 按天聚合 / 学习会话聚合 / 卡片状态
node assets/js/views/library/study/chapterEnd.test.mjs # 14 条：章内进度 / 跳章 / 短书 / 去重 / 策略切换
node assets/js/views/tasks/taskStore.test.mjs  # 11 条：任务字段收口 / 排序规则
node assets/js/lib/lruCache.test.mjs           # 56 条：LRU 淘汰顺序 / has 不续命 / 容量边界 / 非法容量
node tools/dataStore.test.mjs                  # 91 条：路径越界拒绝 / 原子写 / manifest 幂等 / 损坏拒绝
node tools/zipStore.test.mjs                   # 69 条：ZIP 往返 / CRC32 / deflate 读取 / Zip Slip 拒绝
node tools/dataApi.test.mjs                    # 111 条：数据接口 CRUD / 分页过滤(含数值范围) / Range / 迁移分批 / 二进制删除 / 备份恢复 / 令牌与同源
```

> 合计 **535 条**单测（P3 基线 208 + 本轮新增 327）。服务端用例全部使用系统临时目录，
> 跑完自清理，不会在项目里留下 `data/`。
> `tools/dataApi.test.mjs` 会真的起一个 `startServer({port:0})` 实例并走 HTTP，
> 因为这一层的坑几乎都在 HTTP 边界上（令牌、同源、Range、流式上传），mock 掉等于跳过。

### 随手记截图

> 历史 `preview-*.png` 已移到 `screenshots/`；新截图脚本按原有前缀输出到项目根后，请归档到 `screenshots/`（图片按既有规则不入库）。

```powershell
node tools/shots/cdp-notes4-shot.js "preview-notes4" "chenwu"       # 六态：墙 / 列表 / 标签筛选 / 拖拽中 / 回收弧 / 设置
node tools/shots/cdp-notes4-shot.js "preview-notes4-dark" "shentan" # 深色同上
node tools/shots/cdp-dragshot.js "preview-drag" "chenwu"             # 旧版两态（仍可用）
```

### 2026-12-17 PC 端更新与分页修复验证

| 检查 | 结果 |
|---|---|
| `node --check` 全部改动 JS | 通过 |
| UI 浏览器版（CDP） | `#updateBtn` hidden、`#appVersion` 空、无「本机存储」、外观面板仍有 `#apLegacy` |
| UI 桌面模拟（注入 `window.wbDesktop`） | `#updateBtn` 显示、`#appVersion` = `v1.2.3`、点击 toast「已是最新版本 v1.2.3」、外观面板无 `#apLegacy` |
| 分页根因复现 | 切分页 → 50ms 后 page1 → 按 →×3 到 page4（0.6314）→ 700ms 仍 page4；`pageBtn` 点下一页 → page5 |
| `_probe11` / `_probe12` | 与改前输出一致（base=0.545…backPage=0.727 / fs24=0.500 OK） |
| `_probe72` | pass=15 fail=0 |
| `_probe84` | pass=15 fail=0 |
| `_probe38` | 滚动条流程一致（paginated scrolled=false sb=off） |

> 注：electron-builder 打包/真实更新链未验证（electron-builder 下载超时）；详见 `docs/PC端更新与分页问题-实施报告-20261217.md`。
