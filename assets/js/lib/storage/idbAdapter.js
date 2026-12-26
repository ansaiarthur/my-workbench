/* 图书馆存储层 · IndexedDB 适配器（回滚路径 / 探针页默认；阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   IndexedDBAdapter 与 ServerAdapter 的方法集合必须完全一致（facade 按本对象的方法名自动生成）。
   本适配器是 `mw.data.mode='idb'` 的回滚实现，也是旧数据来源（首次接管时由 migrateFromIdb 读取）。
   卡片专用查询/批量在 idbCards.js；全量导出/导入在 backupIO.js。 */
import { all, get, put, del, dueCards, countDue, allBy, openDB } from './idbCore.js';
import {
  cardsByBook, dueCardsByBook, countDueByBook, setCardsStateBulk, getCardsBulk
} from './idbCards.js';
import { exportIdbAll, importIdbAll } from './backupIO.js';

export const IndexedDBAdapter = {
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

  /* 备份：只导出有业务价值的数据，不含运行时缓存（实现见 backupIO.js） */
  exportAll: exportIdbAll,
  importAll: importIdbAll
};
