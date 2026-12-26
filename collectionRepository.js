/* 集合数据访问仓库 CollectionRepository（阶段 4 · 任务 4.1 / 4.2）
   ────────────────────────────────────────────────────────────────
   分层位置（任务书 4.1「业务模块 → Storage API → Repository → JSON 文件」）：

     业务模块（assets/js/views/*）
       → Storage API（HTTP /api/data/*，dataApi.js 负责参数校验与响应形状）
         → CollectionRepository（本文件：集合路径映射 / 读 / 改 / 写 / 查询 / 缓存 / 统计）
           → JSON 文件（dataStore.readJson / atomicWrite → data/<...>.json）

   业务模块不直接碰 JSON 文件路径：`collectionRelPath()` 只存在于本文件。
   将来升级 SQLite：新增一个实现同一组方法的 repository（read / count / mutate /
   replaceAll / query / invalidate / invalidateAll / waitForIdle / stats），dataApi 只依赖接口，
   不需要知道底下是 JSON 还是数据库（设计见 docs/SQLITE-MIGRATION-DESIGN.md）。

   ── 4.1：读缓存与写入一致性 ──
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
           - atomicWrite 成功后重新 stat 得到真实 stamp，把缓存更新为这份新数组（并换一份新索引状态）。
         replaceAll() 用于迁移导入的整集合替换：同一队列 + 原子写 + 缓存更新。
     · 失效：invalidate / invalidateAll（恢复流程在目录切换/回滚后显式调用；平时 stat 变化已足够）。

   ── 4.2：查询索引与查询结果缓存 ──
     query(module, collection, q) 执行 ids / since / filter / sort / 分页 / countOnly，
     语义与旧 dataApi 内联实现逐条一致（见 collectionQuery.js；随机对拍测试固定）。
     所有辅助结构都挂在「当前 rows 快照」的缓存条目上，写成功换新条目后自动作废：
       · idMap        ：Map<id字符串, 首个下标>；`?ids=` 命中时 O(k) 取行（有重复 id 时退回线性过滤，保证等价）
       · valueIndexes ：按字段懒建的等值索引 Map<字段, Map<值字符串, 下标[]>>（只对 `=` 条件建；最多 16 个字段）
                        如 tasks 的 done:false、notes 的 recycledAt:、pinned:true
       · baseCache    ：筛选结果（下标升序数组）缓存，key = ids+since+filter；最多 32 条
                        → 重复 countOnly / 相同筛选的分页请求 O(1)
       · sortCache    ：排序后的下标顺序缓存，key = baseKey + sort；最多 16 条
                        → 分页翻页（offset 0/1000/2000…）不再每页重排
       · allIndices   ：[0..n-1] 懒建（仅排序且无筛选时用）
     范围谓词（due:<=now 等）与 since 仍线性扫描内存中的缓存数组（不读盘/不解析）；基准见报告。
     不负责：HTTP 参数解析与错误码（collectionQuery.parseCollectionQuery + dataApi 转 400）、
     备份/恢复（restoreEngine 直接操作目录，恢复后 dataApi 调用 invalidateAll）、二进制资源。 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const dataStore = require('./dataStore.js');
const { createWriteQueue } = require('./dataWriteQueue.js');
const { recordTime, matchCondition, compareBySpecs, makeSortKey, makeBaseKey } = require('./collectionQuery.js');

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

/* 缓存条目上的索引/查询状态（随 rows 快照一起生灭） */
function newIndexState() {
  return {
    idMap: null,          // Map<string, number> | null
    idDup: false,         // rows 里有重复 id → ids 过滤退回线性（与旧 filter 完全等价）
    valueIndexes: new Map(),
    baseCache: new Map(),
    sortCache: new Map(),
    allIndices: null
  };
}

/* 有界 Map 写入：命中已存在键时先删再插（刷新到队尾）；超上限删最旧 */
function putBounded(map, key, value, max) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

/* 等值索引的键归一：与 collectionQuery.matchCondition 的 '=' 规则一致 */
function eqKeyOf(actual) {
  if (typeof actual === 'boolean' || typeof actual === 'number') return String(actual);
  return String(actual == null ? '' : actual);
}

/**
 * @param {{dataDir: string, writeQueue?: object}} opts
 */
function createCollectionRepository({ dataDir, writeQueue } = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('createCollectionRepository 需要 dataDir');
  const root = path.resolve(dataDir);
  const queue = writeQueue || createWriteQueue();
  const cache = new Map();   // `${module}/${collection}` -> { rows, stamp, idx }
  const stats = {
    loads: 0, hits: 0, misses: 0, writes: 0, writeFailures: 0, invalidations: 0,
    queries: 0, queryHits: 0, sortHits: 0, eqIndexBuilds: 0, idIndexHits: 0
  };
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

  /* 取当前缓存条目（stamp 校验，必要时重读）；rows 数组必须视为只读。 */
  async function entryOf(module, collection) {
    stats.loads++;
    const key = keyOf(module, collection);
    const rel = collectionRelPath(module, collection);
    const stamp = await stampOf(path.join(root, rel));
    const hit = cache.get(key);
    if (hit && hit.stamp === stamp) {
      stats.hits++;
      return hit;
    }
    stats.misses++;
    let rows;
    if (stamp === null) {
      rows = [];
    } else {
      rows = await dataStore.readJson(root, rel, []);
      if (!Array.isArray(rows)) throw corruptError(module, collection, rel);
    }
    const entry = { rows, stamp, idx: newIndexState() };
    cache.set(key, entry);
    return entry;
  }

  async function load(module, collection) {
    return (await entryOf(module, collection)).rows;
  }

  /* 原子写成功后更新缓存（换新快照 → 所有索引/查询缓存自动作废）；失败则不动缓存。 */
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
    cache.set(key, { rows, stamp, idx: newIndexState() });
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

  /* ---------- 查询（4.2） ---------- */

  function getIdMap(entry) {
    if (entry.idx.idMap) return entry.idx.idMap;
    const m = new Map();
    let dup = false;
    const rows = entry.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;                         // 与旧 ids 过滤一致：falsy 行不参与
      const k = String(r.id);
      if (m.has(k)) dup = true; else m.set(k, i);
    }
    entry.idx.idMap = m;
    entry.idx.idDup = dup;
    return m;
  }

  /* 字段等值索引（懒建；最多保留 16 个字段，防止任意字段名把内存撑大） */
  function getEqIndex(entry, field) {
    const have = entry.idx.valueIndexes.get(field);
    if (have) return have;
    const m = new Map();
    const rows = entry.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const k = eqKeyOf(r[field]);
      let arr = m.get(k);
      if (!arr) { arr = []; m.set(k, arr); }
      arr.push(i);
    }
    stats.eqIndexBuilds++;
    if (entry.idx.valueIndexes.size >= 16) {
      entry.idx.valueIndexes.delete(entry.idx.valueIndexes.keys().next().value);
    }
    entry.idx.valueIndexes.set(field, m);
    return m;
  }

  function getAllIndices(entry) {
    if (!entry.idx.allIndices) {
      const n = entry.rows.length;
      const a = new Array(n);
      for (let i = 0; i < n; i++) a[i] = i;
      entry.idx.allIndices = a;
    }
    return entry.idx.allIndices;
  }

  /* 计算筛选结果的下标数组（升序 = rows 原顺序）。语义与旧 filtered = rows.filter(...) 等价。 */
  function computeBase(entry, ids, since, conditions) {
    const rows = entry.rows;
    const wantIds = ids ? new Set(ids) : null;
    let candidates = null;   // null = 全表扫描

    if (wantIds) {
      const idMap = getIdMap(entry);
      if (!entry.idx.idDup) {
        /* 无重复 id：O(k) 直接取下标，再按升序还原 rows 顺序 */
        const picked = [];
        for (const id of wantIds) {
          const i = idMap.get(id);
          if (i !== undefined) picked.push(i);
        }
        picked.sort((a, b) => a - b);
        candidates = picked;
        stats.idIndexHits++;
      }
      /* 有重复 id → candidates 保持 null，走下面的线性过滤（与旧 filter 完全等价） */
    } else if (conditions.length) {
      /* 只对 `=` 条件建等值索引：挑候选集最小的那个作为起点 */
      let best = null;
      for (const c of conditions) {
        if (c.op !== '=') continue;
        const bucket = getEqIndex(entry, c.key).get(c.val) || [];
        if (!best || bucket.length < best.length) best = bucket;
      }
      if (best) candidates = best;
    }

    const out = [];
    const check = i => {
      const r = rows[i];
      if (!r) return false;
      if (wantIds && !wantIds.has(String(r.id))) return false;
      if (since) {
        const t = recordTime(r);
        if (!(t && t >= since)) return false;
      }
      for (let k = 0; k < conditions.length; k++) {
        if (!matchCondition(r, conditions[k])) return false;
      }
      return true;
    };

    if (candidates) {
      for (let k = 0; k < candidates.length; k++) if (check(candidates[k])) out.push(candidates[k]);
    } else {
      for (let i = 0; i < rows.length; i++) if (check(i)) out.push(i);
    }
    return out;
  }

  /**
   * 执行一次集合查询。
   * @param {string} module
   * @param {string} collection
   * @param {{ids?: string[]|null, since?: string|null, conditions?: Array, sort?: Array,
   *          offset?: number, limit?: number, countOnly?: boolean}} q  由 parseCollectionQuery 产出
   * @returns {Promise<{total:number}|{items:any[],total:number,offset:number,limit:number}>}
   */
  async function query(module, collection, q = {}) {
    stats.queries++;
    const entry = await entryOf(module, collection);
    const rows = entry.rows;
    const ids = q.ids && q.ids.length ? q.ids : null;
    const since = q.since || null;
    const conditions = Array.isArray(q.conditions) ? q.conditions : [];
    const sort = Array.isArray(q.sort) ? q.sort : [];
    const offset = Math.max(0, Number(q.offset) || 0);
    const limit = Math.min(1000, Math.max(1, Number(q.limit) || 200));
    const countOnly = q.countOnly === true;

    const hasBase = !!(ids || since || conditions.length);
    let base = null;          // 下标升序数组；null 表示「全部 rows（原顺序）」
    let baseKey = 'ALL';
    if (hasBase) {
      baseKey = makeBaseKey(ids, since, conditions);
      const cached = entry.idx.baseCache.get(baseKey);
      if (cached) {
        base = cached;
        stats.queryHits++;
      } else {
        base = computeBase(entry, ids, since, conditions);
        putBounded(entry.idx.baseCache, baseKey, base, 32);
      }
    }
    const total = base ? base.length : rows.length;
    if (countOnly) return { total };

    let order = base;         // 下标数组；null 表示直接按 rows 顺序
    if (sort.length) {
      const sortKey = `${baseKey}|${makeSortKey(sort)}`;
      const cachedSort = entry.idx.sortCache.get(sortKey);
      if (cachedSort) {
        order = cachedSort;
        stats.sortHits++;
      } else {
        const src = base || getAllIndices(entry);
        order = src.slice().sort((ia, ib) => compareBySpecs(rows[ia], rows[ib], sort));
        putBounded(entry.idx.sortCache, sortKey, order, 16);
      }
    }

    const items = order === null
      ? rows.slice(offset, offset + limit)
      : order.slice(offset, offset + limit).map(i => rows[i]);
    return { items, total, offset, limit };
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
    let queryCacheEntries = 0, sortCacheEntries = 0, eqIndexFields = 0;
    for (const e of cache.values()) {
      queryCacheEntries += e.idx.baseCache.size;
      sortCacheEntries += e.idx.sortCache.size;
      eqIndexFields += e.idx.valueIndexes.size;
    }
    return {
      ...stats, cached: cache.size, queued: q.queuedKeys.length, active: Object.keys(q.active).length,
      queryCacheEntries, sortCacheEntries, eqIndexFields
    };
  }

  return { dataDir: root, read, count, mutate, replaceAll, query, invalidate, invalidateAll, waitForIdle, stats: snapshotStats };
}

module.exports = { createCollectionRepository, collectionRelPath };
