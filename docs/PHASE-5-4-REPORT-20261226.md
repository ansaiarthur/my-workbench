# 阶段 5 · 小任务 5.4 报告：迁移完成标记（`migrationVersion` / `completedAt` / `legacySource`）

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.4「增加迁移完成标记」——**阶段 5 的最后一项**
> 前置：阶段 0–4、5.1、5.2a、5.2b、5.2c、5.2d + 5.3、5.2e 完成（进入本轮前 HEAD `2e4f8c2`）
> 数据安全：测试 / 探针均用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`）与临时浏览器 profile，跑完清理；未触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 服务端 manifest 标记 | `data/manifest.json` 新增：顶层 `migrationVersion: 1`、`completedAt`（ISO）、`legacySource: 'indexeddb'`；`migration: { version, legacySource, status: 'in_progress'｜'completed', startedAt, completedAt, snapshot, modules: { library｜notes｜tasks: { status, startedAt, completedAt, snapshot, legacyCounts, fingerprint } } }`。**顶层完成字段只在 `complete` 成功（迁移 + 校验）后写入** |
| 新服务端端点 | `POST /api/data/migration/begin`（先拍迁移前快照 `backups/pre-migration-<stamp>-<module>.zip` → 写 `in_progress`；中断后重复 begin 复用未完成快照 `resumed:true`）；`POST /api/data/migration/complete`（服务端独立用实时 `collectCounts` 核对 **服务端 count ≥ 旧库 count**，不满足 → 409 且不写标记；通过才写 completed + 顶层标记） |
| 浏览器端编排 | 新增 `assets/js/lib/migrationMarker.js`：`MIGRATION_VERSION=1`、`LEGACY_SOURCE='indexeddb'`、`stableFingerprint(counts)`、`runMarkedMigration({module, request, legacyCounts, migrate, verify})`；`idbCore.storeCounts()`（只 `count()` 不读记录体）；`migrateFromIdb.initServerMigration()`（library 的 begin → 合并 → 校验 → complete）；`ServerAdapter.init()` 改调它；`noteStore` / `taskStore` 的 `ServerAdapter.init()` 同样接入 `runMarkedMigration`（按 id 合并旧库，不再「服务端非空就跳过」） |
| 「不重复扫描」 | 每次启动：读 manifest + 旧库各 store 的 `count()` 指纹（**不读记录体、不上传、不拍快照、不写 manifest**）；`modules[module].status === 'completed'` 且指纹一致 → 直接跳过 |
| 「不能仅凭标记忽略旧数据」 | 指纹不一致（旧库新增/变化，例如回滚 idb 模式写了新数据、或另一浏览器有旧数据）→ 不跳过，重新 begin → 按 id 合并补缺 → 校验 → complete；上次 `in_progress` 中断 → 无论指纹都重跑 |
| 测试 | 新增 `tools/migrationMarker.test.mjs`（**77 条**，已加入 `storage` 套件）：服务端 begin/complete/快照/中断恢复/并发/入参校验 + 客户端编排（首次 / 指纹未变跳过 / 旧库变化重迁 / 中断恢复 / 校验失败不写标记 / complete 409 / 旧库读取失败按空）；`npm run check` 全绿：lint **305** 文件；contracts **102**；build:check **27**；**30 个测试文件 / 1982 通过 / 0 失败**（原 29 / 1905，+77） |
| 探针 | 新增 `_probe86`（**33/0**；在 5.2e 基线 `2e4f8c2` 上失败 7 条 + ERR → 证明确实检测到新特性）；`_probe79` ⑥ 按 5.4 语义更新（**21/0**）；其余迁移/回归探针与基线一致（80=28/0、81=37/3 同前、82=34/0、84=15/0、75=39/0、78=15/0、71=16/0；另有 20+ 个回归探针一致） |
| 顺带修复 | 5.2d 拆分 `storage.js` 时把 `pickAdapter`/`activePromise` 放进了 `storage/facade.js` → 探针用 `import('storage.js?seed=…')` 只刷新入口模块、facade 的 `activePromise` 被缓存 → 81/82 的「旧库迁移」断言在 5.2d 后实际变成空跑（结果碰巧仍过）。本轮把 `pickAdapter`/`activePromise`/`storage` 门面**移回入口 `lib/storage.js`** 并删除 `facade.js`：`?seed=`/`?migrate=` 又能拿到全新适配器选择，81/82/86 的旧库迁移重新真实执行并验证通过 |
| 新增运行时依赖 | 无 |

---

## 2. 需求逐条对照（任务书 5.4）

| 要求 | 落地方式 | 验证 |
|---|---|---|
| 建立明确的迁移版本管理机制（版本号按当前项目迁移记录确定） | `migrationVersion: 1`（第一代「旧 IndexedDB → 服务端」迁移完成标记；此前只有 `dataVersion: 1` 与 `migrations[]` 导入日志，无版本化完成标记，所以从 1 开始，与 dataVersion 区分）；`completedAt`；`legacySource: 'indexeddb'`；逐模块 `modules.{library,notes,tasks}` | `migrationMarker.test.mjs`「顶层 migrationVersion=1 / completedAt / legacySource」；`_probe86` ①⑤ |
| 迁移可重复执行且不产生重复数据 | 仍按 id 合并（books / 8 集合 / chunks；notes/tasks 按 id 合并只补缺）；`migration/import` 保持替换语义；begin 的 `batchIndex=0` 幂等；重复 begin 不重复拍快照 | `_probe79` ⑤⑥（no-double-import）；`_probe80` ⑧；`_probe81` ⑧；`_probe82` ⑧⑨；`_probe86` ②③；`migrationMarker.test` 指纹未变只读 manifest |
| 已成功完成的迁移不在每次启动时重复扫描旧库 | 启动只读 manifest + 旧库 `count()` 指纹（`storeCounts()` / `countLegacy()`，不读记录体）；completed 且指纹一致 → 跳过 | `_probe86` ②（completedAt / snapshot / module.completedAt 不变）；`migrationMarker.test` ②（只 GET manifest，migrate/verify/begin/complete 均未调） |
| 迁移中断后可识别并恢复 | begin 写 `modules[module].status='in_progress'` + snapshot；中断（未 complete）→ 下次启动看到 in_progress → 重跑；begin 发现该模块 in_progress 且快照仍在 → 复用快照 `resumed:true`；上传/校验失败不写 completed | `migrationMarker.test` ④ + ⑤⑥；`_probe86` ④（手工 begin → in_progress → noteStore 实例恢复，snapshot 复用） |
| 迁移完成前保留必要的旧数据 | 迁移从不删除旧 IndexedDB；旧库一直保留到用户主动「释放旧数据」（`legacyCleanup.releaseLegacy`，Stage 7：mode=server + 服务端条数 ≥ 浏览器 + 先整库备份） | `_probe84` 15/0；设计沿用 |
| 迁移前做好快照 | `begin` 在改任何数据之前 `zipDirectory`（跳过 `.server.lock` 与 `backups/`）→ `backups/pre-migration-<stamp>-<module>.zip`（完整 data/ 副本，含设置原文）；快照拍在写 in_progress 之前 | `migrationMarker.test`「快照文件真实存在 / 含 manifest.json / 快照里无 migration」；`_probe86` snapshot 路径断言 |
| 不允许仅凭标记忽略尚未迁移的旧数据 | 每次启动都比对旧库 `count()` 指纹与 manifest 里记录的 `fingerprint`：不一致 → 不跳过，重新 begin → 按 id 合并补缺 → 校验 → complete 更新指纹；`in_progress` 一律重跑 | `migrationMarker.test` ③（旧库 2→3 补迁并更新指纹）；`_probe86` ③（回滚 idb 写一条旧标注 → 新快照 / completedAt 变化 / 指纹 `annotations:1` / 旧标注进服务端）；`_probe79` ⑥、`_probe82` ⑨ |
| 迁移标记必须在数据迁移和校验成功后写入 | ① 客户端：`migrate()` → 再 `GET manifest` 校验（集合/books count ≥ 旧库；chunks 回读本次上传的索引非空）→ 通过才 POST complete；② 服务端：complete 内用 `collectCounts` 独立核对 count ≥ 上报旧库 count，不满足 409 不写；③ begin 只写 `in_progress`，**不写顶层 migrationVersion / completedAt / legacySource** | `migrationMarker.test`「count 不足 complete 409 / 409 后没有 migrationVersion」「begin 后不写 migrationVersion」「校验失败不调 complete」「complete 被拒抛错」；`_probe86` ④「in_progress 无 completedAt」 |

---

## 3. 服务端设计（`dataApi/migrationMarker.js`，新增；router 加 2 条路由）

### 3.1 `manifest.json` 新增字段

```json
{
  "dataVersion": 1, "createdAt": "…", "migrations": [], "lastMigration": {…},
  "migrationVersion": 1,
  "completedAt": "2026-12-26T…",
  "legacySource": "indexeddb",
  "migration": {
    "version": 1, "legacySource": "indexeddb",
    "status": "completed",            // in_progress | completed
    "startedAt": "…", "completedAt": "…",
    "snapshot": "backups/pre-migration-20261226-011045-814-library.zip",
    "modules": {
      "library": { "status": "completed", "startedAt": "…", "completedAt": "…",
                   "snapshot": "backups/pre-migration-…-library.zip",
                   "legacySource": "indexeddb",
                   "legacyCounts": { "books": 0, "annotations": 1, … , "chunks": 0 },
                   "fingerprint": "{\"annotations\":1,…}" },
      "notes": { … }, "tasks": { … }
    }
  }
}
```
- 顶层 `migrationVersion` / `completedAt` / `legacySource` = 完成标记（只在 complete 成功后写）。
- `migration.status`：有任一模块 `in_progress` → `in_progress`，否则（至少一个 completed）→ `completed`。
- `modules[module].fingerprint` = 客户端 `stableFingerprint(counts)`（旧库各 store count 的排序 JSON）；`legacyCounts` = 可校验的旧库条数（library 10 键含 chunks；notes/tasks 1 键）。
- 旧字段 `migrations[]` / `lastMigration` 保持原样（`migration/import` 仍追加）。

### 3.2 `POST /api/data/migration/begin`

- 入参：`{ module: 'library'|'notes'|'tasks', legacySource: 'indexeddb', legacyCounts: {…} }`（未知模块 / 错误 source / 负数 → 400；`normalizeLegacyCounts` 只收该模块合法键并补 0）。
- 在 `writeQueue.enqueue(MANIFEST_QUEUE_KEY)` 内串行：
  - 若该模块上次是 `in_progress` 且 `snapshot` 文件还在 → **复用快照**（`resumed: true`，不重复拍）；
  - 否则 `zipDirectory(dataDir, { skipRootNames: [SERVER_LOCK_NAME, 'backups'] })` → `dataStore.atomicWrite(dataDir, 'backups/pre-migration-<stamp>-<module>.zip', buf)`；
  - 写 `migration.modules[module] = { status:'in_progress', startedAt, completedAt:null, snapshot, legacySource, legacyCounts }` + 汇总 `migration.status/startedAt/completedAt/snapshot`；**不写顶层完成字段**。
- 返回 `{ ok:true, module, status:'in_progress', snapshot, resumed, startedAt }`。

### 3.3 `POST /api/data/migration/complete`

- 入参：`{ module, legacySource, legacyCounts, fingerprint }`（fingerprint 非空字符串 ≤2000；未知模块/source/负数 → 400）。
- 在 manifest 队列内：
  - `collectCounts(dataDir)` 取实时 counts；对 `COLLECTIONS[module]` 每个集合要求 `have ≥ need`，不满足 → `HttpError(409, '迁移校验未通过，未写入完成标记：…')`（不写任何字段）；
  - 通过后：`modules[module] = { ...prev, status:'completed', startedAt, completedAt: at, legacySource, legacyCounts, fingerprint, snapshot: prev.snapshot }`；
  - 汇总 `migration` + `migration.version=1` + `migration.legacySource='indexeddb'`；顶层 `migrationVersion=1`、`legacySource='indexeddb'`、`completedAt=at`；`atomicWrite` manifest。
- 返回 `{ ok:true, module, status, migrationVersion:1, legacySource:'indexeddb', completedAt, snapshot }`。

### 3.4 说明 / 边界

- `chunks` 不在 `COLLECTIONS`（按书拆 index 文件，没有 count 接口）→ complete 只核对 9 个集合（library 的 books + 8 集合 / notes.notes / tasks.tasks）；chunks 由客户端 `verify` 回读本次上传的 index 非空确认后才调 complete。
- 快照命名 `backups/pre-migration-*.zip`，`pruneBackups` 只淘汰 `backup-*.zip`，`pre-restore-*` 与 `pre-migration-*` 都是「后悔药」不自动删（用户可手动清理 backups/）。
- 三个模块并发 begin（例如首页同时加载三模块 summary）由 `writeQueue` 串行 → 各拍各的快照、modules 合并不丢（`migrationMarker.test` 并发 begin 用例）。
- 路由：`dataApi/router.js` 的 `migration` 分支新增 `begin` / `complete`；`dataApi.js` 模块地图注释同步。

---

## 4. 浏览器端设计

### 4.1 `assets/js/lib/migrationMarker.js`（新增，纯逻辑无依赖）

- `MIGRATION_VERSION = 1`、`LEGACY_SOURCE = 'indexeddb'`。
- `stableFingerprint(counts)`：键排序 + 非负整数归一（`-3→0`、`2.9→2`、`'4'→4`）。
- `runMarkedMigration({ module, request, legacyCounts, migrate, verify })`：
  1. `GET /api/data/manifest` → 取 `migration.modules[module]`；
  2. `legacyCounts()`（旧库 count()；抛错按 `{}` 处理）→ `fingerprint`；
  3. `mod.status === 'completed' && mod.fingerprint === fingerprint` → `{ skipped:true }`（不再发任何请求）；
  4. `POST /api/data/migration/begin`；
  5. `migrate({ legacyCounts })` → `{ eligibleCounts, ...extra }`（幂等按 id 合并）；
  6. `GET /api/data/manifest` → `verify({ legacyCounts, eligibleCounts, manifest, extra })`；`!ok` → throw（不调 complete）；
  7. `POST /api/data/migration/complete { module, legacySource, legacyCounts: eligibleCounts, fingerprint }` → 返回 `{ skipped:false, resumed, snapshot, completedAt, migrationVersion }`。

### 4.2 各 store 接入

| store | legacyCounts（只 count()） | migrate（幂等按 id 合并） | verify |
|---|---|---|---|
| library（`storage/migrateFromIdb.js` `initServerMigration`） | `idbCore.storeCounts()`：10 个 store 的 count（books / 8 集合 / chunks / meta 等） | `migrateBooksFromIdb` → 8 集合 `migrateCollectionFromIdb` → `migrateChunksFromIdb`（现返回 `uploaded` 书 id 列表） | 9 集合 + books：`manifest.counts.library[col] ≥ eligibleCounts[col]`；`uploadedChunkBooks` 每本回读 `/library/index/<id>` 非空 |
| notes（`noteStore.js`） | `countLegacy()`（`my-workbench-notes/notes` count） | `readAll()` → normalize/filter → 分页读服务端已有 id → 缺失的走 `POST /api/data/notes/notes/batch`（put ops，1000 一批） | `manifest.counts.notes.notes ≥ eligibleCounts.notes`（eligible = 规范化后旧便签数） |
| tasks（`views/tasks/taskStore.js`） | `countLegacy()`（`my-workbench-tasks/tasks` count） | 同上（`normalizeTask` 过滤 id+title；`POST /api/data/tasks/tasks/batch`） | `manifest.counts.tasks.tasks ≥ eligibleCounts.tasks` |

- **notes/tasks 行为变化（有意，符合 5.4）**：原 `ServerAdapter.init()` 是「服务端 count === 0 才读旧库整批 import；服务端非空就跳过」。现在：旧库指纹变了就按 id 合并补缺（不会覆盖服务端已有数据；不再用「服务端非空」忽略旧库）。`_probe79` ⑥ 相应更新（见 §6.3）。
- **storage 入口调整**：`pickAdapter` / `activePromise` / `storage` 门面从 `lib/storage/facade.js` 移回 `lib/storage.js`（删除 `facade.js`）。原因见 §6.4。

---

## 5. 改动文件

| 文件 | 变化 |
|---|---|
| `dataApi/migrationMarker.js`（新增） | `handleMigrationBegin` / `handleMigrationComplete` / `normalizeLegacyCounts` / 快照 / manifest 标记汇总（`MIGRATION_VERSION=1`、`LEGACY_SOURCE='indexeddb'`） |
| `dataApi/router.js` | `migration` 分支新增 `begin` / `complete` 路由 |
| `dataApi.js` | 入口模块地图注释补 `migrationMarker.js` |
| `assets/js/lib/migrationMarker.js`（新增） | `runMarkedMigration` / `stableFingerprint` / 常量 |
| `assets/js/lib/storage/idbCore.js` | 新增 `storeCounts()`（10 store `count()`，不读记录体） |
| `assets/js/lib/storage/migrateFromIdb.js` | 新增 `initServerMigration()`（library 的带标记编排 + verify）；`migrateChunksFromIdb` 返回 `uploaded` 列表；头部注释更新到 5.4 |
| `assets/js/lib/storage/serverAdapter.js` | `init()` 改调 `initServerMigration()`；注释更新 |
| `assets/js/lib/storage.js` | 入口收回 `pickAdapter` / `activePromise` / `storage` 门面（删除 `facade.js`）；头部架构/迁移说明补 5.4；**61 → 约 120 行** |
| `assets/js/lib/storage/facade.js`（删除） | 逻辑并入 `lib/storage.js`（原因见 §6.4） |
| `assets/js/lib/noteStore.js` | 新增 `countLegacy()`；`ServerAdapter.init()` 改走 `runMarkedMigration`（按 id 合并，`/batch` 写入） |
| `assets/js/views/tasks/taskStore.js` | 同上（任务版） |
| `tools/batchClient.test.mjs` | 假后端补 3 个新端点（`GET /api/data/manifest`、`POST /api/data/migration/begin`、`POST /api/data/migration/complete`）——storage/noteStore/taskStore 首次 `pickAdapter` 现在会调它们；断言不变（70 条全过） |
| `tools/migrationMarker.test.mjs`（新增） | 77 条：服务端 begin/complete/快照/中断/并发/校验 + 客户端编排 |
| `tools/run-tests.mjs` | `SUITES.storage` 加入 `tools/migrationMarker.test.mjs` |
| `tools/probes/_probe86.html` / `_probe86.js`（新增） | 5.4 浏览器端到端探针（33 条断言） |
| `tools/probes/_probe79.js` | ⑥ 按 5.4 语义更新（见 §6.3） |
| `docs/PHASE-5-4-REPORT-20261226.md`（新增） | 本报告 |
| `docs/HANDOFF-20261226.md` | 更新到「阶段 5 全部完成」 |
| `README.md` | 文档索引 + 目录树 + 架构说明 + 测试数（30 文件 / 1982） |

未改：`server.js`、`dataStore.js`、`collectionRepository.js`、`restoreEngine.js`、`dataWriteQueue.js`、`dataGate.js`、`dataDirLock.js`、`dataSecrets.js`、`zipStore.js`、`lib/storage/{idbCards,idbAdapter,serverClient,backupIO}.js`、其余测试/探针、CSS / 数据格式 / HTTP 既有接口。

---

## 6. 验证（实际执行）

### 6.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **305** 个文件，0 个失败（PASS；5.2e 后 302 + `migrationMarker.js`×2 + `migrationMarker.test.mjs` + `_probe86.js` − 删 `facade.js`） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS） |
| `npm test` | **30 个测试文件 / 1982 通过 / 0 失败**（PASS；原 29 / 1905 + `migrationMarker.test.mjs` 77 条；`storage` 套件 677 → 754） |
| `node tools/migrationMarker.test.mjs` | **77 passed, 0 failed** |
| `node tools/batchClient.test.mjs` | 70 passed, 0 failed（假后端补 3 个端点后） |
| 其它既有测试 | `dataApi` 111 · `dataConcurrency` 56 · `restoreTransaction` 138 · `collectionQuery` 71 · `perfStorage` 119 · `cacheRegistry` 60 · `cacheRegistryWiring` 36 · `backupRedaction` 40 等全过 |

### 6.2 新增测试 `tools/migrationMarker.test.mjs`（77 条）覆盖

- **服务端**：初始无标记；begin → 快照文件存在 + 快照内 manifest 无 migration（拍在 in_progress 前）+ in_progress + 无顶层完成字段；count 不足 complete 409 不写标记；导入后 complete 200 → 顶层 3 字段 + migration + modules；第二模块 begin 新快照 / 重复 begin `resumed:true` 复用快照 / `migration.status` 在 in_progress 与 completed 间切换；已完成模块再 begin 拍新快照（resumed:false）；入参 400（未知模块/source/负数/缺 fingerprint）；未知 migration 子路径 404；并发 begin（library+notes）两模块都保留、各有快照、library legacyCounts 补齐 10 键。
- **客户端编排**：`stableFingerprint` 键顺序无关 / 归一；首次调用顺序（GET manifest → begin → GET manifest → complete）；指纹未变只读 manifest 跳过（migrate/verify 0 次）；旧库 2→3 不跳过并补迁更新指纹；in_progress 中断重跑且 `resumed:true`；verify 失败抛错不调 complete、保持 in_progress、不写 migrationVersion；complete 409 抛错不写标记；legacyCounts 抛错按空处理仍能完成（指纹 `{}`）。

### 6.3 浏览器探针

**新增 `_probe86`（5.4 端到端）** — 真实 Edge + 临时 `MW_DATA_DIR`：
- ① 首次接管 library：`migrationVersion=1`、`legacySource='indexeddb'`、`completedAt` ISO、`migration.status='completed'`、`modules.library.status='completed'`、snapshot 路径 `backups/pre-migration-*-library.zip`、指纹为零值 JSON（10 键）；
- ② 再次启动（新模块实例、指纹未变）：completedAt / snapshot / module.completedAt 均不变（不重复迁移）；
- ③ 回滚 idb 写一条旧标注 → 指纹变化 → 重新迁移：新快照、completedAt 变化、旧标注进服务端、指纹 `"annotations":1`；
- ④ 手工 `POST /migration/begin`（notes，模拟中断）→ `notes.status='in_progress'`、无 completedAt → 旧库 1 条便签 → 新 noteStore 实例恢复：`completed`、**复用 begin 的快照**、便签进服务端；
- ⑤ tasks 首次接管（旧库空也写标记）→ 三模块全 completed、`migration.status='completed'`、顶层 completedAt = tasks 完成时间。
- 结果：**33 passed / 0 failed**（拆分/实现调试期间一度 29/3、29/4 → 修复后 33/0）。
- 对照：把 `_probe86` 放进 5.2e 基线 `2e4f8c2` 的干净导出跑 → **pass=4 fail=7 + ERR**（`migrationVersion` 等不存在）→ 证明确实检测到 5.4 特性，不是空跑。

**更新 `_probe79` ⑥（语义随 5.4 改变）**：
- 旧 ⑥：「服务端已有数据时重复打开不应再导入旧库」——seed 一条 m3 后重新打开，期望 count 仍 2（即忽略 m3）。
- 新 ⑥：a) 旧库没变 → 重新打开 `no-double-import`（count 仍 2）；b) 再 seed m3 → 重新打开 → `new-legacy-after-complete-migrated`（count 3，旧库新增数据被补迁）。
- 原因：任务书 5.4 明确「不允许仅凭标记就忽略尚未迁移的旧数据」；旧 ⑥ 断言的正是「忽略新增旧数据」，与新要求冲突。这是本轮唯一改动的探针断言（新增 1 条 check，原 check 保留）；结果 **21/0**。

**其它探针（回归对照）**：
- 5.4 前基线 `2e4f8c2` vs 5.4 后（同一批探针）：`_probe80` 28/0、`_probe81` 37/3（3 个 FAIL 同前，为探针自身 Stage 5 旧边界）、`_probe82` 34/0、`_probe84` 15/0、`_probe75` 39/0、`_probe78` 15/0、`_probe71` 16/0 —— **完全一致**。
- 5.4 后额外回归（对照此前已知输出）：`_probe58b` 22/0、`_probe67` 12/1（既有 FAIL）、`_probe14`、`_probe45` ALL_PASS(280/0)、`_probe53` 29/0、`_probe57` 28/0、`_probe18`、`_probe19`、`_probe28`（既有 ERR）、`_probe35`、`_probe11`、`_probe43` 28/0、`_probe41` 10/0、`_probe46` 14/0、`_probe22`、`_probe26` —— 全部与已知结果一致。
- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile、`mw-baseline-*` 均已删；无残留 server/Edge 进程。

### 6.4 发现并修复：5.2d 拆分让 81/82 的「旧库迁移」断言变成空跑

- 5.2d 把 `pickAdapter`/`activePromise`/`storage` 门面拆到 `storage/facade.js`，`storage.js` 只 `export { storage } from './storage/facade.js'`。
- 探针 81/82 的「模拟重启」手法是 `import('.../storage.js?seed=…')` / `?migrate=…`（查询串换新模块实例）。查询串**只刷新入口模块**；其依赖 `./storage/facade.js` 无查询串 → 命中同一缓存模块 → `activePromise` 仍是首次 `activeAdapter()` 解析出的 ServerAdapter。
- 结果：5.2d 之后，81 的 ⑧（idb 模式写旧标注 → fresh migrate 模块）与 82 的 ⑧⑨（旧书/旧索引 → fresh 迁移）实际是「seed 直接写到了服务端、migrate 模块拿到缓存适配器不跑 init」，断言碰巧仍过（数字与基线一致，所以当时没被发现）。
- 本轮把 `pickAdapter`/`activePromise`/`storage` 门面移回入口 `lib/storage.js`，删除 `facade.js`（其余 8 个模块不变）。`?seed=` / `?migrate=` 重新得到全新适配器选择状态；`_probe81` ⑧、`_probe82` ⑧⑨、`_probe86` ③ 的旧库迁移现在真的执行（输出与修复前一致：81=37/3、82=34/0）。
- 影响面：`lib/storage.js` 从 61 行变为约 120 行（仍含完整架构说明）；无对外接口变化；`batchClient` / `cacheRegistryWiring` / `backupRedaction` 全过；`build:check` 曾因注释里出现字面 `import('...storage.js?seed=…')` 被动态 import 扫描误判 → 已改写注释措辞，27/0。

---

## 7. 已知限制 / 观察

1. **指纹是 count() 计数**（不是内容哈希）：旧库「改了内容但各 store 条数不变」不会触发重新迁移；旧库新增/删除记录会触发。这是「不重复扫描旧库」与「不能仅凭标记忽略旧数据」之间的折中——每次启动只做 `count()`（不读记录体），比原来全量 getAll 轻得多。若要内容级检测需读 keys/记录，代价大、收益小。
2. **每次启动仍会打开 IndexedDB 并 `count()`**（10 个 store for library，1 个 for notes/tasks）——不是零接触 IDB，但不再读记录、不再上传、不再拍快照、不再写 manifest。
3. **重新迁移会按 id 合并**：若旧库指纹变化触发重迁，旧库里仍存在但服务端已被删除的记录会被重新补上（与 5.2d 之前 library 每次启动 merge 的行为一致；指纹门控后只在旧库变化时发生）。notes/tasks 从「服务端非空就跳过」改为同样的按 id 合并语义。
4. **notes/tasks 旧库迁移写入改为 `/batch`（put ops）**（不再用 `migration/import` 整集合替换）：避免覆盖服务端已有数据；`manifest.migrations[]` 导入日志不再记录旧库合并（由 `migration` 完成标记追踪）。
5. **`chunks` 的服务端校验**：complete 只核对 9 个集合 + books 的 count；chunks 由客户端 verify 回读本次上传的 index 非空（旧逻辑对已有非空索引的书不动，视为已迁移）。
6. **快照保留**：`backups/pre-migration-*.zip` 不参与 `pruneBackups`（只淘汰 `backup-*.zip`），会累积；每个模块首次/重迁各拍一份（三模块首启 3 份）。可手动清理 backups/。
7. **`summaryStats()` 的 books 仍数 IndexedDB**（5.2d 已记录，既有口径，`_probe81` ⑤ 固定）——未改。
8. `_probe79` ⑥ 是本轮唯一修改的探针断言（见 §6.3）；`_probe81` 的 3 个 Stage 5 旧边界 FAIL、`_probe16`/`_probe28`/`_probe67` 等既有探针问题未动。
9. `tools/check-build.mjs` 的动态 import 扫描会把注释里的 `import('...?query')` 当真实 import 检查——写注释时避免字面形式（本轮踩到一次，已改）。

---

## 8. 阶段 5 完成情况

| 任务 | 状态 |
|---|---|
| 5.1 study 纯函数单测 + Web Worker 评估 | ✅ |
| 5.2a 拆 `reader.js` | ✅ |
| 5.2b 拆 `notes/index.js` | ✅ |
| 5.2c 拆 `library/state.js` | ✅ |
| 5.2d 拆 `lib/storage.js` | ✅ |
| 5.2e 拆 `dataApi.js` | ✅ |
| 5.3 修复 `storage.js` 迁移注释漂移 | ✅ |
| 5.4 迁移完成标记 | ✅（本轮） |

阶段 5 验收标准：
- `library/study/` 核心纯函数具备可复现单元测试 ✅（5.1）
- 代码职责更清晰，模块导入关系清晰 ✅（5.2a–e；各拆分模块 0 循环依赖）
- 所有原有功能正常 ✅（每步 `npm run check` + 探针回归；测试 1905 → 1982，30 文件）
- 迁移版本可追踪 ✅（`migrationVersion: 1` / `completedAt` / `legacySource` + 逐模块 fingerprint）
- 正常启动不再无意义地重复执行已完成迁移 ✅（manifest + count() 指纹；completed 且未变直接跳过）

**下一步**：阶段 5 已收尾；可进入工程优化任务书 **阶段 6（ZIP 安全/可靠性增强）** 或用户指定其它任务（逐项确认后开始）。

---

## 9. Git

- 独立提交（本轮 5.4）：`feat(phase-5.4): 迁移完成标记（migrationVersion/completedAt/legacySource + 快照/中断恢复/指纹校验）`
- 提交范围：`dataApi/migrationMarker.js`（新）、`dataApi/router.js`、`dataApi.js`、`assets/js/lib/migrationMarker.js`（新）、`assets/js/lib/storage.js`、`assets/js/lib/storage/idbCore.js`、`assets/js/lib/storage/migrateFromIdb.js`、`assets/js/lib/storage/serverAdapter.js`、`assets/js/lib/storage/facade.js`（删）、`assets/js/lib/noteStore.js`、`assets/js/views/tasks/taskStore.js`、`tools/migrationMarker.test.mjs`（新）、`tools/run-tests.mjs`、`tools/batchClient.test.mjs`、`tools/probes/_probe79.js`、`tools/probes/_probe86.{html,js}`（新）、`docs/PHASE-5-4-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
