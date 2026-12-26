/* 任务管理 · 存储门面
   ────────────────────────────────────────────────────────────────
   两套实现，对外接口完全一致：
     · IndexedDBAdapter —— 浏览器本地库 my-workbench-tasks（迁移前的实现，也是回滚路径）
     · ServerAdapter    —— 服务端 data/tasks/tasks.json（数据迁移 Stage 3 之后的默认实现）

   业务代码只 import 这个文件，不出现 indexedDB 字样——
   与 noteStore / storage 同款分层：视图 → 门面 → 适配器。

   选择规则（pickAdapter）：探针页或 mw.data.mode='idb' → IndexedDB；
   否则先连服务端，连不上退回 IndexedDB 并 warn（服务没开时应用仍可用，只是数据在本机）。

   数据模型：
     { id, title, note, due, priority, done, doneAt, createdAt, updatedAt }
     due      'YYYY-MM-DD' 或 ''
     priority 'low' | 'normal' | 'high'
     doneAt   ISO 或 ''

   排序（交接文档 6.3）：
     未完成在前 → due 升序（空的排后）→ 优先级降序 → updatedAt 降序。
   */

import { isIdbMode, isProbePage, setDataMode } from '../../lib/runtimeMode.js';
import { runMarkedMigration } from '../../lib/migrationMarker.js';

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

/* 旧库任务条数（阶段 5.4 迁移指纹）：只 count() 不读记录体 */
async function countLegacy() {
  const run = () => tx('readonly', os => ({ __rq: os.count() }));
  let n = null;
  try { n = await withTimeout(run(), 1200, null); } catch { n = null; }
  if (n === null) { try { n = await withTimeout(run(), 2500, null); } catch { n = null; } }
  return typeof n === 'number' ? n : 0;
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
  name: 'idb',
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
  },

  /* 首页汇总专用：一次读全部再算。IndexedDB 没有 count 语义，
     而任务量本来就在内存里，和 listTasks 成本一样。 */
  async summaryCounts() {
    const rows = await readAll();
    const today = todayStr();
    const pending = rows.filter(t => !t.done);
    let latest = null;
    for (const t of rows) if (!latest || String(t.updatedAt) > latest) latest = t.updatedAt;
    return {
      total: rows.length,
      pending: pending.length,
      done: rows.length - pending.length,
      dueToday: pending.filter(t => t.due === today).length,
      updatedAt: latest
    };
  }
};

/* ---------- 服务端适配器 ---------- */

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';

/* 统一请求封装。错误信息优先取服务端返回的中文 error，否则给状态码——
   「任务服务返回 500」比不上「任务标题不能为空」对用户有用。 */
async function request(method, url, body) {
  const headers = { 'x-wb-token': token() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `任务服务返回 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON 就用状态码 */ }
    throw new Error(msg);
  }
  return r.json();
}
const tasksUrl = q => '/api/data/tasks/tasks' + (q || '');

const ServerAdapter = {
  name: 'server',

  /* 首次接管（阶段 5.4 起带迁移完成标记，走 runMarkedMigration）：
     · 已完成且旧库 count() 指纹未变 → 直接跳过（不读记录/不上传/不拍快照）；
     · 首次 / 旧库有变化 / 上次中断 → begin（拍快照 + in_progress）→ 按 id 合并旧任务
       （只补服务端没有的，不覆盖服务端已有数据）→ 校验 → complete；
     · 读旧库失败按「没有旧数据」处理（countLegacy 返回 0），不能让坏掉的 IndexedDB 挡住任务模块。 */
  async init() {
    return runMarkedMigration({
      module: 'tasks',
      request,
      legacyCounts: async () => ({ tasks: await countLegacy() }),
      migrate: async () => {
        let legacy = [];
        try { legacy = await readAll(); } catch { legacy = []; }
        const rows = legacy.map(normalizeTask).filter(t => t.id && t.title);
        if (!rows.length) return { eligibleCounts: { tasks: 0 } };
        /* 服务端已有任务的 id 集合（分页读全量）：只补旧库里多出来的 */
        const known = new Set();
        for (let offset = 0; ; offset += 1000) {
          const r = await request('GET', tasksUrl(`?limit=1000&offset=${offset}`));
          const items = r.items || [];
          for (const it of items) known.add(String(it.id));
          if (!items.length || offset + items.length >= (r.total || 0) || offset > 200000) break;
        }
        const missing = rows.filter(t => !known.has(String(t.id)));
        for (let i = 0; i < missing.length; i += 1000) {
          await request('POST', tasksUrl('/batch'), {
            ops: missing.slice(i, i + 1000).map(record => ({ op: 'put', record }))
          });
        }
        return { eligibleCounts: { tasks: rows.length } };
      },
      verify: async ({ eligibleCounts, manifest }) => {
        const have = (manifest && manifest.counts && manifest.counts.tasks && manifest.counts.tasks.tasks) || 0;
        const need = (eligibleCounts && eligibleCounts.tasks) || 0;
        return have >= need ? { ok: true } : { ok: false, reason: `任务服务端 ${have} < 旧库 ${need}` };
      }
    });
  },

  async listTasks() {
    const r = await request('GET', tasksUrl('?limit=1000'));
    return sortTasks(r.items || []);
  },

  async getTask(id) {
    const r = await request('GET', tasksUrl('?ids=' + encodeURIComponent(id)));
    return (r.items && r.items[0]) || null;
  },

  async saveTask(task) {
    const rec = normalizeTask(task);
    if (!rec.id) throw new Error('任务缺少 id');
    if (!rec.title) throw new Error('任务标题不能为空');
    const r = await request('PUT', tasksUrl('/' + encodeURIComponent(rec.id)), rec);
    return r.item || rec;
  },

  async deleteTask(id) {
    await request('DELETE', tasksUrl('/' + encodeURIComponent(id)));
    return true;
  },

  /* 用备份整体替换：走迁移导入的「替换语义」，一批覆盖整个集合。
     不能循环 delete 再逐条 put——中途失败会留下半套数据。 */
  async replaceAll(tasks) {
    const list = (Array.isArray(tasks) ? tasks : []).map(normalizeTask).filter(t => t.id && t.title);
    await request('POST', '/api/data/migration/import', {
      module: 'tasks', collection: 'tasks', records: list, batchIndex: 0, totalBatches: 1
    });
    return list.length;
  },

  async info() {
    const total = (await request('GET', tasksUrl('?countOnly=1'))).total;
    const pending = (await request('GET', tasksUrl('?countOnly=1&filter=done:false'))).total;
    return {
      adapter: 'server',
      label: '本地服务数据目录',
      count: total,
      pending,
      done: total - pending,
      bytes: 0,
      location: 'data/tasks/tasks.json（由本地服务托管）'
    };
  },

  /* 首页汇总：全部走服务端 count，不把整表拉下来。
     updatedAt 返回 null 而不是扫全表求最大值——首页会隐藏时间行，
     这比为了一个「最近更新」把几千条任务传到浏览器划算。 */
  async summaryCounts() {
    const today = todayStr();
    const [total, pending, dueToday] = await Promise.all([
      request('GET', tasksUrl('?countOnly=1')),
      request('GET', tasksUrl('?countOnly=1&filter=done:false')),
      request('GET', tasksUrl('?countOnly=1&filter=done:false,due:' + encodeURIComponent(today)))
    ]);
    return {
      total: total.total,
      pending: pending.total,
      done: total.total - pending.total,
      dueToday: dueToday.total,
      updatedAt: null
    };
  }
};

/* ---------- 适配器选择 ---------- */

let activePromise = null;

/* 只判定一次并缓存：每次调用都去探测服务端会让 UI 每个动作都多一次往返。
   探针页强制走 IndexedDB——探针要测服务端路径时自己显式调用
   （见 tools/probes/_probe79.js），否则一个探针写的任务会污染下一个探针。 */
function pickAdapter() {
  if (activePromise) return activePromise;
  activePromise = (async () => {
    if (isProbePage() || isIdbMode()) return IndexedDBAdapter;
    try {
      await ServerAdapter.init();
      setDataMode('server');
      return ServerAdapter;
    } catch (e) {
      console.warn('任务服务不可用，回退到浏览器本地库：', e && e.message || e);
      return IndexedDBAdapter;
    }
  })();
  return activePromise;
}

export const taskStore = {
  TASK_PRIORITIES,
  todayStr,
  normalizeTask,

  async init() { return (await pickAdapter()).init(); },

  /* 释放旧数据用：关闭缓存的 IndexedDB 连接。不关的话 deleteDatabase 会被本页面自己阻塞。 */
  async closeIdb() { try { const d = await dbPromise; if (d) d.close(); } catch { /* 已关闭 */ } dbPromise = null; },
  async listTasks() { return (await pickAdapter()).listTasks(); },
  async getTask(id) { return (await pickAdapter()).getTask(id); },
  async saveTask(task) { return (await pickAdapter()).saveTask(task); },
  async deleteTask(id) { return (await pickAdapter()).deleteTask(id); },
  async replaceAll(tasks) { return (await pickAdapter()).replaceAll(tasks); },
  async info() { return (await pickAdapter()).info(); },
  async summaryCounts() { return (await pickAdapter()).summaryCounts(); },
  /* 给探针/诊断用：当前实际选中的适配器名。不参与业务逻辑。 */
  async activeAdapter() { return (await pickAdapter()).name; }
};
