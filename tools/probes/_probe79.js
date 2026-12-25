/* 探针 79：任务管理走服务端（数据迁移 Stage 3）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 服务端适配器被选中（taskStore.activeAdapter() === 'server'）
   ② 增删改查都落到 data/tasks/tasks.json（用接口反查）
   ③ summaryCounts 走 count 查询且数字正确（总计 / 待办 / 今天到期 / 已完成）
   ④ replaceAll 是整体替换（不是追加）
   ⑤ IndexedDB 里的存量任务在首次接管时被整批迁移到服务端
   ⑥ 阶段 5.4：已完成迁移后再打开不重复导入（不翻倍）；旧库指纹变了（新增 m3）→ 不凭标记忽略，补迁

   注意：会改服务端任务数据，开头快照、结尾恢复。
   探针页默认强制 IndexedDB，所以先 history.replaceState 把 pathname 改成 '/',
   让 isProbePage() 返回 false——这是测服务端路径的必要手段，不影响其它探针。 */
import { taskStore } from '../../assets/js/views/tasks/taskStore.js';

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
const tasksCount = async () => (await api('GET', '/tasks/tasks?countOnly=1')).json.total;
const importRows = rows => api('POST', '/migration/import', {
  module: 'tasks', collection: 'tasks', records: rows, batchIndex: 0, totalBatches: 1
});

/* 直接往 IndexedDB 塞旧任务，模拟升级前的用户数据 */
function seedLegacyTasks(rows) {
  return new Promise((ok, no) => {
    const rq = indexedDB.open('my-workbench-tasks', 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      if (!d.objectStoreNames.contains('tasks')) {
        const os = d.createObjectStore('tasks', { keyPath: 'id' });
        os.createIndex('due', 'due'); os.createIndex('done', 'done'); os.createIndex('updatedAt', 'updatedAt');
      }
    };
    rq.onerror = () => no(rq.error);
    rq.onsuccess = () => {
      const db = rq.result;
      const t = db.transaction('tasks', 'readwrite');
      for (const r of rows) t.objectStore('tasks').put(r);
      t.oncomplete = () => { db.close(); ok(true); };
      t.onerror = () => no(t.error);
    };
  });
}

const original = [];

try {
  /* 让 isProbePage() 变 false，才能测到服务端适配器 */
  history.replaceState(null, '', '/');
  await wait(100);

  const homeHtml = await (await fetch('/')).text();
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(homeHtml);
  check('token-from-index', !!m);
  if (m) { const meta = document.createElement('meta'); meta.name = 'wb-token'; meta.content = m[1]; document.head.appendChild(meta); }

  /* 快照并清空服务端任务 */
  const snap = await api('GET', '/tasks/tasks?limit=1000');
  original.push(...(snap.json.items || []));
  await importRows([]);

  /* ① 适配器 */
  localStorage.setItem('mw.data.mode', 'server');
  const adapter = await taskStore.activeAdapter();
  check('adapter-is-server', adapter === 'server', adapter);
  check('server-empty-baseline', (await tasksCount()) === 0, await tasksCount());

  /* ② 增删改查 */
  const t1 = { id: 'p79a', title: '写周报', note: '', due: '', priority: 'high', done: false };
  const saved = await taskStore.saveTask(t1);
  check('save-returns-record', saved.id === 'p79a' && saved.priority === 'high', j(saved));
  check('save-wrote-server', (await tasksCount()) === 1, await tasksCount());
  await taskStore.saveTask({ ...t1, done: true });
  check('update-same-id-not-duplicate', (await tasksCount()) === 1, await tasksCount());
  const got = await taskStore.getTask('p79a');
  check('getTask', got && got.done === true, j(got));

  /* ③ summaryCounts：总计 3 / 待办 2 / 今天到期 1 / 已完成 1 */
  const today = (() => { const d = new Date(); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
  await taskStore.saveTask({ id: 'p79b', title: '今天到期', due: today, priority: 'normal', done: false });
  await taskStore.saveTask({ id: 'p79c', title: '明天', due: '', priority: 'low', done: false });
  const sc = await taskStore.summaryCounts();
  check('summary-total', sc.total === 3, j(sc));
  check('summary-pending', sc.pending === 2, j(sc));
  check('summary-done', sc.done === 1, j(sc));
  check('summary-dueToday', sc.dueToday === 1, j(sc));

  /* 列表排序：未完成在前 */
  const list = await taskStore.listTasks();
  check('list-order-undone-first', list[0].done === false && list[list.length - 1].done === true,
    list.map(x => x.id + ':' + x.done).join(','));

  /* 删除 */
  await taskStore.deleteTask('p79c');
  check('delete-wrote-server', (await tasksCount()) === 2, await tasksCount());
  check('getTask-after-delete-null', (await taskStore.getTask('p79c')) === null);

  /* ④ replaceAll 是替换 */
  await taskStore.replaceAll([{ id: 'r1', title: '替换后唯一', done: false, priority: 'normal', due: '' }]);
  check('replaceAll-replaces', (await tasksCount()) === 1, await tasksCount());
  const after = await api('GET', '/tasks/tasks?limit=10');
  check('replaceAll-id', after.json.items[0]?.id === 'r1', j(after.json.items.map(x => x.id)));

  /* ⑤ IndexedDB 存量迁移：先清空服务端，再塞两条旧任务，然后用新模块实例触发接管 */
  await importRows([]);
  await seedLegacyTasks([
    { id: 'm1', title: '旧任务一', note: '', due: '', priority: 'normal', done: false, doneAt: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'm2', title: '旧任务二', note: '', due: '', priority: 'low', done: true, doneAt: '2026-12-02T00:00:00Z', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z' }
  ]);
  /* 用带查询串的新 URL 拿一个全新的模块实例，绕过 activePromise 缓存 */
  const fresh = await import('../../assets/js/views/tasks/taskStore.js?migrate=' + Date.now());
  const freshAdapter = await fresh.taskStore.activeAdapter();
  check('fresh-adapter-server', freshAdapter === 'server', freshAdapter);
  check('legacy-migrated', (await tasksCount()) === 2, await tasksCount());
  const migrated = await api('GET', '/tasks/tasks?limit=10&ids=m1,m2');
  check('legacy-ids-kept', migrated.json.items.map(x => x.id).sort().join(',') === 'm1,m2',
    j(migrated.json.items.map(x => x.id)));

  /* ⑥ 阶段 5.4 迁移完成标记：
       a) 旧库没变 → 再打开只读 manifest + 旧库 count 指纹，直接跳过（不重复导入、不翻倍）；
       b) 旧库指纹变了（新增 m3）→ 不能凭标记忽略尚未迁移的旧数据，重新迁移补缺。 */
  const fresh2 = await import('../../assets/js/views/tasks/taskStore.js?migrate2=' + Date.now());
  await fresh2.taskStore.activeAdapter();
  check('no-double-import', (await tasksCount()) === 2, await tasksCount());
  await seedLegacyTasks([{ id: 'm3', title: '旧库新增任务', due: '', priority: 'normal', done: false, doneAt: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }]);
  const fresh3 = await import('../../assets/js/views/tasks/taskStore.js?migrate3=' + Date.now());
  await fresh3.taskStore.activeAdapter();
  check('new-legacy-after-complete-migrated', (await tasksCount()) === 3, await tasksCount());

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  try {
    if (original.length) await importRows(original);
    else await importRows([]);
  } catch (e) { log('RESTORE_FAIL=' + (e && e.message)); }
  window.__probeDone = true;
}
