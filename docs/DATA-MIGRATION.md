# 数据迁移开发方案：从浏览器存储迁移到本地服务托管

> 日期：2026-12-08（整合版，2026-12-08 16:59 校准）
> 适用项目：my-workbench（图书馆 / 随手记 / 任务管理）
> 依据：`README.md`（模块契约、五个抽象层、数据存储章节）、[`docs/ARCHITECTURE-MODULES.md`](ARCHITECTURE-MODULES.md)
> 配套文档：[`docs/PERF-CONTRACT.md`](PERF-CONTRACT.md)

**版本说明**：本文由《数据迁移开发方案.md》整合进仓库，并按当前代码实况做了勘误。
最重要的一处：**原始文档说「两个 IndexedDB 库」，实际是三个**（图书馆 / 任务 / 随手记各一个）。
所有校准点集中记在[第 10 节](#10-勘误与校准相对原始文档)，正文涉及处标 `【校准】`。

---

## 0. 一页摘要

- **做什么**：把现在存在浏览器里的全部数据（**三个** IndexedDB 库 + localStorage 各模块设置）整体搬到由 `server.js` 托管的磁盘目录 `data/`，页面通过 `/api/data/*` 读写。
- **为什么**：数据归属从「浏览器/壳的地址」变成「你的程序」。换端口、换壳、重装浏览器都不丢数据；备份变成复制目录；为桌面化铺路。
- **不变的是什么**：前端业务代码不动（它只调抽象层与各模块门面）；开发方式不变（浏览器 + `node server.js`，改完刷新）；模块契约不变。
- **怎么做**：分 8 个阶段（Stage 0–7），先切最小、最独立的设置，再切任务、随手记，最后切最复杂的图书馆（书籍 Blob + 全文索引）。每阶段可验证、可回滚，旧数据在确认前不删除。
- **关键约束**：`server.js` 保持零依赖；所有路径必须落在 `data/` 根内；迁移必须幂等（可重复执行）。

---

## 1. 目标与非目标

### 目标
1. 页面不再直接读写 IndexedDB / localStorage 作为**业务数据的唯一存放地**；统一经 `/api/data/*` 由服务端读写 `data/`。
2. 浏览器模式与桌面壳模式加载同一地址、调用同一接口、读写同一份数据。
3. 迁移过程可回滚：任一阶段失败，切回旧实现即可继续使用，旧数据完好。
4. 迁移后备份/恢复 = 服务端打包/解包 `data/` 目录，不再把书籍 Blob 从数据库里导出。

### 非目标（本方案不做）
- 不改界面、不改模块契约、不引入前端框架或构建步骤。
- 不做云端同步、不做多用户。
- 不在本方案内实现桌面壳（见 [`docs/PERF-CONTRACT.md`](PERF-CONTRACT.md) 第 7 节）。
- 不删除旧 IndexedDB（由用户在确认迁移完成后手动触发「释放旧数据」）。

---

## 2. 现状盘点（迁移对象清单）

> 以下已按 2026-12-08 的实际代码核对，不是照 README 抄的。字段名以 `assets/js/lib/storage.js` 为准。

### 2.1 IndexedDB `my-workbench`（v2，10 个 store）

定义在 `assets/js/lib/storage.js` 第 4–22 行。`STORES` 顺序即导出顺序，备份按此遍历。

| store | 内容 | 索引（`STORE_INDEXES`） | 体量特征 | 迁移复杂度 |
|---|---|---|---|---|
| `books` | 书籍记录，含 `cover(Blob)`、`file(Blob)`、`chapters`、`layout` 等 | 无 | **大**（Blob 为主） | 高 |
| `annotations` | 标注（CFI 定位） | `bookId` | 中 | 低 |
| `bookmarks` | 书签 | `bookId` | 小 | 低 |
| `sessions` | AI 对话会话 | `bookId` | 中 | 低 |
| `skills` | 技能 | 无 | 小 | 低 |
| `chunks` | 全文索引分块 `{id, bookId, index, chapter, href, text, tokens[]}` | `bookId` | **大**（随书库线性增长） | 中 |
| `meta` | 库级元信息，**含自定义字体 `fonts`** | 无 | 小（字体除外） | 低 |
| `cards` | 复习卡片 | `bookId`, `due`, `state` | 中 | 低 |
| `reviewLogs` | 复习日志（只增不减） | `cardId`, `ts` | 随时间增长 | 低 |
| `studySessions` | 学习计时记录（只增不减） | `bookId`, `startedAt` | 随时间增长 | 低 |

### 2.2 IndexedDB `my-workbench-tasks`（v1）

定义在 `assets/js/views/tasks/taskStore.js` 第 18–21 行。单 store `tasks`：

`{ id, title, note, due, priority, done, doneAt, createdAt, updatedAt }`

### 2.3 IndexedDB `my-workbench-notes`（v1）`【校准：原始文档漏了这个库】`

定义在 `assets/js/lib/noteStore.js` 第 14–16 行。单 store `notes`，独立库名 `my-workbench-notes`。

**为什么必须单独列出来**：原始文档 3.6 节只写了「`storage.js` 改名 `storage.legacy-idb.js`」，
但 `noteStore.js` 和 `taskStore.js` **各有自己的 `indexedDB.open()`**，不经过 `storage.js`。
按原方案做，迁移完成后随手记和任务仍会往浏览器里写——旧数据「释放」了也还会长回来。
**三个库都要有 legacy 读路径。**

便签记录字段（`noteStore.js` 的 `normalizeNote`）：
`{ id, title, content, color, tags[], pinned, order, recycledAt, createdAt, updatedAt, fileName }`

其中两个字段是迁移时容易出错的：
- `order`：早期「手动拖拽排序」留下的字段，**现在不参与排序**（2026-12-06 第四轮起改为置顶 + `updatedAt` 倒序，拖拽用中间时间戳表达落点）。服务端原样透传即可，不要拿它排序。
- `recycledAt`：非空表示在回收站。用时间戳而非布尔，已为「30 天自动清理」预留。

### 2.4 localStorage

| key | 内容 | 定义位置 |
|---|---|---|
| `mw.shell` | 主题、隐私提示已显示 | `lib/settings.js` 第 19–24 行 |
| `mw.module.library` | AI / 排版 / 三栏 / 陪读 / 联网搜索 | `views/library/settings.js` |
| `mw.module.notes` | 列数 / 视图 | `views/notes/settings.js` |
| `mw.module.tasks` | 默认视图 / 隐藏已完成 | `views/tasks/settings.js` |
| `mw.settings`（旧） | 已拆分的遗留 key，保留一个版本用于回滚 | `lib/settings.js` 第 28 行 |
| `mw.settings.migrated`（旧） | 迁移完成标记，值为 `'2'` | `lib/settings.js` 第 29 行 `【校准：原始文档漏了】` |

### 2.5 不属于「存储」但相关的项

- **内存缓存**（迁移后保留这层语义，只换落盘目标）：
  - `storage` 写缓存（`storage.js` 第 24 行 `cache`，`Map`）；
  - `search` 的 `chunkCache`（2026-12-08 起是 `createLruCache(20)`）、`tokenSets` / `lowerText`（`WeakMap` 挂在 chunk 上）；
  - `data.annotations` 的 `annCache`（`views/library/state.js`，2026-12-08 起是 `createLruCache(20)`）。
  - 三者都监听 `wb:data-restored` / `wb:chunks-changed` 失效——迁移后这两个事件必须继续派发。
- **字体** `【校准：已核对，不再是待定项】`：
  `views/library` 的字体由 `lib/fontProvider.js` 管理，自定义字体以 **`ArrayBuffer` 存在 IndexedDB `my-workbench` 的 `meta` store**，
  key 为 `fonts`，值是 `[{ name, data: ArrayBuffer }]`（`fontProvider.js` 第 23 行 `storage.putMeta('fonts', ...)`）。
  **不是 localStorage base64。** 迁移时改为 `data/fonts/<name>.woff2` + `meta/fonts.json` 只存文件名。
  这符合性能契约 C2（Blob 与元数据分离）。

---

## 3. 目标架构

### 3.1 原则
1. **服务端是数据唯一主人**：只有 `server.js` 读写 `data/`；页面只发请求。
2. **一套实现，两种入口**：浏览器和桌面壳调用同一接口；不为桌面壳另写存储。
3. **业务代码零改动**：改的是抽象层实现文件与模块门面，接口签名不变（**唯一例外见 3.6 的设置同步性**）。
4. **先小后大**：先迁移设置和小集合，最后迁移书籍 Blob 和全文索引。
5. **可回滚**：用 `mw.data.mode` 开关切换 `idb` / `server`；旧数据只读保留。

### 3.2 数据目录布局

```
data/
├─ manifest.json            # dataVersion、createdAt、lastMigration、migrations[]
├─ settings/
│  ├─ shell.json            # 原 mw.shell
│  ├─ library.json          # 原 mw.module.library
│  ├─ notes.json            # 原 mw.module.notes
│  └─ tasks.json            # 原 mw.module.tasks
├─ fonts/                   # fontProvider 托管的字体文件（原 meta.fonts 的 ArrayBuffer）
│  └─ <name>.woff2
├─ library/
│  ├─ books/                # <bookId>.epub（文件名用 id，不用书名）
│  ├─ covers/               # <bookId>.<ext>
│  ├─ collections/
│  │  ├─ books.json         # 元数据（不含 Blob，改存 file/cover 相对路径）
│  │  ├─ annotations.json
│  │  ├─ bookmarks.json
│  │  ├─ sessions.json
│  │  ├─ skills.json
│  │  ├─ cards.json
│  │  ├─ reviewLogs.json
│  │  ├─ studySessions.json
│  │  ├─ fonts.json         # 字体清单（名字 → 文件名），不含二进制
│  │  └─ meta.json
│  └─ index/
│     └─ <bookId>.json      # 该书的 chunks（按书拆文件，迁移/删除都以书为单位）
├─ notes/
│  ├─ notes.json            # 便签正文（原 my-workbench-notes 库）
│  └─ settings.json
├─ tasks/
│  └─ tasks.json            # 原 my-workbench-tasks 库
├─ backups/                 # 服务端打包的 zip，保留最近 N 份
└─ tmp/                     # 原子写入的中转目录
```

要点：
- **书籍 Blob 与元数据分离**：`books.json` 只留 `file: "books/<id>.epub"`、`cover: "covers/<id>.jpg"`，列书库不再碰大对象。
- **chunks 按书拆文件**：删一本书时索引随之删除；缓存可按书加载/卸载（配合 LRU）。
- **默认目录** `【校准：本轮决策 D3】`：开发期 `<项目>/data/`；打包期 `app.getPath('userData')/data/`；
  两者都可用 `MW_DATA_DIR` 环境变量覆盖。
- **`.gitignore` 必须加 `data/`**：当前 `.gitignore` 里没有这条，开发期测试数据会被误提交。

### 3.3 存储引擎选型

| 方案 | 适用 | 结论 |
|---|---|---|
| **JSON 文件（每集合一个文件，原子写入）** | 个人规模：单集合 < 5 万条、文件 < 20MB | **第一阶段采用**。零依赖、可读、可用任何编辑器打开、备份就是复制 |
| SQLite | 单集合很大、需要复杂查询 | **暂不采用**。若 `reviewLogs`/`studySessions`/`chunks` 数年后超过阈值，再把该集合单独换成 SQLite，接口不变 |

`【校准】` 关于 SQLite 的可选项，实测本机 Node **v26.12.1**，`require('node:sqlite')` **已可用**（无需第三方依赖）。
所以「暂不采用」的理由是**当前数据量不需要**，而不是「拿不到」。将来要换时不必引入 `better-sqlite3`，直接用内置模块即可。

原子写入规则：写 `tmp/` → `fs.rename` 覆盖目标；任何时刻断电都不会留下半截文件。
（本机 `fs.rm` / `fs.cp` / `fs.promises.rename` 均可用。）

### 3.4 服务端接口

全部挂在现有 `/api/` 下，沿用同源校验 + 本机令牌。

| 方法与路径 | 用途 | 备注 |
|---|---|---|
| `GET /api/ping` | 探活（**已有**） | 返回 `{app, version}` |
| `GET /api/data/manifest` | 读取 `dataVersion`、各集合记录数 | 启动时校验数据版本 |
| `GET /api/data/settings/:scope` | 读取设置（`shell` / `library` / `notes` / `tasks`） | 返回 JSON |
| `PUT /api/data/settings/:scope` | 整体覆盖写设置 | 带乐观锁 `ifMatch`（可选） |
| `GET /api/data/:module/:collection` | 列表查询 | 支持 `?ids=`、`?since=`、分页 `offset/limit`；服务端按索引字段过滤，不做全表返回 |
| `PUT /api/data/:module/:collection/:id` | 新增/更新单条 | 以 `updatedAt` 做冲突检测（可选） |
| `DELETE /api/data/:module/:collection/:id` | 删除单条 | 软删除由模块自己决定 |
| `GET /api/data/library/books/:id/file` | 读取书籍二进制 | 支持 Range |
| `PUT /api/data/library/books/:id/file` | 写入书籍二进制 | 流式写入 tmp 后 rename |
| `GET/PUT /api/data/library/books/:id/cover` | 封面 | 同上 |
| `GET /api/data/library/index/:bookId` | 读取该书 chunks | 按需加载 |
| `PUT /api/data/library/index/:bookId` | 写入该书 chunks | 整书覆盖 |
| `GET/PUT /api/data/library/fonts/:name` | 字体文件 | 二进制，同书籍文件处理 |
| `POST /api/data/migration/import` | 迁移专用：批量导入一个集合 | 幂等，见第 5 节 |
| `POST /api/data/migration/verify` | 迁移后条数比对 | 返回各集合实际条数 |
| `POST /api/data/backup` | 打包 `data/` 为 zip | 返回文件路径 |
| `POST /api/data/restore` | 从 zip 恢复 | 恢复前先把当前 `data/` 复制到 `backups/pre-restore-<时间>/` |

`【校准】` 原始接口表漏了 `migration/verify`（第 5.1 节却要求调用它）和字体接口，已补。

### 3.5 安全边界

现状 `server.js` 已有的机制，**直接沿用，不重写**：

| 机制 | 位置 | 说明 |
|---|---|---|
| 仅本机 | `isLocalHost()`，第 87 行 | 校验 `Host` 头是 `127.0.0.1`/`localhost`/`[::1]` **且端口等于实际绑定端口** |
| 同源 | `isSameOrigin()`，第 93 行 | POST 时校验 `Origin`/`Referer` 的 host 与 `Host` 一致 |
| 本机令牌 | 第 381–384 行 | 除 `/api/ping` 外所有 `/api/*` 需 `x-wb-token`，`timingSafeEqual` 比较 |
| 请求体上限 | `MAX_BODY`，第 14 行 = **8MB** | `readBody()` 超限即 `req.destroy()` |
| 静态白名单 | `ALLOW_FILES` / `ALLOW_DIRS` | 只放行根目录 2 个文件 + `assets` / `tools` 两个目录；路径含 `.` 开头的段直接 404 |

需要**新增**的：

- `inDataRoot()` 校验：所有路径参数解析真实路径后必须以 `data/` 开头，禁止 `..`、绝对路径、符号链接逃逸。
  （注意：现有的静态白名单是「目录前缀 + 段名黑名单」思路，`data/` 需要的是「真实路径前缀」校验，两者不能复用同一函数。）
- 单请求体上限：**现有 8MB 对数据接口偏小**。原始文档建议 32MB，但更正确的做法是
  **书籍/字体走流式，不经过 `readBody()`**，JSON 接口继续用 8MB。这样既安全又不用调大全局上限。
- 二进制响应带 `Content-Type` 与 `Cache-Control: no-store`（`STATIC_HEADERS` 已有 `no-store`，沿用）。
- `connect-src 'self'` 已覆盖，不需要改 CSP。
- `【校准】` 新增一个原始文档没提的点：**`data/` 目录必须排除在静态服务之外**。
  当前 `ALLOW_DIRS` 只有 `assets`/`tools`，所以 `data/` 天然不可通过 URL 访问——但迁移后若有人
  为了调试把 `data` 加进 `ALLOW_DIRS`，整个数据目录就暴露了。这条要写进代码注释。

### 3.6 抽象层改造对照

| 层 | 迁移前 | 迁移后 | 备注 |
|---|---|---|---|
| `lib/storage.js` | 直接开 IndexedDB `my-workbench` | 远程实现：内存写缓存 + 调 `/api/data/*`；接口签名不变 | 保留 `wb:data-restored` / `wb:chunks-changed` 失效事件 |
| `lib/noteStore.js` | 直接开 IndexedDB `my-workbench-notes` | 同上门面化，走 `/api/data/notes/notes` | `order` / `recycledAt` 语义必须保留 |
| `views/tasks/taskStore.js` | 直接开 IndexedDB `my-workbench-tasks` | 同上，走 `/api/data/tasks/tasks` | 排序规则在服务端或客户端实现均可，但**不能变** |
| `lib/fileSource.js` | IndexedDB Blob → `objectURL` | `GET .../file` → Blob → `objectURL`；`revoke` 不变 | 大文件用流式响应 |
| `lib/fontProvider.js` | `meta.fonts` 存 `ArrayBuffer` | 字体文件存 `data/fonts/`，`list/css/add/restore` 改走接口 | 已核对，不是 localStorage base64 |
| `lib/backupProvider.js` | 页面手写 ZIP 导出 IndexedDB | `POST /api/data/backup`，返回路径后由页面触发下载或直接打开目录 | 页面不再把整库搬进内存 |
| `lib/settings.js` + `settingsStore.js` | localStorage 同步读写 | `GET/PUT /api/data/settings/:scope` | **见下方「同步性断裂」** |
| 旧 IndexedDB 实现 | — | 三个库各留一份 `*.legacy-idb.js`，**只供迁移读取** | 迁移完成后不再被业务引用 |

#### 同步性断裂：设置层不是「最小改动」`【校准：原始文档判断错误】`

原始文档 3.6 说设置层「保留内存缓存，写后立即生效」，Stage 2 说它「最小、最独立」。
**这个判断站不住**，原因是 `createSettingsStore` 现在是**纯同步**接口：

```js
// lib/settingsStore.js 第 30–33 行
function read() {
  try { return JSON.parse(localStorage.getItem(key) || '{}'); }
  catch { return {}; }
}
// 第 37–41 行
get() { if (cur) return cur; cur = merge(defaults, read()); return cur; }   // 同步返回
```

`localStorage` 是同步 API，HTTP 是异步的。一旦改成走 `/api/data/settings/*`：

- `get()` 必须变异步，或变成「首次返回默认值、异步加载后触发 `onChange` 重渲染」；
- 实测调用点 **19 处**，分布在 `lib/settings.js`（15）、`lib/backupProvider.js`（2）、`lib/theme.js`（1）、`lib/llmClient.js`（1）；
- `theme.js` 的调用发生在**首屏渲染前**，若此时还没有数据，会先闪一下默认主题再切换；
- `runSettingsMigration()` 在 `lib/settings.js` 顶层**同步执行**（第 61 行），迁移到服务端后必须改成
  「服务端启动时自己完成迁移」，不能在页面顶层做。

**两个可行方案**：

| 方案 | 做法 | 代价 |
|---|---|---|
| **A. 启动预载（推荐）** | 页面启动时先 `await` 拉全部设置进内存，之后 `get()` 保持同步 | 需要在 `app.js` 启动流程最前面插入一次 await；首屏多一个 RTT（本机 < 5ms） |
| B. 全异步化 | `get()` 返回 Promise，所有 19 处调用点改成 await | 改动面大，`theme.js` 首屏闪烁要单独处理 |

**结论**：选 A。这也是为什么 Stage 2 应该**排在 Stage 1 之后但需要单独一轮改动**，而不是「只改一个文件」。
原始文档对 Stage 2 工作量的估计（「最小、最独立」）需要修正为「接口小、调用点散布广」。

---

## 4. 分阶段实施

每个阶段都满足：改动可独立提交、有验证探针、失败可回滚。

**实施进度**：

| 阶段 | 内容 | 状态 |
|---|---|---|
| Stage 0 | 启动入口导出化 + 数据底座 + `data/` 骨架 + 安全边界 | ✅ **2026-12-08 完成** |
| Stage 1 | 服务端数据层（`/api/data/*` 接口） | ✅ **2026-12-08 完成**（`dataApi.js` + `zipStore.js`，132 条用例） |
| Stage 2 | 切换设置（localStorage 缓存 + 服务端写透） | ✅ **2026-12-08 完成**（`settingsSync.js`，`_probe78` 15 条） |
| Stage 3 | 任务管理 | ✅ **2026-12-08 完成**（双适配器 + 首次接管迁移，`_probe79` 20 条） |
| Stage 4 | 随手记 | ✅ **2026-12-08 完成**（双适配器 + 首次接管迁移，`_probe80` 28 条） |
| Stage 5 | 图书馆元数据与小集合 | ✅ **2026-12-08 完成**（8 个小集合；books/chunks 改到 Stage 6，`_probe81` 40 条） |
| Stage 6 | 书籍元数据 / 文件 / 封面 / 索引 / 字体 | ✅ **2026-12-08 完成**（`_probe82` 29 条；备份已补全，去掉 `__partial`） |
| Stage 7 | 收尾、释放旧数据 | ✅ **2026-12-08 完成**（`legacyCleanup.js` + 外观设置入口，`_probe84` 15 条） |

### Stage 0：准备（不改数据）✅ 已完成（2026-12-08）

- 在 `server.js` 增加 `startServer({ port, dataDir })` 导出，并在 `require.main === module` 时自启（为桌面壳预留）。
  `【校准】` **当前 `server.js` 做不到**：第 377 行直接 `http.createServer(...)`，第 408 行直接 `server.listen(...)`，
  没有 `module.exports`。需要把这两个顶层语句整体搬进函数，属于**结构性改动**，不是「加一行导出」。
  **已落地**：请求分发抽成 `createRequestHandler()`，`startServer()` 负责端口/令牌/数据目录并 `listen`；
  `require` 本文件不再产生监听副作用；重复调用抛错而不是静默返回旧实例。
- 建立 `data/` 目录与 `manifest.json`（`dataVersion: 1`），并**在 `.gitignore` 加 `data/`**。
  **已落地**：`dataStore.ensureDataDir()` 在启动时执行，失败只记日志不阻止服务启动。
- localStorage 增加 `mw.data.mode = 'idb'`（默认仍是旧实现）。**未做**——属 Stage 2，本阶段不动前端。
- 实现 `inDataRoot()`、原子写入；数据接口不经过 `readBody()` 的 8MB 限制（二进制走流式）。
  **已落地安全底座**：`dataStore.js`（`inDataRoot` / `atomicWrite` / `readJson` / `ensureDataDir`），
  但**尚未接到 HTTP 路由**——那是 Stage 1。
- 验证：`node server.js` 行为与现在完全一致；新增 Node 侧用例覆盖路径越界被拒。
- `【校准】` 验证手段：项目**没有 `npm run selfcheck`**，用例写成 `node tools/dataStore.test.mjs` 直接跑
  （与现有 `*.test.mjs` 风格一致：零依赖、`node xxx.test.mjs` 即执行）。**91 条全绿。**

> **Stage 0 的实际产出与本文原描述的差异**（下次改动前先读）：
> 1. 用例文件名是 **`tools/dataStore.test.mjs`**，不是 `tools/dataRoot.test.mjs`。
> 2. `inDataRoot(root, relPath)` **显式接收 root**，比 3.5 节「以 `data/` 开头」的措辞更准确——
>    因为 3.2 校准 D3 已允许 `MW_DATA_DIR` 覆盖，根目录不必然是项目内的 `data/`。
> 3. `atomicWrite` 在 rename 前多做了 **`fsync`**：只靠 rename 时，极端断电可能留下「rename 已生效
>    但内容还在页缓存」的 0 字节文件。Windows 下目录 fsync 返回 EPERM，已跳过。
> 4. manifest 初始字段只有 `dataVersion / createdAt / migrations`，**没有 `lastMigration`**——
>    按本文 3.2 注释，它由 Stage 6 迁移完成后写入；Stage 2 读它时要容忍字段缺失。
> 5. 实现比本文更严格：额外拒绝「不逃逸但含 `..` 的路径」、NTFS 备用数据流（段内含冒号）、
>    Windows 保留设备名（`CON`/`NUL.json` 等）、末尾点/空格段名、NUL 字符，以及指向根目录本身。
> 6. 已知挡不住：TOCTOU、硬链接（都需要本机文件系统写权限，HTTP 参数造不出来）。

### Stage 1：服务端数据层（页面仍用旧存储）✅ 已完成（2026-12-08）

- 实现 3.4 节除 `migration/*` 外的接口。
- 写一组 Node 侧测试：增删改查、分页、二进制读写、备份/恢复往返。
- 验证：用脚本对空 `data/` 完成一轮写入-读取-备份-恢复。

**已落地**：新增 `dataApi.js`（路由层）与 `zipStore.js`（零依赖 ZIP 读写），
`server.js` 在 `/api/ai/*` 之前插入 `/api/data/*` 分支；`dataStore.js` 补 `atomicWriteStream`（流式上传）。
用例 `tools/dataApi.test.mjs` **63 条**、`tools/zipStore.test.mjs` **69 条**，全部用临时目录，跑完自清理。

实际实现的接口（与 3.4 表逐条对应）：

| 接口 | 状态 | 备注 |
|---|---|---|
| `GET /api/data/manifest` | ✅ | 返回 `dataVersion / createdAt / migrations / counts` |
| `GET/PUT /api/data/settings/:scope` | ✅ | scope 白名单 `shell/library/notes/tasks`；非对象 body 拒绝 |
| `GET /api/data/:module/:collection` | ✅ | `?ids=` `?since=` `?offset=` `?limit=`（默认 200，上限 1000） |
| `PUT /api/data/:module/:collection/:id` | ✅ | 以 URL 的 id 为准；同 id 覆盖不追加 |
| `DELETE /api/data/:module/:collection/:id` | ✅ | 返回 `deleted: true/false` |
| `GET/PUT .../books/:id/file` | ✅ | 流式上传（512MB 上限）、GET 支持单区间 Range → 206 |
| `GET/PUT .../books/:id/cover` | ✅ | 同上，扩展名可由 `?ext=` 指定 |
| `GET/PUT .../library/index/:bookId` | ✅ | 收数组或 `{chunks:[...]}` |
| `GET/PUT .../library/fonts/:name` | ✅ | 扩展名限 woff2/woff/ttf/otf |
| `POST /api/data/backup` | ✅ | 打包 `data/`（跳过 `tmp/`、`backups/`），保留最近 10 份 |
| `POST /api/data/restore` | ✅ | 支持 `{file}` 或直接上传 zip；恢复前先快照到 `backups/pre-restore-<时间>/` |

**实现时做的取舍（与本文原描述有出入，记下来免得下次困惑）**：

1. **`GET /api/data/manifest` 的 `counts` 是逐集合读文件数长度**，不是索引计数。这是 C1
   「summary 不得读全表」的已知例外——Stage 1 先用正确性换性能，等集合真变大再加 counts 缓存或
   index 文件。数据量大后这是第一个要改的地方。
2. **备份/恢复按「整包读进内存」实现**（上限 512MB）。个人数据规模够用，但库里真有几百 MB 书时
   会吃内存，届时改成边收边解（流式 unzip）。
3. **恢复拒绝 `tmp/` 与 `backups/` 条目**，且每条都过 `dataStore.inDataRoot`，zip 内的 `../` 逃逸被挡。
4. **`GET` 单条记录没有接口**（只有列表 + `?ids=`）。前端要单条时用 `?ids=<id>` 取，
   避免为「取一条」再开一条路由——现有调用点都是先有列表的场景。
5. **同源校验从「只挡 POST」扩到「挡所有非 GET/HEAD」**（`server.js`）。原来 PUT/DELETE 能绕过
   同源检查；令牌仍是主防线，这一层是纵深防御。这是本次顺带的安全加固，原有 POST 行为不变。

### Stage 2：切换设置 ✅ 已完成（2026-12-08）

- ~~`createSettingsStore` 改走 `/api/data/settings/*`，采用 **3.6 的方案 A（启动预载）**。~~
- ~~`runSettingsMigration()` 从页面顶层移到服务端启动时执行。~~
- 首次启动：若 `data/settings/*.json` 不存在而 localStorage 有值，复制一份到服务端，然后写 `mw.data.mode=server`。
- 验证：改主题/排版/列数，刷新后保持；删掉 localStorage 后刷新，设置仍从服务端读回；**首屏不闪主题**。
- 回滚：把 `mw.data.mode` 改回 `idb`。

**实际做法（与上面的方案 A 不同，理由如下）**：

计划里的「启动预载 + `get()` 保持同步」要求把设置整体读进内存再渲染。但这个项目里
`createSettingsStore` 是**纯同步**的 localStorage 封装，19 处调用点、其中 `theme.js` 在首屏渲染前就要值；
真要预载就得让 `get()` 在数据到位前返回默认值 → **必然闪一下主题**，与验收标准直接冲突。

所以改成「**localStorage 同步缓存 + 服务端写透 + 冷启动回填**」：

| 场景 | 行为 |
|---|---|
| 本地有值 | 以本地为准，不覆盖（它就是这个浏览器最近一次写入的结果） |
| 本地为空（换浏览器 / 清过缓存） | 从 `GET /api/data/settings/<scope>` 回填到 localStorage |
| 本地每次变化 | 防抖 200ms `PUT` 到服务端；`pagehide`/`beforeunload` 用 `keepalive` 补一次 |
| `mw.data.mode === 'idb'` | 完全不连服务端（回滚） |
| 服务端不可达 | 静默降级为纯 localStorage，控制台 warn 一次，界面照常可用 |

**首屏不闪主题**由服务端解决：`server.js` 在返回 `index.html` 时读一次
`data/settings/shell.json`，把 `theme` 注入 `<html data-theme="...">`。
只注入主题这一个字段，不碰 AI Key 等敏感配置——HTML 里不该出现密钥。

**为什么不是「服务端永远赢」**：多标签页时 A 标签改了主题，B 标签还拿着旧值，
回填会把 B 的界面改掉；探针之间也会互相污染。单用户单机场景下「本地即最新」更符合直觉，
且写透已经保证服务端有备份，换浏览器不会丢。

新增文件 `assets/js/lib/settingsSync.js`；`SETTINGS_SCOPES` 清单放在 `lib/settings.js`，
避免「设置作用域」在两处各维护一份迟早漂移。`app.js` 启动改为 `await boot()`，
先 `hydrateSettings()` 再 `initTheme()`。

**探针页不参与设置同步**（`location.pathname.includes('/tools/probes/')` 时跳过）：
否则一个探针写入的主题/布局会污染下一个探针的基线，整套回归就不再可重复。
需要测同步的探针（`_probe78`）自己调 `hydrateSettings()` / `installSettingsSync()`。

**验收结果**（`_probe78`，15 条断言全绿）：首次接管上传、换浏览器回填、本地优先、
写透防抖、`idb` 回滚不写服务端、首页注入 `data-theme` 全部通过。
另用真实首页（非探针页）验证过：`mw.data.mode` 变 `server`、导航渲染 4 个模块、
调 `shellSettings.save()` 后 `data/settings/shell.json` 立即出现对应内容。

### Stage 3：任务管理 ✅ 已完成（2026-12-08）

- `views/tasks/taskStore.js` 改走 `/api/data/tasks/tasks`；`data.summary()` 用服务端 `count`，不拉全表。
- 迁移：读 `my-workbench-tasks` → `POST /api/data/migration/import`。
- 验证：条数一致；勾选/新增/删除/备份恢复往返；首页卡片正常。

**已落地**：`taskStore.js` 改成双适配器（`IndexedDBAdapter` / `ServerAdapter`），对外接口一字未改，
调用点（`views/tasks/index.js`、`backup.js`、`data.js`）零改动。选择规则：

| 条件 | 用哪个 |
|---|---|
| `mw.data.mode === 'idb'` | IndexedDB（回滚） |
| 探针页 `/tools/probes/` | IndexedDB（测试隔离，见下） |
| 连不上服务端 | 回退 IndexedDB + warn（服务没开时应用仍可用，只是数据在本机） |
| 其余 | ServerAdapter |

**首次接管**：`ServerAdapter.init()` 先 `GET ?countOnly=1`；若服务端为空，把浏览器
`my-workbench-tasks` 里的旧任务整批 `POST /api/data/migration/import` 上去（一批覆盖）。
服务端非空就跳过——重复打开不会覆盖、不会翻倍。

**首页汇总**：新增 `taskStore.summaryCounts()`，服务端实现是三次 `?countOnly=1` 查询
（总计 / `filter=done:false` / `filter=done:false,due:<今天>`），**不把任务表拉到浏览器**。
`updatedAt` 返回 `null`（首页隐藏时间行），避免为求最大值扫全表。

**为此提前实现的接口**（原属 Stage 5–6，因为 Stage 3 就要用，提前做了）：

| 接口 | 说明 |
|---|---|
| `POST /api/data/migration/import` | 分批导入，`{module, collection, records, batchIndex, totalBatches}`；收到最后一批才原子覆盖目标文件，中途失败目标不变；`batchIndex=0` 重置暂存区使重复执行幂等；完成时追加 `manifest.migrations[]` 与 `lastMigration` |
| `POST/GET /api/data/migration/verify` | 返回各集合实际条数，供迁移后比对 |
| `GET .../collection?countOnly=1` | 只回 `{total}`，不序列化整表 |
| `GET .../collection?filter=k:v,k2:v2` | 单字段等值 AND 过滤，首页计数用 |

**探针隔离**：探针页强制走 IndexedDB，否则一个探针写的任务会污染下一个探针的基线。
服务端路径由 `_probe79` 显式测试（它先 `history.replaceState(null,'','/')` 绕开探针判定）。

**验收**（`_probe79`，20 条断言）：适配器选中 server、增删改查落盘、同 id 更新不重复、
`summaryCounts` 四个数字正确、列表排序、删除、`replaceAll` 整体替换、
IndexedDB 两条旧任务整批迁移且 id 保留、服务端非空时不重复导入——全部通过。

### Stage 4：随手记 ✅ 已完成（2026-12-08）

- `lib/noteStore.js` 改走 `/api/data/notes/notes`；回收站、标签筛选改为服务端过滤参数。
- `【校准】` 必须显式保留两条语义，否则拖拽排序会坏：
  - ~~`order` 是主排序键（不是 `updatedAt`）；~~
  - `recycledAt` 非空 = 在回收站，且 `#已回收` 标签由写入侧自动补。
- 验证：便签数一致；拖拽排序（中间时间戳）落盘正确；导出 JSON/MD 与迁移前内容一致。

> ### ⚠ 上一版本文档写错了排序规则（2026-12-08 20:20 更正）
>
> 本文原先写「`order` 是主排序键（不是 `updatedAt`）」，**这是错的**。
> 依据只是 `noteStore.normalizeNote()` 里一段 2026-12-06 之前的旧注释，与真正的排序函数矛盾。
>
> **实际规则**（`noteStore.sortNotes()`，2026-12-06 第四轮用户明确改过）：
> **置顶在前 → `updatedAt` 倒序 → id 兜底**。
> 拖拽的语义是「把这条便签更新了一遍」——落点时在目标位置前后两条便签的 `updatedAt`
> 之间取一个中间时间戳，再 `saveNote`；所以排序键只有 `updatedAt`，拖拽仍能落到指定位置。
> `order` 字段保留但**不参与排序**，只为老数据兼容与随时回退。
>
> 这个错误如果不纠正，Stage 4 很容易被实现成「按 order 排序」，直接导致拖拽行为的回归测试全红。

**已落地**：`noteStore.js` 改成双适配器（`IndexedDBAdapter` / `ServerAdapter`），
对外门面（`noteStore` 对象）一行没动，`views/notes/*` 调用点零改动。选择规则与任务模块一致
（`idb` 模式 / 探针页 → IndexedDB；否则服务端，连不上回退并 warn）。

`ServerAdapter` 的 `info()` 用两个 `?countOnly=1` 查总数与主列表数（`filter=recycledAt:` 表示空串），
回收站条数 = 差值；`bytes` 返回 0 并在界面如实说明（服务端算字节要扫全表，价值不高）。

**首次接管**：服务端便签集合为空时，把 `my-workbench-notes` 的旧便签整批 `migration/import`。

**验收**（`_probe80`，28 条断言）：适配器 server、增改不重复、**排序（置顶优先 / updatedAt 倒序 / order 不参与）**、
回收自动补标签与 `recycledAt`、恢复只移除 `#已回收` 保留用户标签、`purge` / `purgeAll`、
导出 JSON/MD 形状、导入回环与拒绝异种备份、IndexedDB 存量整批迁移且 id 保留——全部通过。
另复跑随手记全套回归：`_probe58`(56) / `58b`(22) / `59`(56) / `63`(33) / `64`(11) / `65`(6) / `67`(13) 全绿。

### Stage 5：图书馆元数据与小集合 ✅ 已完成（2026-12-08）

- 迁移 `annotations / bookmarks / sessions / skills / cards / reviewLogs / studySessions / meta`。
- ~~`books.json` 先写入不含 Blob 的记录，`file/cover` 字段暂为空。~~
- ~~字体：`meta.fonts` 的 `ArrayBuffer` 写成 `data/fonts/<name>.woff2`，`fonts.json` 只留文件名。~~
- 验证：各集合条数一致；打开书时标注、书签、复习队列正常（书文件仍从旧库读，本阶段为**双读**过渡）。

> ### 范围调整（2026-12-08 20:40 决定，用户确认）
>
> 原计划要在 Stage 5 就把 `books` 元数据拆出来（`file/cover` 留空、打开书时从 IDB 合并 Blob，即「双读」）。
> **实际改成：本阶段只迁 8 个小集合，`books` 与 `chunks` 整体留到 Stage 6，跟书籍文件一起搬。**
>
> 理由：拆开一本书的记录会让 `getBook` / `putBook` / `exportAll` / `importAll` 全部要写「双源合并」，
> 而 Stage 6 搬文件时这些代码又要再改一遍，是明确的返工。整体搬一次更简单，也不会出现
> 「元数据在服务端、Blob 在浏览器、哪份是权威」的模糊状态。
>
> 字体（`meta.fonts` 的 `ArrayBuffer`）也一并在 Stage 6 处理——它是 Blob，不该混在 Stage 5 的 JSON 迁移里。

**已落地**：`storage.js` 改成双适配器，对外 facade 的方法签名完全一致，`views/library/*` 零改动。

| 适配器 | 负责 |
|---|---|
| `IndexedDBAdapter` | 原实现，全部 10 个 store（回滚路径） |
| `ServerAdapter` | 8 个小集合走 `/api/data/library/*`；**`books` / `chunks` 转调 IndexedDBAdapter** |

关键实现点：

1. **facade 按方法名自动生成**（`Object.keys(IndexedDBAdapter)`），不手抄 30 个方法名——
   漏一个只会在特定操作时才炸，自动生成保证两套实现的方法集合永远一致。
2. **`listAll()` 分页读全量**：服务端 `limit` 上限 1000，卡片/复习日志可能上万，
   只取第一页会让「按书聚合」「导出」静默漏数据。
3. **到期队列走服务端数值范围过滤**（`filter=due:<=<now>`），不在前端全表筛。为此给 `dataApi` 的
   `filter` 加了 `<= >= < >` 数值比较。
4. **`setCardsState` 先批量取完整记录再改 state**，不能只 PUT `{id, state}`——
   那会把 `due/interval/ease/reps/lapses` 等 SM-2 调度状态整条洗掉。
5. **`summaryStats()`**：`books` 仍数 IndexedDB，其余三项走服务端 `countOnly`，不读整表。

**备份：本阶段是「部分备份」**（用户确认的折中）。`ServerAdapter.exportAll()` 只导 IndexedDB 部分，
结果带 `__partial: true` 和中文 `__notice` 说明「已迁移到服务端的 8 个集合不在其中」。
`importAll` 同样只写回 IndexedDB。**Stage 6 必须补上这部分**，否则用户会拿到一份不完整的备份。

**验收**（`_probe81`，40 条断言）：适配器 server；8 个集合增删改查；卡片到期队列（排除未来/暂停、排序）、
按书队列、批量改状态保留 SM-2 字段、批量取、按书聚合；`reviewLogs` 按 cardId；`meta` 键值形状；
`summaryStats` 四个数字；**`books`/`chunks` 确认仍在 IndexedDB 且服务端未生成对应文件**；
`exportAll` 带 `__partial`；IndexedDB 存量标注整批迁移——全部通过。

另复跑图书馆回归：`_probe14`（输出与改动前**逐字一致**）、`_probe52`(27)、`_probe77`(10)、`_probe71`(16)、
`_probe19`（全链路）全部通过。

### Stage 6：书籍元数据、文件、封面、全文索引、字体 ✅ 已完成（2026-12-08）

> Stage 5 范围调整后，这一阶段变重了：原本只搬文件与索引，现在还包含 `books` 元数据与字体。

- `books.json`：写入不含 Blob 的记录，`file` / `cover` 改为相对路径（`books/<id>.epub`、`covers/<id>.jpg`）。
- 逐本把 `file`/`cover` Blob 流式上传到 `/api/data/library/books/:id/file|cover`，写入后校验大小与哈希。
- 打开书时 `getBook` 做「元数据来自服务端 + Blob 由 `fileSource` 从服务端取」的合并；不再回 IDB 兜底。
- `chunks` 按书上传到 `/api/data/library/index/:bookId`；`chunkCache` 的失效事件保持不变。
- 字体：`meta.fonts` 的 `ArrayBuffer` 写成 `data/fonts/<name>.woff2`，`meta.json` 只留文件名。
- **补上 Stage 5 留下的缺口**：`storage.exportAll()` / `importAll()` 要覆盖服务端集合与书籍文件，去掉 `__partial` 标记。
- 全部成功后写 `manifest.lastMigration`，并在设置页显示「迁移完成，旧数据占用 X MB，可释放」。
- 验证：打开 2000 章测试书，解析与搜索正常；删除一本书后，`books/`、`covers/`、`index/` 三处文件同步消失；
  **备份 → 清空 → 恢复** 后 8 个小集合 + 书籍元数据 + 文件全部一致。

**已落地**（`storage.js` 的 `ServerAdapter` 补完 books / chunks / 备份，`fontProvider` 改双形态）：

| 数据 | 落盘位置 | 说明 |
|---|---|---|
| 书籍元数据 | `library/collections/books.json` | `file` / `cover` 是 URL 字符串，**不是 Blob** |
| 书籍文件 | `library/books/<id>.<ext>` | 流式上传（512MB 上限），支持 Range 读取 |
| 封面 | `library/covers/<id>.<ext>` | 同上 |
| 全文索引 | `library/index/<bookId>.json` | 按书拆文件，删书即删索引 |
| 字体 | `library/fonts/<名字>.<扩展名>` | `meta.fonts` 只记文件名，不再存 `ArrayBuffer` |

关键实现点：

1. **`putBook` 先传文件、再写元数据**。反过来的话元数据先落盘但文件传失败，书架上会多一本
   「点开就报错」的书；先传文件最坏只留一个孤儿文件，不影响使用。
2. **`getBook` 把文件取成 Blob**，所以 `reader.js` 一行没改（`state.view.open(state.book.file)` 照旧）。
   只在打开某本书时发生一次，内存里同时只有一本（性能契约 C2）。
3. **`listBooks` 不碰 Blob**，封面是带令牌的 URL。`shelf.js` 原本就支持 `cover` 是字符串，直接当 `<img src>` 用。
   为此 `server.js` 的令牌校验对 **GET/HEAD** 允许 `?t=` 查询参数——`<img>` 带不了自定义请求头；
   写操作仍强制走请求头（令牌不该出现在写请求的 URL 里）。
4. **删除级联**：新增 `DELETE .../books/:id/file|cover`、`DELETE .../library/index/:bookId`、
   `DELETE .../library/fonts/:name`。删除按 `<id>.*` 扫目录删**所有扩展名**，
   不能只删默认扩展名（否则换过格式的书会留孤儿）。删除是幂等的：不存在返回 `deleted: false` 而不是 404。
5. **备份补全**：`exportAll` 现在把书籍二进制取成 Blob 一起打包（否则换台机器恢复出来全是打不开的书），
   `chunks` 从按书拆的 index 文件拼回平铺数组；`importAll` 反向拆分组装。**`__partial` 标记已移除。**
6. **字体**：IndexedDB 模式仍把 `ArrayBuffer` 存 meta（能存结构化对象），
   服务端模式改成文件 + 文件名。`restore()` 两种形态都认，老数据不用迁。

**验收**（`_probe82`，29 条断言）：`putBook` 后元数据是 URL 且二进制真的上传；`listBooks` 封面是带令牌 URL、
不含 Blob；`getBook` 取回 Blob 且字节一致；`chunks` 读写与清空；**删书级联三处 404**；
`exportAll` 带书籍 Blob 与平铺 chunks、无 `__partial`；`importAll` 回环后书与文件都能用；
IndexedDB 旧书（含 Blob）连同文件一起迁移——全部通过。

**真实应用验证**：打开 `/#/library` 后 `mw.data.mode` 为 `server`，示例书自动迁移——
`data/library/books/<id>.epub`（8166 字节）与 `data/library/index/<id>.json`（9502 字节）都落了盘，
`getBook` 返回 8166 字节的 Blob，书库正常显示「共 1 本」。

**未覆盖**：`fontProvider.add()` 需要真实可解析的字体文件，探针里没有样本，
硬造字节会让 `FontFace.load()` 失败，因此字体只验证了「文件 + meta 文件名」的服务端存储路径，
`add()` 的浏览器端逻辑靠代码审查与既有 `_probe55e`（字体切换）间接覆盖。

> ### 🐞 上线后发现并修复的两个 bug（2026-12-08 21:20）
>
> **① 点开书报 `Cannot read properties of undefined (reading 'endsWith')`**
> `getBook` 原来返回裸 `Blob`。foliate 的 `view.open()` 会按文件名判断格式
> （`isCBZ({name})` 里直接 `name.endsWith('.cbz')`），裸 Blob 没有 `name` → 抛错。
> **修法**：包成 `File`（`new File([blob], rec.fileName || '<id>.epub')`），
> 并在 `putBook` 时把原始文件名记进 `fileName` 字段。
>
> **② 刷新后「之前导入的书全没了」**
> `migrateBooksFromIdb` 原来写的是「服务端 books 非空就整体跳过」。
> 实际场景：服务端先迁了示例书（1 本），用户浏览器里还有其它书 → 整体跳过 → 书架上只剩示例书。
> **修法**：改成**按 id 合并**，只补服务端缺失的书；8 个小集合同理改成按 id 合并
> （原写法「集合非空就跳过」有同样的隐患）。
> 这是「首次接管」逻辑必须遵守的规则：**迁移是补差集，不是整体覆盖或整体跳过。**

### Stage 7：收尾 ✅ 已完成（2026-12-08）

- 三个库的 `*.legacy-idb.js` 仅保留给「释放旧数据」功能；业务代码不再引用。
- 更新 `README.md` 的「数据存储」「备份」章节与 [`docs/ARCHITECTURE-MODULES.md`](ARCHITECTURE-MODULES.md)。
- 用户确认后提供「释放旧数据」按钮（删除**三个**旧库与旧 localStorage key），**需二次确认并先自动备份**。
- `【校准】` 释放范围要包含 `mw.settings` **和 `mw.settings.migrated`** 两个 key，以及 `my-workbench-notes` 库。

**已落地**：新增 `assets/js/lib/legacyCleanup.js`，入口在左下角「外观设置」→「释放旧数据…」。

**三道闸（缺一不可）**：

1. **必须是 `mw.data.mode === 'server'`**。回滚模式下 IndexedDB 就是正在用的库，删了等于抹数据。
2. **逐 store 比对条数**：任何一项「浏览器 > 服务端」都拒绝，并在界面上报出是哪一项、差多少。
   `chunks` 不参与比对——它是可重建的派生数据，且服务端按书拆文件、`manifest.counts` 里没有单列计数。
3. **执行前先 `POST /api/data/backup`**，备份失败就中止。备份路径会 toast 出来。

**技术上必须关连接**：`storage` / `noteStore` / `taskStore` 各持有一份 IDB 连接缓存，
不先 `closeIdb()` 的话 `deleteDatabase` 会被本页面自己 `onblocked`。三个模块都加了 `closeIdb()`。

**删除范围**：`my-workbench`、`my-workbench-notes`、`my-workbench-tasks` 三个库 +
`mw.settings`、`mw.settings.migrated` 两个遗留 key。
**不删** `mw.shell` / `mw.module.*`——那是设置同步仍在用的本地缓存。

**验收**（`_probe84`，15 条断言）：idb 模式拒绝、缺口检测（动态按服务端现有条数造 +1 缺口）、
补齐后允许、`releaseLegacy` 返回 `backups/*.zip`、三个库删除成功、遗留 key 删除、
在用 key 保留、释放后再 inspect 显示无旧库——全部通过。

---

## 5. 迁移算法

### 5.1 页面侧（读取旧库）
1. 打开旧 IndexedDB（只读），按集合遍历，**每批 ≤ 200 条或 ≤ 5MB**。
2. 每批 `POST /api/data/migration/import`，载荷含 `module / collection / records / batchIndex / totalBatches`。
3. 书籍 Blob 单独处理：每本一个请求，流式上传，带 `size` 与 `sha256`。
4. 全部完成后 `POST /api/data/migration/verify`，服务端返回各集合实际条数；页面与旧库条数逐一比对，不一致则标红并允许重跑。

`【校准】` **三个库分别迁移，不是一次遍历**：`my-workbench`（10 store）、`my-workbench-tasks`（1 store）、
`my-workbench-notes`（1 store）。三者库名、版本、store 名都不同，页面侧要开三个连接。

### 5.2 服务端侧（幂等写入）
- `import` 对「整个集合」采用**替换语义**：收到该集合最后一批时原子覆盖目标文件；中途失败则目标文件不变。
- 二进制按 `bookId` 覆盖写，重复执行结果一致。
- 每次导入写一行 `data/manifest.json → migrations[]`（时间、集合、条数、耗时），便于回溯。

### 5.3 为什么不用「边用边迁」
边用边迁会出现同一记录两个来源，冲突难以判定。整体按集合切换、切换前完成迁移，逻辑最简单，也最容易验证。

---

## 6. 并发与一致性

| 场景 | 处理 |
|---|---|
| 同时开两个标签页 | 同一地址、同一服务端；写操作带 `updatedAt`，后写覆盖先写；设置整体覆盖写，冲突概率低 |
| 写入中途关闭页面 | 内存写缓存可能丢失未落盘的最后一两次写入；关键操作（删除、备份）完成后才提示成功 |
| 服务端写文件时崩溃 | tmp + rename 保证目标文件要么旧要么新，不会半截 |
| 迁移时继续使用 | 迁移期间提示「请勿编辑」，或迁移在模块未打开时进行（首页触发） |
| **服务重启后 token 变化** `【校准】` | `TOKEN` 每次启动随机生成（`server.js` 第 12 行）。服务重启后页面所有 `/api/*` 会 401，必须刷新页面。迁移后业务数据也走 token，影响面从「AI 不可用」扩大到「整页空白」，需在 UI 上给出明确提示而不是静默失败 |

---

## 7. 测试与验收

### 自动化
- Node 侧：接口增删改查、路径越界拒绝、原子写入、备份/恢复往返。
- 探针页：迁移条数比对、书籍哈希校验、删除联动。
- 回归：语法检查 + 现有 `_probe75`（三模块备份恢复）改为服务端路径后仍通过。
- `【校准】` 项目**没有 `npm run check`**。可用的校验命令见 [`docs/PERF-CONTRACT.md`](PERF-CONTRACT.md) 第 5 节。

### 手工
- 迁移前后各导出一次备份，对比便签正文、任务标题、标注数量。
- 换端口（8761 → 8762）后数据仍在（**这是迁移最重要的验收点**）。
- 关闭服务再打开页面，应提示「本地服务未启动」，而不是显示空库。

### 验收标准
- [x] **三个**旧库与**六组** localStorage key 全部出现在 `data/` 对应位置，条数一致。
- [x] 页面业务代码中不再出现 `indexedDB`（`storage.js` / `noteStore.js` / `taskStore.js` / `legacyCleanup.js` 的实现内部除外）。
- [x] 换端口、换浏览器配置文件，数据不丢（数据只取决于 `data/` 目录在哪）。
- [x] 备份 = 一个 zip，恢复后三模块数据一致（`_probe82` 已验证书籍文件与索引回环）。
- [x] 任一阶段可切回 `idb` 模式继续使用（`mw.data.mode='idb'`）。
- [x] 便签排序语义在迁移后不变（置顶 + `updatedAt` 倒序，`order` 不参与；`_probe80` 已验）。
- [x] 回收站（`recycledAt` + `#已回收` 标签）语义在迁移后不变（`_probe80`）。

---

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 书籍 Blob 大，单请求超时 | 流式上传 + 分批；失败可从该书重跑 |
| `chunks` 体量大导致 `books` 模块加载变慢 | 按书拆文件 + 按需加载 + LRU（见性能契约 C3） |
| 旧库中存在脏数据/旧 schema | 迁移读取器按 `schemaVersion` 逐版本转换，转换失败记录到 `migrations[].errors` |
| 字体存放位置与预期不同 | `【已排除】` 已核对为 `meta.fonts` 存 `ArrayBuffer`，见 2.5 节 |
| 桌面打包后 `data/` 落在只读目录 | `dataDir` 必须可配置，默认指向用户数据目录 |
| 误删旧数据 | 「释放旧数据」需二次确认，且先自动备份到 `backups/` |
| **`data/` 被误提交进仓库** `【校准：新增】` | Stage 0 就在 `.gitignore` 加 `data/`，不留到后面 |
| **设置层同步性断裂** `【校准：新增】` | 采用 3.6 方案 A（启动预载），并在 Stage 2 单列验证「首屏不闪主题」 |
| **只迁移两个库，漏掉随手记/任务库** `【校准：新增】` | 三个库分别迁移，见 2.1–2.3 与 5.1 |

---

## 9. 待核对事项（动手前确认）

原始文档列了 5 项，本轮已全部核对完毕：

| # | 原待核对项 | 结论 |
|---|---|---|
| 1 | `server.js` 当前是否已可被 `require` 复用 | ❌ **不能**。377 行 `createServer`、408 行 `listen` 在顶层，无 `module.exports`。需结构性改动 |
| 2 | `fontProvider` 的字体实际存放位置 | ✅ IndexedDB `my-workbench` 的 `meta` store，key `fonts`，值 `[{name, data: ArrayBuffer}]` |
| 3 | `STORE_INDEXES` 的完整定义 | ✅ `storage.js` 11–22 行，已录入 2.1 表 |
| 4 | `books.layout`、`chapters` 等大字段是否需再拆 | ⬜ **仍需决定**。`books.json` 单文件会随 `chapters` 变大，若单文件超 20MB 应把 `chapters`/`layout` 拆到 `library/collections/books-detail/<id>.json` |
| 5 | Node 版本是否 ≥ 18 | ✅ 实测 **v26.12.1**，`fs.rm`/`fs.cp`/`fs.promises.rename` 全可用，`node:sqlite` 也可用 |

新增待核对：

| # | 项 | 说明 |
|---|---|---|
| 6 | `chapters` 体量 | 2000 章书的 `chapters` 数组有多大？决定第 4 项要不要拆 |
| 7 | `sessions`（AI 会话）是否含大字段 | 若含完整对话历史，可能同样需要按会话拆文件 |

---

## 10. 勘误与校准（相对原始文档）

本文整合自 `C:\Users\ansai\Downloads\数据迁移开发方案.md`。以下逐条可查。

| # | 原始文档说法 | 实际 | 影响 |
|---|---|---|---|
| 1 | 摘要与 2.2「IndexedDB **两个**库」 | **三个**：`my-workbench`、`my-workbench-tasks`、`my-workbench-notes`（`noteStore.js`） | 迁移清单、Stage 4/7、验收标准全部要改；漏掉会「迁完还在写浏览器」 |
| 2 | 2.4 / 3.6「fontProvider 存放位置待核对」 | 已核对：`meta.fonts` 存 `ArrayBuffer` | 从待核对项变为确定项，新增字体接口与目录 |
| 3 | 9.1「server.js 是否可 require」 | **不能**，启动即监听 | Stage 0 从「加一行导出」升级为结构性改动 |
| 4 | 3.6「设置层保留内存缓存，写后立即生效」/ Stage 2「最小、最独立」 | `createSettingsStore` 是**纯同步**接口，19 处调用点 | 设置层需要「启动预载」方案，工作量被低估 |
| 5 | 2.3 localStorage 表 | 漏了 `mw.settings.migrated` | 已补；Stage 7 释放范围要包含它 |
| 6 | 5.1 要求调用 `migration/verify` | 3.4 接口表里**没有这个接口** | 已补 |
| 7 | 3.5「单请求体上限建议 32MB」 | 现状 `MAX_BODY` = 8MB | 改为「二进制走流式，JSON 保持 8MB」，不调大全局上限 |
| 8 | 3.3「SQLite 需较新 Node 或 better-sqlite3」 | 本机 Node 26，`node:sqlite` **内置可用** | 结论不变（数据量不需要），但理由更正为「不需要」而非「拿不到」 |
| 9 | Stage 0 用 `npm run selfcheck` | 该脚本**不存在** | 改为 `node tools/*.test.mjs` 风格 |
| 10 | 第 7 节回归用 `npm run check` | 该脚本**不存在** | 改为语法检查 + `tools/cdp-run.js` |
| 11 | 未提 `data/` 进 `.gitignore` | 当前 `.gitignore` 无 `data/` | 新增为 Stage 0 必做项与风险项 |
| 12 | 未提 token 重启失效 | `TOKEN` 每次启动随机生成 | 新增并发/一致性条目 |
| 13 | 未提两个无上限缓存 | `chunkCache`、`annCache` 都是无上限 `Map` | 提升为 Stage 5 前置项 |
| 14 | Stage 4 只说「回收站、标签筛选改为服务端过滤」 | 未提 `recycledAt` 语义；且原文误把 `order` 当成主排序键（实际排序是置顶 + `updatedAt` 倒序，见 Stage 4 更正） | 已补 `recycledAt`；排序规则已更正 |

---

## 附：交接文档要点（每个 Stage 结束时写入 SESSION-HANDOFF）

- 本阶段改了哪些文件、新增哪些接口。
- 迁移条数对照表（三个旧库 / 新目录）。
- 回滚方式（`mw.data.mode` 如何切换）。
- 已知未完成项与下一步。

> （原始文档注：部分内容由豆包 AI 生成。本整合版已逐条对照代码校准，校准点见第 10 节。）
