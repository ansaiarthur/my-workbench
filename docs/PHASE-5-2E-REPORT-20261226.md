# 阶段 5 · 小任务 5.2e 报告：拆分 `dataApi.js`（850 行 → 入口 53 行 + 10 个职责模块）

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.2「拆分大型 JavaScript 文件」第 5 个（最后一个）拆分小任务（`dataApi.js`）
> 前置：阶段 0–4、5.1、5.2a、5.2b、5.2c、5.2d + 5.3 完成（进入本轮前 HEAD `256292a`）
> 本轮只拆 `dataApi.js`（CJS）；剩余 **5.4**（迁移完成标记）待用户确认。
> 数据安全：测试 / 探针均用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`）与临时浏览器 profile，跑完清理；未触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 拆分前 | `dataApi.js` **850 行**（CJS）：共享队列/闸门/仓库上下文 + HttpError/路径校验/二进制工具 + 设置 + 集合/批量 + 二进制/索引/字体 + 迁移导入 + 备份 + 恢复 + 路由全在一个文件 |
| 拆分后 | `dataApi.js` = **53 行兼容入口**（`require` 并 re-export 原 8 个导出 + 模块地图/设计说明）；新增 `dataApi/` **10 个 CJS 模块**：`shared`（91）/ `http`（201）/ `settings`（92）/ `manifest`（30）/ `collections`（158）/ `migration`（97）/ `binary`（88）/ `backup`（81）/ `restore`（60）/ `router`（81）；合计 1032 行（原 850，+182 行来自文件头职责说明与 require/export） |
| 公开接口 | **完全不变**：`module.exports = { handle, HttpError, COLLECTIONS, SETTINGS_SCOPES, gate, _restoreHooks, invalidateAllCollectionCaches, releaseRepository }`；`server.js`、`tools/perf-storage.js`、`tools/restoreTransaction.test.mjs` 的 require / 用法零改动 |
| 循环依赖 | **0**（`dataApi/*.js` 模块图见 §3.3；脚本验证 `cycles: none`） |
| 状态所有权 | 进程级单例全部只在 `shared.js` 声明一次：`writeQueue`、`dataGate`、`_restoreHooks`、`repositories`（Map）、`MANIFEST_QUEUE_KEY`、`COLLECTIONS`、`SETTINGS_SCOPES`、`KEEP_BACKUPS`、`MAX_BATCH_OPS`；`MIGRATION_BUFFERS` 在 `migration.js` 唯一一份；`_restoreHooks` 从 `dataApi.js` 导出与 `restore.js` 使用**同一对象引用** |
| 行为变化 | **无**：7 个 dataApi 相关探针在「拆分前基线 `256292a` 干净导出」与「拆分后」各跑一遍，输出逐字一致（78=15/0、80=28/0、82=34/0、75=39/0、84=15/0、71=16/0；81=37/3 的 3 个 FAIL 两边相同，为 `_probe81` 自身 Stage 5 旧边界断言过时） |
| 测试 | `npm run check` 全绿：lint **302** 文件 0 失败（原 292 + 10 个新模块，`tools/check-syntax.mjs` 扫描范围补上 `dataApi/`）；contracts **102**；build:check **27**；**29 个测试文件 / 1905 通过 / 0 失败**；`dataApi` 111、`dataConcurrency` 56、`restoreTransaction` 138、`collectionQuery` 71 全过（均未改测试） |
| 新增运行时依赖 | 无（全部 Node 内置 + 现有项目模块；零第三方库） |

---

## 2. 拆分前后结构对照

### 2.1 模块地图（`dataApi/`，全部 CJS）

| 模块 | 行数 | 职责（单一） | 导出 | 依赖 |
|---|---:|---|---|---|
| `shared.js`（新增） | 91 | **共享数据层上下文**：`SETTINGS_SCOPES`、`COLLECTIONS`、`KEEP_BACKUPS`、`MAX_BATCH_OPS`、`writeQueue`、`dataGate`、`_restoreHooks`、`MANIFEST_QUEUE_KEY`、`repositoryFor`、`invalidateAllCollectionCaches`、`releaseRepository`、`waitForAllWritesIdle` | 同左 | `../dataWriteQueue.js`、`../collectionRepository.js`、`../dataGate.js` |
| `http.js`（新增） | 201 | **通用 HTTP 工具与校验**：`HttpError`、`safeSegment`、`safeExt`、`fileStatOrNull`、`resolveBinary`、`unlinkFileAt`、`deleteFileIfExists`、`deleteBinaryAll`、`parseRange`、`sendBinary`、`MIME`、`FONT_EXTS`、`MAX_RAW_BODY`、`readRawBody` | 同左 | `../dataStore.js` |
| `settings.js`（新增） | 92 | **设置接口 + 版本冲突**：`settingsPath`、`SETTINGS_REV_HEADER`、`SETTINGS_EMPTY_REV`、`settingsRevOf`、`readSettingsState`、`handleSettings`（GET/PUT，409 `SETTINGS_CONFLICT`） | 同左 | `http`、`shared`、`../dataStore.js` |
| `manifest.js`（新增） | 30 | **manifest + 集合计数**：`collectCounts`（`repository.count()`）、`getManifest` | 同左 | `shared`、`../dataStore.js` |
| `collections.js`（新增） | 158 | **集合读写 + 批量**：`handleCollection`（GET 查询 → `parseCollectionQuery` + `repository.query`；PUT/DELETE 单条；`/batch` 分派）、`handleCollectionBatch`、`normalizeBatchOp`、`applyBatchOps`、`isPlainObject` | 同左 | `http`、`shared`、`../collectionQuery.js` |
| `migration.js`（新增） | 97 | **迁移导入 / 校验**：`MIGRATION_BUFFERS`、`logMigration`（`writeQueue` 的 `file:manifest.json` key）、`handleMigrationImport`（分批暂存 → 最后一批 `replaceAll`）、`handleMigrationVerify` | 同左 | `http`、`shared`、`manifest`、`../dataStore.js` |
| `binary.js`（新增） | 88 | **二进制 / 索引 / 字体**：`handleBookBinary`（file/cover，Range）、`handleIndex`（`library/index/<bookId>.json`）、`handleFonts`（`library/fonts/<name>`） | 同左 | `http`、`../dataStore.js` |
| `backup.js`（新增） | 81 | **备份**：`stamp`、`handleBackup`（zipDirectory 跳过锁与 backups；默认脱敏 `redactSecretsWithReport`；`includeSecrets`）、`pruneBackups`（只留最近 `KEEP_BACKUPS` 份 `backup-*.zip`，`pre-restore-*` 不淘汰） | 同左 | `http`、`shared`、`../dataStore.js`、`../dataDirLock.js`（`zipStore`/`dataSecrets` 仍函数内 lazy require） |
| `restore.js`（新增） | 60 | **恢复**：`handleRestore`（zip 上传或 `{file:'backups/…'}` → `dataGate.runExclusive` → `waitForAllWritesIdle` → `restoreEngine.performRestore` → `finally invalidateAllCollectionCaches`；`GATE_BUSY`→409；`isRestoreError`→`HttpError`） | `handleRestore` | `http`、`shared`、`../dataStore.js`（`restoreEngine` 仍函数内 lazy require） |
| `router.js`（新增） | 81 | **路由分发**：`handle(req, res, pathname, ctx)` —— 手写路由表，按「具体 → 通用」匹配；`decodeURIComponent` 畸形转义 → 400；返回 true/false 语义不变 | `handle` | `http`、`shared`、`manifest`、`settings`、`collections`、`backup`、`restore`、`migration`、`binary` |
| `../dataApi.js`（改写） | 53 | **兼容入口 + 模块地图 / 设计说明**：re-export 原 8 个导出（`handle, HttpError, COLLECTIONS, SETTINGS_SCOPES, gate, _restoreHooks, invalidateAllCollectionCaches, releaseRepository`） | 同原 8 个 | `./dataApi/router.js`、`./dataApi/http.js`、`./dataApi/shared.js` |

> 行数按含空行的文件行数（node 计）。任务书建议的「路由 / 校验 / 备份恢复 / 设置 / 二进制」：`router`（路由）、`http` + `collections` + `migration`（校验/集合）、`backup` + `restore`（备份恢复）、`settings`（设置）、`binary`（二进制）；另 `shared`（共享上下文）、`manifest`（manifest/计数）为拆分后自然的支撑模块。

### 2.2 每个原声明/函数的去向

- 上下文：`SETTINGS_SCOPES/COLLECTIONS/KEEP_BACKUPS/MAX_BATCH_OPS/writeQueue/dataGate/_restoreHooks/MANIFEST_QUEUE_KEY/repositories/repositoryFor/invalidateAllCollectionCaches/releaseRepository/waitForAllWritesIdle` → `shared.js`。
- 校验/HTTP：`MIME/FONT_EXTS/HttpError/safeSegment/safeExt/fileStatOrNull/resolveBinary/unlinkFileAt/deleteFileIfExists/deleteBinaryAll/parseRange/sendBinary/MAX_RAW_BODY/readRawBody` → `http.js`。
- 设置：`settingsPath/SETTINGS_REV_HEADER/SETTINGS_EMPTY_REV/settingsRevOf/readSettingsState/handleSettings` → `settings.js`。
- manifest：`collectCounts/getManifest` → `manifest.js`。
- 集合/批量：`handleCollection/isPlainObject/normalizeBatchOp/applyBatchOps/handleCollectionBatch` → `collections.js`。
- 迁移：`MIGRATION_BUFFERS/logMigration/handleMigrationImport/handleMigrationVerify` → `migration.js`。
- 二进制：`handleBookBinary/handleIndex/handleFonts` → `binary.js`。
- 备份：`stamp/handleBackup/pruneBackups` → `backup.js`；恢复：`handleRestore` → `restore.js`。
- 路由：`handle` → `router.js`；`module.exports` → `dataApi.js`。

---

## 3. 状态所有权 / 生命周期 / 依赖（拆分前先梳理）

### 3.1 进程级单例（唯一一份）

| 状态 | 位置 | 说明 |
|---|---|---|
| `writeQueue` | `shared.js` | `createWriteQueue()` 进程内队列；`settings.js`（`file:settings/<scope>`）与 `migration.js`（`file:manifest.json`）共用**同一个**；`waitForAllWritesIdle` 也用它 |
| `dataGate` | `shared.js` | `createDataGate()`；`server.js` 通过 `dataApi.gate.tryEnter()` 使用；`restore.js` 用 `dataGate.runExclusive` |
| `_restoreHooks` | `shared.js` | 空对象；`dataApi.js` 导出的 `_restoreHooks` 与 `restore.js` 传给 `restoreEngine.performRestore` 的是**同一引用** → `restoreTransaction.test.mjs` 的 `dataApi._restoreHooks.afterStagingCreated = …` 仍然生效（138 条全过） |
| `repositories`（Map） | `shared.js` | 每个 dataDir 一个 repository（缓存跨请求共享）；`repositoryFor` / `releaseRepository` / `invalidateAllCollectionCaches` |
| `MIGRATION_BUFFERS`（Map） | `migration.js` | 迁移分批暂存区；key = `module/collection`（与原来同一份逻辑，只此一处） |
| 常量 | `shared.js` | `COLLECTIONS` / `SETTINGS_SCOPES` / `KEEP_BACKUPS` / `MAX_BATCH_OPS` / `MANIFEST_QUEUE_KEY` |

- 没有把任何单例复制到多个模块；`dataApi.js` 只是 re-export 引用。
- `server.js` / `perf-storage.js` 调用 `invalidateAllCollectionCaches()` / `releaseRepository()` 与原来等价。

### 3.2 兼容点（测试 / 故障注入依赖，逐条核对）

- **`dataStore` 属性调用**：所有模块都是 `const dataStore = require('../dataStore.js')` 后按属性调用 `dataStore.atomicWrite / readJson / atomicWriteStream / inDataRoot`（**没有解构函数**）。`dataConcurrency.test.mjs` 与 `restoreTransaction.test.mjs` 通过替换 `dataStore.atomicWrite` 注入故障——仍生效（56 / 138 条全过）。
- **`_restoreHooks` 引用一致**：见 §3.1。
- **lazy require 保持**：`backup.js` 的 `require('../zipStore.js')`、`require('../dataSecrets.js')` 仍在 `handleBackup` 函数体内；`restore.js` 的 `require('../restoreEngine.js')` 仍在 `handleRestore` 函数体内（与拆分前完全相同的求值时机）。
- **`module.exports` 形状不变**：8 个导出名 / 顺序 / 引用类型不变（`gate` 仍是 `dataGate`）。
- **`handle` 返回语义**：已处理 → `true`；非 `/api/data/` 前缀 → `false`；`HttpError` 由 `server.js` 统一转 JSON（`e instanceof dataApi.HttpError` 仍成立——所有模块共用 `http.js` 的同一个 `HttpError` 类）。
- **`COLLECTIONS` 对象引用**：`server.js` 不直接用，但导出仍是 `shared.js` 的同一个 `Set` 对象。

### 3.3 为什么没有循环依赖

脚本按 `require('./x.js')` 解析 `dataApi/*.js`：

```
shared.js      → （无本地依赖）
http.js        → （无本地依赖）
settings.js    → http, shared
manifest.js    → shared
collections.js → http, shared
migration.js   → http, shared, manifest
binary.js      → http
backup.js      → http, shared
restore.js     → http, shared
router.js      → http, shared, manifest, settings, collections, backup, restore, migration, binary
dataApi.js     → dataApi/router, dataApi/http, dataApi/shared
cycles: none
```

`shared` / `http` 是叶子；`router` 只依赖 handler，没有任何 handler 反向 require router 或 entry；`dataApi.js` 只做 re-export。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `dataApi.js` | 850 行实现 → 53 行兼容入口（原 8 个导出不变 + 模块地图/设计说明） |
| `dataApi/shared.js`（新增） | 共享上下文：队列 / 闸门 / hooks / repositories / 常量 |
| `dataApi/http.js`（新增） | HttpError、路径校验、二进制/Range、readRawBody |
| `dataApi/settings.js`（新增） | 设置 GET/PUT + `x-wb-settings-rev` 冲突检测 |
| `dataApi/manifest.js`（新增） | `collectCounts` + `getManifest` |
| `dataApi/collections.js`（新增） | 集合查询 / 单条 PUT·DELETE / `/batch` |
| `dataApi/migration.js`（新增） | 迁移导入 / 校验 |
| `dataApi/binary.js`（新增） | 书籍文件/封面、索引、字体 |
| `dataApi/backup.js`（新增） | 备份 + `pruneBackups` |
| `dataApi/restore.js`（新增） | 恢复（gate + wait + restoreEngine + invalidate） |
| `dataApi/router.js`（新增） | `handle` 路由分发 |
| `tools/check-syntax.mjs` | 扫描范围补上 `dataApi/` 目录（原只扫 `assets/js`、`tools`、`electron`、根 `*.js`，新目录里的 10 个 CJS 模块不会被 lint 到）→ lint 文件数 292 → **302** |
| `docs/PHASE-5-2E-REPORT-20261226.md`（新增） | 本报告 |
| `docs/HANDOFF-20261226.md` | 更新到「5.2e 完成，剩 5.4」 |
| `README.md` | 文档索引 + 目录树 + 架构说明补 dataApi 拆分 |

未改：`server.js`、`dataStore.js`、`collectionRepository.js`、`collectionQuery.js`、`restoreEngine.js`、`dataWriteQueue.js`、`dataGate.js`、`dataDirLock.js`、`dataSecrets.js`、`zipStore.js`、`webFetchGuard.js`、`lib/storage.js` + `lib/storage/*`、所有测试文件（0 行改动）、所有探针文件、CSS / 数据格式 / HTTP 契约。

---

## 5. 验证（实际执行）

### 5.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **302** 个文件，0 个失败（PASS；原 292 + `dataApi/` 10 个新模块，扫描范围已补） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS） |
| `npm test` | **29 个测试文件 / 1905 通过 / 0 失败**（PASS；未改任何测试文件） |
| `node tools/dataApi.test.mjs` | **111 passed, 0 failed** |
| `node tools/dataConcurrency.test.mjs` | **56 passed, 0 failed**（替换 `dataStore.atomicWrite` 注入故障仍生效） |
| `node tools/restoreTransaction.test.mjs` | **138 passed, 0 failed**（`dataApi._restoreHooks` 注入仍生效） |
| `node tools/collectionQuery.test.mjs` | **71 passed, 0 failed** |
| `node tools/perfStorage.test.mjs`（含在 `npm test`） | 119 条全过（`perf-storage.js` require `dataApi.invalidateAllCollectionCaches()` 仍正常） |

### 5.2 浏览器探针：拆分前后逐项对照

方法：`git archive 256292a`（拆分前）导出到 `os.tmpdir()`；分别起临时 `MW_DATA_DIR` 的 server（随机端口）+ Edge 159 headless，用 `tools/cdp-run.js` 跑同一探针；每次结束杀进程、删临时目录与 `_cdp_*` profile；`PROBE_TIMEOUT=60000`（`_probe71` 未设 `__probeDone`）。

| 探针 | 覆盖的拆分模块 | 拆分后 | 拆分前基线 `256292a` | 判定 |
|---|---|---|---|---|
| `_probe78` 设置迁移到服务端（含 409 版本冲突） | settings/router/shared | `RESULT pass=15 fail=0` | `RESULT pass=15 fail=0` | ✅ 一致 |
| `_probe80` 随手记走服务端 | router/collections/migration/batch | `RESULT pass=28 fail=0` | `RESULT pass=28 fail=0` | ✅ 一致 |
| `_probe81` 图书馆小集合走服务端（Stage 5 历史探针） | collections/manifest/migration/settings | `RESULT pass=37 fail=3`（`server-books-untouched` / `server-index-untouched` / `exportAll-partial-flag`） | **完全相同 `pass=37 fail=3`** | ⚠️ 既有问题，无回归 |
| `_probe82` 书籍与索引走服务端（Stage 6） | binary/router/http | `RESULT pass=34 fail=0` | `RESULT pass=34 fail=0` | ✅ 一致 |
| `_probe75` P0 备份端到端 | backup/restore/router | `RESULT pass=39 fail=0`（`LIB tables=books:1,annotations:1,…,studySessions:1`） | 完全相同 | ✅ 一致 |
| `_probe84` 释放旧数据（Stage 7） | manifest/collections | `RESULT pass=15 fail=0` | `RESULT pass=15 fail=0` | ✅ 一致 |
| `_probe71` 首页汇总 | manifest/collections | `RESULT pass=16 fail=0`（`图书馆:2 本 | 随手记:2 条 | 任务管理:1 项`） | 完全相同 | ✅ 一致 |

- `_probe81` 的 3 个 FAIL 为 5.2d 报告中已记录的探针自身过时（Stage 5 旧边界），基线相同，本轮未改探针。
- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；`os.tmpdir()` 无 `mw-probe5-*` / `mw-baseline-dataapi` 残留；无遗留探针 server / Edge 进程。
- 结论：**7 个 dataApi 相关探针拆分前后输出逐字一致，无回归**。

---

## 6. 行为变化 / 兼容性

- **公开接口零变化**：`dataApi.js` 的 8 个导出名/顺序/引用不变；`server.js`、`tools/perf-storage.js`、`tools/restoreTransaction.test.mjs` 的 require 与使用零改动。
- 所有 handler 函数体逐字搬移（只改了 require 与导出）；`HttpError` 类只有一份（`http.js`），`instanceof dataApi.HttpError` 仍成立。
- 进程级单例只有一份（`shared.js`）；`writeQueue` / `dataGate` / `_restoreHooks` 引用一致；`MIGRATION_BUFFERS` 只此一份。
- 未改任何 HTTP 路径/状态码/响应体/请求头/持久化数据/数据布局/备份格式。

---

## 7. 已知限制 / 观察

1. 本轮未新增单测：`dataApi` 111 + `dataConcurrency` 56 + `restoreTransaction` 138 + `collectionQuery` 71 + `perfStorage` 119（含在 `npm test` 1905 内）与 7 个真实探针作回归安全网；测试文件 0 行改动。
2. `tools/check-syntax.mjs` 的扫描范围原本不含根目录子目录（只扫 `assets/js`、`tools`、`electron` 与根 `*.js`）；本轮补上 `dataApi/`，lint 文件数 292 → 302。以后若再新增根级源码目录需同步加进 `check-syntax.mjs`。
3. `tools/check-build.mjs` 的 CJS `require` 存在性检查仍只覆盖 `electron/{main,launch,updater,preload}.js`，不覆盖 `dataApi/`（既有范围，未扩大）；运行时 `dataApi.test` 等会加载全部模块，实际已覆盖。
4. `_probe81` 的 3 个 FAIL 仍是探针过时（与 5.2d 相同，基线一致）；`_probe16` / `_probe28` / `_probe67` 等既有探针问题亦未动。
5. `dataApi.js` 入口从 850 行变成 53 行说明 + re-export；改数据接口前先看入口模块地图，再进对应 `dataApi/*.js`。
6. `manifest.js` 的 `collectCounts` 被 `manifest` 与 `migration` 共用（同属「计数」职责），未再拆更小。

---

## 8. 下一步（等用户确认）

阶段 5 只剩 **5.4：迁移完成标记**：
- 建 `migrationVersion` / `completedAt` / `legacySource`（按当前项目迁移记录定，不照抄示例）；
- 要求：迁移可重复执行且不产生重复数据；**已成功完成的迁移不在每次启动时重复扫描旧库**；迁移中断可识别恢复；迁移完成前保留必要旧数据；迁移前做快照；**不允许仅凭标记忽略尚未迁移的旧数据**；**标记必须在数据迁移和校验成功后写入**；
- 现状：只有 `manifest.migrations[]` / `lastMigration`；无独立 `migrationVersion` / `completedAt`；`lib/storage.js` 的 `ServerAdapter.init()`（`migrateAll`）每次 `pickAdapter()` 都会扫描一遍旧 IndexedDB；`noteStore.js` / `taskStore.js` 也有各自的 IDB→服务端接管逻辑（需一并梳理）；相关：`lib/storage.js` + `lib/storage/*`、`noteStore.js`、`taskStore.js`、`server.js`、`dataApi/*`（manifest/migration）、`dataStore.js`、`manifest.json`、`runtimeMode.js`、`legacyCleanup.js`。

之后：阶段 5 收尾验收（更新交接/README）、再进入阶段 6–9（逐项确认）。

---

## 9. Git

- 独立提交（本轮 5.2e）：`refactor(phase-5.2e): 拆分 dataApi.js（10 个职责模块 + 兼容入口，行为不变）`
- 提交范围：`dataApi.js`、`dataApi/{shared,http,settings,manifest,collections,migration,binary,backup,restore,router}.js`（10 个新增）、`tools/check-syntax.mjs`、`docs/PHASE-5-2E-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
