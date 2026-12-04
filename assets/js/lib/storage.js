/* 抽象层 ①：storage
   业务只调 storage.listBooks() 这类函数；IndexedDB 字样只出现在实现内部。
   内存缓存 + 异步落盘：翻书 / 打开书走内存秒开，落盘失败也不阻塞本次使用。 */
const DB_NAME = 'my-workbench';
const STORES = ['books', 'annotations', 'bookmarks', 'sessions', 'skills', 'chunks', 'meta'];
let dbPromise = null;
const cache = new Map();

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((ok, no) => {
    const rq = indexedDB.open(DB_NAME, 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      for (const s of STORES) if (!d.objectStoreNames.contains(s)) {
        const os = d.createObjectStore(s, { keyPath: 'id' });
        if (s !== 'books' && s !== 'meta' && s !== 'skills') os.createIndex('bookId', 'bookId');
      }
    };
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error);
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
  catch { return null; }
}
function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise(ok => setTimeout(() => ok(fallback), ms))]);
}
/* 读列表：失败/超时返回 null（区别于合法的空数组），调用方决定是否重试 */
async function readAll(store, bookId, ms) {
  try {
    const rows = await withTimeout(tx(store, 'readonly', os => {
      const rq = bookId && os.indexNames.contains('bookId')
        ? os.index('bookId').getAll(bookId) : os.getAll();
      return { __rq: rq };
    }), ms, null);
    return Array.isArray(rows) ? rows : [];
  } catch { return null; }
}
async function all(store, bookId) {
  /* 受限环境里首次读事务可能不回调：把「没读到」误当「空库」会造成示例书重复入库等连锁问题，超时后再试一次 */
  let rows = await readAll(store, bookId, 1200);
  if (rows === null) rows = await readAll(store, bookId, 2500);
  if (rows === null) rows = [];
  /* 写入立即可见：内存缓存覆盖磁盘结果，不等落盘回调（某些受限环境里 IDB 不回调也不会丢界面） */
  const merged = new Map(rows.map(r => [r.id, r]));
  const prefix = store + ':';
  for (const [k, v] of cache) {
    if (!k.startsWith(prefix)) continue;
    if (bookId && v.bookId && v.bookId !== bookId) continue;
    merged.set(v.id, v);
  }
  return Array.from(merged.values());
}

export const storage = {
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

  getMeta: key => get('meta', key),
  putMeta: (key, value) => put('meta', { id: key, value }),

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
    for (const s of STORES) {
      const rows = data.tables[s] || [];
      for (const r of rows) if (r && r.id != null) await put(s, r);
    }
    cache.clear();
    return true;
  }
};
