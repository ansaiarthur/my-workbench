/* 图书馆存储层 · IndexedDB 底层（阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   职责：打开/升级浏览器本地库 `my-workbench`（v2，10 个 store）、事务封装、内存写缓存、
   put/del/get、按索引读列表（超时重试 + 缓存合并）、到期游标扫描。
   谁在用：
     · idbAdapter.js（IndexedDBAdapter：`mw.data.mode='idb'` 回滚路径 / 探针页默认）
     · idbCards.js（卡片查询 / 聚合 / 批量状态）
     · migrateFromIdb.js（首次接管时从这里读旧库数据 → 上传服务端）
     · backupIO.js（IDB 全量导出 / 导入）
   为什么保留 IndexedDB 的写缓存 cache：它是 IndexedDB 路径「已写未落盘也要能读到」的
   正确性保证（自动保存、生成卡片后立刻打开队列都依赖它）。服务端路径不需要它——
   PUT 是 await 完才返回的，天然「写完即读得到」。 */
export const DB_NAME = 'my-workbench';
/* 版本 2 加入 AI 陪读与复习的三个 store；顺序即导出顺序，备份按此遍历 */
export const DB_VERSION = 2;
export const STORES = ['books', 'annotations', 'bookmarks', 'sessions', 'skills', 'chunks', 'meta',
                'cards', 'reviewLogs', 'studySessions'];
/* 索引按 store 分别声明：原来用「除 books/meta/skills 外一律建 bookId」的统一逻辑，
   新 store 各自需要 due/cardId/ts 这类索引，统一逻辑表达不了 */
const STORE_INDEXES = {
  books: [],
  annotations: ['bookId'],
  bookmarks: ['bookId'],
  sessions: ['bookId'],
  skills: [],
  chunks: ['bookId'],
  meta: [],
  cards: ['bookId', 'due', 'state'],
  reviewLogs: ['cardId', 'ts'],
  studySessions: ['bookId', 'startedAt']
};
let dbPromise = null;
export const cache = new Map();

/* 迁移失败与普通读写失败要分开：前者必须让 UI 看到「只读，可重建」，
   后者按原设计降级成空值继续跑，否则界面会整块白掉 */
function makeUpgradeError(e) {
  const err = new Error('storage upgrade failed: ' + (e && e.message ? e.message : String(e)));
  err.name = 'StorageUpgradeError';
  return err;
}
export function isUpgradeError(e) {
  return !!e && e.name === 'StorageUpgradeError';
}
/* 只补缺失的 store：已存在的 store 再 createObjectStore 会清空老数据，必须先 contains 判 */
function ensureStore(d, s) {
  if (d.objectStoreNames.contains(s)) return;
  const os = d.createObjectStore(s, { keyPath: 'id' });
  for (const idx of STORE_INDEXES[s] || []) os.createIndex(idx, idx);
}
function upgrade(d, oldVersion) {
  /* 只写增量：以后升版本继续往下追加块，别改已发布的块，否则老库会漏建 store */
  if (oldVersion < 2) for (const s of STORES) ensureStore(d, s);
}
export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((ok, no) => {
    const rq = indexedDB.open(DB_NAME, DB_VERSION);
    let upgradeErr = null;
    rq.onupgradeneeded = event => {
      try {
        upgrade(rq.result, event.oldVersion);
      } catch (e) {
        /* 在升级事务里抛错会让浏览器整体回滚，v1 数据原样保留；
           包装成可识别错误交给上层提示，不静默吞掉 */
        upgradeErr = makeUpgradeError(e);
        try { rq.transaction.abort(); } catch {}
      }
    };
    rq.onsuccess = () => (upgradeErr ? no(upgradeErr) : ok(rq.result));
    rq.onerror = () => no(upgradeErr || rq.error || new Error('storage open failed'));
  });
  return dbPromise;
}
export function tx(store, mode, fn) {
  return openDB().then(d => new Promise((ok, no) => {
    const t = d.transaction(store, mode);
    const os = t.objectStore(store);
    let result;
    try { result = fn(os); } catch (e) { no(e); return; }
    t.oncomplete = () => ok(result && result.__rq ? result.__rq.result : (result && result.result !== undefined ? result.result : result));
    t.onerror = () => no(t.error);
    t.onabort = () => no(t.error);
  }));
}
/* 只在缓存未命中时读盘，且带超时：某些受限环境下 IDB 不回调也不卡住界面 */
function readDisk(store, id) {
  return new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('storage read timeout')), 2500);
    openDB().then(d => {
      const rq = d.transaction(store).objectStore(store).get(id);
      rq.onsuccess = () => { clearTimeout(timer); ok(rq.result || null); };
      rq.onerror = () => { clearTimeout(timer); no(rq.error); };
    }).catch(e => { clearTimeout(timer); no(e); });
  });
}
export function put(store, rec) {
  const key = store + ':' + rec.id;
  cache.set(key, rec);
  tx(store, 'readwrite', os => os.put(rec)).catch(() => {});
  return Promise.resolve(rec);
}
export function del(store, id) {
  cache.delete(store + ':' + id);
  tx(store, 'readwrite', os => os.delete(id)).catch(() => {});
  return Promise.resolve();
}
export async function get(store, id) {
  const key = store + ':' + id;
  if (cache.has(key)) return cache.get(key);
  try { const r = await readDisk(store, id); if (r) cache.set(key, r); return r; }
  catch (e) { if (isUpgradeError(e)) throw e; return null; }
}
export function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise(ok => setTimeout(() => ok(fallback), ms))]);
}
/* 读列表：失败/超时返回 null（区别于合法的空数组），调用方决定是否重试 */
async function readAll(store, filter, ms, indexName = 'bookId') {
  try {
    const rows = await withTimeout(tx(store, 'readonly', os => {
      const rq = filter && os.indexNames.contains(indexName)
        ? os.index(indexName).getAll(filter) : os.getAll();
      return { __rq: rq };
    }), ms, null);
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    /* 迁移失败不是「读不到」，降级成空列表会让界面显示空库，必须往上抛 */
    if (isUpgradeError(e)) throw e;
    return null;
  }
}
/* 按任意索引过滤读列表：reviewLogs 只有 cardId 维度，没有 bookId，故不能复用 all() 的固定索引 */
export async function allBy(store, filter, indexName) {
  /* 受限环境里首次读事务可能不回调：把「没读到」误当「空库」会造成示例书重复入库等连锁问题，超时后再试一次 */
  let rows = await readAll(store, filter, 1200, indexName);
  if (rows === null) rows = await readAll(store, filter, 2500, indexName);
  if (rows === null) rows = [];
  /* 写入立即可见：内存缓存覆盖磁盘结果，不等落盘回调（某些受限环境里 IDB 不回调也不会丢界面） */
  const merged = new Map(rows.map(r => [r.id, r]));
  const prefix = store + ':';
  for (const [k, v] of cache) {
    if (!k.startsWith(prefix)) continue;
    if (filter && v[indexName] && v[indexName] !== filter) continue;
    merged.set(v.id, v);
  }
  return Array.from(merged.values());
}
export async function all(store, bookId) {
  return allBy(store, bookId, 'bookId');
}

/* 旧库各 store 的条数（阶段 5.4 迁移指纹用）。
   只调 objectStore.count()，不读记录体——比全量 getAll 轻得多；每次启动用它和 manifest 里
   记录的 legacyFingerprint 比对：一致 → 迁移已完成且旧库没变 → 直接跳过，不重读/重传。
   读失败按 0 处理（与迁移读取「读旧库失败按没有旧数据」的既有口径一致）。 */
export async function storeCounts() {
  const out = {};
  try {
    const d = await openDB();
    for (const s of STORES) {
      out[s] = await new Promise(ok => {
        try {
          const rq = d.transaction(s, 'readonly').objectStore(s).count();
          rq.onsuccess = () => ok(rq.result || 0);
          rq.onerror = () => ok(0);
        } catch { ok(0); }
      });
    }
  } catch {
    for (const s of STORES) if (out[s] === undefined) out[s] = 0;
  }
  return out;
}

/* 到期卡片必须走 due 索引的范围扫描：卡片上万时 getAll 再 filter 会阻塞主线程，
   项目已有翻页 103ms / 冷读 598ms 的卡顿，不能再引入同源问题 */
function readDueRange(now, cap) {
  return new Promise((ok, no) => {
    openDB().then(d => {
      const t = d.transaction('cards', 'readonly');
      const rq = t.objectStore('cards').index('due').openCursor(IDBKeyRange.upperBound(now));
      const out = [];
      rq.onsuccess = () => {
        const cur = rq.result;
        /* 游标在索引键上正序推进，先到 due 小的；够 limit 就不再继续扫，省掉剩余遍历 */
        if (!cur || out.length >= cap) { ok(out); return; }
        if (cur.value.state !== 'suspended') out.push(cur.value);
        cur.continue();
      };
      rq.onerror = () => no(rq.error);
      t.onabort = () => no(t.error);
    }).catch(no);
  });
}
export async function dueCards(now, cap) {
  /* 与 all() 同款重试：受限环境首次读事务可能不回调，别把「没读到」当成「没有到期卡」 */
  let rows = null;
  try { rows = await withTimeout(readDueRange(now, cap), 1200, null); }
  catch (e) { if (isUpgradeError(e)) throw e; rows = null; }
  if (rows === null) {
    try { rows = await withTimeout(readDueRange(now, cap), 2500, null); }
    catch (e) { if (isUpgradeError(e)) throw e; rows = null; }
  }
  if (rows === null) rows = [];
  /* 刚 put 还没落盘的卡片也要进队列，否则当次复习看不到新卡 */
  const merged = new Map(rows.map(r => [r.id, r]));
  for (const [k, v] of cache) {
    if (!k.startsWith('cards:')) continue;
    if (v.state === 'suspended') continue;
    if (typeof v.due !== 'number' || v.due > now) continue;
    merged.set(v.id, v);
  }
  const list = Array.from(merged.values()).sort((a, b) => a.due - b.due);
  return cap === Infinity ? list : list.slice(0, cap);
}
export async function countDue(now) {
  /* 必须和 listDueCards 用同一套过滤条件：只 count 索引会把 suspended 也数进去，
     于是「今日待复习 3 张」点进去只有 2 张。索引 count 无法过滤非键字段，
     所以退化为游标扫描（只取值不取全量记录，仍比 getAll 省内存） */
  const run = () => new Promise((ok, no) => {
    openDB().then(d => {
      const t = d.transaction('cards', 'readonly');
      const rq = t.objectStore('cards').index('due').openCursor(IDBKeyRange.upperBound(now));
      let n = 0;
      rq.onsuccess = () => {
        const cur = rq.result;
        if (!cur) { ok(n); return; }
        if (cur.value.state !== 'suspended') n++;
        cur.continue();
      };
      rq.onerror = () => no(rq.error);
      t.onabort = () => no(t.error);
    }).catch(no);
  });
  let n = null;
  try { n = await withTimeout(run(), 1200, null); }
  catch (e) { if (isUpgradeError(e)) throw e; n = null; }
  if (n === null) {
    try { n = await withTimeout(run(), 2500, null); }
    catch (e) { if (isUpgradeError(e)) throw e; n = null; }
  }
  return typeof n === 'number' ? n : 0;
}

/* 释放旧数据用：关闭缓存的 IndexedDB 连接。不关的话 deleteDatabase 会被本页面自己阻塞。
   原为 storage.closeIdb 的闭包实现；现在 dbPromise 归本模块所有，facade 转调这里。 */
export async function closeIdb() {
  try { const d = await dbPromise; if (d) d.close(); } catch { /* 连接可能已关闭 */ }
  dbPromise = null;
}
