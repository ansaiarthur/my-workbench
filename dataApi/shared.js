/* 数据接口 · 共享数据层上下文（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   所有 handler 共用的「进程级单例」与数据布局常量——必须只有一份：
     · COLLECTIONS / SETTINGS_SCOPES：白名单（拼错的集合名 404，不悄悄建空文件）
     · writeQueue：**进程内**按 key 串行化的 Promise 队列。只用于 manifest.json 迁移日志
       （file:manifest.json）与 settings 文件（file:settings/<scope>）；集合的读改写由各 dataDir
       的 CollectionRepository 自己排队（collectionRepository.js）。
       ⚠ 不要在队列任务里再次 enqueue 同一个 key（会死锁）；dataWriteQueue 用 AsyncLocalStorage 检测。
     · dataGate：恢复期间的读写闸门（恢复请求独占执行；期间其它 /api/data/* 一律 503）。
       server.js 在进入数据接口前用 dataApi.gate.tryEnter() 计数，流式响应 finish/close 时释放。
     · _restoreHooks：仅测试用的恢复故障注入点（生产为空对象）；restore.js 与 dataApi.js 导出的是
       同一个对象引用（restoreTransaction.test.mjs 通过 dataApi._restoreHooks 注入）。
     · repositories：每个 dataDir 一个 repository（缓存跨请求共享，不能每次请求新建）；
       repositoryFor 按解析后的绝对路径做 key；server 关闭时 releaseRepository。
     · invalidateAllCollectionCaches / releaseRepository / waitForAllWritesIdle：
       server.js 启动（恢复后）与 perf 工具会调用。 */
'use strict';

const path = require('path');
const { createWriteQueue } = require('../dataWriteQueue.js');
const { createCollectionRepository } = require('../collectionRepository.js');
const { createDataGate } = require('../dataGate.js');

/* ---------- 数据布局（与 docs/DATA-MIGRATION.md 3.2 一致） ---------- */

const SETTINGS_SCOPES = new Set(['shell', 'library', 'notes', 'tasks']);

/* 每个模块允许的集合。白名单而不是「任意字符串」：拼错的集合名应该 404，
   而不是悄悄创建一个空文件——后者会让「数据丢了」和「路径写错了」难以区分。 */
const COLLECTIONS = {
  library: new Set(['books', 'annotations', 'bookmarks', 'sessions', 'skills',
    'cards', 'reviewLogs', 'studySessions', 'meta']),
  notes: new Set(['notes']),
  tasks: new Set(['tasks'])
};

/* 备份保留份数（性能契约 C4：自动备份保留最近 10 份） */
const KEEP_BACKUPS = 10;

/* 单次批量写入的 ops 上限（与迁移导入单批 5000 条对齐） */
const MAX_BATCH_OPS = 5000;

/* ---------- 写入串行化 + 集合仓库（阶段 1 / 阶段 4.1） ----------
   · 集合的读 / 改 / 写统一走 CollectionRepository（collectionRepository.js）：
       路径映射、进程内读缓存（stat stamp 校验）、按集合串行队列（读-改-写整段在队列任务内）、
       写后更新缓存、写失败不污染缓存。
   · dataWriteQueue 是**进程内**按 key 串行化的 Promise 队列：
       同集合的 PUT / DELETE / 批量 / 迁移导入 → 同一个 key，按到达顺序执行，互不覆盖；
       不同集合互不等待；跨进程由 dataDirLock.js 的「同一 dataDir 只允许一个 server 实例」保证。
     ⚠ 不要在队列任务里再次 enqueue 同一个 key（会死锁）；dataWriteQueue 会用 AsyncLocalStorage 检测。
   · 下面的 writeQueue 只用于 manifest.json 的迁移日志（file:manifest.json）与设置文件；
     集合队列由各 dataDir 的 repository 自己持有。恢复前要等两者都空闲（waitForAllWritesIdle）。 */
const writeQueue = createWriteQueue();
/* 恢复期间的读写闸门（阶段 2）：恢复请求独占执行；期间其它 /api/data/* 请求一律 503。
   server.js 在进入数据接口前用 dataApi.gate.tryEnter() 计数，流式响应在 finish/close 时释放。 */
const dataGate = createDataGate();
/* 仅供测试注入故障钩子（生产为空对象）；见 restoreEngine.js 文件头说明。 */
const _restoreHooks = {};
const MANIFEST_QUEUE_KEY = 'file:manifest.json';
/* 每个 dataDir 一个 repository：缓存必须跨请求共享，不能每次请求新建。
   测试会依次使用多个临时 dataDir → 按解析后的绝对路径做 key；server 关闭时 release。 */
const repositories = new Map();
function repositoryFor(dataDir) {
  const root = path.resolve(dataDir);
  let repo = repositories.get(root);
  if (!repo) {
    repo = createCollectionRepository({ dataDir: root });
    repositories.set(root, repo);
  }
  return repo;
}
/* 恢复（目录切换/回滚）与启动崩溃恢复之后：显式作废全部集合缓存，下次读重新从盘加载。
   平时靠 stat stamp 变化也能发现；这里是同毫秒同大小等极端巧合的兜底。 */
function invalidateAllCollectionCaches() {
  for (const repo of repositories.values()) repo.invalidateAll();
}
function releaseRepository(dataDir) {
  const root = path.resolve(dataDir);
  const repo = repositories.get(root);
  if (repo) { repo.invalidateAll(); repositories.delete(root); }
}
async function waitForAllWritesIdle() {
  await writeQueue.waitForIdle();
  await Promise.all([...repositories.values()].map(r => r.waitForIdle()));
}

module.exports = {
  SETTINGS_SCOPES, COLLECTIONS, KEEP_BACKUPS, MAX_BATCH_OPS,
  writeQueue, dataGate, _restoreHooks, MANIFEST_QUEUE_KEY,
  repositoryFor, invalidateAllCollectionCaches, releaseRepository, waitForAllWritesIdle
};
