# 阶段 5 · 小任务 5.2d + 5.3 报告：拆分 `lib/storage.js` + 修复迁移注释漂移

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 5 · 任务 5.2「拆分大型 JavaScript 文件」第 4 个拆分小任务（`lib/storage.js`）+ 任务 5.3「修复 storage.js 迁移注释漂移」
> 前置：阶段 0–4、5.1、5.2a、5.2b、5.2c 完成（进入本轮前 HEAD `beee402`）
> 本轮按用户要求「5.2d + 5.3 一起做」；剩余：`5.2e`（`dataApi.js`）、`5.4`（迁移完成标记）待逐项确认。
> 数据安全：测试 / 探针均用 `os.tmpdir()` 临时数据目录（`MW_DATA_DIR`）与临时浏览器 profile，跑完清理；未触碰项目 `data/`、`.desktop-userdata/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 拆分前 | `assets/js/lib/storage.js` **989 行**：IndexedDB 底层 + 卡片查询/聚合 + `IndexedDBAdapter` + 服务端 HTTP 小工具 + 旧库接管迁移 + `ServerAdapter` + 备份导出/导入 + 适配器选择/facade 全在一个文件 |
| 拆分后 | `lib/storage.js` = **61 行兼容入口**（只 `export { storage } from './storage/facade.js'` + 完整的当前存储架构与迁移关系说明）；新增 `assets/js/lib/storage/` **8 个模块**：`idbCore`（227）/ `idbCards`（166）/ `idbAdapter`（107）/ `serverClient`（136）/ `migrateFromIdb`（100）/ `serverAdapter`（212）/ `backupIO`（115）/ `facade`（47）；合计 1171 行（原 989，+182 行来自文件头职责/架构注释与 import/export） |
| 公开接口 | **完全不变**：`lib/storage.js` 仍只导出 `{ storage }`；`storage` 方法集合仍由 `IndexedDBAdapter` 方法名自动生成（30 个业务方法 + `closeIdb` / `activeAdapter`）；`tools/batchClient.test.mjs` 直接 import 本路径、`cacheRegistryWiring.test.mjs` / `backupRedaction.test.mjs` 整文件 mock 本路径——全部零改动通过 |
| 循环依赖 | **0**（模块图见 §3.3；脚本验证 `cycles: none`） |
| 状态所有权 | `dbPromise` + `cache`（IDB 写缓存）收在 `idbCore.js` 唯一一份；`activePromise` 在 `facade.js` 唯一一份；`idbCards` / `backupIO` / `migrateFromIdb` / `serverClient` 无模块级可变状态；`ServerAdapter` / `IndexedDBAdapter` 无状态对象（仍用 `this` 的方法只有 `countDueCards` / `countDueCardsByBook`，经 facade `a[m](...args)` 调用保持 `this` 绑定） |
| 5.3 注释漂移 | 修正 5 类过期/不准确注释：① 头部「Stage 5 后的结构 / books 与 chunks 仍走 IndexedDB / ServerAdapter 转调 IndexedDBAdapter / 属 Stage 6 范围」；②「服务端适配器（数据迁移 Stage 5）覆盖 8 个小集合。books / chunks 仍然转调 IndexedDBAdapter」；③ `SERVER_COLLECTIONS`「必须与 dataApi COLLECTIONS.library 对得上」；④「备份：完整备份（Stage 6 补全）」；⑤ `summaryStats` 的 books 口径说明。并在 `storage.js` 入口 + `migrateFromIdb.js` 头部重写「当前存储架构 / 旧 IndexedDB ↔ 本地服务迁移关系」（Stage 0–7 已完成；books/chunks 自 Stage 6 起也走服务端；接管按 id 合并；回滚/释放/备份语义；`init()` 每次加载都会跑 → 5.4 待办） |
| 行为变化 | **无**：5 个迁移/存储相关探针在「拆分前基线 `beee402` 干净导出」与「拆分后」各跑一遍，输出逐字一致（82=34/0、84=15/0、75=39/0、71=16/0；81=37/3 —— 3 个 FAIL 两边完全相同，是 `_probe81` 自身 Stage 5 旧边界断言已过时，非本轮引入） |
| 测试 | `npm run check` 全绿：lint **292** 文件 0 失败；contracts **102**；build:check **27**；**29 个测试文件 / 1905 通过 / 0 失败**；`batchClient` 70、`cacheRegistryWiring` 36、`backupRedaction` 40 全过（均未改一行） |
| 新增运行时依赖 | 无（全部相对 ESM 模块；零第三方库） |

---

## 2. 拆分前后结构对照

### 2.1 模块地图（`assets/js/lib/storage/`）

| 模块 | 行数 | 职责（单一） | 导出 | 依赖 |
|---|---:|---|---|---|
| `idbCore.js`（新增） | 227 | **IndexedDB 底层**：`DB_NAME/DB_VERSION/STORES`、`openDB`（v2 升级，只补缺失 store）、`tx`、`cache`（写缓存）、`put/del/get`、`withTimeout/readAll/allBy/all`（超时重试 + 缓存合并）、`dueCards/countDue`（due 索引游标）、`closeIdb` | `STORES`, `cache`, `openDB`, `tx`, `put`, `del`, `get`, `all`, `allBy`, `dueCards`, `countDue`, `withTimeout`, `isUpgradeError`, `closeIdb` | 无 |
| `idbCards.js`（新增） | 166 | **IDB 卡片专用**：`cardsByBook`（按书聚合：total/due/mastered/paused/lastReviewedAt，一次遍历）、`dueCardsByBook`、`countDueByBook`、`setCardsStateBulk`（单事务批量改 state，提交后回填缓存）、`getCardsBulk`（单事务多 get + 缓存合并） | `cardsByBook`, `dueCardsByBook`, `countDueByBook`, `setCardsStateBulk`, `getCardsBulk` | `idbCore` |
| `idbAdapter.js`（新增） | 107 | **IndexedDBAdapter**：`name:'idb'` + 30 个业务方法（books/annotations/bookmarks/sessions/skills/chunks/cards/reviewLogs/studySessions/meta + 卡片查询/批量 + `summaryStats`）；`exportAll/importAll` 指向 `backupIO` | `IndexedDBAdapter` | `idbCore`, `idbCards`, `backupIO` |
| `serverClient.js`（新增） | 136 | **服务端 HTTP 客户端 + 集合读写小工具**：`SERVER_COLLECTIONS`（8 个普通集合）、`token`（私有）、`request`、`requestRaw`、`colUrl`、`assetUrl`、`withToken`、`stripToken`、`extOf`、`fetchBlob`、`listAll`（分页读全量）、`countCol`、`putCol`、`delCol`、`byIds`（40 个一段）、`importInBatches`（1000 一批，空数组也发空批） | 同左（除 token） | 无 |
| `migrateFromIdb.js`（新增） | 100 | **旧 IndexedDB → 服务端首次接管**：`migrateBooksFromIdb`（按 id 合并；Blob 先上传再写元数据）、`migrateCollectionFromIdb`（8 集合按 id 合并）、`migrateChunksFromIdb`（按书判断、整本 PUT index）、`migrateAll`（books → 8 集合 → chunks） | `migrateBooksFromIdb`, `migrateCollectionFromIdb`, `migrateChunksFromIdb`, `migrateAll` | `idbCore`, `serverClient` |
| `serverAdapter.js`（新增） | 212 | **ServerAdapter**：`init()` → `migrateAll()`；books/chunks（`listBooks` 封面补 token、`getBook` 取回 Blob 包 File、`putBook` 先传文件再写元数据、`deleteBook` 级联删文件/封面/索引、`listChunks/putChunks/clearChunks`）；8 集合 + 卡片查询/批量 + `summaryStats`；`exportAll/importAll` 指向 `backupIO` | `ServerAdapter` | `serverClient`, `migrateFromIdb`, `idbCards`, `idbAdapter`, `backupIO` |
| `backupIO.js`（新增） | 115 | **全量备份导出 / 导入（统一信封）**：`exportIdbAll` / `importIdbAll`（单事务）/ `exportServerAll`（books 取 Blob + chunks 平铺）/ `importServerAll`（先传 Blob 再 migration/import 分批 + chunks 按书 PUT） | 同左 4 个 | `idbCore`, `serverClient` |
| `facade.js`（新增） | 47 | **适配器选择 + 对外门面**：`pickAdapter()`（探针页/idb 模式 → IDB；否则 `ServerAdapter.init()` → `setDataMode('server')`，失败回退 IDB）、按 `IndexedDBAdapter` 方法名生成 `storage`、`storage.closeIdb`、`storage.activeAdapter` | `storage` | `runtimeMode`, `idbCore`, `idbAdapter`, `serverAdapter` |
| `../storage.js`（改写） | 61 | **兼容入口 + 当前存储架构 / 迁移关系说明**（5.3 重写）；只 `export { storage } from './storage/facade.js'` | `storage` | `./storage/facade.js` |

> 行数按含空行的文件行数（node 计）。任务书建议的「适配器 / 集合 / 迁移 / 导出」四块对应：`idbAdapter + serverAdapter`（适配器）、`idbCore + idbCards + serverClient`（底层与集合读写）、`migrateFromIdb`（迁移）、`backupIO`（导出/导入）、`facade`（选择与门面）。

### 2.2 每个原声明/函数的去向

- 常量/底层：`DB_NAME/DB_VERSION/STORES/STORE_INDEXES`、`dbPromise`、`cache`、`makeUpgradeError/isUpgradeError/ensureStore/upgrade/openDB/tx/readDisk/put/del/get/withTimeout/readAll/allBy/all/readDueRange/dueCards/countDue` → `idbCore.js`；`closeIdb`（原 `storage.closeIdb` 闭包）也收在 `idbCore.js`。
- 卡片：`MASTERED_INTERVAL/isMasteredCard/cardsByBook/dueCardsByBook/countDueByBook/setCardsStateBulk/readCardsByIds/getCardsBulk` → `idbCards.js`。
- `IndexedDBAdapter` → `idbAdapter.js`（`exportAll/importAll` 改指 `backupIO` 的函数）。
- 服务端工具：`SERVER_COLLECTIONS/token/request/colUrl/assetUrl/withToken/stripToken/extOf/requestRaw/fetchBlob/importInBatches/listAll/countCol/putCol/delCol/byIds` → `serverClient.js`。
- 迁移：`migrateBooksFromIdb/migrateCollectionFromIdb/migrateChunksFromIdb` → `migrateFromIdb.js`；`ServerAdapter.init()` 改为 `return migrateAll();`。
- `ServerAdapter` → `serverAdapter.js`（`exportAll/importAll` 改指 `backupIO` 的函数）。
- `IndexedDBAdapter.exportAll/importAll` 与 `ServerAdapter.exportAll/importAll` 的 4 个函数体 → `backupIO.js`（`exportIdbAll/importIdbAll/exportServerAll/importServerAll`）。
- `activePromise/pickAdapter/METHODS/storage/storage.closeIdb/storage.activeAdapter` → `facade.js`。

---

## 3. 状态所有权 / 生命周期 / 依赖

### 3.1 模块级状态（唯一一份）

| 状态 | 位置 | 说明 |
|---|---|---|
| `dbPromise` | `idbCore.js` 模块私有 `let` | IDB 连接 Promise；`closeIdb()` 关闭并置 null（原 `storage.closeIdb` 的行为逐字保留） |
| `cache`（`Map`） | `idbCore.js` 导出 `cache` | IDB 写缓存：`put` 立即写缓存 + 后台落盘；`allBy`/`get`/`getCardsBulk`/`dueCards` 读时合并；`importIdbAll` 清空 |
| `activePromise` | `facade.js` 模块私有 `let` | 适配器选择只做一次（首次 `pickAdapter()` 后缓存） |
| `token` | `serverClient.js` 私有函数 | 每次从 `<meta name="wb-token">` 读（不缓存，令牌刷新自动生效） |
| `MASTERED_INTERVAL` | `idbCards.js` 私有常量 | 与 `cardManage.js` 同值（21），注释保留「两处需同步」提醒 |

- 没有把任何缓存/状态复制到多个模块；`storage` 仍是同一对象引用；`IndexedDBAdapter` / `ServerAdapter` 仍是无状态对象（方法用 `this` 的 `countDueCards` / `countDueCardsByBook` 经 facade `a[m](...args)` 调用，`this` 绑定不变）。
- `window.dispatchEvent(new CustomEvent('wb:chunks-changed', …))` 的 4 处（IDB `putChunks/clearChunks`、Server `putChunks/clearChunks`）逐字保留在各自适配器。

### 3.2 生命周期 / 兼容点

- 入口：`lib/storage.js` → `./storage/facade.js`；`facade.js` import `idbAdapter.js` / `serverAdapter.js` / `idbCore.js` / `runtimeMode.js`，与拆分前同一次模块求值完成全部注册（`IndexedDBAdapter` 方法名枚举生成 `storage` 方法集合；`storage.closeIdb` / `storage.activeAdapter` 属性照旧）。
- `pickAdapter()` 首次调用行为不变：探针页（`location.pathname` 含 `/tools/probes/`）或 `mw.data.mode==='idb'` → `IndexedDBAdapter`；否则 `ServerAdapter.init()`（= `migrateAll`）→ `setDataMode('server')` → `ServerAdapter`；异常 → `console.warn` + 回退 `IndexedDBAdapter`。
- `ServerAdapter.init()` 仍是每次页面加载首次 `pickAdapter()` 时执行（幂等按 id 合并；未引入完成标记——留给 5.4）。
- 测试/探针兼容点：`tools/batchClient.test.mjs` 直接 `import('assets/js/lib/storage.js')` 真实加载（内存假后端）→ 70 条全过；`tools/cacheRegistryWiring.test.mjs`（`registerHooks` 整文件 mock `storage.js`）→ 36 条全过；`tools/backupRedaction.test.mjs` 同样 mock → 40 条全过。

### 3.3 为什么没有循环依赖

脚本按实际 `import/export … from` 解析 `lib/storage/*.js`：

```
idbCore.js        → （无）
serverClient.js   → （无）
idbCards.js       → idbCore
backupIO.js       → idbCore, serverClient
idbAdapter.js     → idbCore, idbCards, backupIO
migrateFromIdb.js → idbCore, serverClient
serverAdapter.js  → serverClient, migrateFromIdb, idbCards, idbAdapter, backupIO
facade.js         → runtimeMode(../), idbCore, idbAdapter, serverAdapter
storage.js        → storage/facade
cycles: none
```

`backupIO` 被两个适配器共用但不反向 import 适配器；`migrateFromIdb` 只用 `idbCore.all` + `serverClient`；`serverAdapter` 对 `idbAdapter` 的唯一依赖是 `summaryStats` 里 `IndexedDBAdapter.summaryStats()`（原实现如此）。

---

## 4. 5.3：迁移注释漂移修复明细

### 4.1 发现的过期/不准确注释（均已在拆分后的模块里改写）

| 原位置（原 `storage.js`） | 原文（摘要） | 与代码现状的矛盾 | 现在 |
|---|---|---|---|
| 1–16 行 文件头 | 「── 数据迁移 Stage 5 后的结构 ── … 本阶段只把 8 个小集合搬到服务端；**books 与 chunks 仍走 IndexedDB**，因为它们的 file/cover/chunks 是 Blob 或大对象，属 Stage 6 范围。所以 ServerAdapter 里 listBooks/putBook/listChunks 等是**转调 IndexedDBAdapter** 的。」 | Stage 6 后 `ServerAdapter` 自己实现 `listBooks/getBook/putBook/deleteBook/listChunks/putChunks/clearChunks`，`init()` 也迁移 books/chunks；数据布局已含 books 元数据 + 二进制文件 + 按书拆的 index 文件 | `storage.js` 入口重写为「当前存储架构（Stage 0–7 已完成）」+「旧 IndexedDB ↔ 本地服务迁移关系」+ 模块地图（§4.2） |
| 512–514 行 服务端适配器段头 | 「服务端适配器（数据迁移 Stage 5）覆盖 8 个小集合。books / chunks 仍然转调 IndexedDBAdapter——它们的大对象迁移是 Stage 6 的事，现在混进来只会把『哪份数据在哪』搞乱。」 | 同上（Stage 6 已完成） | `serverAdapter.js` 头改为当前布局说明（8 集合 → collections/*.json；books 元数据 + 二进制 + index；Stage 6 起 books/chunks 走服务端；唯一用 IDB 的是 `summaryStats` 的 books 计数） |
| 516–517 行 `SERVER_COLLECTIONS` | 「搬到服务端的集合清单。顺序无关，但必须与 dataApi 的 COLLECTIONS.library 对得上。」 | `COLLECTIONS.library` 还含 `books`（单独处理，不在数组里）；「对得上」易误读 | `serverClient.js`：明确「8 个普通集合；books 不在此列（单独处理）；dataApi COLLECTIONS.library = { books + 这 8 个 }」 |
| 894 行 `ServerAdapter.exportAll` | 「备份：完整备份（Stage 6 补全）。」 | Stage 6 已完成，不再是「待补全」 | `serverAdapter.js`：「完整备份：books 的二进制取成 Blob、chunks 拼回平铺数组（实现见 backupIO.js）」 |
| 885 行 `ServerAdapter.summaryStats` | 「首页汇总：books 仍数 IndexedDB，其余三个走服务端 countOnly（不读整表）。」 | 代码确实如此（`IndexedDBAdapter.summaryStats()` 的 books 计数；`_probe81` ⑤ 固定），但「仍」缺少原因/边界说明 | 改为明确「沿用迁移前口径（`_probe81` ⑤ 固定），其余三个走服务端 countOnly」 |
| 600–664 行 迁移函数 | 原注释只描述各函数「按 id 合并」的原因，没有说明**整体迁移关系 / 何时触发 / 回退 / 旧数据何时释放 / 每次加载都会跑** | 5.3 要求「梳理旧 IndexedDB 与当前本地服务之间的迁移关系」 | `migrateFromIdb.js` 文件头完整写明（§4.2 摘要） |

### 4.2 新的「存储架构 + 迁移关系」说明（写在 `lib/storage.js` 入口与 `migrateFromIdb.js`）

- **当前架构**：`IndexedDBAdapter`（回滚路径/探针默认/旧数据来源）与 `ServerAdapter`（默认）双实现，facade 按 IndexedDBAdapter 方法名自动生成（新增方法两边都要加）；Server 模式数据布局：8 集合 → `data/library/collections/<col>.json`；books 元数据 → `collections/books.json`、文件/封面 → `library/books|covers/<id>.<ext>`（记录只存相对 URL）；全文索引 → `library/index/<bookId>.json`。
- **迁移关系**（Stage 0–7 已完成，`docs/DATA-MIGRATION.md`）：
  - 选路：探针页或 `mw.data.mode='idb'` → IDB；否则首次 `pickAdapter()` → `ServerAdapter.init()` = `migrateAll()`：books（按 id 合并；Blob 先上传再写元数据）→ 8 集合（按 id 合并，只补缺，不用替换语义）→ chunks（按书判断，已有非空索引跳过，否则整本 PUT）。
  - 成功 → `setDataMode('server')`；失败 → `console.warn` 回退 IDB（不写 mode，下次加载再试）。
  - 回滚：`mw.data.mode='idb'` → 之后走 IDB；旧 IDB 数据保留到「释放旧数据」（`legacyCleanup.releaseLegacy`：要求 mode=server + 服务端条数 ≥ 浏览器 + 先整库备份 → 关三处 IDB 连接 → 删库 → 清遗留 key）。
  - 备份/恢复：`exportAll()` 统一信封 `{__app:'my-workbench',version:1,exportedAt,tables}`（Server：books 带 Blob、chunks 平铺；IDB：10 store）；`importAll(data)` 是「替换整库」语义，与首次接管的「按 id 合并」不同。
  - 现状/待办：`ServerAdapter.init()` 每次页面加载都会执行一遍扫描（幂等但读旧库）→ **阶段 5.4** 的 migrationVersion/completedAt 标记要解决；notes/tasks 各自的接管逻辑在 `noteStore.js` / `taskStore.js`，5.4 一并梳理。

---

## 5. 改动文件

| 文件 | 变化 |
|---|---|
| `assets/js/lib/storage.js` | 989 行实现 → 61 行兼容入口（`export { storage } from './storage/facade.js'` + 完整存储架构/迁移关系说明/模块地图） |
| `assets/js/lib/storage/idbCore.js`（新增） | IndexedDB 底层 + 写缓存 + 到期游标 + `closeIdb` |
| `assets/js/lib/storage/idbCards.js`（新增） | 卡片查询/聚合/批量（`cardsByBook` 等） |
| `assets/js/lib/storage/idbAdapter.js`（新增） | `IndexedDBAdapter` |
| `assets/js/lib/storage/serverClient.js`（新增） | 服务端 HTTP 客户端 + 集合读写小工具 |
| `assets/js/lib/storage/migrateFromIdb.js`（新增） | 旧 IDB → 服务端首次接管（`migrateAll` 等） |
| `assets/js/lib/storage/serverAdapter.js`（新增） | `ServerAdapter` |
| `assets/js/lib/storage/backupIO.js`（新增） | 两种适配器的 `exportAll` / `importAll` |
| `assets/js/lib/storage/facade.js`（新增） | `pickAdapter` + `storage` facade + `closeIdb` / `activeAdapter` |
| `docs/PHASE-5-2D-REPORT-20261226.md`（新增） | 本报告 |
| `docs/HANDOFF-20261226.md` | 更新到「5.2d + 5.3 完成」状态（HEAD/基线/剩余/模块地图） |
| `README.md` | 文档索引 + 目录树/架构说明补 storage 拆分与当前迁移关系 |

未改：`noteStore.js`、`taskStore.js`、`legacyCleanup.js`、`runtimeMode.js`、`dataApi.js`、`server.js`、`dataStore.js`、所有测试文件（0 行改动）、所有探针文件、CSS / 数据格式 / HTTP 契约。

---

## 6. 验证（实际执行）

### 6.1 `npm run check`

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **292** 个文件，0 个失败（PASS；原 284 + 新增 8 个 storage 模块） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS；292 个文件全部相对 import 可解析） |
| `npm test` | **29 个测试文件 / 1905 通过 / 0 失败**（PASS；未改任何测试文件） |
| `node tools/batchClient.test.mjs` | 70 passed / 0 failed（真实加载 `lib/storage.js` + 内存假后端） |
| `node tools/cacheRegistryWiring.test.mjs` | 36 passed / 0 failed（整文件 mock `lib/storage.js`） |
| `node tools/backupRedaction.test.mjs` | 40 passed / 0 failed（整文件 mock `lib/storage.js`） |

### 6.2 浏览器探针：拆分前后逐项对照

方法：`git archive beee402`（拆分前）导出到 `os.tmpdir()`；分别起临时 `MW_DATA_DIR` 的 server（随机端口）+ Edge 159 headless，用 `tools/cdp-run.js` 跑同一探针；每次结束杀进程、删临时目录与 `_cdp_*` profile；`PROBE_TIMEOUT=60000`（`_probe71` 未设 `__probeDone`）。

| 探针 | 覆盖的拆分模块 | 拆分后 | 拆分前基线 `beee402` | 判定 |
|---|---|---|---|---|
| `_probe81` 图书馆小集合走服务端（Stage 5 历史探针） | idbCore/idbCards/idbAdapter/serverClient/serverAdapter/facade | `RESULT pass=37 fail=3`：`FAIL[server-books-untouched]=1`、`FAIL[server-index-untouched]`、`FAIL[exportAll-partial-flag]` | **完全相同 `pass=37 fail=3`** | ⚠️ 既有问题，无回归（见下） |
| `_probe82` 书籍与索引走服务端（Stage 6） | serverAdapter/backupIO/serverClient/idbCore/migrate | `RESULT pass=34 fail=0` | `RESULT pass=34 fail=0` | ✅ 一致 |
| `_probe84` 释放旧数据（Stage 7） | facade/idbCore/legacyCleanup | `RESULT pass=15 fail=0` | `RESULT pass=15 fail=0` | ✅ 一致 |
| `_probe75` P0 备份端到端 | backupIO + 两个适配器 + serverAdapter | `RESULT pass=39 fail=0`（`LIB tables=books:1,annotations:1,…,studySessions:1`） | 完全相同 | ✅ 一致 |
| `_probe71` 首页汇总 | facade/两个适配器/summaryStats | `RESULT pass=16 fail=0`（`图书馆:2 本 | 随手记:2 条 | 任务管理:1 项`） | 完全相同 | ✅ 一致 |

- **关于 `_probe81` 的 3 个 FAIL**：`_probe81` 是数据迁移 Stage 5 时期的历史探针，其 ⑥⑦ 断言写的是 Stage 5 的边界（「books/chunks 仍在 IndexedDB」「exportAll 带 `__partial` 标记」）——Stage 6 已把 books/chunks 迁到服务端、`exportAll` 改为完整备份（无 `__partial`），因此这三条断言在当前代码上**本来就失败**（拆分前基线 `beee402` 完全一样）。本轮按「不改探针/测试」处理，已如实记录；如需清理可另开小任务更新该探针的 ⑥⑦ 断言。
- 清理：所有探针的临时 `MW_DATA_DIR`、`_cdp_*` profile 已删；`os.tmpdir()` 无 `mw-probe5-*` / `mw-baseline-storage` 残留；无遗留探针 server / Edge 进程。
- 结论：**5 个迁移/存储探针拆分前后输出逐字一致，无回归**。

---

## 7. 行为变化 / 兼容性

- **公开接口零变化**：`lib/storage.js` 唯一导出 `storage`；方法集合与顺序（由 `IndexedDBAdapter` 对象字面量键序生成）不变；`storage.closeIdb` / `storage.activeAdapter` 属性保持。
- 所有 `import { storage } from '…/lib/storage.js'`（全仓库 ~20 处 + 探针）零改动；`tools/batchClient.test.mjs` 真实加载路径、`cacheRegistryWiring` / `backupRedaction` 的 mock 路径均保持有效。
- 所有函数体逐字搬移（仅 `ServerAdapter.init()` 改为 `return migrateAll()`——原函数体即 3 行调用顺序，`migrateAll` 逐行等价；`exportAll/importAll` 由对象方法改为函数引用，均不使用 `this`）。
- 未改任何持久化数据 / IndexedDB schema / 迁移语义 / 备份格式 / HTTP 契约。

---

## 8. 已知限制 / 观察

1. **`_probe81` 的 3 个 FAIL 是探针过时**（Stage 5 边界 vs Stage 6 现状），基线相同；本轮未改探针。
2. `ServerAdapter.summaryStats()` 的 `books` 仍数 IndexedDB（`_probe81` ⑤ 固定的既有口径）；未改行为，仅在注释中写清。
3. `ServerAdapter.init()` 每次页面加载都会扫描一遍旧 IndexedDB（幂等按 id 合并）；**迁移完成标记 / 跳过已完成扫描**是 5.4 的待办。
4. 本轮未新增单测（storage 层有 `batchClient` 70 + `cacheRegistryWiring` 36 + `backupRedaction` 40 + 5 个真实探针作回归）；`dataStore`/`dataApi` 等服务端测试未受影响。
5. `noteStore.js` / `taskStore.js` 的双适配器与迁移逻辑未拆（不在 5.2d 范围）；5.4 需要一并梳理它们与 `mw.data.mode` / 完成标记的关系。
6. `idbCore.js` 的 `DB_NAME`/`DB_VERSION` 仍导出（供 `backupIO`/`idbAdapter`/探针可能使用）；`STORES` 的导出也保留。
7. `lib/storage.js` 入口现在主要是架构说明（61 行），改存储行为前先读它 + `migrateFromIdb.js` 头部的迁移关系说明。

---

## 9. 下一步（等用户确认）

阶段 5 剩余：
1. **5.2e** 拆 `dataApi.js`（~850 行，CJS → 路由 / 校验 / 备份恢复 / 设置 / 二进制；保持 `handle`、`HttpError`、`gate`、`_restoreHooks`、`invalidateAllCollectionCaches`、`releaseRepository`、`COLLECTIONS`、`SETTINGS_SCOPES` 导出与 `server.js` 调用不变；`dataApi.test` 111 / `dataConcurrency` 56 / `restoreTransaction` 138 / `collectionQuery` 71 等依赖内部行为与故障注入）
2. **5.4** 迁移完成标记（`migrationVersion` / `completedAt` / 可重入 / 快照 / 中断恢复 / 启动不重复扫描；涉及 `storage.js`、`noteStore.js`、`taskStore.js`、`server.js`、`dataApi.js`、`manifest.json`）
3. 阶段 5 收尾验收 + 更新交接文档

---

## 10. Git

- 独立提交（本轮 5.2d + 5.3）：`refactor(phase-5.2d): 拆分 lib/storage.js（8 个职责模块 + 兼容入口）+ 修复迁移注释漂移（5.3）`
- 提交范围：`assets/js/lib/storage.js`、`assets/js/lib/storage/{idbCore,idbCards,idbAdapter,serverClient,migrateFromIdb,serverAdapter,backupIO,facade}.js`（8 个新增）、`docs/PHASE-5-2D-REPORT-20261226.md`、`docs/HANDOFF-20261226.md`、`README.md`。
- 本轮开始前另有独立 docs 提交 `beee402`：`docs(handoff): 新会话窗口交接文档（2026-12-26，阶段 5.2c 完成时）`（`docs/HANDOFF-20261226.md` + 旧交接标记 + README）。
