/* 图书馆存储层 · 公开入口 + 适配器选择与门面（阶段 5.2d 拆分；阶段 5.4 把 facade 收回入口）
   ════════════════════════════════════════════════════════════════════════════
   为什么 pickAdapter / activePromise / storage 门面放在本文件（而不是单独模块）：
   探针 81/82/86 用带查询串的 storage.js（?seed=… / ?migrate=…）拿「全新模块实例」来模拟
   「回滚到 idb 写旧数据 → 重新以 server 模式启动」——查询串只刷新入口模块；若选择状态放在被
   无查询串引用的 facade.js 里，fresh 实例会共用已缓存的 activePromise，旧库迁移就不再真的发生。
   把选择状态放回入口后，带查询串的导入又能得到全新的适配器选择（与 5.2d 拆分前一致）。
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
   · 选路（本文件 `pickAdapter()`，每页首次调用缓存结果）：
       - 探针页（/tools/probes/）或 localStorage['mw.data.mode'] === 'idb' → 直接用 IndexedDBAdapter；
       - 否则 → `await ServerAdapter.init()`（= migrateFromIdb.js 的 initServerMigration）：
           ① books：按 id 合并（只补服务端没有的）；file/cover 是 Blob 的先 PUT 二进制，再写元数据；
           ② 8 个普通集合：按 id 合并（只补缺，绝不用替换语义覆盖服务端已有记录）；
           ③ chunks：按书判断，服务端已有非空索引就跳过，否则整本 PUT 到 index/<bookId>.json。
         → 成功：`setDataMode('server')`，返回 ServerAdapter；
         → 失败（服务端不可用 / 迁移校验失败等）：console.warn 并回退 IndexedDBAdapter（不写 mode，下次加载再试）。
   · 回滚：用户把 mw.data.mode 设为 'idb'（外观设置 → 回滚到浏览器本地库）→ 之后都走 IndexedDBAdapter；
     旧 IndexedDB 数据在「释放旧数据」（legacyCleanup.releaseLegacy，Stage 7）之前一直保留。
   · 释放旧数据（lib/legacyCleanup.js）：要求 mode=server + 服务端每项条数 ≥ 浏览器 + 先整库备份，
     然后关闭三处 IDB 连接（storage.closeIdb / noteStore.closeIdb / taskStore.closeIdb）→ 删库 → 清遗留 key。
   · 备份/恢复（lib/storage/backupIO.js）：`storage.exportAll()` 统一信封
     `{ __app:'my-workbench', version:1, exportedAt, tables }`；Server 模式 books 带 Blob、chunks 拼回平铺数组；
     `storage.importAll(data)` 是「替换整库」语义（与首次接管的「按 id 合并」不同）。
   · 阶段 5.4 迁移完成标记（lib/migrationMarker.js）：`ServerAdapter.init()` 不再每次启动都全量读旧库——
       读 `GET /api/data/manifest` 的 migration 标记 + 旧库 `storeCounts()`（只 count() 不读记录体）指纹：
       已完成且指纹未变 → 直接跳过；首次 / 旧库有变化 / 上次 in_progress 中断 →
       `POST /api/data/migration/begin`（拍迁移前快照 backups/pre-migration-*.zip + 写 in_progress）
       → 按 id 合并 → 校验 → `POST /api/data/migration/complete`（服务端再独立核对 count ≥ 旧库 count
       后才写 migrationVersion=1 / completedAt / legacySource='indexeddb'）。
       随手记 / 任务管理（lib/noteStore.js、views/tasks/taskStore.js）同样接入 runMarkedMigration，
       按 id 合并旧库（不再「服务端非空就跳过」）。

   三、模块地图（assets/js/lib/storage/ + lib/migrationMarker.js）
   ────────────────────────────────────────────────────────────────────────────
     idbCore.js        IndexedDB 底层：openDB/tx/cache/put/del/get/all/allBy/到期游标/storeCounts/closeIdb
     idbCards.js       IDB 卡片专用：cardsByBook / dueCardsByBook / countDueByBook /
                       setCardsStateBulk / getCardsBulk
     idbAdapter.js     IndexedDBAdapter（10 个 store 的 CRUD、chunks、summaryStats）
     serverClient.js   服务端 HTTP：request/requestRaw/colUrl/assetUrl/withToken/stripToken/
                       extOf/fetchBlob/listAll/countCol/putCol/delCol/byIds/importInBatches/
                       SERVER_COLLECTIONS
     migrateFromIdb.js 旧 IDB → 服务端首次接管：migrateBooksFromIdb / migrateCollectionFromIdb /
                       migrateChunksFromIdb / migrateAll（无标记纯合并）/ initServerMigration（带标记编排）
     serverAdapter.js  ServerAdapter（books/chunks + 8 集合 + 卡片查询/批量 + summaryStats）
     backupIO.js       两种适配器的 exportAll / importAll（统一信封；books Blob、chunks 平铺）
     ../migrationMarker.js  runMarkedMigration / stableFingerprint（begin → 迁移 → 校验 → complete 编排）
     本文件            storage 门面自动生成 + pickAdapter + closeIdb / activeAdapter
   对外入口：`import { storage } from '.../lib/storage.js'`（唯一导出名，保持兼容：
   探针与 `tools/batchClient.test.mjs` 直接 import 本路径；`cacheRegistryWiring.test.mjs` /
   `backupRedaction.test.mjs` 用 registerHooks 整文件 mock 本路径）。 */
import { isIdbMode, isProbePage, setDataMode } from './runtimeMode.js';
import { closeIdb } from './storage/idbCore.js';
import { IndexedDBAdapter } from './storage/idbAdapter.js';
import { ServerAdapter } from './storage/serverAdapter.js';

let activePromise = null;
function pickAdapter() {
  if (activePromise) return activePromise;
  activePromise = (async () => {
    if (isProbePage() || isIdbMode()) return IndexedDBAdapter;
    try {
      await ServerAdapter.init();
      setDataMode('server');
      return ServerAdapter;
    } catch (e) {
      console.warn('图书馆数据服务不可用，回退到浏览器本地库：', e && e.message || e);
      return IndexedDBAdapter;
    }
  })();
  return activePromise;
}

/* 按 IndexedDBAdapter 的方法名自动生成 facade，保证两种实现的方法集合永远一致——
   手抄 30 个方法名迟早漏一个，而漏掉的那个只会在特定操作时才炸。 */
const METHODS = Object.keys(IndexedDBAdapter).filter(k => typeof IndexedDBAdapter[k] === 'function');
export const storage = {};
for (const m of METHODS) {
  storage[m] = (...args) => pickAdapter().then(a => a[m](...args));
}
/* 释放旧数据用：关闭缓存的 IndexedDB 连接。不关的话 deleteDatabase 会被本页面自己阻塞。 */
storage.closeIdb = async () => { await closeIdb(); };

/* 给探针/诊断用：当前实际选中的适配器名。不参与业务逻辑。 */
storage.activeAdapter = async () => (await pickAdapter()).name;
