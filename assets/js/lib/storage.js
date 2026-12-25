/* 图书馆存储层 · 公开入口（阶段 5.2d 拆分后保留的兼容入口；对外只导出 `storage`）
   ════════════════════════════════════════════════════════════════════════════
   一、当前存储架构（2026-12-26 现状，数据迁移 Stage 0–7 已完成）
   ────────────────────────────────────────────────────────────────────────────
   两种实现，对外 facade 的方法签名完全一致（facade 按 IndexedDBAdapter 的方法名自动生成，
   **新增方法必须两个适配器都加**）：

     · IndexedDBAdapter（lib/storage/idbAdapter.js）
         浏览器本地库 `my-workbench`（v2，10 个 store）。**回滚路径**（mw.data.mode='idb'）
         与探针页默认；也是旧数据来源（首次接管时从这里读）。
     · ServerAdapter（lib/storage/serverAdapter.js）—— **默认模式**
         data/ 目录（服务端 JSON 文件）：
           - 8 个普通集合（annotations / bookmarks / sessions / skills / cards /
             reviewLogs / studySessions / meta）→ data/library/collections/<col>.json
           - books 元数据 → data/library/collections/books.json；
             书籍文件 → data/library/books/<id>.<ext>，封面 → data/library/covers/<id>.<ext>；
             记录里只存相对 URL（file/cover），二进制不读进 listBooks。
           - 全文索引 → data/library/index/<bookId>.json（一本书一个文件）
         （books 与 chunks 自数据迁移 Stage 6 起也走服务端——不再是「books/chunks 仍在
          IndexedDB、ServerAdapter 转调 IndexedDBAdapter」的 Stage 5 旧结构。）

   二、旧 IndexedDB ↔ 当前本地服务 的迁移关系（真实逻辑）
   ────────────────────────────────────────────────────────────────────────────
   · 选路（lib/storage/facade.js `pickAdapter()`，每页首次调用缓存结果）：
       - 探针页（/tools/probes/）或 localStorage['mw.data.mode'] === 'idb' → 直接用 IndexedDBAdapter；
       - 否则 → `await ServerAdapter.init()`（= migrateFromIdb.js 的 migrateAll）：
           ① books：按 id 合并（只补服务端没有的）；file/cover 是 Blob 的先 PUT 二进制，再写元数据；
           ② 8 个普通集合：按 id 合并（只补缺，绝不用替换语义覆盖服务端已有记录）；
           ③ chunks：按书判断，服务端已有非空索引就跳过，否则整本 PUT 到 index/<bookId>.json。
         → 成功：`setDataMode('server')`，返回 ServerAdapter；
         → 失败（服务端不可用等）：console.warn 并回退 IndexedDBAdapter（不写 mode，下次加载再试）。
   · 回滚：用户把 mw.data.mode 设为 'idb'（外观设置 → 回滚到浏览器本地库）→ 之后都走 IndexedDBAdapter；
     旧 IndexedDB 数据在「释放旧数据」（legacyCleanup.releaseLegacy，Stage 7）之前一直保留。
   · 释放旧数据（lib/legacyCleanup.js）：要求 mode=server + 服务端每项条数 ≥ 浏览器 + 先整库备份，
     然后关闭三处 IDB 连接（storage.closeIdb / noteStore.closeIdb / taskStore.closeIdb）→ 删库 → 清遗留 key。
   · 备份/恢复（lib/storage/backupIO.js）：`storage.exportAll()` 统一信封
     `{ __app:'my-workbench', version:1, exportedAt, tables }`；Server 模式 books 带 Blob、chunks 拼回平铺数组；
     `storage.importAll(data)` 是「替换整库」语义（与首次接管的「按 id 合并」不同）。
   · 随手记 / 任务管理有各自独立的双适配器与接管逻辑（lib/noteStore.js、views/tasks/taskStore.js），
     不在本文件；它们同属「旧 IndexedDB → 服务端」迁移关系，阶段 5.4 需要一并梳理。
   · 已知现状（阶段 5.4 待办）：`ServerAdapter.init()` 每次页面加载都会执行一遍上面的扫描
     （幂等，但会读旧 IndexedDB）；尚无 migrationVersion / completedAt 完成标记。

   三、模块地图（assets/js/lib/storage/）
   ────────────────────────────────────────────────────────────────────────────
     idbCore.js        IndexedDB 底层：openDB/tx/cache/put/del/get/all/allBy/到期游标/closeIdb
     idbCards.js       IDB 卡片专用：cardsByBook / dueCardsByBook / countDueByBook /
                       setCardsStateBulk / getCardsBulk
     idbAdapter.js     IndexedDBAdapter（10 个 store 的 CRUD、chunks、summaryStats）
     serverClient.js   服务端 HTTP：request/requestRaw/colUrl/assetUrl/withToken/stripToken/
                       extOf/fetchBlob/listAll/countCol/putCol/delCol/byIds/importInBatches/
                       SERVER_COLLECTIONS
     migrateFromIdb.js 旧 IDB → 服务端首次接管：migrateBooksFromIdb / migrateCollectionFromIdb /
                       migrateChunksFromIdb / migrateAll（按 id 合并、只补缺）
     serverAdapter.js  ServerAdapter（books/chunks + 8 集合 + 卡片查询/批量 + summaryStats）
     backupIO.js       两种适配器的 exportAll / importAll（统一信封；books Blob、chunks 平铺）
     facade.js         pickAdapter + storage 自动生成 facade + closeIdb / activeAdapter
   对外入口：`import { storage } from '.../lib/storage.js'`（唯一导出名，保持兼容：
   探针与 `tools/batchClient.test.mjs` 直接 import 本路径；`cacheRegistryWiring.test.mjs` /
   `backupRedaction.test.mjs` 用 registerHooks 整文件 mock 本路径）。 */
export { storage } from './storage/facade.js';
