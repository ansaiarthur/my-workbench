/* 抽象层 ①：storage
   业务只调 storage.listBooks() 这类函数；IndexedDB 字样只出现在实现内部。
   内存缓存 + 异步落盘：翻书 / 打开书走内存秒开，落盘失败也不阻塞本次使用。

   ── 数据迁移 Stage 5 后的结构 ──
   两套适配器，对外 facade 的方法签名完全一致：
     · IndexedDBAdapter —— 浏览器本地库 my-workbench（原实现，也是回滚路径）
     · ServerAdapter    —— 服务端 data/library/collections/*.json
   本阶段只把 8 个小集合（annotations / bookmarks / sessions / skills / cards /
   reviewLogs / studySessions / meta）搬到服务端；**books 与 chunks 仍走 IndexedDB**，
   因为它们的 file/cover/chunks 是 Blob 或大对象，属 Stage 6 范围。
   所以 ServerAdapter 里 listBooks/putBook/listChunks 等是**转调 IndexedDBAdapter** 的。

   为什么保留 IndexedDB 的写缓存 cache：它是 IndexedDB 路径「已写未落盘也要能读到」的
   正确性保证（自动保存、生成卡片后立刻打开队列都依赖它）。服务端路径不需要它——
   PUT 是 await 完才返回的，天然「写完即读得到」。 */
import { isIdbMode, isProbePage, setDataMode } from './runtimeMode.js';
const DB_NAME = 'my-workbench';
/* 版本 2 加入 AI 陪读与复习的三个 store；顺序即导出顺序，备份按此遍历 */
const DB_VERSION = 2;
const STORES = ['books', 'annotations', 'bookmarks', 'sessions', 'skills', 'chunks', 'meta',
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
const cache = new Map();

/* 迁移失败与普通读写失败要分开：前者必须让 UI 看到「只读，可重建」，
   后者按原设计降级成空值继续跑，否则界面会整块白掉 */
function makeUpgradeError(e) {
  const err = new Error('storage upgrade failed: ' + (e && e.message ? e.message : String(e)));
  err.name = 'StorageUpgradeError';
  return err;
}
function isUpgradeError(e) {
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
function openDB() {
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
function tx(store, mode, fn) {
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
function put(store, rec) {
  const key = store + ':' + rec.id;
  cache.set(key, rec);
  tx(store, 'readwrite', os => os.put(rec)).catch(() => {});
  return Promise.resolve(rec);
}
function del(store, id) {
  cache.delete(store + ':' + id);
  tx(store, 'readwrite', os => os.delete(id)).catch(() => {});
  return Promise.resolve();
}
async function get(store, id) {
  const key = store + ':' + id;
  if (cache.has(key)) return cache.get(key);
  try { const r = await readDisk(store, id); if (r) cache.set(key, r); return r; }
  catch (e) { if (isUpgradeError(e)) throw e; return null; }
}
function withTimeout(promise, ms, fallback) {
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
async function allBy(store, filter, indexName) {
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
async function all(store, bookId) {
  return allBy(store, bookId, 'bookId');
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
async function dueCards(now, cap) {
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
async function countDue(now) {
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

/* 「已掌握」的间隔门槛，必须与 cardManage.js 的 MASTERED_INTERVAL 保持同一个值。
   为什么不从那里 import：storage 是数据层，cardManage 在 views 层，数据层反向依赖视图
   会把视图代码拖进每个调用 storage 的地方，层级就烂了。
   代价是这个字面量存在两处，所以判定条件（含 state !== 'suspended' 与「缺失 interval 不算掌握」）
   都照抄 isMastered，一旦那边改口径，这里必须同步，否则书架进度条会和书内「已掌握」标签对不上。 */
const MASTERED_INTERVAL = 21;
/* 与 cardManage.js 的 isMastered 逐字对应：Number(undefined) 是 NaN，比较结果为 false，
   正好就是「旧卡片没有 interval，按 0 处理即不掌握」；暂停的卡即使间隔再长也不算掌握。 */
function isMasteredCard(card) {
  return Number(card.interval) >= MASTERED_INTERVAL && card.state !== 'suspended';
}

/* 文件夹列表必须「一次遍历聚合」：书的数量远小于卡片数，全表读一次在内存里分组，
   比逐本查 bookId 索引（N+1 次事务）快一个量级，也不会随书变多线性变慢 */
async function cardsByBook(now, fetchCards, fetchLogs) {
  const cards = fetchCards ? await fetchCards() : await all('cards');
  /* cardId → bookId 映射顺手建好：reviewLogs 只存 cardId，没有 bookId，
     不先建这张表就只能逐本去查日志，又回到 N+1 */
  const bookOfCard = new Map();
  const agg = new Map();
  for (const c of cards) {
    /* 没有 bookId 的卡片归不到任何文件夹，只能不计入 */
    if (!c.bookId) continue;
    bookOfCard.set(c.id, c.bookId);
    let row = agg.get(c.bookId);
    if (!row) {
      /* masteredCount / pausedCount 与 total 在同一趟循环里累加：
         统计口径天然一致，也不会为多两个字段再读一次库或再遍历一次卡片 */
      row = { bookId: c.bookId, total: 0, dueCount: 0, masteredCount: 0, pausedCount: 0, lastReviewedAt: null };
      agg.set(c.bookId, row);
    }
    row.total++;
    /* 与 listDueCards 同一套口径：suspended 不算待复习，否则文件夹数字和队列对不上 */
    if (c.state !== 'suspended' && typeof c.due === 'number' && c.due <= now) row.dueCount++;
    /* 暂停与掌握互斥：isMastered 里带 state !== 'suspended'，所以一张 interval 很长的暂停卡
       只进 pausedCount。两条判定分开写而不是 if/else，是为了让「暂停优先」这件事由
       isMastered 自己表达，避免以后改口径时漏改这个分支 */
    if (c.state === 'suspended') row.pausedCount++;
    if (isMasteredCard(c)) row.masteredCount++;
  }
  if (!agg.size) return [];
  const logs = fetchLogs ? await fetchLogs() : await all('reviewLogs');
  for (const l of logs) {
    const bookId = bookOfCard.get(l.cardId);
    /* 卡片已被删掉的残留日志归不了书，跳过而不是伪造一个分组 */
    if (!bookId) continue;
    const row = agg.get(bookId);
    if (!row || typeof l.ts !== 'number') continue;
    if (row.lastReviewedAt === null || l.ts > row.lastReviewedAt) row.lastReviewedAt = l.ts;
  }
  /* 待复习多的书排前面，其次卡片多的：首屏先看到今天有活干的书 */
  return Array.from(agg.values()).sort((a, b) => b.dueCount - a.dueCount || b.total - a.total);
}
/* 书内队列走 bookId 索引：全库卡片越多、书越多，扫 due 索引再筛 bookId 只会越来越慢 */
async function dueCardsByBook(bookId, now, cap) {
  /* 复用 all()：bookId 索引、缓存合并、超时重试、迁移错误上抛都在里面；
     刚 put 还没落盘的卡片必须进队列，否则生成完卡片点进书里是空的 */
  const rows = await all('cards', bookId);
  const list = rows
    .filter(r => r.state !== 'suspended' && typeof r.due === 'number' && r.due <= now)
    .sort((a, b) => a.due - b.due);
  return cap === Infinity ? list : list.slice(0, cap);
}
async function countDueByBook(bookId, now) {
  /* 与书内队列共用同一份过滤逻辑：索引 count 数不了 suspended（第一阶段踩过），
     单独写一条计数路径迟早会和队列长度对不上 */
  const list = await dueCardsByBook(bookId, now, Infinity);
  return list.length;
}

/* 批量改状态：一次事务内「先读后写」。put() 是「缓存立即生效 + 后台各自落盘」，
   批量走它就会变成 N 个事务排队，几十张卡时能明显感觉到卡顿；这里必须用一个
   readwrite 事务把所有写攒起来，由 IndexedDB 一次性提交或一次性回滚。 */
async function setCardsStateBulk(ids, state) {
  /* 同一批里重复的 id 只写一次：否则 updated 会把同一张卡数两遍，调用方的
     「已暂停 N 张」提示就会比实际多 */
  const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
  if (!list.length) return { updated: 0 };
  try {
    const out = await tx('cards', 'readwrite', os => {
      /* 统计对象要等到 t.oncomplete 才被取走，所以在请求回调里累加是安全的；
         事务一旦 abort 就走 catch 分支，这些数字不会被当成成功返回 */
      const stat = { updated: 0, written: [] };
      for (const id of list) {
        const rq = os.get(id);
        rq.onsuccess = () => {
          const rec = rq.result;
          /* 别的标签页可能刚把这张卡删了：跳过而不是抛错，否则一张脏 id 会让整批失败。
             同时也不清缓存——缓存里可能正躺着一张「已 put 但还没落盘」的新卡 */
          if (!rec) return;
          /* 展开原记录再改 state：due/interval/ease/reps/lapses 是 SM-2 的调度状态，
             改状态不能顺手把它们洗掉，否则复习进度全丢 */
          const next = { ...rec, state };
          os.put(next);
          stat.written.push(next);
          stat.updated++;
        };
      }
      return stat;
    });
    /* 事务提交后才回填缓存：先写缓存再落盘的话，写失败时界面会显示一个并不存在的结果 */
    for (const rec of out.written) cache.set('cards:' + rec.id, rec);
    return { updated: out.updated };
  } catch (e) {
    /* 迁移失败不是「没改成」，降级成 { updated: 0 } 会让 UI 以为只是没选中卡片，
       必须往上抛给「只读，可重建」的提示；普通读写失败才按现有设计降级 */
    if (isUpgradeError(e)) throw e;
    return { updated: 0 };
  }
}

/* 批量取：一次只读事务里发 N 个 get，而不是 N 次 getCard（每次都要新开事务）。
   不用 getAll 全表再筛：卡片上万时那会把整表读进内存。 */
function readCardsByIds(ids) {
  return new Promise((ok, no) => {
    openDB().then(d => {
      const t = d.transaction('cards', 'readonly');
      const os = t.objectStore('cards');
      const out = [];
      let left = ids.length;
      for (const id of ids) {
        const rq = os.get(id);
        rq.onsuccess = () => {
          /* 别的标签页删掉的卡在这里取不到，直接跳过：返回数组比输入短是正常的 */
          if (rq.result) out.push(rq.result);
          /* 全部请求回调完再 ok；先到先 push，所以顺序与 ids 不一致，调用方按 id 自己认 */
          if (--left === 0) ok(out);
        };
        rq.onerror = () => no(rq.error);
      }
      t.onabort = () => no(t.error);
    }).catch(no);
  });
}

async function getCardsBulk(ids) {
  const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
  if (!list.length) return [];
  /* 与 allBy 同款重试：受限环境里首次读事务可能不回调，别把「没读到」当成「卡片没了」 */
  let rows = null;
  try { rows = await withTimeout(readCardsByIds(list), 1200, null); }
  catch (e) { if (isUpgradeError(e)) throw e; rows = null; }
  if (rows === null) {
    try { rows = await withTimeout(readCardsByIds(list), 2500, null); }
    catch (e) { if (isUpgradeError(e)) throw e; rows = null; }
  }
  if (rows === null) rows = [];
  /* 刚 put 还没落盘的卡只存在于缓存里，必须合并进来，否则编辑完刷新看到的还是旧内容 */
  const merged = new Map(rows.map(r => [r.id, r]));
  for (const id of list) {
    const k = 'cards:' + id;
    if (cache.has(k)) merged.set(id, cache.get(k));
  }
  return Array.from(merged.values());
}

const IndexedDBAdapter = {
  name: 'idb',
  listBooks: () => all('books'),
  getBook: id => get('books', id),
  putBook: rec => put('books', rec),
  deleteBook: id => del('books', id),

  listAnnotations: bookId => all('annotations', bookId),
  putAnnotation: rec => put('annotations', rec),
  deleteAnnotation: id => del('annotations', id),

  listBookmarks: bookId => all('bookmarks', bookId),
  putBookmark: rec => put('bookmarks', rec),
  deleteBookmark: id => del('bookmarks', id),

  listSessions: bookId => all('sessions', bookId),
  putSession: rec => put('sessions', rec),
  deleteSession: id => del('sessions', id),

  listSkills: () => all('skills'),
  putSkill: rec => put('skills', rec),
  deleteSkill: id => del('skills', id),

  listChunks: bookId => all('chunks', bookId),
  putChunks: async (bookId, chunks) => {
    for (const c of chunks) put('chunks', { ...c, id: `${bookId}:${c.index}`, bookId });
    window.dispatchEvent(new CustomEvent('wb:chunks-changed', { detail: { bookId } }));
  },
  clearChunks: async bookId => {
    const rows = await all('chunks', bookId);
    for (const r of rows) del('chunks', r.id);
    window.dispatchEvent(new CustomEvent('wb:chunks-changed', { detail: { bookId } }));
  },

  /* 问答卡片：有 bookId 走 bookId 索引，省略则整表读 */
  listCards: bookId => all('cards', bookId),
  getCard: id => get('cards', id),
  putCard: rec => put('cards', rec),
  /* 批量新增/更新（阶段 4.3）：IDB 侧逐条 put（同一页面内本来就很快）；服务端侧走 1 次 /batch */
  putCards: async recs => {
    const list = Array.isArray(recs) ? recs : [];
    for (const rec of list) await put('cards', rec);
    return list.length;
  },
  deleteCard: id => del('cards', id),
  /* 到期队列按 due 升序截断；limit 省略即不截断 */
  listDueCards: (now, limit) => dueCards(now, Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : Infinity),
  countDueCards: now => countDue(now),
  /* 文件夹列表：待复习多的书排前面，一次遍历聚合，不做 N+1 查询。
     返回 [{ bookId, total, dueCount, masteredCount, pausedCount, lastReviewedAt }]，
     新增的两个计数字段是向后兼容的追加，老调用方只读原有字段不受影响 */
  listCardsByBook: () => cardsByBook(Date.now()),
  /* 书内到期队列按 due 升序截断；limit 省略即不截断 */
  listDueCardsByBook: (bookId, now, limit) => dueCardsByBook(
    bookId, now, Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : Infinity),
  countDueCardsByBook: (bookId, now) => countDueByBook(bookId, now),
  /* 批量暂停 / 恢复：一次事务，缺 id 跳过，返回实际写入条数 */
  setCardsState: (ids, state) => setCardsStateBulk(ids, state),
  /* 批量取：用于批量编辑后刷新单张，返回顺序与入参无关 */
  getCards: ids => getCardsBulk(ids),

  /* 复习记录只有 cardId 维度，没有 bookId */
  listReviewLogs: cardId => allBy('reviewLogs', cardId, 'cardId'),
  putReviewLog: rec => put('reviewLogs', rec),
  deleteReviewLog: id => del('reviewLogs', id),

  listStudySessions: bookId => all('studySessions', bookId),
  putStudySession: rec => put('studySessions', rec),
  deleteStudySession: id => del('studySessions', id),

  getMeta: key => get('meta', key),
  putMeta: (key, value) => put('meta', { id: key, value }),

  /* 首页汇总专用：只取各 store 的条数，不反序列化记录。
     为什么不能用 listBooks().length：books 记录里带 file Blob（一本几十 MB），
     首页为了显示「藏书 N 本」把整个书库读进内存，既慢又占内存。
     IndexedDB 的 count() 走索引计数，不读取记录体。 */
  async summaryStats() {
    const d = await openDB();
    const count = name => new Promise((ok, no) => {
      try {
        const rq = d.transaction(name, 'readonly').objectStore(name).count();
        rq.onsuccess = () => ok(rq.result || 0);
        rq.onerror = () => no(rq.error);
      } catch (e) { no(e); }
    });
    const [books, annotations, bookmarks, cards] = await Promise.all([
      count('books'), count('annotations'), count('bookmarks'), count('cards')
    ]);
    return { books, annotations, bookmarks, cards };
  },

  /* 备份：只导出有业务价值的数据，不含运行时缓存 */
  async exportAll() {
    const out = { __app: 'my-workbench', version: 1, exportedAt: new Date().toISOString(), tables: {} };
    for (const s of STORES) out.tables[s] = await all(s);
    for (const t of Object.keys(out.tables)) {
      out.tables[t] = out.tables[t].map(r => ({ ...r }));
    }
    return out;
  },
  async importAll(data) {
    if (!data || data.__app !== 'my-workbench' || !data.tables) throw new Error('不是本工作台的备份文件');
    /* 单事务写完全部 store：导入要么整体成功，要么整体失败回滚。
       旧实现逐条 put 且 put 内部吞掉事务错误，导入可能“返回成功”但实际没写全；
       另外必须等事务 complete 后再清缓存，否则紧接着 listBooks 可能读在落盘前。 */
    const d = await openDB();
    await new Promise((ok, no) => {
      const t = d.transaction(STORES, 'readwrite');
      try {
        for (const s of STORES) {
          const rows = data.tables[s] || [];
          const os = t.objectStore(s);
          for (const r of rows) if (r && r.id != null) os.put(r);
        }
      } catch (e) {
        try { t.abort(); } catch {}
        no(e);
        return;
      }
      t.oncomplete = () => ok();
      t.onerror = () => no(t.error);
      t.onabort = () => no(t.error);
    });
    cache.clear();
    return true;
  }
};

/* ══════════════ 服务端适配器（数据迁移 Stage 5） ══════════════
   覆盖 8 个小集合。books / chunks 仍然转调 IndexedDBAdapter——
   它们的大对象迁移是 Stage 6 的事，现在混进来只会把「哪份数据在哪」搞乱。 */

/* 搬到服务端的集合清单。顺序无关，但必须与 dataApi 的 COLLECTIONS.library 对得上。 */
const SERVER_COLLECTIONS = ['annotations', 'bookmarks', 'sessions', 'skills', 'cards', 'reviewLogs', 'studySessions', 'meta'];

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';

async function request(method, url, body) {
  const headers = { 'x-wb-token': token() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `图书馆数据服务返回 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON 用状态码 */ }
    throw new Error(msg);
  }
  return r.json();
}
const colUrl = (col, q) => `/api/data/library/${col}${q || ''}`;

/* 书籍二进制与索引的 URL。记录里存不带令牌的干净路径，读的时候再补令牌：
   这样数据库里不会因为令牌轮换而存下一堆失效 URL。 */
const assetUrl = (id, kind) => `/api/data/library/books/${encodeURIComponent(id)}/${kind}`;
function withToken(url) {
  if (typeof url !== 'string' || !url.startsWith('/api/')) return url;
  if (!token()) return url;
  return url + (url.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(token());
}
function stripToken(url) {
  if (typeof url !== 'string') return url;
  return url.replace(/([?&])t=[^&]*&?/, '$1').replace(/[?&]$/, '');
}
/* 从文件名取扩展名；没有就返回空串，由调用方给默认值。
   只留字母数字，防止文件名里带奇怪字符拼进查询参数。 */
function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/* 二进制上传：不能走 request()——那边会 JSON.stringify 把 Blob 变成 {} */
async function requestRaw(method, url, blob) {
  const r = await fetch(url, {
    method,
    headers: { 'x-wb-token': token() },
    body: blob,
    cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `二进制上传失败 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

async function fetchBlob(url) {
  const r = await fetch(withToken(url), { headers: { 'x-wb-token': token() }, cache: 'no-store' });
  if (!r.ok) throw new Error(`读取文件失败 ${r.status}`);
  return r.blob();
}

/* 分批导入一个集合。空数组也要发一次空批——迁移导入是「替换」语义，
   不发就清不掉服务端原有的数据。 */
async function importInBatches(col, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    await request('POST', '/api/data/migration/import', {
      module: 'library', collection: col, records: [], batchIndex: 0, totalBatches: 1
    });
    return;
  }
  const BATCH = 1000;
  const totalBatches = Math.ceil(list.length / BATCH);
  for (let i = 0; i < totalBatches; i++) {
    await request('POST', '/api/data/migration/import', {
      module: 'library', collection: col,
      records: list.slice(i * BATCH, (i + 1) * BATCH),
      batchIndex: i, totalBatches
    });
  }
}

/* 书籍从 IDB 接管：**按 id 合并**，不能「服务端非空就整体跳过」。
   真实事故：服务端先迁了示例书（1 本），用户库里还有别的书，整体跳过 →
   刷新后用户看到「书全没了」。必须先比对已有 id，只补缺失的那些。 */
async function migrateBooksFromIdb() {
  let legacy = [];
  try { legacy = await all('books'); } catch { return { migrated: 0 }; }
  if (!legacy.length) return { migrated: 0 };
  const known = new Set((await listAll('books')).map(b => String(b.id)));
  let migrated = 0;
  for (const b of legacy) {
    if (!b || b.id == null || known.has(String(b.id))) continue;
    const out = { ...b };
    if (b.file instanceof Blob) {
      const ext = extOf(b.file.name) || 'epub';
      await requestRaw('PUT', `${assetUrl(b.id, 'file')}?ext=${ext}`, b.file);
      out.file = assetUrl(b.id, 'file');
      if (b.file.name) out.fileName = b.file.name;
    }
    if (b.cover instanceof Blob) {
      const ext = extOf(b.cover.name) || 'jpg';
      await requestRaw('PUT', `${assetUrl(b.id, 'cover')}?ext=${ext}`, b.cover);
      out.cover = assetUrl(b.id, 'cover');
    }
    await putCol('books', out);
    migrated++;
  }
  return { migrated };
}

/* 普通集合的接管：同样按 id 合并，只补服务端没有的。
   不能用「集合非空就跳过」——用户可能已经有部分数据在服务端，
   而浏览器旧库里还有更早的记录。也不能用 import 的替换语义（会覆盖服务端）。 */
async function migrateCollectionFromIdb(col) {
  let legacy = [];
  try { legacy = await all(col); } catch { return 0; }
  if (!legacy.length) return 0;
  const known = new Set((await listAll(col)).map(r => String(r.id)));
  let n = 0;
  for (const r of legacy) {
    if (!r || r.id == null || known.has(String(r.id))) continue;
    await putCol(col, r);
    n++;
  }
  return n;
}

/* 全文索引从 IDB 接管：按书判断，服务端已有该书的索引就不动。
   一本书一个文件（library/index/<bookId>.json），和 Stage 0 定的布局一致。 */
async function migrateChunksFromIdb() {
  let books = [];
  try { books = await listAll('books'); } catch { return { migrated: 0 }; }
  let count = 0;
  for (const b of books) {
    try {
      const existing = await request('GET', `/api/data/library/index/${encodeURIComponent(b.id)}`);
      if (Array.isArray(existing) && existing.length) continue;
    } catch { /* 404 表示还没有索引，继续迁移 */ }
    let chunks = [];
    try { chunks = await all('chunks', b.id); } catch { chunks = []; }
    if (!chunks.length) continue;
    await request('PUT', `/api/data/library/index/${encodeURIComponent(b.id)}`, chunks);
    count++;
  }
  return { migrated: count };
}

/* 分页读全量。不能只发一次 limit=1000——卡片/复习日志可能上万，
   只取第一页会让「按书聚合」「导出」这类操作静默漏数据。 */
async function listAll(col, filter) {
  const out = [];
  let offset = 0;
  for (;;) {
    const q = `?limit=1000&offset=${offset}` + (filter ? '&filter=' + encodeURIComponent(filter) : '');
    const r = await request('GET', colUrl(col, q));
    const items = r.items || [];
    out.push(...items);
    if (!items.length || out.length >= (r.total || 0)) break;
    offset += items.length;
    /* 防御：total 异常时不至于无限循环 */
    if (offset > 200000) break;
  }
  return out;
}
const countCol = async (col, filter) => (await request('GET', colUrl(col, '?countOnly=1' + (filter ? '&filter=' + encodeURIComponent(filter) : '')))).total;

async function putCol(col, rec) {
  if (!rec || rec.id == null) throw new Error('记录缺少 id');
  const r = await request('PUT', colUrl(col, '/' + encodeURIComponent(rec.id)), rec);
  return r.item || rec;
}
async function delCol(col, id) {
  await request('DELETE', colUrl(col, '/' + encodeURIComponent(id)));
  return true;
}
async function byIds(col, ids) {
  const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
  const out = [];
  /* 分块：URL 太长会被中间层截断，40 个 id 一段约几百字符，安全 */
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40);
    const r = await request('GET', colUrl(col, '?ids=' + chunk.map(encodeURIComponent).join(',')));
    out.push(...(r.items || []));
  }
  return out;
}

const ServerAdapter = {
  name: 'server',

  /* 首次接管：逐集合按 id 合并（只补服务端没有的），不会覆盖用户已在服务端的数据。
     书籍单独处理：file/cover 是 Blob，必须先上传二进制再写元数据。 */
  async init() {
    await migrateBooksFromIdb();
    for (const col of SERVER_COLLECTIONS) await migrateCollectionFromIdb(col);
    await migrateChunksFromIdb();
    return true;
  },

  /* ── books / chunks：Stage 6 起也走服务端 ──
     书籍记录在服务端只存元数据，file/cover 是相对 URL 字符串（不再存 Blob）；
     真正的二进制放在 library/books/<id>.<ext> 与 library/covers/ 下。
     这样 listBooks 不会把几十 MB 的书读进内存（性能契约 C2）。 */

  async listBooks() {
    const rows = await listAll('books');
    /* 封面要能直接塞进 <img src>：URL 上补令牌。令牌本来就写在页面 meta 里，
       放进 src 不比现在更暴露；不加的话 <img> 带不了自定义头，封面会 401。 */
    return rows.map(b => ({ ...b, cover: withToken(b.cover) }));
  },

  /* 打开书时把文件取成 Blob 再交给 foliate —— 调用点（reader.js）完全不用改。
     只在「打开这本书」时发生一次，内存里同时只有一本。

     ⚠ 必须包成 File 而不是裸 Blob：foliate 的 view.open() 会按文件名判断格式
     （`isCBZ({name})` 里直接 `name.endsWith('.cbz')`），裸 Blob 没有 name，
     会抛 "Cannot read properties of undefined (reading 'endsWith')"。这个坑踩过。 */
  async getBook(id) {
    const rec = (await byIds('books', [id]))[0] || null;
    if (!rec) return null;
    const out = { ...rec, cover: withToken(rec.cover) };
    if (typeof rec.file === 'string' && rec.file) {
      try {
        const blob = await fetchBlob(rec.file);
        const name = rec.fileName || `${rec.id}.epub`;
        out.file = new File([blob], name, { type: blob.type || 'application/epub+zip' });
      } catch (e) { console.warn('书籍文件读取失败：', e && e.message || e); out.file = null; }
    }
    return out;
  },

  /* 保存书籍：元数据写集合，Blob 走流式上传，记录里只留 URL。
     顺序很重要——先传文件再写元数据。反过来的话，元数据先落盘但文件传失败，
     书架上会出现一本「点开没内容」的书；先传文件最多留个孤儿文件，不影响使用。 */
  async putBook(rec) {
    const { file, cover, ...meta } = rec;
    const out = { ...meta };
    if (file instanceof Blob) {
      const ext = extOf(file.name) || 'epub';
      await requestRaw('PUT', `${assetUrl(rec.id, 'file')}?ext=${ext}`, file);
      out.file = assetUrl(rec.id, 'file');
      /* 记住原始文件名：getBook 要包成 File 交给 foliate，没有 name 会报 endsWith 错误 */
      if (file.name) out.fileName = file.name;
    } else if (typeof file === 'string' && file) {
      out.file = stripToken(file);
    }
    if (cover instanceof Blob) {
      const ext = extOf(cover.name) || 'jpg';
      await requestRaw('PUT', `${assetUrl(rec.id, 'cover')}?ext=${ext}`, cover);
      out.cover = assetUrl(rec.id, 'cover');
    } else if (typeof cover === 'string' && cover) {
      out.cover = stripToken(cover);
    }
    const saved = await putCol('books', out);
    return { ...saved, cover: withToken(saved.cover) };
  },

  /* 删除书籍要连带清理文件、封面与索引，否则 data/ 里会堆孤儿文件，
     备份也会越打越大（Stage 6 验收明确要求三处同步消失）。 */
  async deleteBook(id) {
    await delCol('books', id);
    for (const [m, url] of [
      ['DELETE', assetUrl(id, 'file')],
      ['DELETE', assetUrl(id, 'cover')],
      ['DELETE', `/api/data/library/index/${encodeURIComponent(id)}`]
    ]) {
      try { await request(m, url); } catch { /* 文件本来就不存在时不算失败 */ }
    }
    return true;
  },

  async listChunks(bookId) {
    const r = await request('GET', `/api/data/library/index/${encodeURIComponent(bookId)}`);
    return Array.isArray(r) ? r : [];
  },
  async putChunks(bookId, chunks) {
    await request('PUT', `/api/data/library/index/${encodeURIComponent(bookId)}`, chunks);
    window.dispatchEvent(new CustomEvent('wb:chunks-changed', { detail: { bookId } }));
  },
  async clearChunks(bookId) {
    /* 没有 DELETE 时用 PUT 空数组也能清空；这里优先 DELETE（语义更直白），失败再退回空数组 */
    try { await request('DELETE', `/api/data/library/index/${encodeURIComponent(bookId)}`); }
    catch { await request('PUT', `/api/data/library/index/${encodeURIComponent(bookId)}`, []); }
    window.dispatchEvent(new CustomEvent('wb:chunks-changed', { detail: { bookId } }));
  },

  /* ── 八个集合 ── */
  listAnnotations: bookId => listAll('annotations', 'bookId:' + bookId),
  putAnnotation: rec => putCol('annotations', rec),
  deleteAnnotation: id => delCol('annotations', id),

  listBookmarks: bookId => listAll('bookmarks', 'bookId:' + bookId),
  putBookmark: rec => putCol('bookmarks', rec),
  deleteBookmark: id => delCol('bookmarks', id),

  listSessions: bookId => listAll('sessions', 'bookId:' + bookId),
  putSession: rec => putCol('sessions', rec),
  deleteSession: id => delCol('sessions', id),

  listSkills: () => listAll('skills'),
  putSkill: rec => putCol('skills', rec),
  deleteSkill: id => delCol('skills', id),

  listCards: bookId => (bookId ? listAll('cards', 'bookId:' + bookId) : listAll('cards')),
  getCard: async id => (await byIds('cards', [id]))[0] || null,
  putCard: rec => putCol('cards', rec),
  /* 批量新增/更新（阶段 4.3）：一次 POST /batch（全部 put op）→ 服务端一次原子写。
     用于「按章节生成卡片」一次 3–5 张的场景：从 N 次 PUT 降到 1 次请求。 */
  async putCards(recs) {
    const list = Array.isArray(recs) ? recs.filter(r => r && r.id != null) : [];
    if (!list.length) return 0;
    await request('POST', colUrl('cards', '/batch'), { ops: list.map(record => ({ op: 'put', record })) });
    return list.length;
  },
  deleteCard: id => delCol('cards', id),

  /* 到期队列：服务端按 due 数值范围过滤，再在本地排掉 suspended。
     为什么不用「全表拉回来筛」：卡片上万时那是最典型的卡顿来源（C1）。 */
  async listDueCards(now, limit) {
    const rows = await listAll('cards', `due:<=${now}`);
    const list = rows
      .filter(r => r.state !== 'suspended' && typeof r.due === 'number' && r.due <= now)
      .sort((a, b) => a.due - b.due);
    return Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list;
  },
  async countDueCards(now) { return (await this.listDueCards(now)).length; },

  listCardsByBook: () => cardsByBook(Date.now(), () => listAll('cards'), () => listAll('reviewLogs')),

  async listDueCardsByBook(bookId, now, limit) {
    const rows = await listAll('cards', 'bookId:' + bookId);
    const list = rows
      .filter(r => r.state !== 'suspended' && typeof r.due === 'number' && r.due <= now)
      .sort((a, b) => a.due - b.due);
    return Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list;
  },
  async countDueCardsByBook(bookId, now) { return (await this.listDueCardsByBook(bookId, now)).length; },

  /* 批量改状态（阶段 4.3）：旧实现是「GET 完整记录 + 逐条 PUT」→ N 次全量写。
     现在 = 1 次 GET（?ids= 走服务端 id 索引）+ 1 次 POST /batch（只 patch state 字段）：
       · patch 只带 state → 服务端合并时保留 due/interval/ease/reps/lapses 等 SM-2 调度字段；
       · 只对 GET 到的记录发 patch → 不存在的 id 被跳过（与旧行为一致，不会让整批失败）；
       · 一次原子写：整批成功或整批不写（旧实现逐条 PUT 中途失败会留下半批已改）。 */
  async setCardsState(ids, state) {
    const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
    if (!list.length) return { updated: 0 };
    const rows = await byIds('cards', list);
    if (!rows.length) return { updated: 0 };
    await request('POST', colUrl('cards', '/batch'), {
      ops: rows.map(rec => ({ op: 'patch', id: rec.id, patch: { state } }))
    });
    return { updated: rows.length };
  },
  getCards: ids => byIds('cards', ids),

  listReviewLogs: cardId => listAll('reviewLogs', 'cardId:' + cardId),
  putReviewLog: rec => putCol('reviewLogs', rec),
  deleteReviewLog: id => delCol('reviewLogs', id),

  listStudySessions: bookId => listAll('studySessions', 'bookId:' + bookId),
  putStudySession: rec => putCol('studySessions', rec),
  deleteStudySession: id => delCol('studySessions', id),

  getMeta: async key => (await byIds('meta', [key]))[0] || null,
  putMeta: (key, value) => putCol('meta', { id: key, value }),

  /* 首页汇总：books 仍数 IndexedDB，其余三个走服务端 countOnly（不读整表）。 */
  async summaryStats() {
    const idb = await IndexedDBAdapter.summaryStats();
    const [annotations, bookmarks, cards] = await Promise.all([
      countCol('annotations'), countCol('bookmarks'), countCol('cards')
    ]);
    return { books: idb.books, annotations, bookmarks, cards };
  },

  /* 备份：完整备份（Stage 6 补全）。
     books 要把二进制取成 Blob 一起带走，否则换台机器恢复出来全是打不开的书。
     chunks 在服务端按书拆文件，而备份格式是平铺数组，这里拼回去。 */
  async exportAll() {
    const tables = {};
    for (const col of SERVER_COLLECTIONS) tables[col] = await listAll(col);
    const books = await listAll('books');
    tables.books = [];
    for (const b of books) {
      const rec = { ...b };
      if (typeof b.file === 'string' && b.file) {
        try { rec.file = await fetchBlob(b.file); } catch { rec.file = null; }
      }
      if (typeof b.cover === 'string' && b.cover) {
        try { rec.cover = await fetchBlob(b.cover); } catch { rec.cover = null; }
      }
      tables.books.push(rec);
    }
    tables.chunks = [];
    for (const b of tables.books) {
      try {
        const cs = await request('GET', `/api/data/library/index/${encodeURIComponent(b.id)}`);
        if (Array.isArray(cs)) tables.chunks.push(...cs);
      } catch { /* 这本书没有索引，跳过 */ }
    }
    return { __app: 'my-workbench', version: 1, exportedAt: new Date().toISOString(), tables };
  },

  /* 恢复：整体替换。书籍 Blob 先上传再写元数据；chunks 按 bookId 分组写回 index/。 */
  async importAll(data) {
    if (!data || data.__app !== 'my-workbench' || !data.tables) throw new Error('不是本工作台的备份文件');
    const books = Array.isArray(data.tables.books) ? data.tables.books : [];
    const bookRecords = [];
    for (const b of books) {
      if (!b || b.id == null) continue;
      const rec = { ...b };
      if (b.file instanceof Blob) {
        const ext = extOf(b.file.name) || 'epub';
        await requestRaw('PUT', `${assetUrl(b.id, 'file')}?ext=${ext}`, b.file);
        rec.file = assetUrl(b.id, 'file');
      }
      if (b.cover instanceof Blob) {
        const ext = extOf(b.cover.name) || 'jpg';
        await requestRaw('PUT', `${assetUrl(b.id, 'cover')}?ext=${ext}`, b.cover);
        rec.cover = assetUrl(b.id, 'cover');
      }
      bookRecords.push(rec);
    }
    for (const col of SERVER_COLLECTIONS) {
      await importInBatches(col, data.tables[col]);
    }
    await importInBatches('books', bookRecords);
    const chunks = Array.isArray(data.tables.chunks) ? data.tables.chunks : [];
    const byBook = new Map();
    for (const c of chunks) {
      if (!c || !c.bookId) continue;
      if (!byBook.has(c.bookId)) byBook.set(c.bookId, []);
      byBook.get(c.bookId).push(c);
    }
    for (const [bookId, list] of byBook) {
      await request('PUT', `/api/data/library/index/${encodeURIComponent(bookId)}`, list);
    }
    return true;
  }
};

/* ── 适配器选择与对外门面 ── */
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
storage.closeIdb = async () => { try { const d = await dbPromise; if (d) d.close(); } catch { /* 连接可能已关闭 */ } dbPromise = null; };

/* 给探针/诊断用：当前实际选中的适配器名。不参与业务逻辑。 */
storage.activeAdapter = async () => (await pickAdapter()).name;
