/* 我的工作台 · 数据接口入口（阶段 5.2e 拆分后保留的兼容入口 + 模块地图）
   ────────────────────────────────────────────────────────────────
   把 data/ 目录以 HTTP 接口暴露给页面，替代页面直接读写 IndexedDB。
   真正的路径安全与原子写入在 dataStore.js；集合读改写/缓存/队列在 collectionRepository.js；
   备份恢复的事务引擎在 restoreEngine.js。本入口只做装配与对外导出（server.js 只 require 本文件）。

   模块地图（dataApi/，全部 CJS）：
     shared.js       进程级单例与数据布局：COLLECTIONS / SETTINGS_SCOPES / writeQueue（manifest 日志 +
                     settings 文件）/ dataGate（恢复闸门）/ _restoreHooks / repositories + repositoryFor /
                     invalidateAllCollectionCaches / releaseRepository / waitForAllWritesIdle
     http.js         HttpError / safeSegment / safeExt / fileStatOrNull / resolveBinary / 幂等删除 /
                     parseRange + sendBinary（Range 流式）/ readRawBody（512MB 上限）
     settings.js     GET/PUT /api/data/settings/<scope>：设置对象 + x-wb-settings-rev 版本冲突（409）
     manifest.js     collectCounts（repository.count）+ GET /api/data/manifest
     collections.js  GET 查询（parseCollectionQuery → repository.query）、单条 PUT/DELETE、POST /batch
                     （normalizeBatchOp / applyBatchOps，整批原子）
     migration.js    POST /api/data/migration/import（分批暂存 → 最后一批 replaceAll + manifest 日志）、
                     GET/POST /api/data/migration/verify
     migrationMarker.js  POST /api/data/migration/{begin,complete}（阶段 5.4 迁移完成标记：
                     迁移前快照 backups/pre-migration-*.zip、in_progress、完成标记 migrationVersion/
                     completedAt/legacySource + 逐模块 legacyCounts/fingerprint；complete 前服务端独立
                     核对实时 count ≥ 旧库 count，不通过 409 不写标记）
     binary.js       /api/data/library/books/<id>/file|cover、/library/index/<bookId>、/library/fonts/<name>
     backup.js       POST /api/data/backup（zipDirectory 跳过锁与 backups；默认脱敏；pruneBackups 保留 10 份）
     restore.js      POST /api/data/restore（gate 独占 → 等写队列空闲 → restoreEngine.performRestore →
                     finally invalidateAllCollectionCaches）
     router.js       handle(req, res, pathname, ctx)：手写路由表，按「具体 → 通用」匹配

   几处刻意的设计（沿用拆分前）：
   1. 路由表手写、不引入框架——接口只有十几条，收益不足以抵消多一个依赖 + 多一层抽象。
   2. 集合整体以 JSON 数组落盘，读改写都在服务端完成。个人规模（单集合 < 5 万条）最简单；
      真到瓶颈，把单个集合换成 SQLite 只改 repository 这一层。
   3. 二进制（书籍/封面/字体）走流式，不经过 readBody 的 8MB JSON 上限；二进制另设 512MB 上限。
   4. 所有来自 URL 的路径片段先过 safeSegment，再过 dataStore.inDataRoot。
   5. 备份/恢复是整个 data/ 的快照，恢复前把当前目录整份复制到 backups/pre-restore-<时间>/。

   对外导出（与拆分前完全一致）：
     handle, HttpError, COLLECTIONS, SETTINGS_SCOPES, gate, _restoreHooks,
     invalidateAllCollectionCaches, releaseRepository
   —— server.js 用 handle / HttpError / gate / invalidateAllCollectionCaches / releaseRepository；
      restoreTransaction.test.mjs 通过 dataApi._restoreHooks 注入故障（与 restore.js 同一个对象）；
      perf-storage.js 用 invalidateAllCollectionCaches。 */
'use strict';

const { handle } = require('./dataApi/router.js');
const { HttpError } = require('./dataApi/http.js');
const {
  COLLECTIONS, SETTINGS_SCOPES, dataGate, _restoreHooks,
  invalidateAllCollectionCaches, releaseRepository
} = require('./dataApi/shared.js');

/* gate：server.js 在进入数据接口前做读写闸门计数（恢复期间 503）。
   _restoreHooks：仅测试用的恢复故障注入点（生产为空对象）。 */
module.exports = {
  handle, HttpError, COLLECTIONS, SETTINGS_SCOPES, gate: dataGate, _restoreHooks,
  invalidateAllCollectionCaches, releaseRepository
};
