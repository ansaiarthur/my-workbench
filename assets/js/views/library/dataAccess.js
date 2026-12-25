/* 图书馆模块 · 内部数据访问门面 data + 标注/书架缓存（阶段 5.2c 从 state.js 抽出）
   ────────────────────────────────────────────────────────────────
   业务只用这里的函数与 storage 接口（业务不出现 indexedDB 字样）。
   · annCache：标注列表按书缓存（LRU 20）；写入/删除即失效（saveAnnotation / deleteAnnotation）。
   · booksCache / booksPromise：书架列表会话级缓存（只缓存元数据 books.json 6.8KB）；saveBook / removeBook 失效。
   · 阶段 4.4：两个缓存统一登记到 CacheRegistry（DATA_RESTORED → 清空）；
     写入后的局部失效仍走各自的显式调用。
   本文件由 state.js 聚合 re-export（既有 `import { data } from './state.js'` 不变）。 */
import { storage } from '../../lib/storage.js';
import { createLruCache } from '../../lib/lruCache.js';
import { registerCache, CACHE_EVENTS } from '../../lib/cacheRegistry.js';

/* ---------- 数据操作（业务不出现 indexedDB 字样） ---------- */
/* 标注列表按书缓存：万级标注时避免重复读 IDB；写入/删除即失效。
   上限 20 本书，与 search.js 的 chunks 缓存同口径（性能契约 C3 的示例值）：
   标注是内存里的对象引用而不是深拷贝，20 本书的数组常驻开销可控；被淘汰的书
   下次打开时重读一次 IDB 即可，比「用多久就常驻多少本」划算。 */
const annCache = createLruCache(20);
/* 书架列表的会话级缓存：同一次运行里反复 render（搜索/筛选/拖拽）不再每次全量 listBooks。
   saveBook / removeBook 会失效。只缓存元数据（books.json 6.8KB），不涉及 EPUB 文件。 */
let booksCache = null;
let booksPromise = null;
function invalidateBooksCache() { booksCache = null; booksPromise = null; }
/* 阶段 4.4：两个缓存（标注 / 书架列表）的失效订阅统一登记到 CacheRegistry。
   写入后的局部失效（saveAnnotation 删对应书、saveBook 清书架）仍走各自的显式调用。 */
registerCache('library.annotations', {
  events: [CACHE_EVENTS.DATA_RESTORED],
  invalidate: () => annCache.clear()
});
registerCache('library.books', {
  events: [CACHE_EVENTS.DATA_RESTORED],
  invalidate: () => invalidateBooksCache()
});

export const data = {
  books: () => {
    if (booksCache) return Promise.resolve(booksCache);
    if (!booksPromise) booksPromise = storage.listBooks().then(bs => { booksCache = bs; return bs; }, err => { booksPromise = null; throw err; });
    return booksPromise;
  },
  book: id => storage.getBook(id),
  saveBook: async b => { const r = await storage.putBook(b); invalidateBooksCache(); return r; },
  async removeBook(id) {
    /* 先记下卡片 id 再删卡片：复习记录挂在卡片上，顺序反了就查不到该清哪些记录 */
    const cardIds = new Set((await storage.listCards(id)).map(c => c.id));
    for (const log of await storage.listReviewLogs()) {
      if (cardIds.has(log.cardId)) await storage.deleteReviewLog(log.id);
    }
    for (const [list, del] of [
      [storage.listAnnotations, storage.deleteAnnotation],
      [storage.listBookmarks, storage.deleteBookmark],
      [storage.listSessions, storage.deleteSession],
      [storage.listCards, storage.deleteCard],
      [storage.listStudySessions, storage.deleteStudySession]
    ]) {
      const rows = await list.call(storage, id);
      for (const r of rows) await del.call(storage, r.id);
    }
    await storage.clearChunks(id);
    await storage.deleteBook(id);
    invalidateBooksCache();
  },
  annotations: async bookId => {
    if (annCache.has(bookId)) return annCache.get(bookId);
    const rows = await storage.listAnnotations(bookId);
    annCache.set(bookId, rows);
    return rows;
  },
  saveAnnotation: async a => { annCache.delete(a.bookId); return storage.putAnnotation(a); },
  deleteAnnotation: async id => {
    const owner = [...annCache.keys()].find(k => (annCache.get(k) || []).some(a => a.id === id));
    if (owner) annCache.delete(owner);
    return storage.deleteAnnotation(id);
  },
  bookmarks: bookId => storage.listBookmarks(bookId),
  saveBookmark: b => storage.putBookmark(b),
  deleteBookmark: id => storage.deleteBookmark(id),
  sessions: bookId => storage.listSessions(bookId),
  saveSession: s => storage.putSession(s),
  deleteSession: id => storage.deleteSession(id),
  skills: () => storage.listSkills(),
  saveSkill: s => storage.putSkill(s),
  deleteSkill: id => storage.deleteSkill(id),
  chunks: bookId => storage.listChunks(bookId),
  meta: (k, v) => v === undefined ? storage.getMeta(k) : storage.putMeta(k, v)
};
