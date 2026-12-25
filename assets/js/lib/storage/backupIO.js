/* 图书馆存储层 · 全量备份导出 / 导入（两种适配器共用一套格式）（阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   导出信封：{ __app: 'my-workbench', version: 1, exportedAt, tables: { <store/集合>: [...] } }
     · IndexedDB 适配器：逐 store all() 后浅拷贝；含 10 个 store（books/…/studySessions，含 chunks）。
     · 服务端适配器：8 个普通集合 + books（把 file/cover 的相对 URL 取成 Blob 一起带走，
       否则换台机器恢复出来全是打不开的书）+ chunks（服务端按书拆成 index/<bookId>.json，
       备份格式是平铺数组，这里拼回去）。
   导入语义：
     · IndexedDB：单事务写完全部 store（整体成功或整体回滚），事务 complete 后才清缓存。
     · 服务端：books 的 Blob 先上传再写元数据；8 个普通集合与 books 走 migration/import 分批替换；
       chunks 按 bookId 分组 PUT 回 index/<bookId>.json。
   注意：这里的 importAll 是「替换整库」语义（备份恢复）；首次接管（按 id 合并）在 migrateFromIdb.js。 */
import { STORES, openDB, cache, all } from './idbCore.js';
import {
  SERVER_COLLECTIONS, listAll, fetchBlob, request, importInBatches, requestRaw, assetUrl, extOf
} from './serverClient.js';

/* ── IndexedDB 适配器的导出 / 导入 ── */
export async function exportIdbAll() {
  const out = { __app: 'my-workbench', version: 1, exportedAt: new Date().toISOString(), tables: {} };
  for (const s of STORES) out.tables[s] = await all(s);
  for (const t of Object.keys(out.tables)) {
    out.tables[t] = out.tables[t].map(r => ({ ...r }));
  }
  return out;
}

export async function importIdbAll(data) {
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

/* ── 服务端适配器的导出 / 导入 ── */
export async function exportServerAll() {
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
}

export async function importServerAll(data) {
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
