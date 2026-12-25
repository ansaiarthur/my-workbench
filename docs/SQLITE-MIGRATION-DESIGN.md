# SQLite 升级设计（阶段 4.6 · 设计文档，不引入 SQLite 代码）

> 日期：2026-12-25（4.7 实测基准已回填 §1.3 / §2；设计稿状态不变：不引入 SQLite 代码）
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.3「建立 SQLite 升级准备」
> 状态：**设计稿**。当前运行时代码仍全部使用 JSON 文件存储；本文件不改变任何运行时行为，也不新增依赖。
> 前置：4.1 CollectionRepository（`451d789`）、4.2 查询引擎（`171ffa4`）、4.3 批量写（`b484215`）、4.4 CacheRegistry（`6542588`）、4.5 设置版本号（`a209741`）、4.7 存储性能基准（`docs/PHASE-4-7-REPORT-20261225.md`）。
> 实测环境：Windows · Node **v26.12.1** · Electron 37.10.3 内置 Node **22.21.1**。

---

## 0. 一页摘要

| 问题 | 结论 |
|---|---|
| 现在要不要迁 SQLite？ | **10,000 条以内不要**（4.7 实测 0 项阈值命中）；**50,000 条已命中 3 项**（集合规模 / 单条 PUT P95 / 冷查询 P95）→ 达到 §2「≥2 项进入实施」的触发条件。按实测曲线，实际触发点约 **3.5–4 万条 cards**（不是 2 万条），详见 §2 与 `docs/PHASE-4-7-REPORT-20261225.md` |
| 将来怎么迁才不推翻架构？ | `CollectionRepository` 接口已经抽象好（`read/count/mutate/replaceAll/query/invalidate/waitForIdle/stats`）；新增 `sqliteCollectionRepository.js` 实现同一接口，`dataApi.js` 只换工厂；**前端 API / 响应形状 / 备份信封全部不变** |
| 用什么 SQLite 客户端？ | Node 内置 **`node:sqlite`**（`DatabaseSync`）——零依赖，Node 26 与 Electron 内置 Node 22.21.1 均已实测可用（22 带 ExperimentalWarning） |
| 二进制放哪？ | **不动**：EPUB / PDF / 封面 / 字体 / 全文索引文件继续留在 `data/library/{books,covers,fonts,index}/`；SQLite 只存元数据、业务记录、索引与资源**相对路径** |
| 数据放哪？ | `data/database/workbench.sqlite`（WAL 模式）+ `data/storage.json` 标志文件（`backend: 'json' \| 'sqlite'`） |
| 怎么保证不丢数据？ | 迁移前强制备份 → 建临时库 → 逐集合导入 + 条数/内容摘要校验 → 原子写 `storage.json` 切换 → **JSON 原文件保留一个版本**；任何失败可回退到 JSON（切换前零影响；切换后可 `sqliteToJson` 导出或从备份恢复） |
| 备份恢复怎么兼容？ | 备份 zip 用 `VACUUM INTO` 生成一致快照放入 `database/workbench.sqlite`；`restoreEngine` 白名单加 `database/*.sqlite`；恢复后关闭/重开连接；SQLite 模式下恢复「无 database/ 的旧 JSON 备份」→ 恢复完自动以 JSON 为准重建一次库 |

---

## 1. 现状（阶段 4.5 后）与瓶颈判断

### 1.1 当前分层

```
业务模块（assets/js/views/*）
  → Storage API：HTTP /api/data/*（dataApi.js：参数校验、响应形状）
    → CollectionRepository（collectionRepository.js：路径映射、读缓存、写队列、查询索引/缓存）
      → JSON 文件（dataStore.readJson / atomicWrite → data/<...>.json）
```

- 仓库接口：`read / count / mutate / replaceAll / query / invalidate / invalidateAll / waitForIdle / stats`（`collectionRepository.js`）。
- 数据格式：`data/library/collections/*.json`（9 个集合）、`notes/notes.json`、`tasks/tasks.json`；`manifest.json`（`dataVersion:1`、`migrations[]`、`lastMigration`）；`settings/*.json`。
- 并发：进程内按集合写队列（`dataWriteQueue.js`）+ 同一 `dataDir` 单写者锁（`dataDirLock.js`）。
- 查询：`collectionQuery.js`（ids / since / filter / sort / offset-limit / countOnly 与旧内联实现逐条等价，500 组随机对拍）；`repository.query()` 在快照上懒建 `idMap`、字段等值索引、筛选结果缓存（≤32）、排序缓存（≤16）。
- 备份恢复：`restoreEngine.js`（只读校验 → staging → 快照 → 覆盖 → 校验 → 同卷 rename → 回滚/journal）；`dataGate` 恢复期间 503。
- 设置：`settings/*.json` + `x-wb-settings-rev` 内容哈希版本 + 409 冲突提示（`settingsSync.js`）。

### 1.2 JSON 的优势（现在不应丢掉）

- 零依赖、人可读、可手工修；备份=复制；原子写（tmp→fsync→rename）简单可靠；`data/` 目录即数据，迁移/恢复/回滚机制已完整；个人单机单写者场景没有数据库运维成本。

### 1.3 JSON 的真实瓶颈（随规模线性增长）

| 瓶颈 | 说明 | 4.1–4.2 已缓解到什么程度 |
|---|---|---|
| 冷读全量解析 | 每次进程启动/缓存失效后的首次读，`readFile + JSON.parse` 整个集合 | 只影响「缓存未命中」；热读 0.13–0.19ms（20k cards 微基准） |
| **写入全量序列化** | 单条 PUT / batch / 迁移导入都要 `JSON.stringify(整个数组)` + fsync + rename | **未缓解**：O(n) 随集合大小线性增长（4.7 基准量化） |
| 范围查询/排序仍线性 | `due:<=now`、`since`、无等值条件的 filter、`sort` 首次排序都是 O(n)（内存数组，无解析） | 已去掉读盘/解析；热查询结果缓存让重复查询 O(1) |
| 缓存常驻内存 | 所有被访问集合的快照 + 索引常驻（20k cards ≈ 2.8MB 原始 + 对象开销数倍） | 无上限淘汰（个人规模可接受） |
| 跨集合事务缺失 | 复习提交 = `putCard` + `putReviewLog` 两次请求/两次写；JSON 下无法原子 | 未解决（与后端无关，SQLite 后才有机会） |
| 多进程并发写 | 单写者锁：第二个进程直接拒绝启动 | 个人单机场景可接受 |
| 复杂查询/聚合 | 只支持单字段等值/范围 AND；无 JOIN/聚合 | 当前业务不需要 |

> 4.2 微基准（20k cards，2.83MB JSON，单机 Node 26，进程内直接调用）：
> 旧路径 17–87ms/次；新实现热查询 0.13–0.19ms/次；**冷首查 22–75ms**（含读盘解析 + 建索引）。
>
> **4.7 实测基准**（`npm run perf:storage`；Windows 10 · Node 26.12.1 · 1k/10k/50k 条；cards + tasks；repo + HTTP；冷/热；结果 JSON `docs/perf-storage-20261225.json`，完整分析见 `docs/PHASE-4-7-REPORT-20261225.md`）：
> - cards 文件体积 **0.73 / 7.27 / 36.42MB**（≈763 B/条）；tasks 0.23 / 2.31 / 11.64MB。
> - 冷查询（HTTP，中位）**7–10 / 41–46 / 189–259ms**；热查询（HTTP）1.7 / 1.6–1.7 / 1.8ms（repo 0.1–0.2ms，与规模无关）。
> - 单条 PUT 热中位（HTTP）**11.9 / 44.2 / 186ms**（P95 18.3 / 45.1 / 200ms）；冷首写 26.7 / 73.6 / 397ms。
> - batch100 patch 热中位 **12.3 / 44.7 / 181ms**（P95 14.7 / 47.1 / 262ms）——与单条写同价（都是一次全量落盘），价值在省 100× 写次数。
> - 内存：峰值 heapUsed 增量 +2.3 / +12.1 / +60.4MB；峰值 RSS 增量 +57 / +146 / +267MB（含 V8 堆扩容/保留页）。

---

## 2. 何时才该迁移 SQLite（判定标准 · 4.7 实测校准）

**原则：以实测性能与真实维护需求决定，不以「数据条数」或技术偏好拍板**（任务书注意点 3）。
4.7 基准（`tools/perf-storage.js` / `docs/perf-storage-20261225.json` / `docs/PHASE-4-7-REPORT-20261225.md`）给出 1k/10k/50k 的实测曲线，下面阈值按实测校准；**命中 ≥2 项**才进入 SQLite 实施。

| 维度 | 阈值（4.7 实测校准） | 4.7 实测（1k / 10k / 50k，HTTP 为主） | 50k 是否命中 | 测量方式 |
|---|---|---|---|---|
| 集合规模 | 单集合 > **20,000 条** 或 单个 JSON 文件 > **10MB** | cards 文件 **0.73 / 7.27 / 36.42MB**；≈763 B/条 → 10MB ≈ **13.7k 条**、20k 条 ≈ 14.6MB | **命中** | `fs.statSync` 文件体积 + 记录数 |
| 单条修改延迟 | P95 > **150ms** | cards PUT 热 P95 **18.3 / 45.1 / 200ms**（中位 11.9 / 44.2 / 186ms）；冷首写 26.7 / 73.6 / 397ms | **命中** | HTTP `PUT`（完整记录、改少量字段） |
| 批量修改延迟 | 100 条 batch > **500ms** | cards batch100 热 P95 **14.7 / 47.1 / 262ms**（中位 12.3 / 44.7 / 181ms；冷首写 361ms） | 未命中（余量 1.4–1.9×） | HTTP `POST /batch`（100 条 patch，一次全量写） |
| 冷查询延迟 | **重启或缓存失效后**首次查询 P95 > **200ms**（原「写后/重启后」修正：写成功会更新缓存，写后立即查询是热查询） | 50k 六类 cards 冷查 P95 **220–277ms**（中位 189–259ms）；10k P95 44.2–58.6ms | **命中**（六类全部 >200ms） | 清空仓库缓存后立即 `GET`（含 stat/读盘/`JSON.parse`/建索引） |
| 热查询延迟 | P95 > **50ms** | 50k 中位 0.69–1.84ms、P95 最大 2.99ms（10k 偶发 6.32ms）；repo 0.11–0.18ms | 未命中（远低于） | 预热 3 次后重复 `GET`（命中读缓存 + 查询缓存） |
| 常驻内存 | 进程 RSS 相对空载增长 > **300MB** | 峰值 RSS 增量 **+57.4 / +145.6 / +267.0MB**（含 V8 堆扩容/保留页，±20MB 波动）；峰值 heapUsed +2.3 / +12.1 / +60.4MB | 未严格命中（50k 达 **89%**，临界预警） | `process.memoryUsage()`（独立子进程、GC 后采样） |
| 业务需求 | 跨集合事务（如复习提交原子）、多条件复杂查询/JOIN/聚合、多进程并发写 | 现状未变 | — | 产品/架构评审 |
| 备份耗时 | 整库备份 > **30s** 或 zip > **500MB** | **4.7 未测**（不在任务 4.4 六项指标内） | — | 备份计时（待补测） |

**4.7 实测判定**：

- **1,000 条**（cards 0.73MB）：0 项命中 → 保持 JSON。
- **10,000 条**（cards 7.27MB）：**0 项命中** → 保持 JSON 很舒适（冷查 41–46ms、单条 PUT 44–45ms、batch100 P95 47ms、热查 1.6–1.7ms、RSS 峰值 +146MB）。
- **50,000 条**（cards 36.42MB）：**命中 3 项**（集合规模、单条修改 P95、冷查询 P95）→ **达到「≥2 项 → 进入 SQLite 实施」的触发条件**。批量、热查询未触发；常驻内存 +267MB 接近 300MB（临界预警，不计入命中，也不影响结论）。
- **触发点外推**（10k→50k 线性）：单条 PUT P95 150ms ≈ **3.5–4 万条**；冷查询 P95 200ms ≈ **3.6–4.5 万条**；文件 10MB ≈ **1.37 万条**（仅 1 项）。→ **单集合 ~1.4 万条 / 10MB 作为「开始评估」观察线；~3.5–4 万条（≥2 项命中）作为「进入迁移实施」触发点**。20k 条时预计只命中「集合规模」1 项（外推单条 PUT ≈80ms、冷查 ≈80–100ms），不足以触发。
- **不迁移区间（按实测更新）**：单集合 **≤ 10,000 条**（cards ≤ 7.3MB、冷查 41–46ms、单条 PUT 44–45ms、batch100 47ms、热查 1.6–1.7ms、RSS 峰值 +146MB）→ 保持 JSON 即可；1,000 条以内几乎无感（冷查 6–10ms、单条写 12ms）。
- **主要瓶颈**：写入全量序列化 + fsync（单条 PUT 与 batch100 同价，50k 一次写 36.4MB；batch 的价值是省 100× 写次数，不是单次更快）；其次是冷查询的整集合读盘解析。热查询命中缓存后与规模无关（50k 与 1k 同快），**不构成迁移理由**。
- **未决/未测**：SQLite `synchronous=FULL/NORMAL` 写延迟对比（§13.3）留待 S1；备份耗时待补测；以上数字基于合成数据（cards ≈763 B/条）与本机 NTFS，换机器/真实数据请用 `npm run perf:storage` 复测。

**决策流程**：`npm run perf:storage` → 与上表阈值对比 → 命中 ≥2 项 → 立项 SQLite（按 §6 里程碑）→ 未命中 → 继续 JSON，仅调缓存/索引参数；单集合 ≥ 1.4 万条或文件 ≥ 10MB 时把 `perf:storage` 复测一次并记录。

---

## 3. 目标架构

```
业务模块（assets/js/views/*）                     ← 零改动
  → HTTP /api/data/*（dataApi.js）                ← 只改 repository 工厂（按 storage.json 选实现）
    → CollectionRepository 接口（同一契约）
        ├─ createCollectionRepository()   → JSON 文件（现状，保留为回退/默认）
        └─ createSqliteCollectionRepository() → data/database/workbench.sqlite（新增）
```

**必须保持不变的对外契约**：
- 所有 HTTP 路由、请求/响应形状（`{items,total,offset,limit}` / `{total}` / `{ok,item}` / `{ok,deleted}` / `{ok,applied,total,counts}`）；
- `query` 的筛选/排序/分页语义（对拍基线：`tools/collectionQuery.test.mjs` 的 500 组随机查询 + `dataApi.test.mjs` 111 条可直接对 SQLite repo 复跑）；
- 备份信封 `{__app,module,moduleVersion,schemaVersion,exportedAt,payload}`、整库备份 zip 结构（向后兼容旧备份）；
- `settings/*.json` 保持 JSON + `x-wb-settings-rev`（**不迁设置**，避免牵动 localStorage 同步/冲突检测；未来可另议）；
- 二进制资源继续在文件系统（`data/library/books|covers|fonts|index`），SQLite 只存**相对路径**（如 `books/<id>.epub`），不把 EPUB/PDF/图片/字体塞进数据库（任务书硬约束）。

**Repository 接口（已存在，SQLite 实现必须一一对应）**

| 方法 | JSON 实现 | SQLite 实现要点 |
|---|---|---|
| `read(module, collection)` | 返回缓存数组（只读视图） | `SELECT ...` 映射回行对象；无缓存或轻缓存（可选） |
| `count(module, collection)` | 缓存长度 | `SELECT COUNT(*)` |
| `mutate(module, collection, mutator)` | 队列内「读→改→写」 | `BEGIN IMMEDIATE` → 读候选行 → `mutator(draft)` → 写回 → `COMMIT`（异常 `ROLLBACK`） |
| `replaceAll(module, collection, rows)` | 整集合原子写 | 一个事务：`DELETE` + 批量 `INSERT` |
| `query(module, collection, q)` | 内存索引 + 筛选/排序缓存 | §5：SQL 过滤取候选 → 复用 `collectionQuery.compareBySpecs` 排序/分页（语义零偏差） |
| `invalidate / invalidateAll` | 清缓存 | 清查询缓存（若保留）；不影响 DB |
| `waitForIdle` | 队列空闲 | 队列空闲 + 无活动事务 |
| `stats()` | 命中/写入计数 | 同结构 + SQL 耗时/事务计数 |

> 4.2 的 500 组随机对拍测试、`dataApi.test.mjs` 是 SQLite repo 的**现成验收套件**：把 `createCollectionRepository` 换成 SQLite 实现后原样跑通即可证明行为兼容。

---

## 4. 存储引擎与数据库文件

### 4.1 选型：Node 内置 `node:sqlite`

| 候选 | 结论 | 理由 |
|---|---|---|
| **`node:sqlite`（内置）** | ✅ 选用 | 零依赖；`DatabaseSync` 同步 API 与现有「读-改-写」同步语义天然贴合；**已实测**：Node 26.12.1 直接 `require('node:sqlite')` 可用；Electron 37 内置 Node 22.21.1 也可用（打印 `ExperimentalWarning`）；`VACUUM INTO ?` 预编译参数实测可生成一致快照 |
| `better-sqlite3` | ❌ | 原生模块，需按 Electron ABI 重编译/分发，破坏「零依赖、免构建」；发布与 CI 复杂 |
| `sql.js`（WASM） | ❌ | 整库在内存、落盘要手写，失去事务/锁的意义 |
| 独立数据库服务 | ❌ | 个人本地应用不需要 |

**风险控制**：`node:sqlite` 在 Node 22 仍标 experimental。缓解：① 启动时 `try { require('node:sqlite') } catch` → 不可用则保持 JSON（自动回退）；② 把 `node:sqlite` 的调用集中在一个文件（`sqliteCollectionRepository.js`），API 变动只改一处；③ Electron 版本锁定在 `package.json`，升级前跑 SQLite 套件；④ 数据库迁移是显式步骤（非默认开启），可随时回退 JSON。

### 4.2 文件布局

```
data/
├─ storage.json                 # 后端标志（新增；原子写）：{ "backend": "json"|"sqlite", "schemaVersion": 1, "migratedAt": "..." }
├─ database/
│  ├─ workbench.sqlite          # 主库（WAL 模式 → 伴随 workbench.sqlite-wal / -shm，运行期存在）
│  └─ (迁移临时) workbench.sqlite.tmp / snapshot.sqlite
├─ manifest.json                # 仍保留（dataVersion → 2 表示已启用 SQLite 后；迁移记录）
├─ settings/*.json              # 不迁（见 §3）
├─ library/books|covers|fonts|index/   # 二进制/索引文件不动
├─ library/collections/*.json   # 迁移后保留一个版本（只读回退用），不删除
├─ notes/notes.json / tasks/tasks.json
└─ backups/                     # 不变
```

- 文件位置：`data/database/workbench.sqlite`（`dataDir` 可为 `MW_DATA_DIR` 覆盖；`dataStore.inDataRoot` 校验 `database/...` 路径）。
- 连接参数（打开时执行）：
  ```sql
  PRAGMA journal_mode = WAL;        -- 读写不互相阻塞（单写者锁仍保留）
  PRAGMA synchronous = FULL;        -- 个人数据优先可靠性（NORMAL 可作性能选项，需 4.7 评估）
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA wal_autocheckpoint = 1000;
  ```
- 启动：读 `data/storage.json` → `backend==='sqlite'` 且 `node:sqlite` 可用且 DB 通过 `PRAGMA integrity_check`（可配快速检查）→ 用 SQLite repo；否则 JSON repo（并在日志/设置页提示）。
- 关闭（`server.close`）：`db.close()`（触发 WAL checkpoint）；`dataDirLock` 释放顺序在关库之后。
- 单写者锁 `dataDirLock.js` **继续保留**：SQLite 自身只保证库内并发安全，不替代「同一 dataDir 只允许一个服务实例」的产品约束（也保护 `data/` 下 JSON 设置/二进制文件）。

### 4.3 `storage.json` 与 `manifest.json`

```json
// data/storage.json
{ "backend": "sqlite", "schemaVersion": 1, "migratedAt": "2026-…", "sourceDataVersion": 1, "sourceDigest": "<sha256>" }
```

- 不存在或 `backend:'json'` → JSON repo（默认，向后兼容）。
- `manifest.json` 的 `dataVersion` 仍为 1 的 JSON 语义；启用 SQLite 后可升为 `2` 并在 `manifest.migrations[]` 追加一条 `{at, kind:'json-to-sqlite', counts, digest}`（迁移审计）。
- **幂等**：`storage.json` 写入是切换的提交点（`atomicWrite`）。

---

## 5. 表结构设计（DDL 草案）

> 设计原则：① 一行 = 一条现有 JSON 记录，字段语义不变；② 未知/未来字段落 `extra` JSON 列（round-trip 不丢数据）；③ 时间字段保持原类型（epoch ms → INTEGER，ISO 字符串 → TEXT）；④ 数组/对象字段用 JSON TEXT；⑤ 索引覆盖现有 `query()` 的热条件（`ids` / `since` / `filter` / `sort`）。
> 列名用 snake_case（SQL 惯例）；映射见 §6。

```sql
-- 迁移/结构版本
CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

-- 键值元数据（原 library/collections/meta.json：{id,value} → key/value；value 为 JSON）
CREATE TABLE metadata (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL            -- JSON 文本
);

-- 书籍元数据（原 books.json；file/cover 为相对路径，不是 Blob）
CREATE TABLE books (
  id           TEXT PRIMARY KEY,
  hash         TEXT,
  title        TEXT NOT NULL DEFAULT '',
  author       TEXT NOT NULL DEFAULT '',
  publisher    TEXT NOT NULL DEFAULT '',
  published    TEXT NOT NULL DEFAULT '',
  language     TEXT NOT NULL DEFAULT '',
  isbn         TEXT NOT NULL DEFAULT '',
  file_path    TEXT,             -- 'books/<id>.<ext>'（对应原 file）
  cover_path   TEXT,             -- 'covers/<id>.<ext>'（对应原 cover）
  file_name    TEXT,             -- 原 fileName（getBook 包 File 用）
  size         INTEGER,
  added_at     INTEGER,          -- epoch ms
  last_open    INTEGER DEFAULT 0,
  progress     REAL DEFAULT 0,
  last_loc     TEXT,             -- 原 lastLoc（JSON）
  status       TEXT DEFAULT 'unread',
  fav          INTEGER DEFAULT 0,
  tags         TEXT DEFAULT '[]',-- JSON 数组
  grp          TEXT DEFAULT '',  -- 原 group（SQL 关键字，列名用 grp）
  chapters     INTEGER DEFAULT 0,
  words        INTEGER DEFAULT 0,
  indexed      INTEGER DEFAULT 0,
  extra        TEXT DEFAULT '{}' -- 未识别/新增字段
);

-- 全文索引分块（原 library/index/<bookId>.json 的数组；仍保留文件供搜索/重建，DB 可存一份或只存引用）
CREATE TABLE book_chunks (
  book_id       TEXT NOT NULL,
  idx           INTEGER NOT NULL,      -- 原 index
  chapter       TEXT,
  chapter_index INTEGER,
  href          TEXT,
  cfi           TEXT,
  text          TEXT NOT NULL,
  tokens        TEXT DEFAULT '[]',     -- JSON 数组
  PRIMARY KEY (book_id, idx),
  FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE TABLE annotations (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL,
  cfi        TEXT,
  kind       TEXT,                -- highlight / underline / note …
  color      TEXT,
  text       TEXT DEFAULT '',
  note       TEXT DEFAULT '',
  chapter    TEXT DEFAULT '',
  created_at INTEGER,             -- epoch ms（原 createdAt 为 number）
  extra      TEXT DEFAULT '{}'
);
CREATE INDEX idx_annotations_book ON annotations(book_id);

CREATE TABLE bookmarks (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL,
  cfi        TEXT,
  chapter    TEXT,
  label      TEXT,
  created_at INTEGER,
  extra      TEXT DEFAULT '{}'
);
CREATE INDEX idx_bookmarks_book ON bookmarks(book_id);

CREATE TABLE sessions (          -- AI 会话（messages 为完整对话数组，JSON）
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL,
  name       TEXT,
  messages   TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER,
  updated_at INTEGER,
  extra      TEXT DEFAULT '{}'
);
CREATE INDEX idx_sessions_book ON sessions(book_id);

CREATE TABLE skills (            -- AI 技能模板
  id                   TEXT PRIMARY KEY,
  name                 TEXT,
  icon                 TEXT,
  description          TEXT,      -- 原 desc
  system_prompt        TEXT,      -- 原 system
  user_prompt          TEXT,      -- 原 user
  builtin              INTEGER DEFAULT 0,
  enabled              INTEGER DEFAULT 1,
  default_for_selection INTEGER DEFAULT 0,
  extra                TEXT DEFAULT '{}'
);

CREATE TABLE review_cards (      -- 原 cards（SM-2 调度字段保持原义）
  id             TEXT PRIMARY KEY,
  book_id        TEXT,
  chapter_id     TEXT,
  chapter_title  TEXT,
  cfi            TEXT,
  question       TEXT NOT NULL,
  answer         TEXT NOT NULL,
  key_points     TEXT DEFAULT '[]',  -- JSON 数组
  excerpt        TEXT DEFAULT '',
  created_at     INTEGER,
  due            INTEGER,            -- epoch ms（原 due）
  interval       INTEGER DEFAULT 0,  -- 天
  ease           REAL DEFAULT 2.5,
  reps           INTEGER DEFAULT 0,
  lapses         INTEGER DEFAULT 0,
  state          TEXT DEFAULT 'new', -- new / learning / review / suspended
  last_grade     INTEGER,            -- 可空
  generated_by   TEXT,               -- 'ai' / 手工…
  paused_from    TEXT,               -- 暂停前状态（cardManage.pauseCard）
  updated_at     INTEGER,
  extra          TEXT DEFAULT '{}'   -- 未来：type/sourceKind/elaboration 等（图书馆重构阶段再加列或留 extra）
);
CREATE INDEX idx_cards_book_due ON review_cards(book_id, due);
CREATE INDEX idx_cards_due      ON review_cards(due);
CREATE INDEX idx_cards_state    ON review_cards(state);

CREATE TABLE review_logs (       -- 原 reviewLogs
  id          TEXT PRIMARY KEY,
  card_id     TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  grade       INTEGER,
  mode        TEXT DEFAULT 'self',
  latency_ms  INTEGER,
  extra       TEXT DEFAULT '{}'   -- 未来：用户回答、AI 评估、更新后间隔等
);
CREATE INDEX idx_review_logs_card_ts ON review_logs(card_id, ts);
CREATE INDEX idx_review_logs_ts      ON review_logs(ts);

CREATE TABLE study_sessions (    -- 原 studySessions（阅读计时 / 陪读）
  id              TEXT PRIMARY KEY,
  book_id         TEXT,
  chapter_ids     TEXT DEFAULT '[]',  -- JSON 数组
  started_at      INTEGER,
  ended_at        INTEGER,
  duration_ms     INTEGER,
  cards_generated INTEGER DEFAULT 0,
  kind            TEXT,               -- reading / companion …
  questions       INTEGER,
  answers         INTEGER,
  reason          TEXT,
  extra           TEXT DEFAULT '{}'
);
CREATE INDEX idx_study_sessions_book_start ON study_sessions(book_id, started_at);

CREATE TABLE notes (             -- 原 notes/notes.json
  id          TEXT PRIMARY KEY,
  title       TEXT DEFAULT '',
  content     TEXT DEFAULT '',
  color       TEXT,
  pinned      INTEGER DEFAULT 0,
  sort_order  REAL DEFAULT 9007199254740991,  -- 原 order（SQL 关键字，列名 sort_order）
  recycled_at TEXT DEFAULT '',                -- 空串 = 主列表；非空 = 回收站（保留原语义）
  created_at  TEXT,                           -- ISO 字符串（原样）
  updated_at  TEXT,
  file_name   TEXT DEFAULT '',
  extra       TEXT DEFAULT '{}'
);
CREATE INDEX idx_notes_pinned_updated ON notes(pinned DESC, updated_at DESC, id);
CREATE INDEX idx_notes_recycled       ON notes(recycled_at);

CREATE TABLE note_tags (         -- tags 数组的规范化（便于按标签过滤/计数；可选）
  note_id TEXT NOT NULL,
  tag     TEXT NOT NULL,
  PRIMARY KEY (note_id, tag),
  FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag);

CREATE TABLE tasks (             -- 原 tasks/tasks.json
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  note       TEXT DEFAULT '',
  due        TEXT DEFAULT '',      -- 原 normalizeDate：'YYYY-MM-DD' 或 ''
  priority   TEXT DEFAULT 'normal',
  done       INTEGER DEFAULT 0,
  done_at    TEXT DEFAULT '',
  created_at TEXT,
  updated_at TEXT,
  extra      TEXT DEFAULT '{}'
);
CREATE INDEX idx_tasks_done_due ON tasks(done, due);
```

**未来图书馆 AI 学习重构的扩展位（本阶段不建表，仅预留设计方向）**：
- `review_cards` 追加列：`card_type`（概念/原理/应用）、`source_kind`（书本/AI 延伸/用户理解）、`concepts`、`example`、`counterfactual`、`first_explanation`、`final_explanation`、`importance`、`ladder_stage`；旧卡为 NULL → 读时按默认值兼容。
- `review_logs` 追加列：`user_answer`、`self_rating`、`ai_eval`、`outcome`、`next_due`、`interval_after`。
- 新增表：`learning_evidence`（理解练习/费曼诊断/用户确认结果）、`daily_review_queue`（可选，或按 `due` 实时查询）。
- 这些只影响「未来新增列/表」，不改变现有表语义；迁移工具按 `schema_migrations` 逐版本升级。

---

## 6. JSON 字段 → 表列 映射规则

1. **一行一记录**：JSON 记录的 `id` 即主键（`meta` 的 `{id,value}` → `metadata(key,value)`）。
2. **类型保持**：
   - epoch ms 数字（`createdAt`(annotations/bookmarks/cards)、`due`、`ts`、`startedAt`、`endedAt`、`addedAt`、`lastOpen`…）→ `INTEGER`；
   - ISO 字符串 / 日期字符串（`notes.createdAt/updatedAt`、`tasks.*`、`notes.recycledAt`、`cards.updatedAt`(number)…）→ 按原类型入列（TEXT/INTEGER 以 §5 DDL 为准）；
   - 布尔 → `INTEGER 0/1`；数组/对象 → JSON `TEXT`（`keyPoints`、`tags`、`chapterIds`、`messages`、`tokens`、`lastLoc`）。
3. **未知字段不丢**：读取记录时凡 DDL 未列出的键 → 写进 `extra` JSON；读出时 `extra` 展开回对象（保留原键名）。→ 旧/新版本混用时 round-trip 保真。
4. **列名与关键字**：`group`→`grp`、`order`→`sort_order`、`desc`→`description`、`system`→`system_prompt`、`user`→`user_prompt`、`file`→`file_path`、`cover`→`cover_path`、`index`→`idx`。
5. **round-trip 验收**：对每个集合做 `rows → SQLite → rows` 深比较（键序无关），必须与原 JSON 记录 JSON.stringify 等值（除 `extra` 展开的键顺序）。迁移工具内置该校验（§7）。
6. **meta**：`library/collections/meta.json` 的 `{id,value}`（如 `fonts`、`fontsHidden`、`stats`）→ `metadata(key,value)`；`value` 原样 JSON。
7. **book_chunks**：可从 `library/index/<bookId>.json` 导入（可选）；搜索仍可继续读 index 文件（不强制入库），DB 版用于未来 SQL/FTS 检索。若入库，`tokens` 可先不入库（可由 text 重建）；`vector` 永远不存（当前为 null）。

---

## 7. 查询映射（保持与现有 `query()` 语义一致）

现有 `collectionQuery.js` 的语义已用 500 组随机对拍固定（含怪异数据）。SQLite 实现分两阶段：

1. **SQL 过滤（WHERE）**——把 `ids` / `since` / `filter` 翻译成 WHERE 子句：
   - `ids` → `id IN (?,?,…)`（或按主键查）；
   - `since` → 该集合的「时间列」`>= ?`（映射表：cards.updated_at / notes.updated_at / tasks.updated_at / annotations.created_at … 与原 `recordTime` 字段优先级一致）；
   - `filter`：
     - `=` 布尔/数字 → `col = ?`（整数 0/1 / 数值）；
     - `=` 字符串 → `COALESCE(col,'') = ?`（空值语义与旧 `String(actual ?? '') === val` 一致）；
     - `<= >= < >` → 数值比较（`CAST`/数值列；非有限数不匹配，与旧 `Number.isFinite` 规则一致）；
     - 多条件 AND。
   - `countOnly` → `SELECT COUNT(*)`。
2. **应用层排序/分页**——把 SQL 过滤后的候选行（只取所需列或整行）映射为行对象，复用 `collectionQuery.compareBySpecs`（`Intl.Collator('zh-CN')` 与旧行为逐字节一致）排序 + `slice(offset, offset+limit)`。
   - **为什么不直接在 SQL 里 `ORDER BY`**：SQLite 默认 `BINARY` collation 与 JS `zh-CN` Collator 的中文/大小写顺序不同；直接 ORDER BY 会破坏「对拍一致」。v1 先在 Node 层排序（结果集由 WHERE 缩小，通常很小；排序成本远低于旧 JSON 路径的全表解析）；后续若需要 SQL 排序，必须先注册等价 collation 并用 500 组对拍证明等价。
3. **索引覆盖**：§5 的 `idx_cards_due`、`idx_cards_book_due`、`idx_cards_state`、`idx_review_logs_card_ts`、`idx_notes_pinned_updated`、`idx_notes_recycled`、`idx_tasks_done_due` 等对应热查询（`due:<=now`、`bookId:x`、`done:false`、`recycledAt:`、notes 排序）。
4. **缓存**：SQLite repo 可保留「查询结果缓存」或不做（SQL 已快）；**必须保证**：写事务提交后清查询缓存；`invalidateAll` 清空；恢复后重开连接/清空。4.1 的 `stats()` 字段保留以便观测。
5. **性能目标**：`due:<=now` 走 `idx_cards_due`（范围扫描）→ 返回到期行；排序在内存中完成；100k 行下应远优于 JSON 全量解析。

---

## 8. 写入、事务与并发

| 操作 | 事务边界 |
|---|---|
| `mutate(module, collection, mutator)`（单条 PUT / DELETE / batch） | 一个 `BEGIN IMMEDIATE … COMMIT`；`mutator` 在内存中对草稿行操作，事务内统一写回；任一步失败 `ROLLBACK`（整批不落盘，与 JSON 的「整批原子」一致） |
| `replaceAll(module, collection, rows)`（迁移导入） | 一个事务：`DELETE` 全表 + 批量 `INSERT` |
| 迁移导入（分批 `migration/import`） | 仍按现有语义：最后一批才替换；SQLite 下即一个事务内 `DELETE+INSERT` |
| 复习提交（`putCard` + `putReviewLog`） | 当前是两次 HTTP/两次写 → 仍两次事务（与 JSON 相同）。**机会**：SQLite 后可新增 `POST /api/data/library/review-commit` 单事务提交卡片调度 + 日志（需前端配合，属后续阶段） |
| 设置（`settings/*.json`） | 不迁 SQLite；沿用 JSON + rev 机制 |

- **并发**：`dataDirLock` 单写者锁（同 dataDir 只允许一个 server 实例）保留；`dataWriteQueue` 按集合串行保留（避免同一集合的读-改-写交错）；SQLite `BEGIN IMMEDIATE` + `busy_timeout` 是第三道保护（同进程多连接/未来多连接时）。
- **失败**：事务回滚 → 缓存不变（查询缓存失效或保持旧快照）；错误信息与 HTTP 状态码与 JSON 版一致（404 patch 目标不存在、400 校验失败、500 内部错误）。
- **WAL 增长**：`wal_autocheckpoint=1000`；`server.close`/`VACUUM INTO` 前 `PRAGMA wal_checkpoint(TRUNCATE)`；备份后清理。

---

## 9. 迁移方案：JSON → SQLite（可重入、可回滚、可中断恢复）

### 9.1 前置条件

1. 当前 `storage.json` 不存在或 `backend:'json'`；`manifest.dataVersion === 1`；无未完成恢复（`recoverInterruptedRestore` 已执行）。
2. 先做一次整库备份（`POST /api/data/backup`，默认脱敏版即可）并确认备份成功；磁盘可用空间 ≥ 当前 `data/` 体积 × 2（db + 索引 + 临时快照）。
3. 关闸：`dataGate.runExclusive`（恢复期间 503）+ `waitForAllWritesIdle()` → 迁移期间不接收新写入（复用恢复的写入隔离机制）。

### 9.2 迁移步骤（`tools/migrate-json-to-sqlite.js` 或 `dataApi` 管理接口，建议先做离线 CLI + 测试）

```
① 读 storage.json：若 backend 已是 sqlite → 已是 SQLite，拒绝重复迁移（除非 --force 重建）
② 生成迁移 ID；写 data/storage.migrating.json { phase:'building', id, startedAt }   （非提交点）
③ 新建临时库 data/database/workbench.sqlite.tmp：
     - 建 schema（schema_migrations 写 version=1）
     - 逐集合读取 JSON（走现有 dataStore.readJson / collectionRepository 只读），按 §6 映射插入（每集合一个事务）
     - 导入 books（file/cover 相对路径保持原样）、annotations、bookmarks、sessions、skills、cards、reviewLogs、studySessions、meta、notes、tasks
     - （可选）book_chunks 从 library/index/*.json 导入
④ 校验（全部通过才继续）：
     - 每集合 count 与 JSON 行数相等
     - 逐行 round-trip 深比较（§6.5）
     - 全库摘要：对每集合按 id 排序后的 canonical JSON 计算 sha256，与源 JSON 的摘要一致 → 写 storage.json.sourceDigest
     - PRAGMA integrity_check = ok；PRAGMA foreign_key_check 为空
⑤ PRAGMA journal_mode=WAL；wal_checkpoint(TRUNCATE)
⑥ 原子写 data/storage.json { backend:'sqlite', schemaVersion:1, migratedAt, sourceDataVersion:1, sourceDigest }
     ← 这一笔是提交点（atomicWrite tmp→fsync→rename）
⑦ 删除 storage.migrating.json；在 manifest.migrations[] 追加 { at, kind:'json-to-sqlite', counts, digest }（保留原 JSON 文件不动）
⑧ 重新初始化 repository 工厂（下次请求按 storage.json 选 SQLite repo）；invalid all caches；开闸
⑨ 保留 data/library/collections/*.json、notes/notes.json、tasks/tasks.json 一个版本（只读回退用），不删除
```

### 9.3 中断与失败恢复

| 失败点 | 现场 | 启动时处理 |
|---|---|---|
| ①–④ 任一失败（含进程崩溃） | `storage.json` 仍未写（不存在或 backend=json）→ **JSON 为权威**；`workbench.sqlite.tmp` 可能残留 | 启动时若 `storage.json.backend!=='sqlite'`：删除 `database/*.tmp`（或保留供排查），继续用 JSON repo；`storage.migrating.json` 可清 |
| ⑥ 写 `storage.json` 失败 | 同上 | 同上 |
| ⑥ 之后（已提交）、⑦ 清理前崩溃 | `storage.json.backend==='sqlite'`，DB 完整（④已校验） | 正常以 SQLite 启动；清理 `*.migrating.json`、`.tmp` 即可（幂等） |
| DB 损坏 / integrity_check 失败 | `storage.json` 指向 SQLite 但 DB 不可用 | 启动自检失败 → **不静默回退**：日志/设置页提示，按 §9.4 回滚（从保留 JSON 重建或从备份恢复）。可选 `--fallback-json` 显式开关 |

### 9.4 回滚

- **切换前**：无影响——JSON 文件全程未改；删 `.tmp` 即可。
- **切换后（SQLite 已接受写入）**：
  1. `sqliteToJsonExport()`：按 §6 反向映射把 SQLite 当前数据写回 `data/library/collections/*.json` 等（先写临时目录、校验后切换；或直接写 `data/` 并保留备份）；
  2. 删除/改写 `storage.json` → `backend:'json'`（或删除）；
  3. 重启 → JSON repo 接管；
  4. 或：从迁移前备份 `POST /api/data/restore` 恢复（会带回 JSON 目录 + 旧 `storage.json` 状态）。
- 回滚命令/接口同样要在关闸下执行（dataGate），并保留回滚前备份。

---

## 10. 备份 / 恢复 / 导出兼容

| 场景 | 设计 |
|---|---|
| 整库备份（SQLite 模式） | `handleBackup`：先 `PRAGMA wal_checkpoint(TRUNCATE)` → `VACUUM INTO <tmp>/snapshot.sqlite`（一致快照，已实测）→ 打包 zip：原目录内容（跳过 `tmp/`、`backups/`、`.server.lock`、`database/*.sqlite-wal/-shm`、`database/*.tmp`）+ `database/workbench.sqlite`（快照）→ 删快照。备份仍保留 `settings/*.json`（含脱敏逻辑）。若 JSON 目录已保留：zip 内同时含 JSON 旧文件（无害，恢复时 JSON 文件也会被覆盖为旧值；见下行） |
| 整库恢复（SQLite 模式） | `restoreEngine` 路径白名单加 `database/workbench.sqlite`（及允许 `database/` 目录条目）；`-wal`/`-shm`/`*.tmp` 跳过；恢复切换后：**关闭 DB 连接 → 删除 `-wal`/`-shm` → 重新打开**（新增 repo 生命周期 `onDataDirSwapped()`），清查询缓存；快照仍保留在 `backups/pre-restore-*` |
| 恢复旧备份（zip 内没有 `database/`，只有 JSON 目录） | 覆盖式语义：当前 `database/workbench.sqlite` 不在备份里 → 会被保留（旧库）。但 JSON 文件被恢复成旧内容 → 不一致。**处理**：恢复完成后检测到 `storage.json.backend==='sqlite'` 且备份不含 `database/workbench.sqlite` → 以恢复后的 JSON 目录为准，自动触发一次 JSON→SQLite 重建（§9.2，复用迁移校验）；失败则回滚到恢复前快照 |
| 恢复备份里 `storage.json` 是 `json` | 同上：恢复后 backend=json → JSON repo 接管（SQLite 文件可留待后续迁移） |
| 模块备份（`backupProvider` / `notesBackup` / `taskBackup`） | **不变**：仍从 repository `query()` 读数据、`storage.exportAll()` 等 → 同一信封、同一文件名、同一脱敏规则（`settings.library.json` 仍是 JSON） |
| 迁移前备份 | 仍完全可用（纯 JSON zip） |
| 导出为 JSON（用户手动） | `sqliteToJsonExport()` 可选工具；模块备份本身已提供 JSON 导出路径 |

---

## 11. 风险与缓解

| 风险 | 缓解 |
|---|---|
| `node:sqlite` 在 Node 22 仍 experimental，Electron 升级可能改 API | 调用集中在 `sqliteCollectionRepository.js`；启动自检 + 失败回退 JSON；升级前跑 SQLite 套件；不默认开启直到 S3 |
| 排序 collation 与现行为不一致 | v1 排序在 Node 层复用 `compareBySpecs`（`Intl.Collator('zh-CN')`）；SQL 只做 WHERE；500 组对拍必须通过 |
| 时间/时区语义差异 | 时间戳保持原值（epoch ms 不转字符串）；`since` 字符串比较按列类型映射；对拍含时间用例 |
| WAL 文件导致备份/恢复不一致 | 备份用 `VACUUM INTO` 快照（不直接拷主文件）；恢复前关连接并清 `-wal/-shm`；恢复后重开 |
| Windows 文件锁：恢复时 DB 仍打开导致 rename/删除失败 | 恢复流程在关闸内先 `db.close()`，切换后再 `open`；`dataDirLock` 保证无第二进程 |
| 大 JSON 字段（sessions.messages、cards.keyPoints…） | 保留 JSON TEXT 列（单行可大）；如未来 messages 过大，可再拆 `session_messages` 表（schema_migrations v2） |
| 未知字段丢失 | `extra` JSON 列 + round-trip 深比较校验 |
| 迁移中断/崩溃 | §9.3：`storage.json` 是唯一提交点；未提交 → JSON 权威；已提交 → DB 已校验 |
| 回滚后丢 SQLite 期间写入 | 回滚必须先 `sqliteToJsonExport()`（或从备份恢复），不允许直接删库切回 |
| 备份体积（db + JSON 旧文件重复） | 迁移后保留一个版本，后续可选只保留 DB 快照 + 清理 JSON（用户确认） |
| 设置仍为 JSON | 明确不迁；`x-wb-settings-rev` 机制独立，不受 DB 影响 |
| 测试/探针环境（IndexedDB 回滚模式） | 探针走 IndexedDB/JSON 路径不变；SQLite 需新测试（同一 dataApi 套件跑在 SQLite repo 上） |

---

## 12. 里程碑（后续实施时）

| 步骤 | 内容 | 验收 / 回滚 |
|---|---|---|
| **S0（已完成）** | Repository 接口 + 读缓存 + 查询引擎 + 对拍基线（4.1/4.2/4.3） | `npm test` 全绿；500 组对拍 |
| **S1** | `sqliteCollectionRepository.js`（同接口）+ schema 初始化；`dataApi` 按 `storage.json` 选 repo | `dataApi.test.mjs`（111）+ `collectionQuery.test.mjs`（500 组对拍）+ `dataConcurrency.test.mjs` 在 SQLite repo 下全部通过；`integrity_check` |
| **S2** | `tools/migrate-json-to-sqlite.js`（CLI，含校验/摘要/中断恢复）+ `sqliteToJsonExport` 回滚工具 + 测试（临时目录） | 迁移前后 count/digest/round-trip 一致；模拟中断后 JSON 仍可用；回滚导出与迁移前一致 |
| **S3** | 备份/恢复适配（`VACUUM INTO`、白名单、重开连接、旧备份自动重建）+ 设置页开关/提示（默认仍 JSON） | 备份→改→恢复→数据一致；旧 JSON 备份恢复到 SQLite 模式可自动重建 |
| **S4** | 观察一个版本后：默认启用 SQLite（若 4.7 基准命中阈值）；清理 JSON 旧文件（需用户确认 + 备份） | 全量回归 + 浏览器探针 + 性能对比 |

---

## 13. 待验证 / 未决问题（实施前确认）

1. `node:sqlite` 编译是否含 **FTS5**（未来全文检索）；当前不需要，实施前用 `SELECT sqlite_version()` / `PRAGMA compile_options` 确认。
2. SQLite 排序若要下推：需要等价于 `Intl.Collator('zh-CN')` 的 collation（node:sqlite 是否可注册自定义 collation 未验证；v1 方案不依赖）。
3. `synchronous=FULL` 与 WAL 的写延迟实测（**4.7 未做**：4.7 只测 JSON 存储、不引入 SQLite 运行时代码；留待 S1 建 `sqliteCollectionRepository` 后对比 `NORMAL`/`FULL`）。
4. `sessions.messages` 等大字段是否需要拆表（视真实数据大小）。
5. 备份 zip 是否在迁移后仍保留 JSON 旧文件（体积 vs 回退便利）——建议保留一个版本，后续再议。
6. 迁移是否做成 CLI（推荐，离线、可脚本化）或管理接口（需关闸）；二者复用同一迁移函数。
7. 设置是否未来也迁入 DB（当前明确不迁）。

---

## 14. 与现有代码的对应关系（实施时改哪里）

| 文件 | 变化 |
|---|---|
| `collectionRepository.js` | 保留（JSON 实现，默认/回退）；导出接口约定供 SQLite 实现对齐 |
| `sqliteCollectionRepository.js`（新增） | 实现同一接口；`node:sqlite` 唯一调用点 |
| `dataApi.js` | `repositoryFor(dataDir)` 改为按 `storage.json` 选择实现；`handleBackup`/`handleRestore` 适配 SQLite；迁移后 `invalidateAllCollectionCaches` |
| `restoreEngine.js` | 白名单加 `database/workbench.sqlite`；`-wal/-shm/*.tmp` 跳过；切换后回调重开连接；旧备份（无 database/）→ 触发重建 |
| `server.js` | 启动：读 `storage.json` → 选 repo → 自检；关闭：关 DB；启动恢复后失效缓存 |
| `dataStore.js` | 不变（路径安全/原子写仍用于 settings、manifest、二进制、storage.json） |
| 前端 | **零改动**（HTTP 契约不变）；设置页未来可加「存储后端：JSON/SQLite」只读展示 |
| 测试 | `tools/sqliteRepository.test.mjs`（新增）+ 现有 dataApi / collectionQuery / dataConcurrency 套件对 SQLite repo 复跑；迁移/回滚测试用临时目录 |

---

*本文档只做设计，不引入任何 SQLite 运行时代码或依赖；当前 `npm test` 仍为 23 文件 / 1519 断言全绿（JSON 存储；4.7 只新增基准工具与测试）。*
