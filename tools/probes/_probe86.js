/* 探针 86：迁移完成标记（阶段 5.4）
   ────────────────────────────────────────────────────────────────
   真实浏览器 + 真实临时 server（MW_DATA_DIR 由 runner 指定）验证：
   ① 首次接管 library：manifest 写入 migrationVersion=1 / legacySource='indexeddb' / completedAt，
      migration.modules.library.status='completed' + 快照路径（backups/pre-migration-*-library.zip）+ 指纹；
   ② 再次启动（新模块实例，旧库指纹未变）→ 不重写 completedAt / snapshot（不重复迁移）；
   ③ 回滚 idb 模式写入一条旧标注 → 指纹变化 → 不凭标记忽略，重新迁移、拍新快照、指纹更新；
   ④ 模拟中断（手工 begin notes → in_progress）→ 旧库有 1 条便签 → 新 noteStore 实例恢复：
      notes 复用 begin 的快照（snapshot 不变）→ 迁移 → 校验 → completed；
   ⑤ tasks 首次接管（旧库为空也写完成标记）→ library/notes/tasks 三个模块都 completed、
      migration.status='completed'、顶层 completedAt = 最新完成时间。
   注意：探针页默认强制 IndexedDB，所以先 history.replaceState 把 pathname 改成 '/'，
   再设 mw.data.mode='server'；会改临时服务端数据（跑完整个临时目录丢弃）。 */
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
const manifest = async () => (await api('GET', '/manifest')).json;

/* 直接往 IndexedDB 塞旧数据（模拟升级前的用户数据，绕过 noteStore 的封装） */
function seedIdb(dbName, store, rows) {
  return new Promise((ok, no) => {
    const rq = indexedDB.open(dbName, 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      if (!d.objectStoreNames.contains(store)) {
        const os = d.createObjectStore(store, { keyPath: 'id' });
        if (store === 'notes') os.createIndex('updatedAt', 'updatedAt');
        if (store === 'tasks') { os.createIndex('due', 'due'); os.createIndex('done', 'done'); os.createIndex('updatedAt', 'updatedAt'); }
      }
    };
    rq.onerror = () => no(rq.error);
    rq.onsuccess = () => {
      const db = rq.result;
      const t = db.transaction(store, 'readwrite');
      for (const r of rows) t.objectStore(store).put(r);
      t.oncomplete = () => { db.close(); ok(true); };
      t.onerror = () => no(t.error);
    };
  });
}

try {
  history.replaceState(null, '', '/');
  await wait(100);

  const homeHtml = await (await fetch('/')).text();
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(homeHtml);
  check('token-from-index', !!m);
  if (m) { const meta = document.createElement('meta'); meta.name = 'wb-token'; meta.content = m[1]; document.head.appendChild(meta); }
  localStorage.setItem('mw.data.mode', 'server');

  /* ① 首次接管 library */
  const lib1 = await import('../../assets/js/lib/storage.js?p86a=' + Date.now());
  check('adapter-server', (await lib1.storage.activeAdapter()) === 'server');
  const man1 = await manifest();
  check('migrationVersion=1', man1.migrationVersion === 1, j(man1.migrationVersion));
  check('legacySource=indexeddb', man1.legacySource === 'indexeddb', man1.legacySource);
  check('completedAt-iso', /^\d{4}-\d{2}-\d{2}T/.test(man1.completedAt || ''), man1.completedAt);
  check('migration-status-completed', man1.migration?.status === 'completed', j(man1.migration?.status));
  const mlib1 = man1.migration?.modules?.library;
  check('library-completed', mlib1?.status === 'completed', j(mlib1?.status));
  check('library-snapshot-path', /^backups\/pre-migration-.*-library\.zip$/.test(mlib1?.snapshot || ''), mlib1?.snapshot);
  const zeroFp = JSON.stringify(Object.fromEntries(['annotations', 'books', 'bookmarks', 'cards', 'chunks', 'meta', 'reviewLogs', 'sessions', 'skills', 'studySessions'].sort().map(k => [k, 0])));
  check('library-fingerprint-zero', mlib1?.fingerprint === zeroFp, mlib1?.fingerprint);

  /* ② 再次启动（新模块实例，指纹未变）→ 不重复迁移/不重写 manifest */
  const before2 = await manifest();
  const lib2 = await import('../../assets/js/lib/storage.js?p86b=' + Date.now());
  check('adapter-server-again', (await lib2.storage.activeAdapter()) === 'server');
  const after2 = await manifest();
  check('no-repeat-completedAt', after2.completedAt === before2.completedAt, after2.completedAt);
  check('no-repeat-snapshot', after2.migration.modules.library.snapshot === before2.migration.modules.library.snapshot);
  check('no-repeat-module-completedAt', after2.migration.modules.library.completedAt === before2.migration.modules.library.completedAt);

  /* ③ 旧库有变化（回滚 idb 模式写一条旧标注）→ 指纹变化 → 不凭标记跳过，重新迁移 */
  localStorage.setItem('mw.data.mode', 'idb');
  const seed = await import('../../assets/js/lib/storage.js?p86seed=' + Date.now());
  await seed.storage.putAnnotation({ id: 'legacy86', bookId: 'b1', text: '旧标注', cfi: 'c', color: 'yellow', ts: 1 });
  check('seed-adapter-idb', (await seed.storage.activeAdapter()) === 'idb', await seed.storage.activeAdapter());
  await wait(200);   // put() 的 IDB 事务是后台落盘（不等回调），等它提交
  localStorage.setItem('mw.data.mode', 'server');
  const lib3 = await import('../../assets/js/lib/storage.js?p86c=' + Date.now());
  check('adapter-server-after-legacy-change', (await lib3.storage.activeAdapter()) === 'server');
  const man3 = await manifest();
  check('legacy-change-reran', man3.migration.modules.library.completedAt !== man1.migration.modules.library.completedAt,
    j([man3.migration.modules.library.completedAt, man1.migration.modules.library.completedAt]));
  check('legacy-change-new-snapshot', man3.migration.modules.library.snapshot !== mlib1.snapshot, man3.migration.modules.library.snapshot);
  check('legacy-annotation-migrated', (await api('GET', '/library/annotations?limit=10')).json?.total === 1);
  check('legacy-fingerprint-updated', man3.migration.modules.library.fingerprint?.includes('"annotations":1'), man3.migration.modules.library.fingerprint);

  /* ④ 中断恢复：手工 begin notes（模拟崩在迁移前）→ 旧库有 1 条便签 → 新 noteStore 实例恢复并完成 */
  const simBegin = await api('POST', '/migration/begin', { module: 'notes', legacySource: 'indexeddb', legacyCounts: { notes: 1 } });
  check('sim-begin-200', simBegin.status === 200, j(simBegin.status));
  const simSnap = simBegin.json?.snapshot;
  const man4a = await manifest();
  check('notes-in-progress', man4a.migration.modules.notes?.status === 'in_progress' && man4a.migration.status === 'in_progress', j(man4a.migration.status));
  check('notes-in-progress-no-completedAt', !man4a.migration.modules.notes?.completedAt, j(man4a.migration.modules.notes?.completedAt));
  await seedIdb('my-workbench-notes', 'notes', [{
    id: 'legacyNote86', title: '旧便签', content: '内容', color: 'moss', tags: [], pinned: false,
    order: Number.MAX_SAFE_INTEGER, recycledAt: '', createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z', fileName: ''
  }]);
  const notesMod = await import('../../assets/js/lib/noteStore.js?p86n=' + Date.now());
  check('notes-adapter-server', (await notesMod.noteStore.activeAdapter()) === 'server');
  const man4 = await manifest();
  check('notes-resumed-completed', man4.migration.modules.notes?.status === 'completed', j(man4.migration.modules.notes?.status));
  check('notes-reused-snapshot', man4.migration.modules.notes.snapshot === simSnap, j([man4.migration.modules.notes.snapshot, simSnap]));
  const notesList = await api('GET', '/notes/notes?limit=10');
  check('notes-legacy-migrated', notesList.json?.total === 1, j(notesList.json?.total));
  check('notes-legacy-id', notesList.json?.items?.[0]?.id === 'legacyNote86', j(notesList.json?.items?.[0]?.id));

  /* ⑤ tasks 首次接管（旧库为空也写完成标记）→ 三个模块都 completed */
  const tasksMod = await import('../../assets/js/views/tasks/taskStore.js?p86t=' + Date.now());
  check('tasks-adapter-server', (await tasksMod.taskStore.activeAdapter()) === 'server');
  const man5 = await manifest();
  check('tasks-completed', man5.migration.modules.tasks?.status === 'completed', j(man5.migration.modules.tasks?.status));
  check('all-three-completed', ['library', 'notes', 'tasks'].every(k => man5.migration.modules[k]?.status === 'completed'), j(Object.keys(man5.migration.modules)));
  check('final-status-completed', man5.migration.status === 'completed', man5.migration.status);
  check('top-completedAt-latest', man5.completedAt === man5.migration.modules.tasks.completedAt, j([man5.completedAt, man5.migration.modules.tasks.completedAt]));
  check('final-migrationVersion', man5.migrationVersion === 1 && man5.legacySource === 'indexeddb');

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
