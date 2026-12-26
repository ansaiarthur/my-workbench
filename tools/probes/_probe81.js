/* 探针 81：图书馆小集合走服务端（数据迁移 Stage 5）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 适配器选中 server
   ② 8 个小集合的增删改查都落到服务端
   ③ cards 的到期队列 / 批量状态 / 批量取 / 按书聚合（保留 SM-2 字段）
   ④ meta 的 key-value 形状
   ⑤ summaryStats 不读整表（books 走 IDB count，其余走服务端 countOnly）
    ⑥ books 与 chunks 走服务端（Stage 5 时还在 IndexedDB；数据迁移 Stage 6 起已迁到服务端 → 本探针按现状断言）
    ⑦ exportAll 是完整导出（不再有 Stage 5 的 __partial 标记；tables 含 books/chunks）
   ⑧ IndexedDB 存量标注在首次接管时整批迁移

   注意：会改服务端数据，开头快照、结尾恢复。 */
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

const COLS = ['annotations', 'bookmarks', 'sessions', 'skills', 'cards', 'reviewLogs', 'studySessions', 'meta'];
const tok = () => document.querySelector('meta[name="wb-token"]')?.content || '';
async function api(method, path, body) {
  const headers = { 'x-wb-token': tok() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api/data' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store'
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const colCount = async col => (await api('GET', `/library/${col}?countOnly=1`)).json.total;
const importRows = (col, rows) => api('POST', '/migration/import', {
  module: 'library', collection: col, records: rows, batchIndex: 0, totalBatches: 1
});
const clearAll = async () => { for (const c of COLS) await importRows(c, []); };

const now = Date.now();
const card = (id, extra = {}) => ({
  id, bookId: 'b1', due: now - 1000, interval: 0, ease: 2.5, reps: 0, lapses: 0, state: 'new',
  front: '正面', back: '背面', ...extra
});

const original = {};

try {
  history.replaceState(null, '', '/');
  await wait(100);

  const homeHtml = await (await fetch('/')).text();
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(homeHtml);
  check('token-from-index', !!m);
  if (m) { const meta = document.createElement('meta'); meta.name = 'wb-token'; meta.content = m[1]; document.head.appendChild(meta); }

  for (const c of COLS) original[c] = (await api('GET', `/library/${c}?limit=1000`)).json.items || [];
  await clearAll();

  /* ① 适配器 */
  localStorage.setItem('mw.data.mode', 'server');
  check('adapter-is-server', (await storage.activeAdapter()) === 'server', await storage.activeAdapter());
  check('annotations-empty', (await colCount('annotations')) === 0, await colCount('annotations'));

  /* ② 各集合 CRUD */
  await storage.putAnnotation({ id: 'a1', bookId: 'b1', text: '标注', cfi: 'c1', color: 'yellow', ts: 1 });
  check('annotation-put', (await colCount('annotations')) === 1, await colCount('annotations'));
  check('annotation-list-by-book', (await storage.listAnnotations('b1')).length === 1);
  check('annotation-list-other-book', (await storage.listAnnotations('b2')).length === 0);
  await storage.deleteAnnotation('a1');
  check('annotation-delete', (await colCount('annotations')) === 0, await colCount('annotations'));

  await storage.putBookmark({ id: 'bm1', bookId: 'b1', cfi: 'x', label: '书签' });
  check('bookmark-put', (await storage.listBookmarks('b1')).length === 1);
  await storage.deleteBookmark('bm1');

  await storage.putSession({ id: 's1', bookId: 'b1', title: '会话', messages: [] });
  check('session-put', (await storage.listSessions('b1')).length === 1);
  await storage.deleteSession('s1');

  await storage.putSkill({ id: 'sk1', name: '技能', prompt: 'x' });
  check('skill-list-all', (await storage.listSkills()).length === 1, (await storage.listSkills()).length);
  await storage.deleteSkill('sk1');

  await storage.putStudySession({ id: 'ss1', bookId: 'b1', startedAt: '2026-12-01T00:00:00Z', ms: 1000 });
  check('studySession-put', (await storage.listStudySessions('b1')).length === 1);
  await storage.deleteStudySession('ss1');

  /* ③ cards */
  await storage.putCard(card('c1', { due: now - 5000 }));
  await storage.putCard(card('c2', { due: now + 5000 }));
  await storage.putCard(card('c3', { due: now - 1000, state: 'suspended' }));
  await storage.putCard(card('c4', { bookId: 'b2', due: now - 2000, interval: 30, state: 'review' }));
  check('cards-count', (await colCount('cards')) === 4, await colCount('cards'));
  const due = await storage.listDueCards(now);
  check('listDueCards-excludes-future', !due.some(c => c.id === 'c2'), j(due.map(c => c.id)));
  check('listDueCards-excludes-suspended', !due.some(c => c.id === 'c3'), j(due.map(c => c.id)));
  check('listDueCards-sorted', due.map(c => c.id).join(',') === 'c1,c4', j(due.map(c => c.id)));
  check('countDueCards', (await storage.countDueCards(now)) === 2, await storage.countDueCards(now));
  check('listDueCardsByBook', (await storage.listDueCardsByBook('b1', now)).map(c => c.id).join(',') === 'c1');
  check('countDueCardsByBook', (await storage.countDueCardsByBook('b1', now)) === 1);
  check('getCard', (await storage.getCard('c1'))?.id === 'c1');
  /* 批量改状态不能洗掉 SM-2 字段 */
  await storage.setCardsState(['c1', 'c2'], 'suspended');
  const c1 = await storage.getCard('c1');
  check('setCardsState-updated', c1.state === 'suspended', c1.state);
  check('setCardsState-keeps-scheduling', c1.ease === 2.5 && c1.interval === 0 && c1.reps === 0, j(c1));
  const bulk = await storage.getCards(['c1', 'c2', 'c3']);
  check('getCards', bulk.length === 3, bulk.length);
  /* 按书聚合 */
  const byBook = await storage.listCardsByBook();
  const b1row = byBook.find(r => r.bookId === 'b1');
  check('cardsByBook-has-b1', !!b1row, j(byBook));
  check('cardsByBook-total', b1row && b1row.total === 3, b1row && b1row.total);

  /* ④ reviewLogs + meta */
  await storage.putReviewLog({ id: 'rl1', cardId: 'c1', ts: now, grade: 3 });
  check('reviewLog-by-cardId', (await storage.listReviewLogs('c1')).length === 1);
  check('reviewLog-other-card', (await storage.listReviewLogs('c2')).length === 0);
  await storage.deleteReviewLog('rl1');
  await storage.putMeta('fonts', [{ name: 'x' }]);
  const meta = await storage.getMeta('fonts');
  check('meta-roundtrip', meta && Array.isArray(meta.value) && meta.value[0].name === 'x', j(meta));

  /* ⑤ summaryStats：books 走 IDB（此探针里是 0），其余走服务端 count */
  const sum = await storage.summaryStats();
  check('summary-books', sum.books === 0, j(sum));
  check('summary-annotations', sum.annotations === 0, j(sum));
  check('summary-bookmarks', sum.bookmarks === 0, j(sum));
  check('summary-cards', sum.cards === 4, j(sum));

  /* ⑥ books / chunks 走服务端（Stage 6 起；旧断言「仍在 IDB」已过时） */
  await storage.putBook({ id: 'idbBook', title: '本地书', hash: 'h1', chapters: 1, words: 10 });
  check('books-stay-idb', (await storage.listBooks()).some(b => b.id === 'idbBook'));
  check('server-books-received', (await colCount('books')) === 1, await colCount('books'));
  await storage.putChunks('idbBook', [{ index: 0, text: 'x', tokens: ['x'] }]);
  check('chunks-stay-idb', (await storage.listChunks('idbBook')).length === 1);
  check('server-index-written', (await api('GET', '/library/index/idbBook')).status === 200);

  /* ⑦ 完整导出（Stage 6 起没有 __partial；tables 含 books/chunks） */
  const exp = await storage.exportAll();
  check('exportAll-full-no-partial', exp.__partial === undefined, j(exp.__partial));
  check('exportAll-has-tables', !!exp.tables && Array.isArray(exp.tables.books), Object.keys(exp.tables || {}).length);
  check('exportAll-books-included', exp.tables.books.some(b => b.id === 'idbBook'), j(exp.tables.books.map(b => b.id)));
  check('exportAll-chunks-included', Array.isArray(exp.tables.chunks) && exp.tables.chunks.length >= 1, exp.tables.chunks?.length);

  /* ⑧ IndexedDB 存量迁移：先以 idb 模式写一条旧标注，再以 server 模式新实例触发接管 */
  await clearAll();
  localStorage.setItem('mw.data.mode', 'idb');
  const seedMod = await import('../../assets/js/lib/storage.js?seed=' + Date.now());
  await seedMod.storage.putAnnotation({ id: 'legacyAnn', bookId: 'b1', text: '旧标注', cfi: 'c', color: 'yellow', ts: 1 });
  localStorage.setItem('mw.data.mode', 'server');
  const migMod = await import('../../assets/js/lib/storage.js?migrate=' + Date.now());
  check('fresh-adapter-server', (await migMod.storage.activeAdapter()) === 'server', await migMod.storage.activeAdapter());
  check('legacy-annotation-migrated', (await colCount('annotations')) === 1, await colCount('annotations'));
  const legacy = await api('GET', '/library/annotations?limit=10&filter=bookId:b1');
  check('legacy-annotation-id', legacy.json.items[0]?.id === 'legacyAnn', j(legacy.json.items.map(x => x.id)));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  try { for (const c of COLS) await importRows(c, original[c] || []); }
  catch (e) { log('RESTORE_FAIL=' + (e && e.message)); }
  window.__probeDone = true;
}
