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
     · 阶段 5.4 起 `ServerAdapter.init()` 走 `initServerMigration()`（本文件底部）：
       先用 `storeCounts()` 的旧库 count() 指纹对照 manifest 的迁移完成标记（migrationVersion/
       completedAt/legacySource + migration.modules.library.fingerprint，见 lib/migrationMarker.js）：
         - 已完成且指纹未变 → 直接跳过（不读记录、不上传、不拍快照）；
         - 首次 / 旧库有变化 / 上次 in_progress 中断 → begin（拍迁移前快照 backups/pre-migration-*.zip
           + 写 in_progress）→ 下面三个 migrate* → 校验 → complete（服务端核对 count 后才写完成标记）。
       原始 `migrateAll()` 保留为「无标记的纯合并」，供参考/测试。
   随手记 / 任务管理有各自独立的双适配器与接管逻辑（lib/noteStore.js、views/tasks/taskStore.js），
   它们同样在 5.4 接入了 runMarkedMigration（按 id 合并 + 同一份 manifest 标记/指纹）。 */
import { all, storeCounts } from './idbCore.js';
import {
  SERVER_COLLECTIONS, listAll, putCol, requestRaw, assetUrl, extOf, request
} from './serverClient.js';
import { runMarkedMigration } from '../migrationMarker.js';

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
  try { books = await listAll('books'); } catch { return { migrated: 0, uploaded: [] }; }
  let count = 0;
  const uploaded = [];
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
    uploaded.push(b.id);
  }
  return { migrated: count, uploaded };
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

/* 阶段 5.4：带完成标记的「服务端首次接管」入口（ServerAdapter.init() 调它）。
   legacyCounts = 旧库 10 个 store 的 count()（books/8 集合/chunks；不读记录体）。
   eligibleCounts = 同样的计数（library 的记录都按原样迁移，不过滤）。
   校验：
     · 8 个普通集合 + books：服务端 counts（GET /api/data/manifest 实时统计）≥ 旧库 count；
     · chunks：本次上传过索引的每本书回读 index 必须是非空数组（服务端没有 chunks 的 count 接口，
       所以按「有旧 chunks 的书索引已存在且非空」校验；旧逻辑对已有非空索引的书不动，视为已迁移）。 */
export async function initServerMigration() {
  return runMarkedMigration({
    module: 'library',
    request,
    legacyCounts: async () => {
      try { return await storeCounts(); } catch { return {}; }
    },
    migrate: async ({ legacyCounts }) => {
      await migrateBooksFromIdb();
      for (const col of SERVER_COLLECTIONS) await migrateCollectionFromIdb(col);
      const ch = await migrateChunksFromIdb();
      return { eligibleCounts: legacyCounts, uploadedChunkBooks: (ch && ch.uploaded) || [] };
    },
    verify: async ({ eligibleCounts, manifest, extra }) => {
      const sc = (manifest && manifest.counts && manifest.counts.library) || {};
      const bad = [];
      for (const col of [...SERVER_COLLECTIONS, 'books']) {
        const need = Number(eligibleCounts[col]) || 0;
        const have = Number(sc[col]) || 0;
        if (have < need) bad.push(`${col} 服务端 ${have} < 旧库 ${need}`);
      }
      for (const id of (extra.uploadedChunkBooks || [])) {
        try {
          const got = await request('GET', `/api/data/library/index/${encodeURIComponent(id)}`);
          if (!Array.isArray(got) || !got.length) bad.push(`chunks 索引为空：${id}`);
        } catch (e) { bad.push(`chunks 索引不可读：${id}`); }
      }
      return bad.length ? { ok: false, reason: bad.join('；') } : { ok: true };
    }
  });
}
