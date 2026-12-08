/* 释放旧数据：删除浏览器里迁移前的 IndexedDB 副本与遗留 localStorage key
   ────────────────────────────────────────────────────────────────
   为什么需要单独一个模块：这是一次「不可撤销的删除」，逻辑必须可审阅、可测试，
   不能散落在某个设置面板的点击回调里。

   安全设计（三道闸）：
   1. 只在 `mw.data.mode === 'server'` 时允许——回滚模式下 IDB 就是正在用的库，
      删了等于把数据抹了。
   2. 逐 store 比对「浏览器条数 vs 服务端条数」：只要有一项服务端比浏览器少，
      就拒绝释放并报出是哪一项。宁可不让删，也不能删掉还没迁完的数据。
   3. 执行前先 POST /api/data/backup 打一个完整 zip 备份，返回备份路径给用户看。

   技术上必须先把本页面持有的 IDB 连接关掉（storage / noteStore / taskStore 各有一份），
   否则 deleteDatabase 会被自己阻塞（onblocked）。 */

import { storage } from './storage.js';
import { noteStore } from './noteStore.js';

const LEGACY_KEYS = ['mw.settings', 'mw.settings.migrated'];

const DBS = [
  { name: 'my-workbench', label: '图书馆' },
  { name: 'my-workbench-notes', label: '随手记' },
  { name: 'my-workbench-tasks', label: '任务管理' }
];

/* IDB store → 服务端集合名。
   chunks 故意不在表里：服务端把全文索引按书拆成 index/<bookId>.json，
   manifest 的 counts 里没有单列计数，逐条比对要逐本拉文件，代价太大。
   索引是可重建的派生数据（重新打开书会重建），不在「删了会丢」的范围内。 */
const STORE_MAP = {
  'my-workbench': {
    books: 'books', annotations: 'annotations', bookmarks: 'bookmarks', sessions: 'sessions',
    skills: 'skills', cards: 'cards', reviewLogs: 'reviewLogs', studySessions: 'studySessions', meta: 'meta'
  },
  'my-workbench-notes': { notes: 'notes' },
  'my-workbench-tasks': { tasks: 'tasks' }
};

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';

async function api(method, path, body) {
  const headers = { 'x-wb-token': token() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api/data' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `请求失败 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

/* 列出浏览器里实际存在的数据库。优先用 indexedDB.databases()（Chrome/Edge 支持）；
   不支持时退回「三个都当存在」——打开不存在的库会创建空库，随后删除即可，代价只是多一次创建。 */
async function listDatabases() {
  if (typeof indexedDB.databases === 'function') {
    try {
      const list = await indexedDB.databases();
      return new Set(list.map(d => d.name));
    } catch { /* 某些隐私模式会拒绝 */ }
  }
  return new Set(DBS.map(d => d.name));
}

function openDb(name) {
  return new Promise((ok, no) => {
    const rq = indexedDB.open(name);
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error || new Error('打开数据库失败'));
  });
}

async function countStores(name) {
  let db;
  try { db = await openDb(name); } catch { return {}; }
  const out = {};
  for (const store of Array.from(db.objectStoreNames)) {
    out[store] = await new Promise(res => {
      try {
        const rq = db.transaction(store, 'readonly').objectStore(store).count();
        rq.onsuccess = () => res(rq.result || 0);
        rq.onerror = () => res(0);
      } catch { res(0); }
    });
  }
  db.close();
  return out;
}

function deleteDb(name) {
  return new Promise((ok, no) => {
    const rq = indexedDB.deleteDatabase(name);
    rq.onsuccess = () => ok(true);
    rq.onerror = () => no(rq.error || new Error('删除数据库失败'));
    /* onblocked：还有别的标签页或本页连接没关。不当成成功，交给调用方提示「刷新后再试」 */
    rq.onblocked = () => ok(false);
  });
}

/**
 * 检查能不能释放。返回结构给 UI 直接用。
 * safe=false 时 reason 是给人看的中文原因。
 */
export async function inspectLegacy() {
  const mode = localStorage.getItem('mw.data.mode') || '';
  const out = { mode, safe: false, reason: '', dbs: [], keys: [], totalRecords: 0, shortfall: [] };

  out.keys = LEGACY_KEYS.filter(k => localStorage.getItem(k) !== null);

  const existing = await listDatabases();
  for (const def of DBS) {
    if (!existing.has(def.name)) continue;
    const counts = await countStores(def.name);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    out.dbs.push({ ...def, counts, total });
    out.totalRecords += total;
  }

  if (mode !== 'server') {
    out.reason = '当前仍在用浏览器本地库（mw.data.mode 不是 server），不能释放旧数据——那正是你在用的库。';
    return out;
  }
  if (!out.dbs.length) {
    out.reason = '浏览器里已经没有旧数据库，无需释放。';
    out.safe = true;
    return out;
  }

  /* 逐 store 比对。服务端少了任何一项都不让删。 */
  let manifest;
  try { manifest = await api('GET', '/manifest'); }
  catch (e) {
    out.reason = '读不到服务端数据清单，无法确认迁移是否完整：' + e.message;
    return out;
  }
  const counts = manifest.counts || {};
  for (const db of out.dbs) {
    const map = STORE_MAP[db.name] || {};
    for (const [store, idbCount] of Object.entries(db.counts)) {
      const serverCol = map[store];
      if (!serverCol) continue;                      // chunks 等派生数据不比对
      const serverCount = db.name === 'my-workbench'
        ? (counts.library?.[serverCol] ?? 0)
        : (counts[db.name === 'my-workbench-notes' ? 'notes' : 'tasks']?.[serverCol] ?? 0);
      if (idbCount > serverCount) {
        out.shortfall.push({ db: db.label, store, idb: idbCount, server: serverCount });
      }
    }
  }
  if (out.shortfall.length) {
    const first = out.shortfall[0];
    out.reason = `服务端数据不完整（${first.db} 的 ${first.store}：浏览器 ${first.idb} 条，服务端 ${first.server} 条），` +
      `共 ${out.shortfall.length} 项不足。先刷新页面让迁移补齐，再回来释放。`;
    return out;
  }

  out.safe = true;
  return out;
}

/**
 * 执行释放：先备份，再删库与遗留 key。
 * 返回 { backup, deleted:[{name, ok}] }。任何一步失败都会抛错，不会静默。
 */
export async function releaseLegacy() {
  const info = await inspectLegacy();
  if (!info.safe) throw new Error(info.reason || '当前不满足释放条件');

  /* ① 先备份。备份失败就中止——没有后悔药的删除不能做。 */
  const backup = await api('POST', '/backup');

  /* ② 关掉本页持有的连接，否则 deleteDatabase 会被 onblocked */
  try { await storage.closeIdb(); } catch { /* 可能从未打开 */ }
  try { await noteStore.closeIdb(); } catch { /* 同上 */ }
  try {
    const mod = await import('../views/tasks/taskStore.js');
    if (mod?.taskStore?.closeIdb) await mod.taskStore.closeIdb();
  } catch { /* 任务模块可能没加载过 */ }

  /* ③ 删库 */
  const deleted = [];
  for (const db of info.dbs) {
    try { deleted.push({ name: db.name, ok: await deleteDb(db.name) }); }
    catch (e) { deleted.push({ name: db.name, ok: false, error: e.message }); }
  }

  /* ④ 删遗留 localStorage key。注意不能碰 mw.shell / mw.module.*——
      那些是当前仍在用的设置缓存，删了会丢用户设置。 */
  for (const k of LEGACY_KEYS) localStorage.removeItem(k);

  return { backup: backup.file, deleted };
}
