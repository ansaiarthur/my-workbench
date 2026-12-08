/* 探针 82：图书馆书籍与索引走服务端（数据迁移 Stage 6）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 适配器选中 server
   ② putBook(带 Blob) → 服务端元数据里 file/cover 是 URL 字符串，二进制真的传上去了
   ③ listBooks 不返回 Blob（封面是带令牌的 URL）
   ④ getBook 把文件取成 Blob（reader.js 调用点不用改）
   ⑤ chunks 读写走 library/index/<bookId>.json
   ⑥ 删书级联：元数据 + 文件 + 封面 + 索引全部消失
   ⑦ 备份 exportAll 带书籍 Blob 与平铺 chunks；importAll 回环
   ⑧ IndexedDB 里的旧书（含 Blob）首次接管时连同文件一起迁移

   注意：会改服务端数据，开头快照、结尾恢复。
   字体不在本探针覆盖：fontProvider.add() 需要真实可解析的字体文件，
   这里没有可用的样本，硬造字节会让 FontFace.load() 失败，测了也没意义。 */
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

const COLS = ['books', 'annotations', 'bookmarks', 'sessions', 'skills', 'cards', 'reviewLogs', 'studySessions', 'meta'];
const tok = () => document.querySelector('meta[name="wb-token"]')?.content || '';
async function api(method, path, opts = {}) {
  const headers = { 'x-wb-token': tok(), ...(opts.headers || {}) };
  if (opts.json !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api/data' + path, {
    method, headers,
    body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
    cache: 'no-store'
  });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, json: ct.includes('json') ? await r.json().catch(() => null) : null, buf: ct.includes('json') ? null : await r.arrayBuffer() };
}
const importRows = (col, rows) => api('POST', '/migration/import', {
  json: { module: 'library', collection: col, records: rows, batchIndex: 0, totalBatches: 1 }
});
const clearAll = async () => { for (const c of COLS) await importRows(c, []); };
const bookCount = async () => (await api('GET', '/library/books?countOnly=1')).json.total;

const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 250, 251, 252]);
const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 8, 9]);
const mkBlob = (arr, type) => new Blob([arr], { type });
const sameBytes = async (blob, arr) => {
  const b = new Uint8Array(await blob.arrayBuffer());
  return b.length === arr.length && b.every((v, i) => v === arr[i]);
};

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

  /* ② putBook：Blob 上传 + 元数据只留 URL */
  const rec = {
    id: 'bk6', hash: 'h6', title: '第六阶段测试书', author: '测试', publisher: '', published: '',
    language: 'zh-CN', isbn: '', cover: mkBlob(coverBytes, 'image/jpeg'), file: mkBlob(bytes, 'application/epub+zip'),
    size: bytes.length, addedAt: 1, lastOpen: 0, progress: 0, lastLoc: null, status: 'unread', fav: false,
    tags: [], group: '', chapters: 2, words: 100, indexed: true
  };
  await storage.putBook(rec);
  const metaRow = (await api('GET', '/library/books?ids=bk6')).json.items[0];
  check('server-book-exists', !!metaRow, j(metaRow && metaRow.id));
  check('meta-file-is-url', typeof metaRow.file === 'string' && metaRow.file.includes('/api/data/library/books/bk6/file'),
    j(metaRow.file));
  check('meta-no-blob', !(metaRow.file instanceof Object) || typeof metaRow.file === 'string', typeof metaRow.file);
  const up = await api('GET', '/library/books/bk6/file');
  check('file-uploaded-bytes', up.status === 200 && new Uint8Array(up.buf).every((v, i) => v === bytes[i]),
    up.status + '/' + (up.buf ? up.buf.byteLength : 'null'));
  const upCover = await api('GET', '/library/books/bk6/cover');
  check('cover-uploaded-bytes', upCover.status === 200 && new Uint8Array(upCover.buf).every((v, i) => v === coverBytes[i]), upCover.status);

  /* ③ listBooks：封面是带令牌的 URL，不携带 Blob */
  const listed = (await storage.listBooks()).find(b => b.id === 'bk6');
  check('listBooks-cover-has-token', typeof listed.cover === 'string' && /[?&]t=/.test(listed.cover), j(listed.cover));
  check('listBooks-file-not-blob', !(listed.file instanceof Blob), typeof listed.file);

  /* ④ getBook：文件取回 File（带 name），foliate 按 name 判断格式 */
  const got = await storage.getBook('bk6');
  check('getBook-file-is-blob', got.file instanceof Blob, typeof got.file);
  check('getBook-file-has-name', typeof got.file?.name === 'string' && got.file.name.endsWith('.epub'), j(got.file && got.file.name));
  check('getBook-bytes-match', got.file instanceof Blob && await sameBytes(got.file, bytes));

  /* ⑤ chunks */
  const chunks = [
    { id: 'bk6:0', bookId: 'bk6', index: 0, chapter: '第一章', href: 'c1', text: 'aaa', tokens: ['a'] },
    { id: 'bk6:1', bookId: 'bk6', index: 1, chapter: '第二章', href: 'c2', text: 'bbb', tokens: ['b'] }
  ];
  await storage.putChunks('bk6', chunks);
  const idx = await api('GET', '/library/index/bk6');
  check('chunks-written', idx.status === 200 && Array.isArray(idx.json) && idx.json.length === 2, idx.status);
  check('listChunks', (await storage.listChunks('bk6')).length === 2);
  await storage.clearChunks('bk6');
  const idx2 = await api('GET', '/library/index/bk6');
  check('clearChunks', idx2.status === 404 || (Array.isArray(idx2.json) && idx2.json.length === 0), idx2.status);

  /* ⑥ 删除级联 */
  await storage.putChunks('bk6', chunks);
  await storage.deleteBook('bk6');
  check('delete-book-meta', (await bookCount()) === 0, await bookCount());
  check('delete-book-file', (await api('GET', '/library/books/bk6/file')).status === 404);
  check('delete-book-cover', (await api('GET', '/library/books/bk6/cover')).status === 404);
  check('delete-book-index', (await api('GET', '/library/index/bk6')).status === 404);

  /* ⑦ 备份回环 */
  await storage.putBook({ ...rec, id: 'bk7', hash: 'h7', title: '备份用书' });
  await storage.putChunks('bk7', [{ id: 'bk7:0', bookId: 'bk7', index: 0, text: 'x', tokens: ['x'] }]);
  const backup = await storage.exportAll();
  const bkB = backup.tables.books.find(b => b.id === 'bk7');
  check('export-books-has-blob', bkB && bkB.file instanceof Blob, bkB && typeof bkB.file);
  check('export-chunks-flat', Array.isArray(backup.tables.chunks) && backup.tables.chunks.length === 1,
    backup.tables.chunks && backup.tables.chunks.length);
  check('export-no-partial-flag', backup.__partial === undefined, j(backup.__partial));
  await clearAll();
  check('cleared-before-import', (await bookCount()) === 0, await bookCount());
  await storage.importAll(backup);
  check('import-books', (await bookCount()) === 1, await bookCount());
  const restored = await storage.getBook('bk7');
  check('import-file-bytes', restored.file instanceof Blob && await sameBytes(restored.file, bytes));
  check('import-chunks', (await storage.listChunks('bk7')).length === 1);

  /* ⑧ IndexedDB 存量迁移（含 Blob） */
  await clearAll();
  localStorage.setItem('mw.data.mode', 'idb');
  const seedMod = await import('../../assets/js/lib/storage.js?seed=' + Date.now());
  await seedMod.storage.putBook({ ...rec, id: 'bkLegacy', hash: 'hl', title: '旧书' });
  await seedMod.storage.putChunks('bkLegacy', [{ id: 'bkLegacy:0', bookId: 'bkLegacy', index: 0, text: 'y', tokens: ['y'] }]);
  localStorage.setItem('mw.data.mode', 'server');
  const migMod = await import('../../assets/js/lib/storage.js?migrate=' + Date.now());
  check('fresh-adapter-server', (await migMod.storage.activeAdapter()) === 'server', await migMod.storage.activeAdapter());
  check('legacy-book-migrated', (await bookCount()) === 1, await bookCount());
  const legacyFile = await api('GET', '/library/books/bkLegacy/file');
  check('legacy-file-uploaded', legacyFile.status === 200 && new Uint8Array(legacyFile.buf).every((v, i) => v === bytes[i]), legacyFile.status);
  check('legacy-chunks-migrated', (await api('GET', '/library/index/bkLegacy')).json.length === 1);

  /* ⑨ 合并式迁移：服务端已有书时，IDB 里另外的书仍然要补上去。
     这是真实事故的回归：原来「服务端非空就整体跳过」，导致用户刷新后看到书全没了。 */
  await clearAll();
  await storage.putBook({ ...rec, id: 'bkSrv', hash: 'hs', title: '服务端已有的书' });
  localStorage.setItem('mw.data.mode', 'idb');
  const seed2 = await import('../../assets/js/lib/storage.js?seed2=' + Date.now());
  await seed2.storage.putBook({ ...rec, id: 'bkIdb', hash: 'hi', title: '只在浏览器里的书' });
  localStorage.setItem('mw.data.mode', 'server');
  const mig2 = await import('../../assets/js/lib/storage.js?migrate2=' + Date.now());
  await mig2.storage.activeAdapter();
  check('merge-keeps-server-book', (await api('GET', '/library/books?ids=bkSrv')).json.items.length === 1);
  check('merge-adds-idb-book', (await api('GET', '/library/books?ids=bkIdb')).json.items.length === 1);
  /* 不能断言恰好 2 本：前面章节在 IDB 里还留了 bkLegacy，合并逻辑会把所有缺失的都补上，
     数量 >= 2 才是正确语义。真正要验的是「服务端的 bkSrv 没被覆盖 + IDB 的 bkIdb 被补上」。 */
  check('merge-total-at-least-two', (await bookCount()) >= 2, await bookCount());
  check('merged-book-file-uploaded', (await api('GET', '/library/books/bkIdb/file')).status === 200);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  try { for (const c of COLS) await importRows(c, original[c] || []); }
  catch (e) { log('RESTORE_FAIL=' + (e && e.message)); }
  window.__probeDone = true;
}
