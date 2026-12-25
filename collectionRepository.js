/* 集合数据访问仓库 CollectionRepository（阶段 4 · 任务 4.1）
   ────────────────────────────────────────────────────────────────
   分层位置（任务书 4.1「业务模块 → Storage API → Repository → JSON 文件」）：

     业务模块（assets/js/views/*）
       → Storage API（HTTP /api/data/*，dataApi.js 负责参数校验与响应形状）
         → CollectionRepository（本文件：集合路径映射 / 读 / 改 / 写 / 缓存 / 统计）
           → JSON 文件（dataStore.readJson / atomicWrite → data/<...>.json）

   业务模块不直接碰 JSON 文件路径：`collectionRelPath()` 只存在于本文件。
   将来升级 SQLite：新增一个实现同一组方法的 repository（read / count / mutate /
   replaceAll / invalidate / invalidateAll / waitForIdle / stats），dataApi 只依赖接口，
   不需要知道底下是 JSON 还是数据库（设计见 docs/SQLITE-MIGRATION-DESIGN.md）。

   本阶段（4.1）实现：
     · 路径映射：library → library/collections/<col>.json；notes/tasks → <module>/<col>.json。
     · 读缓存（进程内、按 dataDir 隔离）：
         - 每次读先 stat 文件，取 stamp = mtimeMs|ctimeMs|size|ino；
         - stamp 与缓存一致 → 直接返回缓存数组（不读盘、不 JSON.parse）；
         - stamp 变化（外部修改 / 手工编辑 / 恢复 / 回滚 / 迁移替换）→ 重读并更新缓存；
         - 文件不存在 → 空数组（stamp = null，下次出现文件时 stamp 变化会自动重读）；
         - 文件存在但不是数组 → 抛错（沿用旧 readCollection 语义：绝不把损坏当空）。
     · 写入与队列协同：
         mutate() 把「读 → 改 → 写」整段放进按集合串行队列（dataWriteQueue）：
           - 队列内读取同样走缓存（前一个写任务已更新缓存，不重复读盘）；
           - mutator 收到数组的**浅拷贝**：请用替换元素/返回新数组的方式修改，
             不要就地改记录对象（避免写失败时污染缓存里的旧对象）；
           - 写失败 → 缓存保持旧值、writeFailures++、错误向上抛（绝不把未落盘数据当已保存返回）；
           - atomicWrite 成功后重新 stat 得到真实 stamp，把缓存更新为这份新数组。
         replaceAll() 用于迁移导入的整集合替换：同一队列 + 原子写 + 缓存更新。
     · 失效：invalidate(module, collection) / invalidateAll()。恢复流程在目录切换/回滚后
       会显式 invalidateAll()（兜底同毫秒同大小等极端 stamp 巧合）；平时 stat 变化已足够。
     · 观测：stats() → { loads, hits, misses, writes, writeFailures, invalidations, cached, queued }。

   不负责（后续小任务）：HTTP 参数校验（dataApi）、filter/sort/分页的索引化优化（4.2）、
   备份/恢复（restoreEngine 直接操作目录，恢复后由 dataApi 调用 invalidateAll）、二进制资源。 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const dataStore = require('./dataStore.js');
const { createWriteQueue } = require('./dataWriteQueue.js');

/* 集合 → 相对 dataDir 的落盘路径（全项目唯一一份映射） */
function collectionRelPath(module, collection) {
  if (module === 'library') return `library/collections/${collection}.json`;
  return `${module}/${collection}.json`;
}

function corruptError(module, collection, rel) {
  const err = new Error(`集合 ${module}/${collection} 的存储内容不是数组，拒绝读写：${rel}`);
  err.status = 500;
  err.code = 'COLLECTION_CORRUPT';
  return err;
}

/**
 * @param {{dataDir: string, writeQueue?: object}} opts
 */
function createCollectionRepository({ dataDir, writeQueue } = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('createCollectionRepository 需要 dataDir');
  const root = path.resolve(dataDir);
  const queue = writeQueue || createWriteQueue();
  const cache = new Map();   // `${module}/${collection}` -> { rows, stamp }
  const stats = { loads: 0, hits: 0, misses: 0, writes: 0, writeFailures: 0, invalidations: 0 };
  const keyOf = (module, collection) => `${module}/${collection}`;

  async function stampOf(abs) {
    try {
      const st = await fsp.stat(abs);
      if (!st.isFile()) return null;
      /* 原子写 rename 会换 ino/mtime/ctime；外部就地编辑会变 mtime/size/ctime。
         多个字段一起比，降低「同毫秒同大小」误判概率。 */
      return `${st.mtimeMs}|${st.ctimeMs}|${st.size}|${st.ino}`;
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
  }

  /* 读（带缓存校验）：返回缓存数组本身 —— 调用方必须视为只读，不要 push/splice/改元素。 */
  async function load(module, collection) {
    stats.loads++;
    const key = keyOf(module, collection);
    const rel = collectionRelPath(module, collection);
    const stamp = await stampOf(path.join(root, rel));
    const hit = cache.get(key);
    if (hit && hit.stamp === stamp) {
      stats.hits++;
      return hit.rows;
    }
    stats.misses++;
    let rows;
    if (stamp === null) {
      rows = [];
    } else {
      rows = await dataStore.readJson(root, rel, []);
      if (!Array.isArray(rows)) throw corruptError(module, collection, rel);
    }
    cache.set(key, { rows, stamp });
    return rows;
  }

  /* 原子写成功后更新缓存；失败则不动缓存。 */
  async function persist(module, collection, rows) {
    const key = keyOf(module, collection);
    const rel = collectionRelPath(module, collection);
    try {
      await dataStore.atomicWrite(root, rel, rows);
    } catch (err) {
      stats.writeFailures++;
      throw err;
    }
    stats.writes++;
    const stamp = await stampOf(path.join(root, rel));
    cache.set(key, { rows, stamp });
  }

  /** 只读访问（返回缓存数组，不要修改）。 */
  async function read(module, collection) {
    return load(module, collection);
  }

  /** 记录数（命中缓存时只做一次 stat，不读盘/不解析）。 */
  async function count(module, collection) {
    return (await load(module, collection)).length;
  }

  /**
   * 在集合写队列内执行「读 → 改 → 写」。
   * mutator(draft) 收到当前数组的浅拷贝，可以：
   *   · 直接改 draft（push/splice/替换元素），返回 { result, changed? }
   *   · 或返回 { rows: nextRows, result }
   * changed === false 时不写盘（例如 DELETE 不存在的记录）。
   * @returns {Promise<any>} mutator 返回的 result
   */
  async function mutate(module, collection, mutator) {
    if (typeof mutator !== 'function') throw new TypeError('mutate 需要 mutator 函数');
    return queue.enqueue(`collection:${keyOf(module, collection)}`, async () => {
      const current = await load(module, collection);
      const draft = current.slice();           // 浅拷贝：写失败不污染缓存数组
      const out = await mutator(draft);
      let result;
      let changed = true;
      let nextRows = draft;
      if (out && typeof out === 'object' && !Array.isArray(out) && ('result' in out || 'changed' in out || 'rows' in out)) {
        result = out.result;
        if ('changed' in out) changed = out.changed !== false;
        if (Array.isArray(out.rows)) nextRows = out.rows;
      } else {
        result = out;
      }
      if (!changed) return result;
      await persist(module, collection, nextRows);
      return result;
    });
  }

  /** 整集合替换（迁移导入等）：同一集合队列内原子写 + 更新缓存。 */
  async function replaceAll(module, collection, rows) {
    if (!Array.isArray(rows)) throw new TypeError('replaceAll 需要数组');
    return queue.enqueue(`collection:${keyOf(module, collection)}`, async () => {
      await persist(module, collection, rows);
      return { total: rows.length };
    });
  }

  function invalidate(module, collection) {
    if (cache.delete(keyOf(module, collection))) stats.invalidations++;
  }

  function invalidateAll() {
    stats.invalidations += cache.size;
    cache.clear();
  }

  function waitForIdle() {
    return queue.waitForIdle();
  }

  function snapshotStats() {
    const q = queue.snapshot();
    return { ...stats, cached: cache.size, queued: q.queuedKeys.length, active: Object.keys(q.active).length };
  }

  return { dataDir: root, read, count, mutate, replaceAll, invalidate, invalidateAll, waitForIdle, stats: snapshotStats };
}

module.exports = { createCollectionRepository, collectionRelPath };
