/* 图书馆存储层 · 旧 IndexedDB → 本地服务（data/）首次接管（阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   迁移关系（当前真实逻辑，2026-12-26）：
     · 旧数据来源：浏览器 IndexedDB `my-workbench`（v2，10 个 store）——`idbCore.all()` 读取；
       当前 `mw.data.mode` 未设置时，首次 `pickAdapter()` 会调用 `ServerAdapter.init()` → `migrateAll()`：
         ① `migrateBooksFromIdb`：books 按 id 合并；file/cover 是 Blob 的先 PUT 二进制到
            library/books|covers，再把记录里的字段换成相对 URL（并保留 fileName）；
         ② `migrateCollectionFromIdb` × 8 个普通集合（SERVER_COLLECTIONS）：按 id 合并，只补缺；
         ③ `migrateChunksFromIdb`：按书判断，服务端已有非空索引就跳过，否则把 IDB 里的 chunks
            整本 PUT 到 library/index/<bookId>.json。
       全部「按 id 合并、只补服务端没有的」——绝不能用「服务端非空就整体跳过」或替换语义覆盖用户数据。
     · 迁移成功后 `facade.pickAdapter()` 会 `setDataMode('server')`；任何一步抛错则回退 IndexedDBAdapter
       （不写 mode，下次页面加载会再试一次）。
     · `mw.data.mode='idb'` 或探针页：直接走 IndexedDBAdapter（回滚路径），不跑接管。
     · 旧 IndexedDB 数据一直保留到用户主动「释放旧数据」（`legacyCleanup.releaseLegacy`，Stage 7）：
       那里会先校验 mode=server + 服务端每项条数不少于浏览器 + 先整库备份，再删库。
     · 注意：当前 `ServerAdapter.init()` 每次页面加载都会执行一遍上述扫描（幂等但会读旧库）；
       迁移完成标记 / 跳过已完成扫描是阶段 5.4 的待办，本文件尚未实现。
   随手记 / 任务管理有各自独立的双适配器与接管逻辑（lib/noteStore.js、views/tasks/taskStore.js），
   不在本文件；它们同属「旧 IndexedDB → 服务端」的迁移关系，5.4 需要一并梳理。 */
import { all } from './idbCore.js';
import {
  SERVER_COLLECTIONS, listAll, putCol, requestRaw, assetUrl, extOf, request
} from './serverClient.js';

/* 书籍从 IDB 接管：**按 id 合并**，不能「服务端非空就整体跳过」。
   真实事故：服务端先迁了示例书（1 本），用户库里还有别的书，整体跳过 →
   刷新后用户看到「书全没了」。必须先比对已有 id，只补缺失的那些。 */
export async function migrateBooksFromIdb() {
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
export async function migrateCollectionFromIdb(col) {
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
   一本书一个文件（library/index/<bookId>.json），与数据目录布局一致（docs/DATA-MIGRATION.md §3.2）。 */
export async function migrateChunksFromIdb() {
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

/* 一次接管的完整顺序：books（含二进制）→ 8 个普通集合 → 全文索引。
   顺序不能反：chunks 按「服务端已有 books」逐本判断；books 必须先落盘。
   任一步失败会向上抛，由 facade.pickAdapter() 捕获并回退 IndexedDBAdapter。 */
export async function migrateAll() {
  await migrateBooksFromIdb();
  for (const col of SERVER_COLLECTIONS) await migrateCollectionFromIdb(col);
  await migrateChunksFromIdb();
  return true;
}
