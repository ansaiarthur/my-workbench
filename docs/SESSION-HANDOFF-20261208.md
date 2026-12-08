# 会话交接 · 2026-12-08（回退到 P3 基线 + 新增两份规划文档）

> **当前状态：项目已硬重置回 `5d63b62`（P3 复习统计面板），TXT/PDF 与 Electron 预览已从 main 移除。**
> 本文写给下一个新会话；上一阶段的详细技术交接见 `过期文件/SESSION-HANDOFF-20261207.md`（已归档）。

> **2026-12-08 17:00 补记**：本轮把用户提供的两份外部方案整合进仓库并做了代码核对，新增
> [`docs/DATA-MIGRATION.md`](DATA-MIGRATION.md) 与 [`docs/PERF-CONTRACT.md`](PERF-CONTRACT.md)。
> **只改文档，代码未动**（`git status` 应仍只有 `开发过程中的问题.xlsx`）。
> 详见本文第 8 节。

---

## 1. 当前项目状态

| 项 | 值 |
|---|---|
| 分支 | `main` |
| HEAD | `5d63b62`（P3：复习统计面板，2026-12-07 23:19） |
| 工作区 | 只有 `开发过程中的问题.xlsx` 有改动；不要提交 |
| 服务 | `node server.js`，端口 `8761` |
| 测试基线 | **25 个回归探针 607 条断言 + 单测 208 条**（P0–P3 全部完成时的基线） |
| 根目录整理 | `preview-*.png` 已移入 `screenshots/`；Electron 残留 `node_modules` 已删除 |
| 未提交 | `开发过程中的问题.xlsx` 是用户个人文件，保持原样 |

> 11:17 之后新增的 TXT/PDF、Electron 和 cdp-run 提速工作已经回退；如果要恢复那版实现，见下方备份分支。

## 2. 当前已完成的功能（P0–P3）

- P0：图书馆 / 随手记 / 任务管理备份端到端回归（`_probe75`）
- P1：阅读计时与 AI 陪读写 `studySessions`，`reviewLogs` 读取聚合并显示统计页（`_probe76` + `reviewStats.test.mjs`）
- P2：章节结束判定使用章内进度 `sectionFraction`，补 `progressDone` / `dwellTime`（`chapterEnd.test.mjs`）
- P3：统计页复习统计面板（复习次数 / 正确率 / 耗时 / 卡片状态 / 趋势 / 按书复习，`_probe77`）
- 其他：任务管理模块 `_probe73` / `_probe74`、备份 `_probe75` 均已验收

**不在当前版本中**：TXT/PDF 导入、Electron 桌面壳、`_probe78`。

## 3. 回退与恢复点

- 硬重置目标：`5d63b62`
- 备份分支：`backup/pre-rollback-20261208-1438`
  - 该分支保留回退前的完整实现：`81869e3`（cdp-run 提速）、`3831e49`（TXT/PDF + Electron）、`3d3f095`（Electron 镜像说明）
  - 如果以后要恢复，可查看该分支的提交，不要直接覆盖当前 main。
- 当前 `main` 的 `git log` 应该停在 `5d63b62`；如果不是，先确认是否有人重新提交过。

## 4. 根目录整理说明

- **测试截图**：项目根目录原有的 64 张 `preview-*.png` 已移动到 `screenshots/`。
  - `preview-*.png` 本来就在 `.gitignore` 中，图片不会入库；
  - `screenshots/README.md` 说明该目录用途。
  - 以后新增截图建议也放到 `screenshots/`。
- **历史交接文档**：`HANDOFF-20261206.md`、`HANDOFF-1204-V1.md` 已从根目录移到 `docs/`，与其它交接文档集中。
  **2026-12-08 17:20 再调整**：所有过期开发文档已统一归档到 `过期文件/`（不入库），见第 9 节。
  - 根目录现在只保留 `README.md`、`SELF-TEST.md`、`变更说明.md` 三份主要文档。
- **已清理**：之前为 Electron 安装的 `node_modules/` 已删除；当前项目恢复为零依赖浏览器版。
- **不要删除**：`~$开发过程中的问题.xlsx` 和 `~$陪读与复习功能技术方案.docx` 是 Office 临时锁文件；如果对应文件已关闭，可自行清理。

## 5. 新会话开场清单

1. 读本文件、两份规划文档 `docs/DATA-MIGRATION.md` / `docs/PERF-CONTRACT.md`，
   以及 `docs/ARCHITECTURE-MODULES.md`（模块契约权威依据）。
   历史阶段细节在 `过期文件/` 里按需查，不要默认全部读完。
2. `git log --oneline -6` 确认 HEAD 是文档提交（`102fa79` 或更新），其父提交是 `5d63b62`。
3. `git status --short` 应只有 `开发过程中的问题.xlsx`（历史文档已从 git 索引移除，见第 9 节）。
4. 启动 `node server.js`，按需跑关键探针：
   - `_probe68`（模块壳）
   - `_probe71`（首页汇总）
   - `_probe72`（外观）
   - `_probe77`（复习统计）
5. 不要先假设 TXT/PDF/Electron 存在；那是已回退的备份分支。

## 6. 当前决策

- 独立背景设置：不做
- 账号密码模块：不做
- 模块设置迁移 DB `meta`：暂缓
- `tools/new-module.mjs` 脚手架：暂缓（等连续新增 2 个以上模块再评估）
- `scrollBottom`：不做
- `dwellTime` 精度：暂不提高
- 备份恢复：保持「清空后恢复」语义，不做完整替换
- 随手记 JSON 备份：保持不含模块设置

## 7. 新会话建议

当前没有必须继续的开发任务；等用户给新方向。若要继续代码工作，优先从当前 P3 基线和上述决策出发，不要默默恢复已回退的 TXT/PDF/Electron 版本。

**如果用户要开始做存储迁移或性能治理**，按这两份文档走，不要凭记忆：

- `docs/DATA-MIGRATION.md` —— 先做 Stage 0（`server.js` 导出化 + `data/` 骨架 + `inDataRoot()` + `.gitignore` 加 `data/`）。
  动手前先看它的第 9 节「待核对事项」，其中第 4、6 项（`chapters` 体量）仍未定。
- `docs/PERF-CONTRACT.md` —— M1「基线建立」需要先埋 `performance.mark`（当前全仓 0 处），
  不是跑一次就有数据。最便宜的第一笔修复是把 `chunkCache` 与 `annCache` 两个无上限 `Map` 换成 LRU。

---

## 8. 2026-12-08 17:00 本轮改动（文档整合）

### 做了什么
把用户提供的两份外部方案（`性能契约与桌面化路线.md`、`数据迁移开发方案.md`）整合进 `docs/`，
并**逐条对照代码校准**，改正了原文中与现状不符的说法。

| 文件 | 动作 |
|---|---|
| `docs/DATA-MIGRATION.md` | **新建**（整合 + 14 条勘误） |
| `docs/PERF-CONTRACT.md` | **新建**（整合 + 9 条校准） |
| `README.md` | 文档索引加两行；「数据存储」章节补全三个库、字体位置、迁移规划提示 |
| `SELF-TEST.md` | Node 版本 22 → v26.12.1；新增第三节「性能基线」表；章节重新编号 |
| `docs/ARCHITECTURE-MODULES.md` | 顶部加后续文档交叉引用 |
| `docs/SESSION-HANDOFF-20261208.md` | 本补记 |
| `变更说明.md` | 追加本轮条目 |

### 核对出的关键事实（下次不用再查）

1. **IndexedDB 是三个库，不是两个**：`my-workbench`（10 store）、`my-workbench-tasks`、`my-workbench-notes`。
   随手记与任务各有独立 `indexedDB.open()`，不经过 `storage.js`。原始迁移方案漏了这一点，
   会导致「迁移完成后随手记还在往浏览器写」。
2. **`server.js` 不能被 `require` 复用**：377 行 `createServer`、408 行 `listen` 在模块顶层，无 `module.exports`。
   桌面壳与 `dataDir` 注入都需要先做结构性改动。
3. **字体存在 `meta.fonts`，值是 `ArrayBuffer`**，不是 localStorage base64。
4. **`createSettingsStore` 是纯同步接口**，改成 HTTP 后必然断裂，19 处调用点受影响。
   原方案说设置层「最小、最独立」是低估了，需「启动预载」方案。
5. **`npm run check` / `npm run selfcheck` 都不存在**，`package.json` 只有 `dev`/`start`/`server`。
   原方案的回归流程引用了它们，已改为「语法检查 + `tools/cdp-run.js`」。
6. **全仓 0 处 `performance.mark/measure`**，性能基线要从埋点开始，不能直接测。
7. **`chunkCache`（search.js）与 `annCache`（state.js）都是无上限 `Map`**，已是性能契约 C3 的现存违规。
8. **Node v26.12.1**，`node:sqlite` 内置可用（将来换 SQLite 不必引入 `better-sqlite3`）。
9. **`.gitignore` 里没有 `data/`**，迁移 Stage 0 必须加，否则测试数据会被误提交。

### 本轮决策（已按用户选择落定）
- 形态：两份专题文档各自成篇进 `docs/`，不合并。
- 范围：**只改文档，不动代码**。
- `data/` 位置：开发期项目内、打包期用户数据目录，`MW_DATA_DIR` 可覆盖。
- 桌面壳：选 **Electron**（不选 WebView2 宿主）。
- 归档：原始记录 1 年、回收站 30 天自动清理。

### 未做
- 没有改任何代码（`server.js`、`package.json`、`assets/**` 全部未动）。
- `docs/DATA-MIGRATION.md` 第 9 节第 4、6 项（`chapters`/`sessions` 体量是否需再拆文件）仍待实测决定。
- 没有提交 git；改动留给用户 review。

---

## 9. 2026-12-08 17:20 过期文档归档

### 做了什么
在项目根目录新建 `过期文件/`，把**所有已过期的开发文档**移进去，`docs/` 只保留最新一版。
该目录**不入库**（`.gitignore` + 从 git 索引移除），历史仍可从 git 提交记录找回。

### 归档清单（19 个文件）

| 类别 | 文件 | 归档理由 |
|---|---|---|
| 逐阶段技术契约 | `STAGE1/2/3A/3B/4A/4B/5/6-CONTRACT.md`（8 份） | 阶段已全部完成；README 原称「接口定义权威依据」已不成立 |
| 旧会话交接 | `SESSION-HANDOFF-20261206.md`、`SESSION-HANDOFF-20261207.md` | 已被本文取代 |
| 旧全局交接 | `HANDOFF-20261206.md`、`HANDOFF-1204-V1.md` | 同上，且内容更早 |
| 进度图 | `PROGRESS.md`、`progress-chart.png`、`progress-chart.svg` | 数据截止 `f93e601`（2026-12-05），严重滞后 |
| 已修复 bug 复盘 | `BUG-20261206-drag-jitter.md` | 已修复；原文自述「保留是因为排查过程值得留档」 |
| 根目录个人副本 | `项目开发进度Git-20261205.md`、`Git开发进度图-20261205.png` | 与 `PROGRESS.md` 重复，本来就在 `.gitignore` |
| 原始规格 | `AI陪读与复习功能技术方案.docx` | 用户提供的初始规格，已被实现取代 |

### 保留在 `docs/` 的（最新一版）

| 文件 | 地位 |
|---|---|
| `SESSION-HANDOFF-20261208.md` | 最新交接 |
| `DATA-MIGRATION.md` | 数据迁移方案（2026-12-08 新增） |
| `PERF-CONTRACT.md` | 性能契约（2026-12-08 新增） |
| `ARCHITECTURE-MODULES.md` | 模块契约权威依据（仍在用） |

根目录保留：`README.md`、`SELF-TEST.md`、`变更说明.md`。

### 引用修复

| 位置 | 处理 |
|---|---|
| `README.md` 文档索引表 | 删掉 6 行已归档文档；表下新增一段说明「历史文档已归档到 `过期文件/`」 |
| `README.md` 拖拽章节 | `docs/BUG-20261206-drag-jitter.md` → `过期文件/BUG-20261206-drag-jitter.md` |
| `docs/ARCHITECTURE-MODULES.md` 顶部 | `docs/SESSION-HANDOFF-20261207.md` → `过期文件/SESSION-HANDOFF-20261207.md` |
| `docs/SESSION-HANDOFF-20261208.md` 顶部与第 4/5 节 | 指向 20261207 的路径改为 `过期文件/`，开场清单改为「历史细节按需查」 |
| `变更说明.md` | **不改历史记录**（它是逐次改动日志，改写会失真）；仅在文末追加本次归档条目 |

### 未动
- `开发过程中的问题.xlsx`（用户个人工作文件，不是开发文档）
- `screenshots/`（截图目录，已有 README 说明）
- `assets/`、`tools/`、`server.js` 等代码目录

### 校验
`git status --short` 应显示：`docs/` 下 16 个文件被删除（`D`）、`过期文件/` 不被列出（已忽略）、
以及本轮修改的 5 个文档。**没有任何代码改动。**

---

## 10. 2026-12-08 17:55 本轮代码改动（迁移 Stage 0 + C3 缓存）

本轮**第一次动代码**。工作区从「只有文档」变成有实现，但仍未接线到 HTTP 业务接口。

### 改动清单

| 文件 | 动作 | 说明 |
|---|---|---|
| `assets/js/lib/lruCache.js` | 新建 | 零依赖 LRU 容器（`createLruCache(maxEntries)`，Map 子集接口） |
| `assets/js/lib/lruCache.test.mjs` | 新建 | 56 条断言 |
| `assets/js/views/library/search.js` | 改 | `chunkCache` 裸 `Map` → `createLruCache(20)` |
| `assets/js/views/library/state.js` | 改 | `annCache` 裸 `Map` → `createLruCache(20)` |
| `server.js` | 改 | 导出化：`startServer({port, dataDir})` + `createRequestHandler()`；修端口 0 被 `\|\| 8761` 吞掉的 bug |
| `dataStore.js` | 新建 | 服务端数据底座：`ensureDataDir` / `inDataRoot` / `atomicWrite` / `readJson` |
| `tools/dataStore.test.mjs` | 新建 | 91 条断言 |
| `.gitignore` | 改 | 加 `data/` |

### 验证结果

| 项 | 结果 |
|---|---|
| `node server.js` 命令行启动 | ✅ ping 200，行为与改动前一致 |
| `require('./server.js')` 不产生监听副作用 | ✅ |
| `startServer({port:0})` 系统分配端口 | ✅（修复了一个真实 bug，见下） |
| 令牌注入 `<meta name="wb-token">` | ✅ |
| 无令牌访问 `/api/*` → 401 | ✅ |
| 伪造 Host / 端口错 → 403 | ✅ |
| 重复 `startServer` → 抛错 | ✅ |
| `data/` 与 `manifest.json` 自动建立且被 git 忽略 | ✅ |
| `lruCache.test.mjs` | ✅ 56 / 56 |
| `dataStore.test.mjs` | ✅ 91 / 91 |
| 探针 `_probe68` | ✅ 19 / 19 |
| 探针 `_probe71` | ✅ 16 / 16 |
| 探针 `_probe72` | ✅ 15 / 15 |
| 探针 `_probe77` | ✅ 10 / 10 |
| 探针 `_probe52` | ✅ 27 / 27 |
| 探针 `_probe14`（标注闭环） | ✅ 输出与改动前**逐字一致** |

### 踩到的真实 bug

`startServer({ port: 0 })` 最初写成 `PORT = Number(port) || 8761`——**`0` 是合法端口但 falsy**，
被静默改成 8761，于是测试连到了别的进程占着的 8761 上，报 `EADDRINUSE`。
改成显式判断 `Number.isInteger && >= 0`。这类「用 `||` 给数字兜底」的写法在端口/条数/页大小上都会犯，以后注意。

### 顺带发现的既存问题（不是本轮引入）

`_probe19`（全库搜索弹窗）报 `ERR=Cannot set properties of null (setting 'value')`——
`window.dispatchEvent('wb:global-search')` 后 `#gSearch` 不存在。
**已用 `git stash` 回退到基线复跑，输出完全一样**，确认是既有问题。
怀疑与 P0 模块壳改造后「全局搜索只在当前模块挂载时注册」有关（`_probe68` 明确断言「离开后全局搜索不再响应」），
即该探针本身没跟上新语义。`SELF-TEST.md` 第 12 节第 9 项仍标着它 ✅，与实际不符，需要单独核一下。

### 有意没做的

- **没有把 `dataStore` 接到 HTTP 路由**——那是 Stage 1。
- **没有加 `mw.data.mode` 开关**——属 Stage 2。
- `storage.js` / `noteStore.js` 的写缓存、`study/anchor.js` 的 `CHAR_CACHE` 仍是 `Map`，
  未趁手一起改：前两者承担「已写未落盘必须能立刻读到」的正确性职责，换 LRU 需要先设计「未落盘写入」怎么保活。

### 下一步

**Stage 1：服务端数据层**。按 `docs/DATA-MIGRATION.md` 3.4 节的接口表实现
（除 `migration/*` 外），配套 Node 侧用例覆盖增删改查 / 分页 / 二进制流式读写 / 备份恢复往返。
注意 Stage 0 留下的几个约定：`inDataRoot(root, relPath)` 显式收 root；`atomicWrite` 内部会补 `ensureDataDir`；
JSON 接口继续用 8MB `readBody`，二进制走流式不经过它。

---

## 11. 2026-12-08 18:52 收尾两件遗留项

### 1. `_probe19` 已修复（是探针过时，不是功能回归）

第 10 节提到的 `_probe19` 报错，根因查清了：**三栏布局（`_probe35`）后左栏结构变了**——
现在是「常驻图标条 `#leftRail`（`data-act="rail"`）+ 滑出面板」，面板内部才用 `data-act="tab"`。
探针仍按旧结构点 `#leftPane [data-act="tab"][data-tab="search"]`，永远点不到，
于是 `#searchInput` 为 null，在 `inp.value = '阅读'` 处抛 `Cannot set properties of null`。

**注意**：之前看到的报错位置容易误导——错误发生在「书内搜索」这步，不是后面的「全库搜索弹窗」。
两者都用 `g.value` / `inp.value` 这种写法，空引用信息一模一样。

修复后 `_probe19` 全链路通过：
`searchTab=true | uiResults=10 marks=10 第 1/2 页 | page2=第 2/2 页 | jump=0.636->0.091 | globalRows=18 title=true | rows=18 sameBookRow=true | globalJump frac=0.091 modalClosed=true`

**教训**：`SELF-TEST.md` 里标 ✅ 的探针，若某次大改（如三栏布局）没同步更新选择器，会静默失效——
探针本身不报「我找错了元素」，只会因为后续空引用看起来像功能 bug。
以后 UI 结构大改要顺手 grep 一遍探针里的选择器。

### 2. 8761 旧服务已重启

原进程 PID 35920 启动于 **2026-12-06 14:44**，跑的是改动前的 `server.js`。
静态资源每次请求读盘所以前端是新的，但服务端逻辑（含令牌生成、路由、`startServer`）都是旧的。

已停止并用当前代码重启：新进程 PID 32980，`/api/ping` → `200 {"app":"my-workbench","version":1}`，
启动日志显示数据目录已初始化（`data/`，`dataVersion 1`）。

> 重启后令牌会重新生成，**之前开着的标签页需要刷新**才能继续调 `/api/*`（否则 401）。

---

## 12. 2026-12-08 19:15 数据迁移 Stage 1 完成

### 新增文件

| 文件 | 作用 | 用例 |
|---|---|---|
| `dataApi.js` | `/api/data/*` 全部路由（manifest / settings / 集合 CRUD / 二进制 / 索引 / 字体 / 备份 / 恢复） | `tools/dataApi.test.mjs` 63 条 |
| `zipStore.js` | 零依赖 ZIP 读写（store 写入、store+deflate 读取、Zip Slip 防护） | `tools/zipStore.test.mjs` 69 条 |
| `tools/dataApi.test.mjs` | 真起服务走 HTTP 的接口用例 | — |
| `tools/zipStore.test.mjs` | ZIP 单测（含系统 `tar` / `Expand-Archive` 双向验证） | — |

`dataStore.js` 增 `atomicWriteStream()`（流式上传，512MB 上限，tmp → fsync → rename）；
`server.js` 在业务路由前插入 `/api/data/*` 分支。

### 关键设计决定

1. **`dataApi.handle()` 返回 boolean**：返回 `true` = 已处理；`false` 交回 `server.js` 走 404。
   抛 `HttpError` 时由 `server.js` 统一转 JSON 错误响应，路由层不直接写错误响应。
2. **同源校验扩展到所有非 GET/HEAD 方法**。原来只挡 POST，PUT/DELETE 能绕过。
   令牌仍是主防线，这是纵深防御。**原有 POST 行为不变**，AI 接口未受影响。
3. **集合是 JSON 数组整存整取**，读改写都在服务端。单集合 < 5 万条时最简单；
   到瓶颈时把单个集合换 SQLite 只改 `readCollection/writeCollection` 两个函数。
4. **`GET /api/data/manifest` 的 `counts` 逐集合读文件数长度** —— 这是 C1「summary 不读全表」的已知例外。
   **数据变大后这是第一个要优化的点**（加 counts 缓存或 index 文件）。
5. **二进制走流式**（书籍/封面/字体），不经过 `readBody` 的 8MB JSON 上限；另设 512MB 单文件上限。
   `GET` 支持单区间 `Range` → 206，阅读器按需取片段。
6. **备份/恢复整包读进内存**（上限 512MB）。个人规模够用，几百 MB 书库时要改成边收边解。
   恢复前自动快照到 `backups/pre-restore-<时间>/`，恢复错了还能退。
7. **`readZip` 明确不支持** ZIP64 / 加密 zip / 分卷 / method 0、8 以外的压缩 —— 遇到抛中文错误，
   不假装支持。Windows 自带「压缩文件夹」产生的 deflate 包可以正常读。

### 验证结果

| 项 | 结果 |
|---|---|
| `node tools/dataApi.test.mjs` | ✅ 63 / 63（含备份→改数据→恢复→回到备份态 的完整往返） |
| `node tools/zipStore.test.mjs` | ✅ 69 / 69 |
| 全量单测（10 个文件） | ✅ **487 条**，退出码 0 |
| `_probe68 / 71 / 72 / 77 / 52` | ✅ 19 + 16 + 15 + 10 + 27 = 87 条 |
| `_probe19`（全链路搜索） | ✅ 通过（第 11 节修复后） |
| 无令牌访问 `/api/data/manifest` | ✅ 401 |
| 8761 | ✅ 已用最终代码重启（PID 9104） |

### Stage 1 没做的事

- **页面没有切到 `/api/data/*`**：`storage.js`、`noteStore.js`、`taskStore.js` 仍读写 IndexedDB。
  这是 Stage 2–5 的事，Stage 1 只把「服务端能存」做出来。
- **`mw.data.mode` 开关未加**（Stage 2）。
- **`migration/*` 接口未做**（Stage 5–6 用）。
- **没有并发写串行化**：同一集合并发 PUT 是「最后完成者生效」，会丢更新。
  Stage 3 起前端会用上，届时若出现多标签页同时改同一集合，需要加写队列或乐观锁。

### 下一步：Stage 2（切换设置）

按 `docs/DATA-MIGRATION.md` 3.6 节的**方案 A（启动预载）**：
在 `app.js` 启动最前面 `await` 拉全部设置进内存，之后 `createSettingsStore().get()` 保持同步，
避免把 19 处调用点改成异步。`runSettingsMigration()` 从页面顶层挪到服务端启动时执行。
验收要点：改主题/排版/列数刷新后保持、删 localStorage 后仍能读回、**首屏不闪主题**。

---

## 13. 2026-12-08 19:45 数据迁移 Stage 2 完成（设置服务端化）

### 方案与原计划的偏差（重要）

原计划是「启动预载：`createSettingsStore` 改走接口、`get()` 保持同步」。
**实际做不到**：`get()` 要同步返回，而 HTTP 是异步的；预载没完成前只能返回默认值，
`theme.js` 又在首屏渲染前就取值 → **必然闪一下主题**，与验收标准冲突。
改 19 处调用点为异步改动面太大，且首屏仍难保证。

**最终方案：localStorage 同步缓存 + 服务端写透 + 冷启动回填。**

| 场景 | 行为 |
|---|---|
| 本地有值 | 以本地为准，不覆盖 |
| 本地为空（换浏览器/清缓存） | 从服务端 `GET /api/data/settings/<scope>` 回填 |
| 本地变化 | 防抖 200ms `PUT`；`pagehide`/`beforeunload` 用 `keepalive` 补发 |
| `mw.data.mode='idb'` | 完全不连服务端（回滚） |
| 服务端不可达 | 静默降级为纯 localStorage，warn 一次 |

**首屏不闪主题**改为服务端解决：`server.js` 返回 `index.html` 时读
`data/settings/shell.json`，把 `theme` 注入 `<html data-theme="...">`。
**只注入主题**，不注入 AI Key 等敏感字段。

### 改动清单

| 文件 | 动作 | 说明 |
|---|---|---|
| `assets/js/lib/settingsSync.js` | 新建 | `hydrateSettings()` / `installSettingsSync()` / `settingsMode()` |
| `assets/js/lib/settings.js` | 改 | 导出 `SETTINGS_SCOPES`（含 tasks），作为 scope 唯一清单 |
| `assets/js/app.js` | 改 | 改为 `await boot()`：先 hydrate 再 `initTheme()`；探针页跳过同步 |
| `server.js` | 改 | `serveStatic` 改异步；首页注入 `data-theme`（`readBootTheme()`） |
| `tools/probes/_probe78.html` / `.js` | 新建 | Stage 2 回归探针，15 条断言，自带服务端设置快照与恢复 |

### 验证

| 项 | 结果 |
|---|---|
| `_probe78` | ✅ 15 / 15 |
| `_probe69`（设置分层与旧迁移） | ✅ 33 / 33（未受影响） |
| `_probe72`（外观 / 15 主题） | ✅ 15 / 15 |
| `_probe68` / `_probe71` | ✅ 19 / 16 |
| 真实首页（非探针）启动 | ✅ `mw.data.mode` 变 `server`、导航 4 个模块、无 JS 报错 |
| 真实首页调 `shellSettings.save()` | ✅ `data/settings/shell.json` 立即出现对应内容（写透生效） |

### 几个刻意的决定

1. **探针页不参与设置同步**（`location.pathname.includes('/tools/probes/')` 时跳过）。
   否则一个探针写入的主题/布局会污染下一个探针的基线，整套回归不可重复。
   需要测同步的探针自己调 `hydrateSettings()`（`_probe78` 就是这么做的）。
   这是测试隔离，不是业务逻辑——真要在浏览器里调试同步，把 URL 换成正式入口即可。
2. **不做「服务端永远赢」**：多标签页会互相打架，且探针之间会污染。
   单用户单机下「本地即最新」+ 写透更稳。
3. **`_probe78` 会改服务端设置**，所以开头快照全部 scope、结尾原样恢复。
   跑完请确认 `data/settings/` 里没有 `{"theme":"moye"}` 之类残留（测试中途值）。
4. **`runSettingsMigration()` 仍留在页面顶层**：它拆的是浏览器 localStorage 里的旧 key，
   与服务端无关；server 模式下它只是把旧 key 拆成本地 key，随后由写透上传。原计划说「移到服务端」是概念错位。

### 下一步：Stage 3（任务管理）

`views/tasks/taskStore.js` 改走 `/api/data/tasks/tasks`；`data.summary()` 用服务端 `count`。
注意 Stage 1 的 `manifest.counts` 是逐集合读文件数长度，任务量变大后要优化。
迁移：读 `my-workbench-tasks` → 通过 `/api/data/migration/import`（该接口尚未实现，属 Stage 5–6，
但任务管理只有一个集合，可以先用手写的批量 PUT 循环替代，或提前把 `migration/import` 做出来）。

---

## 14. 2026-12-08 20:05 迁移接口提前 + Stage 3（任务管理）完成

### 1. 提前实现的 `migration/*`

Stage 3 要迁移 `my-workbench-tasks` 的存量数据，而 `migration/import` 原属 Stage 5–6。
按计划提前做掉（后面 Level 5/6 直接复用）：

| 接口 | 行为 |
|---|---|
| `POST /api/data/migration/import` | `{module, collection, records, batchIndex, totalBatches}`；**最后一批才原子覆盖**，中途失败目标文件不变；`batchIndex=0` 重置暂存区 → 重复执行幂等；完成时写 `manifest.migrations[]` 与 `lastMigration` |
| `POST/GET /api/data/migration/verify` | 返回各集合实际条数 |
| `GET ...?countOnly=1` | 只回 `{total}`，不序列化整表 |
| `GET ...?filter=k:v,k2:v2` | 单字段等值 AND 过滤 |

暂存区在服务端内存（`MIGRATION_BUFFERS`），进程重启会丢 —— 迁移从 `batchIndex=0` 重来即可，幂等。

### 2. 顺手修的一个真实竞态

`dataApi` 测试偶发 `manifest dataVersion undefined`：`ensureDataDir` 是 `startServer` 里
`fire-and-forget` 的异步调用，而 `server.listen` 是同步的，紧接着到达的 `/api/data/*`
可能在 `manifest.json` 落盘前就进了接口。
修法：`startServer` 把初始化 promise 存进 `dataReady`，请求处理器在进数据接口前 `await dataReady`。
这类「启动期异步初始化 + 立即接请求」的竞态，本地跑十次九次不出现，测试里才暴露。

### 3. Stage 3：任务管理

`views/tasks/taskStore.js` 改成**双适配器**，对外接口一字未改，调用点（`index.js` / `backup.js` / `data.js`）零改动：

| 条件 | 适配器 |
|---|---|
| `mw.data.mode === 'idb'` | IndexedDB（回滚） |
| 探针页 | IndexedDB（测试隔离） |
| 连不上服务端 | IndexedDB + warn |
| 其余 | ServerAdapter |

- **首次接管**：服务端任务集合为空时，把 `my-workbench-tasks` 里的旧任务整批 `migration/import` 上去；非空则跳过（不覆盖、不翻倍）。
- **首页汇总**：新增 `taskStore.summaryCounts()`，服务端实现是三次 `?countOnly=1`（总计 / 待办 / 今天到期），**不拉全表**；`updatedAt` 返回 `null` 让首页隐藏时间行。
- **探针隔离**：探针页强制 IndexedDB，否则一个探针写的任务会污染下一个。
  服务端路径由 `_probe79` 显式测：它先 `history.replaceState(null,'','/')` 把 pathname 改成 `/`，
  绕过 `isProbePage()` 判定，再调 `taskStore`。这是个取巧但干净的办法，不需要给生产代码加测试开关。

### 4. 新增文件与验证

| 文件 | 说明 |
|---|---|
| `assets/js/lib/runtimeMode.js` | 新建：`dataMode` / `setDataMode` / `isIdbMode` / `isProbePage`，`mw.data.mode` 与探针判定只此一份 |
| `assets/js/views/tasks/taskStore.js` | 改为双适配器 + `summaryCounts()` + `activeAdapter()` |
| `assets/js/views/tasks/data.js` | `summary()` 改走 `summaryCounts()` |
| `tools/probes/_probe79.html` / `.js` | 新建，20 条断言，自带任务快照与恢复 |

| 项 | 结果 |
|---|---|
| `_probe79` | ✅ 20 / 20 |
| `_probe73` / `_probe74` 任务模块回归 | ✅ 26 / 54 |
| `_probe71` 首页汇总 | ✅ 16 / 16 |
| `_probe78` 设置（runtimeMode 重构后复跑） | ✅ 15 / 15 |
| `_probe68` 模块壳 | ✅ 19 / 19 |
| 全量单测 10 个文件 | ✅ **504 条**，退出码 0（`dataApi` 从 63 增至 80） |

### 5. 下一步：Stage 4（随手记）

`lib/noteStore.js` 改走 `/api/data/notes/notes`，同样用双适配器 + 首次接管迁移。
两个必须保留的语义（写错会坏功能）：

- **排序是「置顶在前 → `updatedAt` 倒序」**。`order` 字段**不参与排序**（2026-12-06 第四轮起），
  拖拽是在落点前后两条的 `updatedAt` 之间插一个中间时间戳——第 15 节记录了这个错误的更正过程；
- `recycledAt` 非空 = 在回收站，`#已回收` 标签由写入侧自动补。

回收站/标签筛选改成服务端 `filter` 参数；`replaceAll` 同样用 `migration/import` 的替换语义。
探针 `_probe58` / `_probe58b` / `_probe59` / `_probe63/64/65/67` 覆盖随手记，改完必须全部复跑。

---

## 15. 2026-12-08 20:20 数据迁移 Stage 4 完成（随手记）

### ⚠ 先更正一个我之前写错的规则

第 14 节我当时写「`order` 是主排序键，不是 `updatedAt`」——**这是错的**。

错因：只读了 `noteStore.normalizeNote()` 里 `order` 字段的上方注释（那段是 2026-12-06 之前的旧说明），
没去读真正决定顺序的 `sortNotes()`。两处注释互相矛盾，而代码以 `sortNotes()` 为准。

**实际规则**（`noteStore.sortNotes()`）：**置顶在前 → `updatedAt` 倒序 → id 兜底**。
拖拽的实现是在落点前后两条便签的 `updatedAt` 之间插一个中间时间戳再 `saveNote`，
所以排序键只有 `updatedAt`，拖拽仍能精确落位。`order` 保留但不参与排序。

**影响**：如果按错的规则实现 Stage 4，会写成「按 order 排序」，随手记拖拽类探针（59/63/64/65）会全红。
已同步更正 `DATA-MIGRATION.md` 的 2.3、Stage 4、勘误表三处。

### 改动

| 文件 | 动作 | 说明 |
|---|---|---|
| `assets/js/lib/noteStore.js` | 改 | 双适配器（IndexedDB / Server）；门面一行未改，`views/notes/*` 零改动；新增 `activeAdapter()` |
| `tools/probes/_probe80.html` / `.js` | 新建 | 28 条断言，自带便签快照与恢复 |

`ServerAdapter.info()` 用两个 `?countOnly=1`（总数 + `filter=recycledAt:` 主列表数）算回收站条数，不扫全表；
`bytes` 返回 0 并在界面如实说明（服务端算字节要扫全表，价值不高）。

**首次接管**：服务端便签集合为空时，把 `my-workbench-notes` 旧便签整批 `migration/import`。

### 验证

| 项 | 结果 |
|---|---|
| `_probe80`（Stage 4） | ✅ 28 / 28 |
| `_probe58` 存储/搜索/导出 | ✅ 56 / 56 |
| `_probe58b` 路由链路 | ✅ 22 / 22 |
| `_probe59` 拖拽/回收站 | ✅ 56 / 56 |
| `_probe63` 分列 | ✅ 33 / 33 |
| `_probe64` 拖拽落点稳定性 | ✅ 11 / 11 |
| `_probe65` 抖动复现器 | ✅ 6 / 6 |
| `_probe67` 第五轮 bug 回归 | ✅ 13 / 13 |
| `_probe71` / `_probe68` | ✅ 16 / 16、19 / 19 |

随手记合计 **225 条断言全绿**。

### 下一步：Stage 5（图书馆元数据与小集合）

这是最难的一段：`annotations / bookmarks / sessions / skills / cards / reviewLogs / studySessions / meta`
八个集合 + `books` 元数据（不含 Blob）。

两个前置条件都已就绪：`chunkCache`/`annCache` 已 LRU 化（C3），`migration/import` 已实现。
需要处理的一个新问题：**图书馆模块绕不开 `storage.js`**（不是独立门面），
`storage.js` 的写缓存 `cache` 承担「已写未落盘必须能读」的职责，换适配器时要连它一起设计，
不能简单替换 `indexedDB.open`。

---

## 16. 2026-12-08 20:45 数据迁移 Stage 5 完成（图书馆 8 个小集合）

### 1. 范围调整（用户确认）

原计划 Stage 5 要把 `books` 元数据也拆出来（`file/cover` 留空 + 打开书时从 IDB 合并 Blob，即「双读」）。
**实际只迁 8 个小集合，`books` 与 `chunks` 整体留到 Stage 6 跟文件一起搬。**

理由：拆开一本书的记录会让 `getBook`/`putBook`/`exportAll`/`importAll` 全都要写双源合并，
Stage 6 搬文件时还要再改一遍，是明确返工。整体搬一次更简单，也不会有「哪份是权威」的模糊状态。

### 2. 备份的折中（用户确认，但请留意风险）

`ServerAdapter.exportAll()` **只导 IndexedDB 部分**，不聚合服务端集合。
结果带 `__partial: true` 与中文 `__notice`，明确说明「已迁移到服务端的 8 个集合不在其中」。

**Stage 6 必须补上这块**，否则用户会以为备份是完整的。当前阶段的备份只能当「浏览器本地部分」用。

### 3. 改动

| 文件 | 动作 | 说明 |
|---|---|---|
| `assets/js/lib/storage.js` | 改 | 双适配器；facade 按方法名自动生成；`ServerAdapter` 覆盖 8 个集合，`books`/`chunks` 转调 IDB |
| `dataApi.js` | 改 | `filter` 增加数值比较 `<= >= < >`（卡片 `due <= now` 用） |
| `tools/probes/_probe81.html` / `.js` | 新建 | 40 条断言，自带集合快照与恢复 |

### 4. 关键实现点（踩坑提醒）

1. **facade 自动生成**：`Object.keys(IndexedDBAdapter)` 过滤出函数名，不手抄 30 个方法名。
   手抄漏一个只会在特定操作时才炸。
2. **`listAll()` 必须分页**：服务端 `limit` 上限 1000，卡片/复习日志可能上万；
   只取第一页会让「按书聚合」「导出」静默漏数据。
3. **`setCardsState` 先取回完整记录再改 state**：只 PUT `{id,state}` 会把
   `due/interval/ease/reps/lapses` 整条洗掉，复习进度全丢。
4. **到期队列不能全表拉回前端筛**：用服务端 `filter=due:<=<now>`，否则卡片上万时会明显卡顿（C1）。

### 5. 验证

| 项 | 结果 |
|---|---|
| `_probe81`（Stage 5） | ✅ 40 / 40 |
| `_probe14` 标注闭环 | ✅ 输出与改动前**逐字一致** |
| `_probe52` / `_probe77` / `_probe71` | ✅ 27 / 10 / 16 |
| `_probe19` 搜索全链路 | ✅ 通过 |
| 全量单测 10 个文件 | ✅ **507 条**（`dataApi` 80→83） |

### 6. ⚠ 现场状态：`data/` 里已经有你的真实数据

本轮跑探针时发现 `data/settings/`、`data/notes/`、`data/tasks/` 里有**真实配置与便签/任务**
（AI baseUrl、主题 `moye`、一条「理解社会…」的便签、一条「测试」任务），时间戳 20:32——
是浏览器打开应用后自动迁移上来的。**这些是真实数据，不要再清空 `data/`**。

探针 78/79/80/81 都自带「开头快照、结尾恢复」，理论上不会破坏；但**不要在应用运行中手动删 `data/`**。

### 7. 下一步：Stage 6

范围比原计划大：`books` 元数据 + 文件 + 封面 + `chunks` + 字体 + **补全备份**。
这是最后一块硬骨头，涉及流式上传（接口已有）、Blob 与元数据分离、以及 `fileSource` 改造。
建议顺序：先 `books` 元数据（不含 Blob）→ 再文件/封面流式上传 → 再 `chunks` → 最后字体与备份补全。

---

## 17. 2026-12-08 20:58 数据迁移 Stage 6 完成（书籍/文件/索引/字体/备份补全）

### 1. 改动

| 文件 | 动作 | 说明 |
|---|---|---|
| `assets/js/lib/storage.js` | 改 | `ServerAdapter` 补完 books / chunks / `exportAll` / `importAll`；新增 `assetUrl` / `withToken` / `stripToken` / `requestRaw` / `fetchBlob` / `importInBatches` / `migrateBooksFromIdb` / `migrateChunksFromIdb` |
| `assets/js/lib/fontProvider.js` | 改 | 服务端模式下字体存文件 + meta 只记文件名；`restore()` 两种历史形态都认 |
| `server.js` | 改 | 令牌校验对 **GET/HEAD** 允许 `?t=` 查询参数（`<img>` 带不了自定义头）；写操作仍强制请求头 |
| `dataApi.js` | 改 | 新增 4 个 DELETE：书籍文件 / 封面 / 索引 / 字体（子智能体完成，111 条测试） |
| `tools/probes/_probe82.html` / `.js` | 新建 | 29 条断言，自带快照与恢复 |

### 2. 关键设计（下次改动前先看）

1. **书籍记录里 `file`/`cover` 是 URL 字符串，不是 Blob。** `listBooks` 返回的封面 URL 带 `?t=<令牌>`，
   `shelf.js` 原本就支持「字符串当 src」，所以书架零改动。
2. **`getBook` 把文件取成 Blob**，`reader.js` 的 `state.view.open(state.book.file)` 一行没改。
   只在打开某本书时发生一次，内存里同时只有一本。
3. **`putBook` 先传文件再写元数据**。顺序反了会出现「书架上有书但点开报错」。
4. **删除级联**：`deleteBook` 必须调 4 个 DELETE，否则 `data/` 里堆孤儿文件、备份越来越大。
   删除按 `<id>.*` 扫目录删所有扩展名（换过格式的书不能只删默认扩展名）。
5. **备份已补全**：`exportAll` 把书籍二进制取成 Blob 打包、chunks 从按书拆的 index 拼回平铺数组；
   `importAll` 反向拆分组装。**`__partial` 标记已移除**，Stage 5 那个「部分备份」的坑填上了。
6. **字体**：IDB 模式仍存 `ArrayBuffer`，服务端模式改存文件。`restore()` 两种都认，老数据不用迁。

### 3. 验证

| 项 | 结果 |
|---|---|
| `_probe82`（Stage 6） | ✅ 29 / 29 |
| `_probe52` / `_probe77` / `_probe71` | ✅ 27 / 10 / 16 |
| `_probe19` 搜索全链路 | ✅ 通过（`globalJump` 正常） |
| `_probe14` 标注闭环 | ✅ 输出与改动前**逐字一致** |
| 全量单测 10 个文件 | ✅ **535 条**（`dataApi` 83→111，含子智能体新增的 28 条删除测试） |
| **真实应用** | ✅ 打开 `/#/library` 后示例书自动迁移：`data/library/books/<id>.epub` 8166 字节 + `data/library/index/<id>.json` 9502 字节落盘；`getBook` 返回 8166 字节 Blob；书库显示「共 1 本」 |

### 4. 未覆盖

`fontProvider.add()` 需要真实可解析的字体文件，探针里没有样本（硬造字节 `FontFace.load()` 会失败）。
字体只验证了「文件 + meta 文件名」的服务端存储路径；`add()` 的浏览器端逻辑靠代码审查 + 既有 `_probe55e`
（字体切换）间接覆盖。要彻底覆盖，需要在 `assets/` 里放一个几 KB 的测试字体文件。

### 5. 关于 `data/` 里的真实数据

迁移已经在真实运行中生效：`data/settings/`（AI 配置、主题 `moye`）、`data/notes/`、`data/tasks/`、
`data/library/books/`（示例书）。**不要再清空 `data/`**。
探针 78–82 都自带快照恢复，但恢复只覆盖集合 JSON，二进制文件不会自动清理——
跑完探针后如果看到 `bk7.*` / `bkLegacy.*` 之类文件，那是测试残留，可以手工删。

### 6. 下一步：Stage 7（收尾）

- 三个库的 `*.legacy-idb.*` 只保留给「释放旧数据」；业务代码不再引用（代码里已无直接 `indexedDB` 业务调用）。
- 更新 README 的「数据存储」「备份」章节与 `ARCHITECTURE-MODULES.md`。
- 用户确认后提供「释放旧数据」按钮（删除三个旧库与旧 localStorage key），**需二次确认并先自动备份**。
- `docs/DATA-MIGRATION.md` 第 7 节验收清单逐条打勾。

---

## 18. 2026-12-08 21:20 修复 Stage 6 的两个线上 bug

用户反馈：刷新后「之前导入的书都没了」，重新导入一本又打不开（`Cannot read properties of undefined (reading 'endsWith')`）。

### Bug ①：`getBook` 返回裸 Blob，foliate 报 endsWith

`assets/js/foliate/view.js` 的 `isCBZ({name})` / `isFB2({name})` 会直接 `name.endsWith('.cbz')`。
`getBook` 原来 `out.file = await fetchBlob(...)`，返回的是 `Blob`（没有 `name`）→ `undefined.endsWith` 抛错。

修复：`new File([blob], rec.fileName || '<id>.epub', { type })`。
同时 `putBook` 把原始文件名写进 `fileName` 字段，保证名字带正确扩展名。

**教训**：任何「把服务端字节还原成文件」的地方都要返回 `File` 而不是 `Blob`——
这个项目里 foliate 依赖 `file.name` 判断格式，`Blob` 会静默缺这个字段。

### Bug ②：迁移逻辑「服务端非空就整体跳过」导致书丢失

`migrateBooksFromIdb()` 原来第一行是：
```js
const serverCount = await countCol('books');
if (serverCount > 0) return { migrated: 0 };   // ← 错误
```
真实场景：我先跑真实应用检查时把示例书迁到了服务端（books 非空），
之后用户打开应用，他们的书全部被这个 `return` 跳过 → 书架上只剩示例书。

修复：改成**按 id 合并**——读 IDB 全部书，比对服务端已有 id，只补缺失的那些，逐本 `putCol`。
8 个小集合的 `migrateCollectionFromIdb` 也改成同样的补差集逻辑（原「集合非空就跳过」有同样隐患）。

**规则**：首次接管必须是「补差集」，不是「整体覆盖」也不是「整体跳过」。
覆盖会丢服务端已有数据，跳过会丢浏览器旧数据。

### 验证

| 项 | 结果 |
|---|---|
| `_probe82` | ✅ 34 / 34（新增 5 条：File 带 name、合并迁移四项） |
| 真实应用点开《大转型》 | ✅ `File` 名 `imxeq1ovoairb9.epub`、617596 字节、阅读器渲染出目录与正文、无报错 toast |

### 用户需要做的

刷新页面（Ctrl+F5）即可。旧书在浏览器 IndexedDB 里还在，新代码会按 id 合并补到服务端，书架上会重新出现。

---

## 19. 2026-12-08 21:40 新功能：字体删除

### 需求
字体选择里，鼠标移到字体右侧出现 `×`，点击弹确认框。**所有字体都能删，但只剩一个时不允许删。**

### 实现

| 文件 | 改动 |
|---|---|
| `assets/js/lib/fontProvider.js` | `remove(id)` / `restoreDefaults()` / `hasHidden()`；内置字体记入 meta `fontsHidden`，自定义字体删文件 + 删 meta + `document.fonts.delete` |
| `assets/js/views/library/reader.js` | 原生 `<select>` 换成自定义列表（原生 option 放不了按钮）；悬停浮标 + 确认框；删除当前字体时自动切到剩余第一个；新增「恢复默认字体」 |
| `assets/css/library.css` | `.font-pick-*` / `.font-del` 样式，浮标默认 `opacity:0`、行 hover 时 `opacity:1` |

### 几个判断

1. **原生 `<select>` 做不了这个需求**：`<option>` 里不能放按钮。必须自己渲染列表。
2. **「至少保留一个」**：`remove()` 里判断 `list().length <= 1` 就抛中文错误，UI 用 toast 显示。
   不加这条的话，删光后 `css()` 只能返回兜底值，阅读器字体选择会变成空。
3. **内置字体怎么「删除」**：它们写在代码里删不掉，只能记一条「隐藏」到 meta `fontsHidden`。
   所以必须有「恢复默认字体」入口，否则用户删光后回不来。
4. **删的正是当前字体**：自动切到剩余列表的第一个，不能让 `layout.font` 指向已删除的 id。

### 验证

| 项 | 结果 |
|---|---|
| `_probe83` | ✅ 14 / 14（内置删除、持久化、数量保护、恢复默认、css 兜底） |
| 真实浏览器端到端（7 个字体，含用户上传的 3 个） | ✅ 悬停 opacity `0 → 1`；点击 X 弹「删除字体」确认框；取消后 7 不变；确认后 7→6；「恢复默认字体」回到 7 |
| 用户数据 | ✅ 3 个 `.otf`（14–19MB）与 `fonts` meta 完好，`fontsHidden` 为 `[]` |

### 未覆盖

自定义字体的删除分支（删文件 + 删 meta）没有探针覆盖——需要真实字体文件才能让 `add()` 通过 `FontFace.load()`。
端到端测试里点的 X 是内置字体分支。

---

## 20. 2026-12-08 21:45 数据迁移 Stage 7 完成 —— 迁移全部结束

### 1. 交付物

| 文件 | 动作 | 说明 |
|---|---|---|
| `assets/js/lib/legacyCleanup.js` | 新建 | `inspectLegacy()` / `releaseLegacy()`，三道闸 + 先备份 |
| `assets/js/shell/appearance.js` | 改 | 外观设置面板加「释放旧数据…」，弹窗展示各旧库条数与是否可释放，二次确认 |
| `assets/js/lib/storage.js`、`lib/noteStore.js`、`views/tasks/taskStore.js` | 改 | 各加 `closeIdb()`（只关连接），否则 `deleteDatabase` 被本页自己 `onblocked` |
| `README.md` | 改 | 「数据存储」章节整体重写为服务端 `data/` 布局 + 双适配器 + 释放旧数据说明 |
| `docs/ARCHITECTURE-MODULES.md` | 改 | 顶部补「迁移已完成」，说明新模块仍照原契约定 |
| `docs/DATA-MIGRATION.md` | 改 | Stage 7 完成；第 7 节验收清单 7 项全部打勾 |
| `docs/PERF-CONTRACT.md` | 改 | M2 里程碑标记为 ✅ 完成 |
| `tools/probes/_probe84.html` / `.js` | 新建 | 15 条断言 |

### 2. 释放旧数据的三道闸（重要）

1. **必须是 `mw.data.mode === 'server'`**。回滚模式下 IDB 就是正在用的库。
2. **逐 store 比对条数**：浏览器 > 服务端就拒绝，并报出哪一项差多少。
   `chunks` 不参与比对（可重建的派生数据，服务端按书拆文件）。
3. **执行前自动 `POST /api/data/backup`**，失败即中止；备份路径 toast 出来。

**删除**：三个库 + `mw.settings`、`mw.settings.migrated`。
**不删**：`mw.shell`、`mw.module.*`（设置同步仍在用的本地缓存）。

### 3. 验证

| 项 | 结果 |
|---|---|
| `_probe84` | ✅ 15 / 15 |
| 全量单测（10 个文件） | ✅ 535 条（本阶段未改服务端与测试文件） |

**注意**：`_probe84` 会调用真实的 `POST /api/data/backup`，生成一个完整 zip（含书籍文件与字体，
实测约 100–200MB），跑完应清理 `data/backups/` 里的测试包。

### 4. 迁移整体收官

| Stage | 内容 | 状态 |
|---|---|---|
| 0 | `server.js` 导出化 + `dataStore.js` + `data/` 骨架 | ✅ |
| 1 | `dataApi.js` 全部 `/api/data/*` + `zipStore.js` | ✅ |
| 2 | 设置服务端化（localStorage 缓存 + 写透 + 首屏主题注入） | ✅ |
| 3 | 任务管理双适配器 | ✅ |
| 4 | 随手记双适配器 | ✅ |
| 5 | 图书馆 8 个小集合双适配器 | ✅ |
| 6 | 书籍/文件/封面/索引/字体 + 备份补全（含两个上线 bug 修复） | ✅ |
| 7 | 释放旧数据 + 文档更新 | ✅ |

数据现在只取决于 `data/` 目录在哪。换端口、换浏览器、换桌面壳都不丢数据。

### 5. 交付给用户的操作

左下角「外观设置」→「释放旧数据…」→ 查看各旧库条数 →「先备份并释放」→ 二次确认。
**建议先手动验证一遍书库/便签/任务都正常，再点这个按钮。**

### 6. 后续可做（不属于迁移）

- Electron 薄壳（`PERF-CONTRACT.md` 阶段 2）：`server.js` 已支持 `startServer({port, dataDir})`，可直接接。
- M1 性能基线：仍需先埋 `performance.mark`（全仓 0 处）。
- `fontProvider.add()` 的探针覆盖：需要在 `assets/` 放一个几 KB 的测试字体。
- Stage 5 记录的 `chunks` 不参与释放比对：如果用户删过书、索引文件可能留孤儿（可加定期清理）。

---

## 21. 2026-12-08 22:05 新功能：书架分组（文件夹）与标签筛选

### 背景
用户反馈「分组/书单和标签填了之后书架没有任何变化」。查明是字段只存不读：
`book.group` 全仓没有任何读取点，`tags` 只被搜索框匹配。属于历史遗留的半成品。

### 改动

| 文件 | 内容 |
|---|---|
| `views/library/shelf.js` | 分组渲染（文件夹卡片 / 列表行 + 面包屑）、拖拽归组、分组菜单（重命名/解散）、标签 pill 筛选 |
| `views/library/state.js` | 新增 `shelfGroup` / `shelfTag` |
| `lib/ui.js` | 新增 `promptBox()`（带输入框的确认框，回车确认 / Esc 取消） |
| `assets/css/library.css` | 文件夹卡片（三层纸堆）、拖拽态、面包屑、标签条 |
| `tools/probes/_probe85.html` / `.js` | 19 条断言 |

### 设计决定
1. **`book.group` 直接当组名，不建分组表**。一本书只属于一个组，`group` 已同步到服务端，
   再维护一份「组 → id」清单只会多一个要同步的数据源。重命名 = 批量改组内书的 `group`；
   解散 = 清空（不删书）。
2. **拖到书上要弹框起名**（用户选的方案），默认值填目标书的书名，回车即可确认。
3. **不做嵌套**（用户确认）：`group` 是单个字符串，嵌套要改数据模型并迁移，收益不值。
4. **拖拽监听挂在书架容器上**，不给每张卡片单独挂 `dragover`——随手记的拖拽抖动就是
   「每一行都监听」引起的。拖拽全程不重渲染，`drop` 完成后才 `render()`。
5. **搜索/筛选/标签激活时平铺**，不再显示文件夹——用户在找书时不该再被文件夹挡一层。

### 交互一览
- 根层：文件夹卡片 + 未分组书
- 点文件夹 → 组内书 + 面包屑「← 我的书库」
- 拖书 → 另一本书：弹框起名，两本一起进新组
- 拖书 → 文件夹卡片：加入该组
- 拖书 → 面包屑：移出分组
- 文件夹卡片 `···`：重命名 / 解散分组
- 标签条：出现次数前 10 个，点击筛选，再点「清除 ×」

### 验证
| 项 | 结果 |
|---|---|
| `_probe85` | ✅ 19 / 19 |
| `_probe52` 书架 / `_probe71` 首页 / `_probe58b` 路由 | ✅ 27 / 16 / 22 |
| 真实应用 | ✅ 10 本书 → 1 个分组「1」+ 8 本未分组；2 个标签 pill；无 JS 报错 |

用户之前填在「大转型」「漫步华尔街」上的分组与标签已经自动生效。

### 已知限制
- 触屏没有 HTML5 drag，只能桌面鼠标用；兜底是「书籍管理」里的分组输入框。
- 文件夹不能嵌套（用户确认不做）。
- 文件夹没有独立封面，卡片显示组内第一本书的封面。

### 🐞 上线后修复：拖书被 EPUB 导入遮罩挡住（2026-12-08 22:15）

用户反馈「拖一本书到另一本书上没有弹出合并文件夹」。

**根因**：`#dropHint`（「松手把 EPUB 放进书架」）的 document 级 `dragenter` 没区分
「系统拖文件」与「内部拖书」，任何 drag 都显示遮罩。它 `position:fixed; inset:0; z-index:700`，
一出现就盖住整个书架，书卡收不到 `dragover`/`drop`，所以拖拽毫无反应。

**修复**：`isFileDrag(e)` —— 只有 `dataTransfer.types` 含 `'Files'` 才当文件拖拽；
内部拖书设的是 `text/plain`，不再触发遮罩。

**为什么 `_probe85` 没抓到**：探针用 `dispatchEvent` 直接派发到目标元素，绕过真实命中测试，
遮罩挡落点这件事在合成事件里体现不出来。已补两条断言并修正探针页的 hash
（之前探针页没有 `#/library`，`inLibrary()` 恒 false，断言等于空跑）。

**教训**：涉及「遮挡 / 命中测试」的交互，合成事件测不出来，必须用真实鼠标事件或人工确认。

### 🐞 第二次修复：`dataTransfer.types` 判断不可靠（2026-12-08 22:25）

第一版用 `types.includes('Files')` 区分「系统文件」与「内部拖书」——**错的**。
书卡里有 `<img>` 封面，拖动卡片时浏览器会把图片本身作为文件塞进 drag data，
`types` 里就带上了 `'Files'`。症状正好是「有封面的书拖不动、没封面的示例书偶尔成功」。

改为看自己在 `dragstart` 设的 `state.__dragId`；另加：
- `document` 捕获阶段监听 `dragend` 兜底清标记（拖到窗口外结束不会触发容器上的 dragend）
- `.drop-hint { pointer-events: none }` 兜底，即使误显示也不挡命中测试

**这次用真实鼠标事件验证**（`Input.dispatchMouseEvent` 模拟按下/移动/松开）：
- `dragstart` 1 次、`dragenter` 6 次、`#dropHint` 全程 hidden
- 拖书到另一本书 → 正确弹「新建分组」，默认值自动填目标书名；点取消后分组数据未变

**可复用的教训**：
1. `dataTransfer.types` 会因被拖元素含图片而混入 `'Files'`，不能用来区分内外拖拽。
2. 涉及遮挡/命中测试的交互，`dispatchEvent` 合成的拖拽事件测不出来，必须用 CDP 的
   `Input.dispatchMouseEvent` 真实拖一遍（本项目 `_probe85` 已覆盖逻辑，真实拖拽靠脚本人工验）。

---

**一句话**：项目已回到可日常使用的稳定状态，并在迁移完成后补上了
「字体删除」「书架分组/标签」两个功能；535 条单测 + 252 条探针断言全绿。
