/* 探针 80：随手记走服务端（数据迁移 Stage 4）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 适配器选中 server
   ② 增删改查落盘；同 id 覆盖不追加
   ③ **排序语义**：置顶在前 → updatedAt 倒序；order 字段不参与排序（关键，别搞反）
   ④ 回收：自动补 #已回收 标签 + 写 recycledAt；恢复时只移除这一个标签
   ⑤ purge / purgeAll
   ⑥ exportAll 的 JSON 与 Markdown 形状
   ⑦ importJSON 回环
   ⑧ IndexedDB 存量便签在首次接管时整批迁移

   注意：会改服务端便签，开头快照、结尾恢复。 */
import { noteStore } from '../../assets/js/lib/noteStore.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

const tok = () => document.querySelector('meta[name="wb-token"]')?.content || '';
async function api(method, path, body) {
  const headers = { 'x-wb-token': tok() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api/data' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store'
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const notesCount = async () => (await api('GET', '/notes/notes?countOnly=1')).json.total;
const importRows = rows => api('POST', '/migration/import', {
  module: 'notes', collection: 'notes', records: rows, batchIndex: 0, totalBatches: 1
});

function seedLegacyNotes(rows) {
  return new Promise((ok, no) => {
    const rq = indexedDB.open('my-workbench-notes', 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      if (!d.objectStoreNames.contains('notes')) {
        const os = d.createObjectStore('notes', { keyPath: 'id' });
        os.createIndex('updatedAt', 'updatedAt');
      }
    };
    rq.onerror = () => no(rq.error);
    rq.onsuccess = () => {
      const db = rq.result;
      const t = db.transaction('notes', 'readwrite');
      for (const r of rows) t.objectStore('notes').put(r);
      t.oncomplete = () => { db.close(); ok(true); };
      t.onerror = () => no(t.error);
    };
  });
}

const original = [];
const mk = (id, extra = {}) => ({
  id, title: id, content: '内容 ' + id, color: 'moss', tags: [], pinned: false,
  order: Number.MAX_SAFE_INTEGER,
  recycledAt: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', fileName: '',
  ...extra
});

try {
  history.replaceState(null, '', '/');
  await wait(100);

  const homeHtml = await (await fetch('/')).text();
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(homeHtml);
  check('token-from-index', !!m);
  if (m) { const meta = document.createElement('meta'); meta.name = 'wb-token'; meta.content = m[1]; document.head.appendChild(meta); }

  const snap = await api('GET', '/notes/notes?limit=1000');
  original.push(...(snap.json.items || []));
  await importRows([]);

  /* ① 适配器 */
  localStorage.setItem('mw.data.mode', 'server');
  check('adapter-is-server', (await noteStore.activeAdapter()) === 'server', await noteStore.activeAdapter());
  check('server-empty-baseline', (await notesCount()) === 0, await notesCount());

  /* ② 增改 */
  await noteStore.saveNote(mk('n1'));
  check('save-wrote-server', (await notesCount()) === 1, await notesCount());
  await noteStore.saveNote(mk('n1', { content: '改过了' }));
  check('same-id-not-duplicate', (await notesCount()) === 1, await notesCount());
  const gotN1 = await noteStore.getNote('n1');
  check('getNote-content', gotN1 && gotN1.content === '改过了', j(gotN1 && gotN1.content));

  /* ③ 排序：置顶在前；其余 updatedAt 倒序；order 不参与 */
  await importRows([]);
  await noteStore.saveNote(mk('a', { updatedAt: '2026-12-01T00:00:00.000Z', order: 999 }));
  await noteStore.saveNote(mk('b', { updatedAt: '2026-12-03T00:00:00.000Z', order: 0 }));
  await noteStore.saveNote(mk('c', { updatedAt: '2026-12-02T00:00:00.000Z', order: 500 }));
  await noteStore.saveNote(mk('p', { updatedAt: '2026-11-01T00:00:00.000Z', pinned: true, order: 999 }));
  const sorted = (await noteStore.listNotes()).map(n => n.id);
  check('sort-pinned-first', sorted[0] === 'p', j(sorted));
  check('sort-updatedAt-desc', sorted.slice(1).join(',') === 'b,c,a', j(sorted));
  check('sort-ignores-order-field', sorted[1] === 'b' && sorted[3] === 'a', j(sorted));

  /* ④ 回收 / 恢复 */
  await noteStore.recycle('a');
  const rec = await noteStore.getNote('a');
  check('recycle-sets-recycledAt', !!rec.recycledAt, j(rec.recycledAt));
  check('recycle-adds-tag', rec.tags.includes('已回收'), j(rec.tags));
  const live = noteStore.filterRecycled(await noteStore.listNotes()).map(n => n.id);
  const trash = noteStore.filterTrash(await noteStore.listNotes()).map(n => n.id);
  check('filterRecycled-excludes', !live.includes('a'), j(live));
  check('filterTrash-only-recycled', trash.join(',') === 'a', j(trash));
  /* 用户自己打的标签不能被恢复时误删 */
  await noteStore.saveNote({ ...rec, tags: [...rec.tags, '重要'] });
  await noteStore.restore('a');
  const back = await noteStore.getNote('a');
  check('restore-clears-recycledAt', back.recycledAt === '', j(back.recycledAt));
  check('restore-keeps-other-tags', back.tags.includes('重要') && !back.tags.includes('已回收'), j(back.tags));

  /* ⑤ purge / purgeAll */
  await noteStore.recycle('b');
  await noteStore.recycle('c');
  check('purge-one', await noteStore.purge('b'), '');
  check('purge-removed', (await noteStore.getNote('b')) === null);
  const purged = await noteStore.purgeAll();
  check('purgeAll-count', purged === 1, purged);
  check('purgeAll-left-live-only', (await notesCount()) === 2, await notesCount());

  /* ⑥ 导出 */
  const json = await noteStore.exportAll('json');
  const parsed = JSON.parse(json.content);
  check('export-json-app', parsed.__app === 'my-workbench-notes', parsed.__app);
  check('export-json-count', Array.isArray(parsed.notes) && parsed.notes.length === 2, parsed.notes?.length);
  const md = await noteStore.exportAll('md');
  check('export-md-has-heading', md.content.includes('## '), md.content.slice(0, 40));

  /* ⑦ 导入回环：清空后把刚才的 JSON 导回去 */
  await importRows([]);
  const imported = await noteStore.importJSON(json.content);
  check('import-json-count', imported === 2, imported);
  check('import-json-server', (await notesCount()) === 2, await notesCount());
  check('import-rejects-foreign', await (async () => {
    try { await noteStore.importJSON('{"__app":"other","notes":[]}'); return false; } catch { return true; }
  })());

  /* ⑧ IndexedDB 存量迁移 */
  await importRows([]);
  await seedLegacyNotes([
    mk('legacy1', { title: '旧便签一', updatedAt: '2026-12-02T00:00:00.000Z' }),
    mk('legacy2', { title: '旧便签二', updatedAt: '2026-12-03T00:00:00.000Z' })
  ]);
  const fresh = await import('../../assets/js/lib/noteStore.js?migrate=' + Date.now());
  check('fresh-adapter-server', (await fresh.noteStore.activeAdapter()) === 'server', await fresh.noteStore.activeAdapter());
  check('legacy-migrated', (await notesCount()) === 2, await notesCount());
  const migrated = await api('GET', '/notes/notes?limit=10&ids=legacy1,legacy2');
  check('legacy-ids-kept', migrated.json.items.map(x => x.id).sort().join(',') === 'legacy1,legacy2',
    j(migrated.json.items.map(x => x.id)));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  try { if (original.length) await importRows(original); else await importRows([]); }
  catch (e) { log('RESTORE_FAIL=' + (e && e.message)); }
  window.__probeDone = true;
}
