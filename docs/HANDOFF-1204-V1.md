# my-workbench 开发交接文档

> 给下一个 Agent：这是**唯一权威交接材料**。动手前至少读完第 0、1、3、5 节。
> 生成时间：2026-12-04 20:35 · 项目路径：`E:/Own projects/个人工作台/my-workbench/`
> 工作日志：`E:/Own projects/个人工作台/.workbuddy/memory/2026-12-04.md`（按天追加）
> **远端仓库**：https://github.com/ansaiarthur/my-workbench （私有，`main` 分支已跟踪 `origin/main`）

---

## 0. 快速开始（四条）

1. **启动服务**（不要假设它在跑）：
   ```bash
   cd "E:/Own projects/个人工作台/my-workbench"
   node server.js            # 8761
   node tools/mock-llm.js 8762   # 可选：AI 验证用 mock
   ```
   浏览器开 `http://127.0.0.1:8761/#/library`。默认 hash 是 `#/home`（占位首页），不带 `#/library` 会看到空页。
2. **不能 `file://` 直开**：ESM、`fetch('/demo-book.epub')`、EPUB 解析都依赖 http。
3. **端口**：本项目 8761；8733 是原 `personal-workbench`，别混。两者可同时开。
4. **工作方式**：用户要求「一个小功能一步步做」——一次只改一个点，验证、写日志，再下一个。界面与注释用中文，注释只写「为什么」。

### 0.1 推送到远端（踩过的坑）

- 远端 URL 已配好且**不含 token**（`git remote get-url origin` 应是纯 https 地址）。推送走系统凭据管理器，不要把 token 写进 URL 或配置。
- 首次推送时远端已有 GitHub 自动生成的 `Initial commit`（含占位 README），直接 `git push` 会被拒。正确做法是 `git fetch` 后 `git rebase FETCH_HEAD`，**不要 force push**。
- README 冲突（远端占位版 vs 本地完整版）：保留本地完整版，删掉 `# my-workbench` 那一行。
- 用 fine-grained token 时，除了「仓库范围」要包含目标仓库，**Repository permissions → Contents 必须是 Read and write**；只给 Read-only 会报 `Write access to repository not granted`。
- 推送后如用 `https://user:token@...` 临时 URL，Windows 凭据管理器会被写入一条 `git:https://github.com` 记录，建议 `cmdkey /delete:git:https://github.com` 清掉。

**规格来源**：
- `C:/Users/ansai/Downloads/图书馆模块-Agent提示词.md`（功能/验收）
- `C:/Users/ansai/DoubaoWork/chats/2026-12-04/new-chat/阅读应用三栏布局规格说明.docx`（三栏布局，已实现）
- 两者冲突处**以本文第 1 节为准**。

---

## 1. 项目定位与不可动摇的决策

### 1.1 是什么
一个**独立的、可联网的**个人阅读工作台：左侧仅「首页 + 图书馆」，首页占位；图书馆含书库 / 统计 / 技能 / 设置四个 Tab。核心是 EPUB 三栏阅读器（目录 · 正文 · AI）。

### 1.2 有意偏离（**不要改回去**）

| 规格/旧设定 | 实际实现 | 原因 |
|---|---|---|
| 在已有工作台加模块 | 独立目录 `my-workbench/`、独立端口、独立存储 | 用户要求重新搭；数据天然隔离 |
| 纯本地不联网 | 可联网，AI 走 `/api/ai/*` 转发 | 用户要求；API Key 不落服务端 |
| Vite + TS + React | 零依赖原生 JS ESM + Node 静态服务 | 原工作台禁止框架/构建链 |
| dexie / jszip / FlexSearch | 原生 IndexedDB 封装 / 手写 ZIP / 自建 tokens | 依赖克制 |
| RAG 检索书籍片段 | **不做向量化、不做 RAG**（用户 2026-12-03 决定） | AI 直接回答；需要时由模型自己调工具读章节/联网 |
| 6 个预设技能 | **只剩「生成思维导图」**（可启用/关闭） | 原「阅读向导」长提示词会压制联网与自由作答，已删 |
| 三栏等比分摊 | 左 240 / 正文限宽 / 右 380，辅助栏可收可浮 | 用户给的布局规格 |
| 双栏排版 | **强制单栏** | 旧双栏会渲染空白第二页 |
| P1 与笔记/任务联动 | 不适用 | 新工作台没有这些模块 |

### 1.3 明确不做
TTS/朗读、在线书城、云同步、账号体系、PDF/MOBI/AZW3、整书自动翻译、社交分享、向量化（用户明确不要）。

### 1.4 许可边界
只用上游 `johnfactotum/foliate-js`（MIT，LICENSE 已随库）。个人自用不分发无开源义务；一旦分发改造版需注意 AGPL/MIT 混合问题。

---

## 2. 当前进度

### 2.1 总览

| 阶段 / 步骤 | 内容 | 状态 |
|---|---|---|
| 阶段① | 项目骨架、5 抽象层、书库、真实 EPUB 三栏、15 套主题、示例书 | ✅ 2026-12-02 |
| 步 2 | 书库交互：导入/去重/视图/筛选/搜索/重命名/删除/收藏/持久化 | ✅ 2026-12-02 |
| 步 3 | 排版与模式：字号/行距/页宽/字体、分页↔滚动、位置保持、按书记忆 | ✅ 2026-12-02 |
| 步 4 | 标注闭环：4 色高亮/下划线/笔记/书签/摘录/导出/跳回、重排重绘 | ✅ 2026-12-02 |
| 步 5 | 主题同步：夜航/墨夜/深潭 iframe 内外全深、高亮可见 | ✅ 2026-12-02 |
| 步 6 | 全文搜索：真实索引、书内 Ctrl F、全库 Ctrl K、分页、同书跳转 | ✅ 2026-12-02 |
| 步 7 | AI 设置页：预填、四类测试连接文案、链路切换 | ✅ 2026-12-02 |
| 步 8 | AI 对话：SSE 流式、中断、多轮历史、会话增删改名、存笔记/摘录 | ✅ 2026-12-03 |
| 步 9 | 技能：只剩「生成思维导图」（可开关）+ 自定义 CRUD + 变量替换 | ✅ 2026-12-03 |
| 步 10 | RAG / 向量化 | **取消**（用户决定） |
| 步 11 | 阅读统计：前台计时、后台暂停、60s 空闲截断、图表 | ✅ 2026-12-03 |
| 步 12 | 备份导出/恢复 | ⚠️ 代码有，**未做端到端回归**（见 2.3） |
| 步 13 | README / SELF-TEST / 变更说明、性能实测 | ✅ 2026-12-03（部分指标未达标） |
| 步 14 | 三栏布局规格（宽屏/断点/模式/状态记忆/左栏图标条） | ✅ 2026-12-04 |
| 追加 | AI Agent loop（read_chapter / web_search / web_fetch，4 轮） | ✅ 2026-12-04 |
| 追加 | Markdown 渲染、role 修复、工具误判修复、封面/页宽/滚动修复 | ✅ 2026-12-04 |
| 追加 | 书页滚动条改为自绘（细/无轨道/闲置淡出/靠近边缘唤醒） | ✅ 2026-12-04 |
| 复习① | 存储 v2（cards/reviewLogs/studySessions）、SM-2 调度、复习 Tab 自评 | ✅ 2026-12-04 |
| 复习② | 按书文件夹、章节末卡片生成、chatJSON 结构化输出 | ✅ 2026-12-05 |
| 陪读A | 章节结束策略表、陪读会话状态机、右侧第三个 Tab | ✅ 2026-12-05 |
| 陪读B | 摘录→CFI 定位、看原文跳转与高亮 | ✅ 2026-12-05 |

### 2.2 关键模块现状

**AI 陪读与复习（第一阶段已完成，2026-12-04）**
- 方案文档：`AI陪读与复习功能技术方案.docx`（**本地参考，未入库**）。接口契约：`docs/STAGE1-CONTRACT.md`（已入库，后续阶段照它分派）。
- **存储**：DB 版本 1→2，新增 `cards` / `reviewLogs` / `studySessions`。索引改用 `STORE_INDEXES` 映射表按 store 声明（旧逻辑表达不了 due/state 这类索引）。
- **到期查询必须走索引**：`listDueCards` 用 `index('due').openCursor(IDBKeyRange.upperBound(now))`，不要 `getAll()` 再 filter（上万卡片会卡主线程）。`countDueCards` 也必须过滤 `state:'suspended'`，否则「待复习 N 张」与实际队列数量对不上。
- **调度**：`views/library/study/scheduler.js` 是纯函数（无 storage/DOM 依赖），可 `node scheduler.test.mjs` 直接跑 11 个用例。`interval` 经唯一出口归一，保证 ≥1，杜绝 `due=now` 死循环。
- **复习页**：图书馆内第 5 个 Tab（`state.screen = 'review'`），**不新增 hash 路由**。自评模式：问题 → 摘录折叠 → 答案+要点 → 四档自评（0/2/4/5）→ 重算落库 → 写 reviewLogs。
- **每日上限是软提示**：30 张只用于文案，不 disabled 按钮、不截断队列。
- **级联删除顺序**：`state.js` 的 `data.removeBook` 必须先取卡片 id 再删卡片，否则 reviewLogs 清不掉。
- **备份**：`exportAll` 遍历 `STORES` 自动覆盖新表，本阶段无需改 `backupProvider`。但备份格式 `version: 1` 未动，做备份时需处理「旧备份不含新表」的提示。

**AI 陪读与复习（第二阶段已完成，2026-12-05）**
- 契约：`docs/STAGE2-CONTRACT.md`。方案文档 `AI陪读与复习功能技术方案.docx` 是**本地参考、未入库**。
- **复习页是「按书文件夹」**：首屏列出有卡片的书（卡片总数 / 今日待复习 / 上次复习），点进去才是这本书的队列。「全部书籍」保留为跨书混合入口。三层状态：`view`（folders/cards）、`activeBookId`（null=全部）、`cardsMode`（list/queue）。
- **按书查询在 storage 层**：`listCardsByBook`（两次全表读 + 内存聚合，禁止 N+1）、`listDueCardsByBook`（走 bookId 索引，**不要**走 due 索引）、`countDueCardsByBook`（复用前者长度）。`reviewLogs` 无 bookId，靠 `cardId→bookId` 映射反查；孤儿日志跳过不造幽灵分组。
- **卡片生成入口**：阅读器工具栏「卡片」按钮，手动触发（不自动，避免 200 章的书产生上千张卡）。未配模型先引导去设置；同章已有卡先确认。
- **`chatJSON` 的回退边界**：只有 `kind === 'tools_unsupported'` 才回退到提示词模式。网络/鉴权/模型名错误必须原样上抛，否则会被包成「JSON 解析失败」误导排查。回退时追加 **user** 消息（不是 system，MiniMax 这类要求 system 只能在开头）。
- **JSON 提取三级**：整段 → ```json 块 → 首括号到末括号；第三级按「谁先出现」选 `{}` 或 `[]`，否则 `[{...}]` 会被截成内层对象丢数组外壳。
- **cardGen 不写库**：`generateCardsForChapter` 只返回归一化数据，失败时整批不写，避免半批脏卡片。因 `ai.js` 的 `readChapterTool`/`CHAPTER_LIMIT` 未导出且禁止改 `ai.js`，cardGen 内另有一份只读正文的实现，**改一处要同步另一处**。
- **mock 的 CORS**：`tools/mock-llm.js` 的流式响应、错误响应、OPTIONS 预检都必须带 `Access-Control-Allow-Origin`。少任何一个，浏览器直连一律显示 `Failed to fetch`，看不到真实状态码，排查会严重跑偏。

**AI 陪读（第三阶段 A/B 已完成，2026-12-05）**
- 契约：`docs/STAGE3A-CONTRACT.md`、`docs/STAGE3B-CONTRACT.md`。
- **章节结束判定是策略表**（`study/chapterEnd.js`）：用户要求保留换判据的余地，所以 `STRATEGIES` 里 `nextChapter` 已实现，另三个留空壳 + TODO。换判据只填函数体，`reader.js` 不动。去重键是 `chapterIndex`（刚读完那章），往回翻要清标记。
- **陪读会话**（`study/companion.js`）：`runId` 单调递增作废在途请求，否则迟到的模型结果会把 `aborted` 推回 `awaiting`。出题失败退 `idle`、评估失败退 `awaiting`，不卡死中间态。
- **CFI 定位**（`study/locate.js` + `study/anchor.js`）：三级降级 exact → prefix → fuzzy(LCS)。
  - **模糊匹配绝不能用字符集合计数**：中文倒序字符串的字符完全相同，纯计数给 1.0 高分，会把不相关内容判成命中。必须用最长公共连续子串占比。
  - 归一化偏移换 DOM offset 是两段式（TreeWalker 定位节点 → 节点内按码点跳过被丢弃字符）；start/end 分别独立定位才能跨 `<p>`。
  - 定位失败**必须返回 null 并让 UI 显示「没找到」**，不能给假位置。
- **陪读高亮不写库**：只存 `state.companionMarks`，不进 `annotations` store。换章、离开阅读器、`onCreateOverlay` 都要相应清理或重画。
- **`excerpt` 不能用 `clamp`**：截断会补省略号，导致逐字定位必然失败。用 `excerptOf`，超长直接丢弃。prompt 里明确「宁可留空也不要编造」（编造摘录定位率实测为 0）。
- **踩坑：foliate 没有 `nextSection()`**。只有 `next`/`prev`/`goTo`。用 `state.view?.nextSection?.()` 这种可选链会**静默什么都不做**，表现为「切章后高亮没清」的假故障。测切章要用 `goTo(toc[1].href)`，并且用多章的书（`_long-book.epub` 只有 1 章，切不动）。
- **踩坑：mock 的 `pickExcerpts` 只能取 user 消息**。system prompt 里也有「【章节正文】」字样，拼在一起会切到 prompt 说明文字上；还要切掉末尾「请严格按下面的结构输出」及其 JSON 示例。

**阅读器布局（步 14 + 后续修正）**
- 栅格：左 240（图标条常驻 56 + 面板 184）、正文容器 720–900（默认 760）居中、右 380（可拖 320–560）。
- 断点：≥1440 三栏；1024–1440 右栏 `position:absolute` 抽屉（默认收起）；<1024 左栏浮层、进入默认图标条。
- 左栏：点图标向右滑出对应模块，**再点同一图标收回**；面板头部 × 也可收；工具栏已无目录按钮。
- 模式：对照学习 / 专注阅读（两栏隐藏，Esc 恢复）/ 集中问答（左 56、右 ≥480）。
- 状态：`settings.ui { left, rightOpen, rightOpenNarrow, rightWidth, reading }`。
- 正文强制单栏；页宽夹 720–900；`max-inline-size` **必须带 px**；导入书白底 CSS 由 `paintDoc()` 覆盖。

**书页滚动条（自绘，勿改回原生）**
- 原生条在 `paginator.js` 的 closed shadow DOM 里，外部 CSS 进不去，且带箭头+实心轨道太抢眼。
- 做法：`#container` 关原生条 → 影子根内 `#scrollbar`（16px 热区、整条 `pointer-events:none` 穿透）+ 5px 滑块；颜色取 `--text-3` 随主题，无轨道底色。
- 显隐由 JS 计时：滚动 / 指针进右侧 24px / 拖动 → 亮；静置 1.2s → 淡出；拖动中不淡出。
- 竖排书（`vertical-rl`）滚动轴是横向，几何按 axis 分支；RTL 时滑块反向。
- 调试口：宿主 `dataset.sb` = `awake|idle|off:滑块长:偏移`，方法 `wakeScrollbar()`。
- 深色三主题（`yehang/moye/shentan`）在 `library.css` 提高 `--sb-awake/--sb-active`，否则 `--text-3` 偏暗看不见。

**AI（页面侧 Agent）**
- `sendQuestion()` 组 `[技能 system? , 应用 system(书名/目录/三层来源策略) , 最近 8 条历史(assistant) , user]`。
- `runAgent()` 流式请求带 tools：`read_chapter(index)`、`web_search(query)`、`web_fetch(url)`；最多 4 轮，正文累积到 `acc`，轮尽去 tools 收尾。
- 工具在浏览器执行（书页在 IndexedDB）；`web_search`→`/api/web/search`（Bing/Tavily），`web_fetch`→`/api/web/fetch`（SSRF 防护、2MB/12000 字）。
- 模型不支持工具（400/422 明确措辞）→ 自动降级普通对话。
- 回答下方标来源：`内部知识 [+ 书中原文] [+ 联网检索] [+ 网页正文]`。
- 回答按 Markdown 渲染（`mdToHtml`，先转义后套标签，链接仅 http(s)）；用户消息纯文本。
- 输入框 Enter 发送 / Shift+Enter 换行。

**书库 / 搜索 / 统计 / 主题**
- 导入先入库再后台补元数据与索引；真实 SHA-256 去重；封面缩略图 `.rc` 固定尺寸。
- 搜索是本地关键词索引（单字+双字 tokens），与 AI 无关；索引/标注有内存缓存，打开书时预热。
- 统计 10s 结算、可见才计、60s 空闲暂停；图表手写 SVG。
- 主题靠 `wb:theme` 事件，`readerCSS()` 注入 iframe；高亮色由主题变量派生。

### 2.3 尚未完成 / 已知缺口

| 优先级 | 问题 | 说明 |
|---|---|---|
| P0 | 备份导出/恢复未回归 | UI 与 `backupProvider` 已有；需「导出 → 清空 → 恢复」实测。`storage.importAll()` 仍在 `put()` 之后 `cache.clear()`（待修 #4），受限环境下可能丢刚恢复的数据 |
| P0 | 真实浏览器人工矩阵未做 | ① 退回书库再进书（headless 二次 `view.open` 必挂）② 跨书搜索结果跳转 ③ 备份恢复 ④ 重启后标注/书签仍在 |
| P0 | 性能未达标 | 50MB 未实测；`buildIndex` 在主线程（无 Web Worker）；翻页 ~103ms；搜索冷读 598ms；万条标注冷读 1.2s（有缓存后达标） |
| P1 | 答案回链原文高亮 | 布局规格第三阶段；AI 现在不返回引用段，需要模型输出章节/段落定位再解析 |
| P1 | `llmClient.test()` direct 模式仍走服务端探测 | 切直连时测的不是浏览器直连 |
| P1 | `annotations-changed` 在阅读器屏不重绘笔记面板 | 可能需要显式 `renderPanes()` |
| P1 | 统计 UTC 日期 | 热力图与 `today()` 用 UTC，UTC+8 凌晨 0–8 点算「昨天」；日均分母用全量活跃天数 |
| P2 | 书页 iframe CSP 加固 | foliate 官方建议，未配 |
| P2 | 首页仍是占位 | 用户暂不规划 |
| P2 | AI 工具能力有限 | 只有 3 个工具，无任务规划/长期记忆；tool calling 取决于所配模型 |

---

## 3. 后续开发路线

### P0 收尾（先做，做完才算可交付）
1. **备份端到端**：导出 zip → 清空 IndexedDB/localStorage → 恢复 → 书籍/标注/会话/技能/统计/设置全在；顺手修 `importAll` 的 `cache.clear()` 顺序，并补一条探针。
2. **真实浏览器人工验收**：二次开书、跨书搜索、重启保留、窄屏/中屏断点、三种阅读模式、白底书主题。
3. **性能**：把 `buildIndex` 挪进 Web Worker；做 50MB 大书导入；翻页优化到 <100ms（可先测瓶颈，再决定是否值得）。

### P1 体验与规格补齐
4. **答案回链**：让模型在回答里输出 `[[chapter:3]]` 或段落 CFI，前端渲染成可点击链接，点击后高亮定位（规格第三阶段）。
5. **AI 工具扩展**：`search_book(query)`（复用本地索引）、`read_notes`、`get_stats`；设置页加「附带片段数/上下文预算」（用户愿多花 token）。
6. **统计修正**：本地日期键、日均分母改为近 30 天固定窗口。
7. **面板细节**：左栏宽度/当前 Tab 记忆、右栏双击复位、窄屏点击遮罩关闭。

### P2 可选（先问用户）
- 向量化（用户已明确不要，除非重新提出）
- 阅读目标/书单/导出增强
- 桌面壳打包（抽象层已为此准备）

**不要主动做**：TTS、书城、云同步、账号、PDF/MOBI、整书翻译、社交分享。

---

## 4. 架构与约定

### 4.1 目录

```
my-workbench/
├── server.js                零依赖 Node：静态 + 本机令牌 + /api/ai/* + /api/web/*
├── index.html               外壳：侧栏 / 顶栏 / #view / token meta
├── demo-book.epub           自写 4 章示例书
├── assets/css/
│   ├── main.css             15 套主题（勿手改）
│   └── library.css          阅读器 + 书库 + Markdown 排版
├── assets/js/
│   ├── app.js               hash 路由、主题、备份、Ctrl K
│   ├── lib/                 storage / fileSource / llmClient / fontProvider / backupProvider / ui / theme / settings
│   ├── foliate/             上游 MIT 库（已裁 TTS，勿随意升级）
│   └── views/library/
│       ├── index.js         4 Tab、全库搜索、bus
│       ├── state.js         state / bus / data 门面 / readerCSS
│       ├── shelf.js         书库、导入、封面、管理
│       ├── reader.js        三栏、排版、标注、搜索面板、AI 交互（最复杂）
│       ├── search.js        索引/搜索
│       ├── ai.js            对话、Agent loop、技能、设置页、Markdown
│       └── stats.js         计时与统计
├── tools/                   mock-llm.js、cdp-run.js、cdp-sb-shot.js
└── tools/probes/            各步验证探针 _probe*.js/html（见 6.4）
```

**注意**：探针已从 `assets/` 移到 `tools/probes/`，与生产资源分开；`server.js` 的静态白名单同步放行了 `tools/`。探针里的 import 是 `../../assets/js/...`，HTML 仍用 `/assets/css/...` 绝对路径。新增探针要放在这个目录，否则服务器不认。

### 4.2 抽象层（硬规则）
业务代码禁止出现 `indexedDB`/`dexie`/`file://`/绝对路径；只调下列接口。

| 层 | 文件 | 关键接口 |
|---|---|---|
| storage | `lib/storage.js` | books/annotations/bookmarks/sessions/skills/chunks/meta 的 list/get/put/delete；`exportAll/importAll` |
| fileSource | `lib/fileSource.js` | `arrayBuffer/blob/hash/objectURL/revoke`；hash 有 WebCrypto 超时降级 FNV |
| llmClient | `lib/llmClient.js` | `chat()`（流式）、`stream()`（流式+tool_calls）、`test()`、`isConfigured()`、`linkLabel()`；`LLMError/friendlyError` |
| fontProvider | `lib/fontProvider.js` | `list/css/add/restore` |
| backupProvider | `lib/backupProvider.js` | `export()/import(file)`，手写 ZIP store |

`state.js` 的 `data` 是 storage 业务门面（级联删除、缓存），业务优先用 `data.*`。

### 4.3 数据
- IndexedDB：库 `my-workbench`，7 store（books/annotations/bookmarks/sessions/skills/chunks/meta），`keyPath:'id'`。
- `books` 字段：`id, hash, title, author, ..., cover(Blob), file(Blob), size, progress, lastLoc(CFI), status, fav, tags, chapters, words, indexed, layout?`。
- `chunks`：`{id:'bookId:index', bookId, index, chapter, href, text, tokens[]}`；向量字段已不用。
- localStorage：`mw.settings`（theme/linkMode/chat/layout/ui/webSearch/privacyNoticeShown）。**API Key 明文存在这里**，别把浏览器配置/备份发给别人。
- `state`：`screen, bookId, book, view, sectionIndex, fraction, chapter, lastCfi, leftTab, rightTab, leftMode, rightOpen, focus, ui, pending, chat, sessionId, streaming, abort, search*, layout`。

### 4.4 路由 / 事件
- hash 路由仅 `#/home`、`#/library`；模块内 `state.screen` 切 shelf/stats/skills/settings，不走 hash。
- `bus`：`open-book`、`goto-shelf`、`annotations-changed`、`skills-changed`；回调里用 `mount(root)` 保存的根节点，**不要写死 `#view`**。
- `applyTheme(id)` 设 `data-theme` 并派发 `wb:theme`；`readerCSS()` 解析主题变量注入书页；高亮色 `hlColor()` 由主题变量派生。
- 布局状态：`settings.ui`，左栏 open/icon/hidden，右栏宽度与开合（宽/窄分开记），reading=compare/focus/qa。

### 4.5 联网与安全
- `server.js` 只监听 `127.0.0.1:8761`；启动生成随机 `TOKEN` 注入 `index.html` 的 `<meta name="wb-token">`；`/api/*`（除 ping）校验 `X-WB-Token`。
- 出口：`/api/ai/chat`（SSE + tools 透传）、`/api/ai/test`、`/api/web/search`、`/api/web/fetch`。
- API Key 只随请求体转发，服务端不落盘、不写日志。
- CSP：`script-src 'self'`（**无 unsafe-inline**）、`connect-src` 放行 https/本机、`frame-src 'self' blob:`。
- 静态白名单：根目录仅 `index.html`、`demo-book.epub`；子目录仅 `assets/`；拒绝 `.` 开头路径段。新增根资源要改 `ALLOW_FILES`。
- `web_fetch` 安全：仅 http/https、拒绝 localhost/内网/链路本地、重定向逐跳复查、2MB、20s。

### 4.6 foliate 关键 API
- `view.open(file)` → `renderer.setAttribute('flow', ...)` → `setStyles(css)`；`relocate` 的章节索引是 `detail.section.current`。
- `goTo(href|cfi)`、`goToFraction(f)`、`next/prev`；标注 `addAnnotation({value,key,kind})`，绘图事件 `draw-annotation`。
- 排版属性顺序：**先 `gap`/`margin`/`max-column-count`，最后 `max-inline-size`**（只有它触发 render）。
- `max-inline-size` 必须带 `px`；同时给 `#readerHost` 设同值 `max-width` 并居中。
- 滚动模式是按章滚动，不是全书连续流。

---

## 5. 踩坑记录（现象 / 根因 / 解法）

### 5.1 CSP / UI
| 现象 | 根因 | 解法 |
|---|---|---|
| 弹窗点输入框就消失 | 模板内联 `onclick="stopPropagation()"` 被 CSP 静默禁用，点击冒泡到 document 被 close-modal 误判 | 删内联 handler；关闭条件改为「点自身带 close-modal 的元素或遮罩空白」 |
| 预览页一片空白 | 内联 `<script type="module">` 被 `script-src 'self'` 拦掉 | 测试/预览页一律外链脚本 |
| 探针页 `/api/*` 全 401 | 服务端只给 `index.html` 注入 token | 探针先从 `/` 抓 meta 再请求 |
| 书库 hero 封面巨大 | 缩略图 HTML 用 `.rc`，CSS 却写 `.shelf-hero .cover-sm`，img 无约束 | 选择器改 `.shelf-hero .rc`，加 `.rc img{width/height:100%;object-fit:cover}` |

### 5.2 存储 / 导入
| 现象 | 根因 | 解法 |
|---|---|---|
| 书库空白、导入卡住 | 受限环境 IndexedDB 回调不触发，Promise 挂起 | 内存缓存 + `withTimeout` + 写后读缓存；探针定位 |
| 示例书重复入库 | `ensureDemoBook` 用固定字符串当 hash，与手动导入 SHA-256 不一致 | 用真实 hash + 拉取后二次查重 |
| 重启/清空后恢复丢数据 | `importAll` 在 `put()` 后 `cache.clear()` | **待修 #4**：把 clear 移到 put 前或不清 |
| 导入后卡片很久不出现 | 原实现解析完才入库 | 先 `blankBook` 入库并 render，元数据后台补 |
| 书库偶发「空」 | `all()` 1200ms 超时返回 `[]` | 二次尝试 + 失败返回 null 区分空库 |

### 5.3 foliate / 排版
| 现象 | 根因 | 解法 |
|---|---|---|
| **滚动模式正文只有 240px 宽** | `max-inline-size` 无单位 → `--_max-width: calc(900 * 1)` 非法 → 滚动模式网格塌成 min-content | 必须 `${width}px`；host 同步 `max-width` |
| 窄屏整页空白/右侧截断 | 只给 foliate 设页宽，容器仍按整栏排版 | `#readerHost` 也限宽并 `margin-inline:auto` |
| 改栏数/间距不生效 | `max-column-count`/`gap`/`margin` 的 attributeChanged 不触发 render | 先设它们，最后设 `max-inline-size` |
| 旧双栏出现空白第二页 | 双栏渲染空列 | 强制单栏（已移除双栏选项） |
| 导入书白底/白字 | 书自带 `background:#fff !important` | `paintDoc()` 在每份文档 html/body 写主题色 `important`；load/主题切换/300ms 各一次 |
| 切滚动回章首 | flow 重建文档，CFI rect 失效 | `restoreFraction` 300/800/1500ms 三次补跳 |
| 调字号位置漂移 | setStyles 重排与 goTo 竞争 | 先记 CFI，applyLayout 后 `restoreCfi`（180ms+400ms） |
| 换字号后标注错位/消失 | 重排不重绘 | `applyLayout` 调 `applyAppearance()` 重放标注 |
| 主题切换下划线变高亮 | 重放只传 color 缺 key/kind | 传 `{value,cfi,key:a.color,kind:a.kind}` |
| 高亮几乎看不见 | hlColor 已带 alpha，overlayer 又乘 0.3 | `library.css` 设 `--overlayer-highlight-opacity:1`；overlay 在 shadow DOM，不能写进 iframe |

### 5.4 AI / 网络
| 现象 | 根因 | 解法 |
|---|---|---|
| 多轮 400 `unknown variant 'ai'` | 本地会话存 `role:'ai'`，历史原样透传 | 发送前 `ai → assistant`；mock 按官方 role 校验 |
| 能聊天却提示「不支持工具」 | `/tool|function/` 粗匹配命中错误枚举里的 `tool` | 只认「does not support tools / tools not supported / 不支持工具」 |
| 回答满屏 `## ** |` | 气泡只 `esc + <br>` | `mdToHtml()` 零依赖渲染；先转义再套标签，链接仅 http(s) |
| 流式一帧都没有 | Node 新版 `req.on('close')` 在请求体读完即触发 | 听 `res.on('close')` 清 interval |
| 联网搜索偶发 0 条 | Bing RSS 抖动/限流 | 空结果重试一次，仍空则明确报错 |
| 提示「请求被拒绝」但无原因 | 兜底吞掉上游原文 | 错误气泡附「上游信息」；分类 401/404/network/tools |

### 5.5 环境 / 测试
| 现象 | 根因 | 解法 |
|---|---|---|
| headless 跑出上一支探针的结果 | CDP 固定 9333 端口被残留 Edge 占用 | `cdp-run.js` 已改随机端口 + `_cdp_<pid>` + `taskkill /T` |
| CDP 截图空白 | 截在 iframe 首帧前；同名文件被查看器缓存 | 探针结束多等 1s；每次用新文件名 |
| Edge `--screenshot/--dump-dom` 偶发空输出 | 本机 headless 环境不稳 | 改用 `CDP_SHOT=... node tools/cdp-run.js` |
| 第二次开书永远 pending | zip.js worker + 虚拟时间 | 环境限制；保持一页一书，真机人工验证 |
| 虚拟时间测不了 SSE | 页面虚拟时钟 vs Node 真实时钟 | 用 CDP 真实时间跑 |
| 探针里阅读器高度 0 | 没引 CSS/没复刻 `.app/.main/.view` | 用 `tools/probes/_probe8.html` 壳 |
| 导出验证把浏览器挂住 | headless 真实下载不退出 | 临时拦截 `HTMLAnchorElement.prototype.click` |
| `node --check` 报 import 错 | 项目是 ESM 但无 `"type":"module"` | 复制成 `.mjs` 再检查 |

---

## 6. 验证工具箱

### 6.1 启服务 / 探活
```bash
cd "E:/Own projects/个人工作台/my-workbench"
node server.js
node tools/mock-llm.js 8762
curl -s -o /dev/null -w "ping=%{http_code}\n" http://127.0.0.1:8761/api/ping
```

### 6.2 全量语法检查
```bash
cd "E:/Own projects/个人工作台/my-workbench" && python - <<'PY'
import os, subprocess
bad=[]
for dp,_,fns in os.walk('assets/js'):
    for f in fns:
        if not f.endswith('.js'): continue
        p=os.path.join(dp,f); t=p+'.mjs'
        open(t,'w',encoding='utf-8').write(open(p,encoding='utf-8').read())
        r=subprocess.run(['node','--check',t],capture_output=True,text=True); os.remove(t)
        if r.returncode: bad.append((p,r.stderr.strip()[:160]))
print('JS 全部通过' if not bad else bad)
PY
node --check server.js && node --check tools/mock-llm.js
```

### 6.3 CDP（真实时间，AI/布局都用它）
```bash
# 宽屏
CDP_WINDOW=1500,900 node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe35.html" 90000
# 中屏 / 窄屏
CDP_WINDOW=1200,900 node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe35.html" 60000
CDP_WINDOW=1000,900 node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe35.html" 60000
# 截图（每次换文件名，避免查看器缓存）
CDP_WINDOW=1500,900 CDP_SHOT="$PWD/preview-x.png" node tools/cdp-run.js "http://.../tools/probes/_probe35.html" 90000
```

### 6.4 探针清单（`tools/probes/_probe*.js`）
| 探针 | 用途 |
|---|---|
| `_probe.js` | 书库基线：挂载、开第一本书、sections/章节/进度 |
| `_probe2/3/4` | 书库交互、弹窗、删除、持久化 |
| `_probe14/15/16` | 标注四类、主题重放、重绘、跳回 |
| `_probe17` | 主题同步（三套夜间主题颜色） |
| `_probe21/22` | AI 流式/多轮/中断/会话 |
| `_probe23` | 技能 CRUD/迁移/开关 |
| `_probe26` | 统计计时（约 2.5 分钟真实时间） |
| `_probe31` | Agent 工具：read_chapter / web_search / 关闭联网 / 降级 |
| `_probe32` | 三层来源标签、web_fetch、内网拦截 |
| `_probe33` | 多轮 role、严格角色服务商、tool 枚举误判 |
| `_probe34` | Markdown 渲染与 XSS |
| `_probe35` | 三栏布局 / 图标条 / 拖拽 / 模式 / 断点 |
| `_probe37` | 白底书 + 深色主题 + 滚动模式 900px |
| `_probe38` | 书页滚动条：闲置淡出 / 滚动唤醒 / 靠近右缘唤醒 / 边缘穿透 / 分页隐藏 |
| `_probe39` | 复习第一阶段集成：迁移索引 / CRUD / 到期查询 / 评分落库 / Tab 渲染 / 自评流程（41 项） |
| `_probe39a` | 仅存储层：迁移、三 store、due 范围查、备份覆盖（30 项） |
| `_probe39b` | 级联删除：删书后 cards / reviewLogs / studySessions 不留孤儿（11 项） |
| `_probe39c` | 为复习页截图造数据（配合 `tools/cdp-review-shot.js`） |
| `_probe40` | 按书归总查询：聚合/排序/suspended/孤儿日志/缓存合并（22 项） |
| `_probe40c` | 为「按书文件夹」截图造数据（配合 `tools/cdp-folder-shot.js`） |
| `_probe41` | 卡片生成：chatJSON 工具路径 / 回退 / 解析失败重试（10 项，需 mock 在 8762） |
| `_probe43` | 陪读端到端：三 Tab / 出题 / 作答 / 评估 / 中断 / 重置（27 项，需 mock） |
| `_probe43c` | 为陪读面板截图造数据（配合 `tools/cdp-companion-shot.js`） |
| `_probe44` | 摘录→正文匹配率实验（96 用例，验证 LCS 必要性） |
| `_probe45` | 定位链路：locate + anchor + CFI 回解（280 断言） |
| `_probe46` | 陪读原文定位端到端：看原文按钮 / 跳转 / 高亮 / 切章清理（14 项） |
| `_probe46c` | 为「看原文」截图造数据（配合 `tools/cdp-goto-shot.js`） |

### 6.5 mock 场景（`tools/mock-llm.js`）
`mock-chat`（普通流式）、`slow-model`（慢流测中断）、`no-tools`（400 不支持工具）、`agent-mock`（调 web_search）、`book-mock` / `book-mock-2`（调 read_chapter 第 0/2 章）、`fetch-mock`（调 web_fetch）、`strict-roles`（role 严格校验）、`toolword-error`（含 tool 枚举的 400）、`missing-model`（404）。

请求日志：`curl http://127.0.0.1:8762/__log`（带 CORS）。

### 6.6 读浏览器存储（排查设置/书籍记录）
Chrome：`C:/Users/ansai/AppData/Local/Google/Chrome/User Data/Default/Local Storage/leveldb/*.log`，搜 `mw.settings` 可看到 JSON；IndexedDB 在 `.../IndexedDB/http_127.0.0.1_8761.indexeddb.leveldb`。
**注意**：里面有明文 API Key，不要把内容贴到公开处。

---

## 7. 验收状态（对照提示词第十二节）

- ✅ 侧栏仅首页 + 图书馆；进入即书库
- ✅ 批量导入、封面元数据、重复识别、拖拽导入
- ✅ 分页/滚动位置保持；字号/行距/页宽/字体调整位置保持；按书记忆
- ✅ 标注：4 色/下划线/笔记/书签/摘录/导出/跳回；重排与主题切换后仍准确
- ✅ 选中问 AI、流式、中断、多轮；引用跳转（旧 RAG 功能已取消）
- ✅ 自定义技能、变量替换；默认「生成思维导图」可开关
- ✅ 书内/全库搜索、分页、同书跳转（跨书待真机）
- ✅ 统计计时、后台暂停、60s 截断、图表
- ✅ 深色主题 iframe 内外同步、高亮可见
- ✅ 模型连接测试四类中文文案；未配置有引导态
- ✅ 三栏布局规格：宽/中/窄断点、图标条、拖拽、三种模式、状态记忆
- ✅ 导入书白底/双栏/滚动窄条问题已修
- ⚠️ 备份导出/恢复未回归（P0）
- ⚠️ 跨书搜索、二次开书、重启保留需真机确认
- ⚠️ 性能：打开 201ms、搜索热 4ms、万条标注面板 7ms 达标；50MB、Web Worker、翻页 103ms、冷读 598ms/1.2s 未达标

---

## 8. 参考位置

- 项目：`E:/Own projects/个人工作台/my-workbench/`
- 功能规格：`C:/Users/ansai/Downloads/图书馆模块-Agent提示词.md`
- 布局规格：`C:/Users/ansai/DoubaoWork/chats/2026-12-04/new-chat/阅读应用三栏布局规格说明.docx`
- 交付物：`README.md`、`SELF-TEST.md`、`变更说明.md`
- 原型：`E:/Own projects/个人工作台/reader-demo/`（端口 8760，`?screen=reader`）
- 主题来源：`E:/Own projects/个人工作台/personal-workbench/`
- 日志：`E:/Own projects/个人工作台/.workbuddy/memory/2026-12-04.md`
