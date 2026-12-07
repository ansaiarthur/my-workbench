/* 任务管理 · 存储门面
   ────────────────────────────────────────────────────────────────
   独立 DB：my-workbench-tasks（不复用图书馆或随手记的库）。
   业务代码只 import 这个文件，不出现 indexedDB 字样——
   与 noteStore / storage 同款分层：视图 → 门面 → IndexedDBAdapter。

   数据模型：
     { id, title, note, due, priority, done, doneAt, createdAt, updatedAt }
     due      'YYYY-MM-DD' 或 ''
     priority 'low' | 'normal' | 'high'
     doneAt   ISO 或 ''

   排序（交接文档 6.3）：
     未完成在前 → due 升序（空的排后）→ 优先级降序 → updatedAt 降序。
   */

const DB_NAME = 'my-workbench-tasks';
/* 独立 DB 从 1 开始；将来加字段在 onupgradeneeded 里按版本迁移 */
const DB_VERSION = 1;
const STORE = 'tasks';

export const TASK_DB_NAME = DB_NAME;
export const TASK_DB_VERSION = DB_VERSION;
export const TASK_PRIORITIES = ['low', 'normal', 'high'];

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((ok, no) => {
    const rq = indexedDB.open(DB_NAME, DB_VERSION);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      if (!d.objectStoreNames.contains(STORE)) {
        const os = d.createObjectStore(STORE, { keyPath: 'id' });
        /* due 索引留给以后「按日期范围取任务」；当前条数少，内存排序更简单 */
        os.createIndex('due', 'due');
        os.createIndex('done', 'done');
        os.createIndex('updatedAt', 'updatedAt');
      }
    };
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error || new Error('task store open failed'));
  });
  return dbPromise;
}

/* 通用事务封装。注意：事务在同步代码返回后即自动提交，
   所以 fn 内部绝不能有 await。 */
function tx(mode, fn) {
  return openDB().then(d => new Promise((ok, no) => {
    const t = d.transaction(STORE, mode);
    const os = t.objectStore(STORE);
    let result;
    try { result = fn(os); } catch (e) { no(e); return; }
    t.oncomplete = () => ok(result && result.__rq ? result.__rq.result : result);
    t.onerror = () => no(t.error);
    t.onabort = () => no(t.error);
  }));
}

/* 读超时：受限环境里 IDB 可能不回调，超时后重试一次，最后按空列表处理。 */
function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise(ok => setTimeout(() => ok(fallback), ms))]);
}

async function readAll() {
  const run = () => tx('readonly', os => ({ __rq: os.getAll() }));
  let rows = null;
  try { rows = await withTimeout(run(), 1200, null); } catch { rows = null; }
  if (rows === null) { try { rows = await withTimeout(run(), 2500, null); } catch { rows = null; } }
  return Array.isArray(rows) ? rows : [];
}

/* 本地日期，不能用 toISOString：东八区晚上 8 点后 UTC 还是前一天。 */
export function todayStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normalizeDate(v) {
  if (v instanceof Date && Number.isFinite(v.getTime())) return todayStr(v);
  const s = String(v == null ? '' : v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  /* 2026-02-31 这类输入会被 Date 滚到三月，必须反向比对才算有效日期 */
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
  return s;
}

const PRIORITY_RANK = { low: 1, normal: 2, high: 3 };

/* 数据规范化：用户输入与备份导入都可能缺字段或类型不对，写库前统一收口。 */
export function normalizeTask(raw) {
  const n = raw && typeof raw === 'object' ? raw : {};
  const now = new Date().toISOString();
  const done = n.done === true;
  const created = typeof n.createdAt === 'string' && n.createdAt ? n.createdAt : now;
  const updated = typeof n.updatedAt === 'string' && n.updatedAt ? n.updatedAt : now;
  return {
    id: String(n.id || ''),
    title: String(n.title || '').trim().slice(0, 200),
    note: String(n.note || '').slice(0, 20000),
    due: normalizeDate(n.due),
    priority: TASK_PRIORITIES.includes(n.priority) ? n.priority : 'normal',
    done,
    doneAt: done ? (typeof n.doneAt === 'string' && n.doneAt ? n.doneAt : now) : '',
    createdAt: created,
    updatedAt: updated
  };
}

export function sortTasks(list) {
  return list.slice().sort((a, b) => {
    /* 1. 未完成在前 */
    if (!!a.done !== !!b.done) return a.done ? 1 : -1;
    /* 2. due 升序，空日期固定排在有日期的后面 */
    const da = a.due || '9999-99-99';
    const db = b.due || '9999-99-99';
    if (da !== db) return da < db ? -1 : 1;
    /* 3. 优先级降序（high > normal > low） */
    const pa = PRIORITY_RANK[a.priority] || 2;
    const pb = PRIORITY_RANK[b.priority] || 2;
    if (pa !== pb) return pb - pa;
    /* 4. updatedAt 降序；时间相同用 id 兜底保证稳定排序 */
    const ta = Date.parse(a.updatedAt) || 0;
    const tb = Date.parse(b.updatedAt) || 0;
    if (ta !== tb) return tb - ta;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

const IndexedDBAdapter = {
  async init() { await openDB(); return true; },

  async listTasks() { return sortTasks(await readAll()); },

  async getTask(id) {
    const run = () => tx('readonly', os => ({ __rq: os.get(id) }));
    let r = null;
    try { r = await withTimeout(run(), 1200, null); } catch { r = null; }
    if (r === null) { try { r = await withTimeout(run(), 2500, null); } catch { r = null; } }
    return r || null;
  },

  async saveTask(task) {
    const rec = normalizeTask(task);
    if (!rec.id) throw new Error('任务缺少 id');
    if (!rec.title) throw new Error('任务标题不能为空');
    await tx('readwrite', os => os.put(rec));
    return rec;
  },

  async deleteTask(id) {
    await tx('readwrite', os => os.delete(id));
    return true;
  },

  /* 用备份整体替换：单事务 clear + put，失败由事务回滚，不会留下半套数据。 */
  async replaceAll(tasks) {
    const list = (Array.isArray(tasks) ? tasks : [])
      .map(normalizeTask)
      .filter(t => t.id && t.title);
    await tx('readwrite', os => {
      os.clear();
      for (const rec of list) os.put(rec);
      return list.length;
    });
    return list.length;
  },

  async info() {
    const rows = await readAll();
    let bytes = 0;
    for (const r of rows) {
      try { bytes += new TextEncoder().encode(JSON.stringify(r)).length; } catch {}
    }
    return {
      adapter: 'idb',
      label: '浏览器本地库',
      count: rows.length,
      pending: rows.filter(t => !t.done).length,
      done: rows.filter(t => t.done).length,
      bytes,
      location: '浏览器本地数据库（IndexedDB）'
    };
  }
};

const ADAPTERS = [IndexedDBAdapter];
const active = IndexedDBAdapter;

export const taskStore = {
  TASK_PRIORITIES,
  todayStr,
  normalizeTask,

  async init() { return active.init(); },
  async listTasks() { return active.listTasks(); },
  async getTask(id) { return active.getTask(id); },
  async saveTask(task) { return active.saveTask(task); },
  async deleteTask(id) { return active.deleteTask(id); },
  async replaceAll(tasks) { return active.replaceAll(tasks); },
  async info() { return active.info(); }
};
