/* 探针 75：P0 备份端到端回归
   ────────────────────────────────────────────────────────────────
   三个模块各做一次真实往返：
     ① 图书馆：buildPayload → 生成 ZIP → 清空 10 个 store → 从 ZIP 恢复
     ② 随手记：exportAll('json') → 清空 notes DB → importJSON
     ③ 任务管理：buildPayload → 生成 ZIP → 清空 tasks DB → 从 ZIP 恢复

   这不是「导出函数能返回字符串」的浅测：图书馆/任务管理都走
   makeZip + readBackupFile 的真实 ZIP 路径，并校验 Blob、设置、回收站、
   doneAt 等容易在往返中丢失的字段。
   探针使用独立 headless profile，不污染真实浏览器数据。 */
import { storage } from '../../assets/js/lib/storage.js';
import { librarySettings } from '../../assets/js/views/library/settings.js';
import libraryManifest from '../../assets/js/views/library/manifest.js';
import { backupProvider } from '../../assets/js/lib/backupProvider.js';
import { noteStore } from '../../assets/js/lib/noteStore.js';
import notesManifest from '../../assets/js/views/notes/manifest.js';
import { taskStore, todayStr } from '../../assets/js/views/tasks/taskStore.js';
import { tasksSettings } from '../../assets/js/views/tasks/settings.js';
import tasksManifest from '../../assets/js/views/tasks/manifest.js';
import { taskBackup } from '../../assets/js/views/tasks/backup.js';
import { backupFileName, buildBackupEnvelope, makeZip } from '../../assets/js/lib/moduleBackup.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const iso = (ms = Date.now()) => new Date(ms).toISOString();

/* 直接清空图书馆 DB 的所有 store。storage 没有 clearAll（正常 UI 不提供「清空整个
   书库」），端到端探针必须在测试侧模拟「数据被清掉」；清完再 importAll 空对象
   让 storage 的内部缓存失效，否则 listBooks 会把缓存里的旧记录又合并回来。 */
async function clearLibraryDB() {
  const d = await new Promise((ok, no) => {
    const rq = indexedDB.open('my-workbench');
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error || new Error('open library db failed'));
  });
  const names = Array.from(d.objectStoreNames);
  await new Promise((ok, no) => {
    const t = d.transaction(names, 'readwrite');
    for (const n of names) t.objectStore(n).clear();
    t.oncomplete = ok;
    t.onerror = () => no(t.error);
    t.onabort = () => no(t.error);
  });
  d.close();
  await storage.importAll({ __app: 'my-workbench', tables: {} });
}

try {
  await wait(600);

  /* ═════════════════ ① 图书馆 ═════════════════ */
  const baseLayout = librarySettings.get().layout;
  librarySettings.save({ layout: { ...baseLayout, fs: 21 } });

  const fileBytes = new TextEncoder().encode('EPUB-E2E-PAYLOAD');
  const coverBytes = new Uint8Array([9, 8, 7, 6]);
  await storage.putBook({
    id: 'e2e-book', title: '备份往返测试书', author: '测试作者', publisher: '测试社',
    file: new Blob([fileBytes], { type: 'application/epub+zip' }),
    cover: new Blob([coverBytes], { type: 'image/png' }),
    size: fileBytes.length, status: 'reading', progress: 0.42,
    addedAt: iso(), lastOpen: iso(), hash: 'e2e-hash'
  });
  await storage.putAnnotation({ id: 'e2e-ann', bookId: 'e2e-book', text: '一条批注', note: '批注备注', type: 'highlight', createdAt: iso() });
  await storage.putBookmark({ id: 'e2e-bm', bookId: 'e2e-book', label: '书签一', cfi: 'epubcfi(/6/2)', createdAt: iso() });
  await storage.putSession({ id: 'e2e-chat', bookId: 'e2e-book', title: '对话一', messages: [{ role: 'user', content: 'hi' }], updatedAt: iso() });
  await storage.putSkill({ id: 'e2e-skill', name: '测试技能', prompt: 'prompt', enabled: true });
  await storage.putChunks('e2e-book', [{ index: 0, chapter: '第一章', text: '正文块', tokens: ['正文'], vector: [0.1, 0.2] }]);
  await storage.putMeta('e2e-meta', { value: 'meta-ok' });
  await storage.putCard({ id: 'e2e-card', bookId: 'e2e-book', question: '问题', answer: '答案', due: Date.now(), state: 'new', createdAt: iso() });
  await storage.putReviewLog({ id: 'e2e-log', cardId: 'e2e-card', ts: Date.now(), grade: 4 });
  await storage.putStudySession({ id: 'e2e-study', bookId: 'e2e-book', startedAt: Date.now() - 60000, endedAt: Date.now(), seconds: 60 });
  await wait(500);

  const libPayload = await backupProvider.buildPayload();
  log('LIB tables=' + Object.entries(libPayload.tables).map(([k, v]) => k + ':' + (v?.length ?? 0)).join(','));
  check('lib-payload-book', libPayload.tables.books?.length === 1, libPayload.tables.books?.length);
  check('lib-payload-blob', libPayload.tables.books[0]?.file?.__blob === 'application/epub+zip', libPayload.tables.books[0]?.file?.__blob);
  check('lib-payload-vector-stripped', !('vector' in (libPayload.tables.chunks?.[0] || {})), libPayload.tables.chunks?.[0]);
  check('lib-payload-settings', libPayload.settings?.layout?.fs === 21, libPayload.settings?.layout?.fs);

  const libWhen = new Date(2026, 11, 7, 17, 21);
  check('lib-file-name', backupFileName(libraryManifest, 'zip', libWhen) === '图书馆-v1.0.0-20261207-1721.zip', backupFileName(libraryManifest, 'zip', libWhen));
  const libEnv = buildBackupEnvelope({ manifest: libraryManifest, schemaVersion: 2, payload: libPayload, when: libWhen });
  const libZip = makeZip('backup.json', new TextEncoder().encode(JSON.stringify(libEnv)));
  const libFile = new File([libZip], '图书馆-v1.0.0-20261207-1721.zip', { type: 'application/zip' });

  await clearLibraryDB();
  check('lib-cleared', (await storage.listBooks()).length === 0, (await storage.listBooks()).length);
  librarySettings.save({ layout: { ...baseLayout, fs: 12 } });

  const libImported = await backupProvider.import(libFile);
  check('lib-import-count', libImported.books === 1, libImported.books);
  /* importAll 必须等事务完成并清缓存：导入后立刻 listBooks 也应读到恢复数据 */
  const booksImmediate = await storage.listBooks();
  check('lib-books-immediate', booksImmediate.length === 1, booksImmediate.length);
  await wait(200);
  const books = await storage.listBooks();
  check('lib-books-restored', books.length === 1 && books[0].title === '备份往返测试书', books.map(b => b.title).join(','));
  check('lib-file-blob', books[0]?.file instanceof Blob && (await books[0].file.text()) === 'EPUB-E2E-PAYLOAD');
  check('lib-cover-blob', books[0]?.cover instanceof Blob && (await books[0].cover.arrayBuffer()).byteLength === coverBytes.length);
  check('lib-annotations', (await storage.listAnnotations('e2e-book')).length === 1);
  check('lib-bookmarks', (await storage.listBookmarks('e2e-book')).length === 1);
  check('lib-sessions', (await storage.listSessions('e2e-book')).length === 1);
  check('lib-skills', (await storage.listSkills()).some(s => s.id === 'e2e-skill'));
  check('lib-chunks', (await storage.listChunks('e2e-book')).length === 1);
  const meta = await storage.getMeta('e2e-meta');
  check('lib-meta', meta?.value?.value === 'meta-ok', meta?.value?.value);
  check('lib-cards', (await storage.listCards('e2e-book')).length === 1);
  check('lib-review-logs', (await storage.listReviewLogs('e2e-card')).length === 1);
  check('lib-study-sessions', (await storage.listStudySessions('e2e-book')).length === 1);
  check('lib-settings-restored', librarySettings.get().layout.fs === 21, librarySettings.get().layout.fs);

  /* ═════════════════ ② 随手记 ═════════════════ */
  await noteStore.saveNote({
    id: 'e2e-note-1', title: '备份便签', content: '正文**加粗**', color: 'sand',
    tags: ['备份', '测试'], pinned: true, order: 0,
    createdAt: iso(Date.now() - 3000), updatedAt: iso(Date.now() - 3000), fileName: ''
  });
  await noteStore.saveNote({
    id: 'e2e-note-2', title: '回收站便签', content: '已回收', color: 'teal',
    tags: [], pinned: false, order: 1,
    createdAt: iso(Date.now() - 2000), updatedAt: iso(Date.now() - 2000), fileName: ''
  });
  await noteStore.recycle('e2e-note-2');
  const noteWhen = new Date(2026, 11, 7, 17, 21);
  check('notes-file-name', backupFileName(notesManifest, 'json', noteWhen) === '随手记-v1.0.0-20261207-1721.json', backupFileName(notesManifest, 'json', noteWhen));

  const noteExport = await noteStore.exportAll('json');
  const noteObj = JSON.parse(noteExport.content);
  check('notes-export-marker', noteObj.__app === 'my-workbench-notes' && Array.isArray(noteObj.notes), noteObj.__app);
  check('notes-export-count', noteObj.notes.length === 2, noteObj.notes.length);
  const noteIds = noteObj.notes.map(n => n.id).join(',');
  check('notes-export-order', noteIds === 'e2e-note-1,e2e-note-2', noteIds);

  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  check('notes-cleared', (await noteStore.listNotes()).length === 0, (await noteStore.listNotes()).length);
  const importedNotes = await noteStore.importJSON(noteExport.content);
  check('notes-import-count', importedNotes === 2, importedNotes);
  const notesAfter = await noteStore.listNotes();
  check('notes-live-count', noteStore.filterRecycled(notesAfter).length === 1, noteStore.filterRecycled(notesAfter).length);
  check('notes-trash-count', noteStore.filterTrash(notesAfter).length === 1, noteStore.filterTrash(notesAfter).length);
  check('notes-fields', notesAfter.find(n => n.id === 'e2e-note-1')?.content === '正文**加粗**' && notesAfter.find(n => n.id === 'e2e-note-1')?.pinned === true);
  check('notes-tags', (notesAfter.find(n => n.id === 'e2e-note-1')?.tags || []).join(',') === '备份,测试');

  /* ═════════════════ ③ 任务管理 ═════════════════ */
  await taskStore.replaceAll([]);
  await taskStore.saveTask({
    id: 'e2e-task-1', title: '备份任务', note: '任务备注', due: todayStr(), priority: 'high',
    done: false, createdAt: iso(Date.now() - 3000), updatedAt: iso(Date.now() - 3000)
  });
  await taskStore.saveTask({
    id: 'e2e-task-2', title: '已完成任务', note: '', due: '', priority: 'low',
    done: true, doneAt: iso(Date.now() - 2000), createdAt: iso(Date.now() - 4000), updatedAt: iso(Date.now() - 2000)
  });
  tasksSettings.replace({ defaultView: 'list', hideDone: false });
  tasksSettings.save({ hideDone: true });
  const taskPayload = await taskBackup.buildPayload();
  check('tasks-payload-count', taskPayload.tasks.length === 2, taskPayload.tasks.length);
  check('tasks-payload-settings', taskPayload.settings.hideDone === true, taskPayload.settings.hideDone);
  const taskWhen = new Date(2026, 11, 7, 17, 21);
  check('tasks-file-name', backupFileName(tasksManifest, 'zip', taskWhen) === '任务管理-v0.1.0-20261207-1721.zip', backupFileName(tasksManifest, 'zip', taskWhen));
  const taskEnv = buildBackupEnvelope({ manifest: tasksManifest, schemaVersion: 1, payload: taskPayload, when: taskWhen });
  const taskZip = makeZip('backup.json', new TextEncoder().encode(JSON.stringify(taskEnv)));
  const taskFile = new File([taskZip], '任务管理-v0.1.0-20261207-1721.zip', { type: 'application/zip' });

  await taskStore.replaceAll([]);
  tasksSettings.save({ hideDone: false });
  const taskImported = await taskBackup.import(taskFile);
  check('tasks-import-count', taskImported.tasks === 2, taskImported.tasks);
  const tasksAfter = await taskStore.listTasks();
  check('tasks-restored-count', tasksAfter.length === 2, tasksAfter.length);
  check('tasks-restored-fields',
    tasksAfter.find(t => t.id === 'e2e-task-1')?.note === '任务备注' &&
    tasksAfter.find(t => t.id === 'e2e-task-1')?.priority === 'high' &&
    !!tasksAfter.find(t => t.id === 'e2e-task-2')?.doneAt);
  check('tasks-settings-restored', tasksSettings.get().hideDone === true, tasksSettings.get().hideDone);

  /* 任务备份不能混入图书馆/随手记 */
  const wrong = new File([JSON.stringify({ __app: 'my-workbench', module: 'library', payload: {} })], 'wrong.json', { type: 'application/json' });
  let wrongRejected = false;
  try { await taskBackup.import(wrong); } catch { wrongRejected = true; }
  check('tasks-cross-module-rejected', wrongRejected);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
