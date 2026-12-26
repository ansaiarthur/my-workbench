/* 图书馆存储层 · 服务端适配器（默认模式：数据在 data/；阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   服务端模式下的数据位置（docs/DATA-MIGRATION.md §3.2）：
     · 8 个普通集合（annotations/bookmarks/sessions/skills/cards/reviewLogs/studySessions/meta）
       → data/library/collections/<col>.json
     · books 元数据 → data/library/collections/books.json；file/cover 二进制 →
       data/library/books/<id>.<ext>、data/library/covers/<id>.<ext>（记录里只存相对 URL）
     · 全文索引 → data/library/index/<bookId>.json（一本书一个文件）
   books / chunks 自数据迁移 Stage 6 起也走服务端（不再转调 IndexedDBAdapter）；
   ServerAdapter 唯一用到 IDB 的地方是 summaryStats 的 books 计数（沿用旧口径，_probe81 固定）。
   首次接管旧 IndexedDB 的迁移在 migrateFromIdb.js；全量导出/导入在 backupIO.js。 */
import {
  request, colUrl, assetUrl, withToken, stripToken, extOf, requestRaw, fetchBlob,
  listAll, countCol, putCol, delCol, byIds
} from './serverClient.js';
import { initServerMigration } from './migrateFromIdb.js';
import { cardsByBook } from './idbCards.js';
import { IndexedDBAdapter } from './idbAdapter.js';
import { exportServerAll, importServerAll } from './backupIO.js';

export const ServerAdapter = {
  name: 'server',

  /* 首次接管（阶段 5.4 起带迁移完成标记）：逐集合按 id 合并（只补服务端没有的），不会覆盖
     用户已在服务端的数据。书籍单独处理：file/cover 是 Blob，必须先上传二进制再写元数据。
     initServerMigration 先比旧库 count() 指纹与 manifest 标记：已完成且未变 → 直接跳过；
     否则拍迁移前快照 → in_progress → 合并 → 校验 → complete 写 migrationVersion/completedAt。 */
  async init() {
    return initServerMigration();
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

  /* 阶段 4 修复：不传 cardId 时要读「全部复习记录」（统计 / 清空学习记录用）。
     原实现无参时拼出 filter=cardId:undefined → 永远 0 条（IDB 路径无参是 getAll）。 */
  listReviewLogs: cardId => listAll('reviewLogs', cardId ? 'cardId:' + cardId : undefined),
  putReviewLog: rec => putCol('reviewLogs', rec),
  deleteReviewLog: id => delCol('reviewLogs', id),

  listStudySessions: bookId => listAll('studySessions', 'bookId:' + bookId),
  putStudySession: rec => putCol('studySessions', rec),
  deleteStudySession: id => delCol('studySessions', id),

  getMeta: async key => (await byIds('meta', [key]))[0] || null,
  putMeta: (key, value) => putCol('meta', { id: key, value }),

  /* 首页汇总：books 仍数 IndexedDB（沿用迁移前口径，_probe81 ⑤ 固定），
     其余三个走服务端 countOnly（不读整表）。 */
  async summaryStats() {
    const idb = await IndexedDBAdapter.summaryStats();
    const [annotations, bookmarks, cards] = await Promise.all([
      countCol('annotations'), countCol('bookmarks'), countCol('cards')
    ]);
    return { books: idb.books, annotations, bookmarks, cards };
  },

  /* 完整备份：books 的二进制取成 Blob、chunks 拼回平铺数组（实现见 backupIO.js） */
  exportAll: exportServerAll,
  importAll: importServerAll
};
