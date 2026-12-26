/* 抽象层 ⑥：noteStore —— 随手记的存储门面
   ────────────────────────────────────────────────────────────────
   两套适配器，对外接口完全一致：
     · IndexedDBAdapter —— 独立 DB my-workbench-notes（迁移前的实现，也是回滚路径）
     · ServerAdapter    —— 服务端 data/notes/notes.json（数据迁移 Stage 4 之后的默认实现）

   为什么单独一个文件而不是塞进 storage.js：
   ① 规格要求随手记与图书馆「数据、界面、搜索互不打通」。放进同一个 DB，
      storage.exportAll() 遍历 STORES 时会把便签一起导出，隔离就破了。
      独立库让「备份不含便签」成为结构保证，而不是靠每个调用点记得过滤。
   ② 规格 5.1 要求 StorageAdapter 抽象层，将来打包桌面应用要换成原生文件系统。
      独立实现正好就是「浏览器实现」的全部，替换时整个换掉，不碰图书馆。

   业务代码只 import 这个文件，不出现 indexedDB 字样（沿用项目五层抽象约定）。

   ⚠ 关于 order 字段：它**不参与排序**。2026-12-06 第四轮起排序规则是
   「置顶在前 → updatedAt 倒序」（见 sortNotes）；拖拽是在落点前后两条的
   updatedAt 之间插一个中间时间戳，而不是改 order。order 只为老数据保留、
   可随时回退，别再照着 normalizeNote 里那段旧注释以为它是主排序键。 */

import { isIdbMode, isProbePage, setDataMode } from './runtimeMode.js';
import { runMarkedMigration } from './migrationMarker.js';

const DB_NAME = 'my-workbench-notes';
/* 独立 DB 从 1 开始，不受图书馆 v2 迁移历史影响 */
const DB_VERSION = 1;
const STORE = 'notes';

let dbPromise = null;
/* 与 storage.js 同款写缓存：写入立即可见，异步落盘。
   为什么需要：自动保存是防抖触发的，用户在表单里连续输入后立刻关弹窗，
   此时落盘可能还没回调；没有缓存的话列表会短暂显示旧内容。 */
const cache = new Map();

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((ok, no) => {
    const rq = indexedDB.open(DB_NAME, DB_VERSION);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      if (!d.objectStoreNames.contains(STORE)) {
        const os = d.createObjectStore(STORE, { keyPath: 'id' });
        /* updatedAt 索引用于「置顶在前、其余按更新时间倒序」；
           pinned 单独建索引没有必要（条数少，内存排序更简单） */
        os.createIndex('updatedAt', 'updatedAt');
      }
    };
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error || new Error('note store open failed'));
  });
  return dbPromise;
}

/* 通用事务封装。注意：事务在同步代码返回后即自动提交，
   所以 fn 内部绝不能有 await（项目踩过的坑，见交接文档 5.6）。 */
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

/* 读超时：与 storage.js 同款。受限环境里 IDB 可能不回调，
   超时后返回 null 让调用方决定重试，而不是把「没读到」当成「没有便签」。 */
function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise(ok => setTimeout(() => ok(fallback), ms))]);
}

async function readAll() {
  const run = () => tx('readonly', os => ({ __rq: os.getAll() }));
  let rows = null;
  try { rows = await withTimeout(run(), 1200, null); } catch { rows = null; }
  if (rows === null) { try { rows = await withTimeout(run(), 2500, null); } catch { rows = null; } }
  if (rows === null) rows = [];
  /* 缓存覆盖磁盘：刚 saveNote 还没落盘的记录必须出现在列表里 */
  const merged = new Map(rows.map(r => [r.id, r]));
  for (const [id, v] of cache) merged.set(id, v);
  return Array.from(merged.values());
}

/* 旧库便签条数（阶段 5.4 迁移指纹）：只 count() 不读记录体 */
async function countLegacy() {
  const run = () => tx('readonly', os => ({ __rq: os.count() }));
  let n = null;
  try { n = await withTimeout(run(), 1200, null); } catch { n = null; }
  if (n === null) { try { n = await withTimeout(run(), 2500, null); } catch { n = null; } }
  return typeof n === 'number' ? n : 0;
}

/* ── 排序：置顶在前 → 更新时间倒序 ──
   2026-12-06 第四轮用户明确改为「置顶便签固定排在最前；非置顶按更新时间倒序」，
   取代了之前「手动 order 为主」的规则。

   拖拽的语义因此变成「把该便签更新了一遍」：落点时在目标位置前后两张便签的
   updatedAt 之间取一个中间时间戳，排序键仍然只有 updatedAt。
   这样「按更新时间倒序」是唯一规则，拖拽又真的能落到指定位置——
   如果改成「拖拽后把 updatedAt 设成 now」，那拖到中间也会弹回最前，拖拽就没意义了。

   order 字段保留但不再参与排序：老数据不用迁移，随时可以回退。
   回收站的便签不参与主列表排序，由调用方先过滤（filterRecycled）。 */
function sortNotes(list) {
  return list.slice().sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    const ta = Date.parse(a.updatedAt) || 0;
    const tb = Date.parse(b.updatedAt) || 0;
    if (ta !== tb) return tb - ta;
    /* 时间戳相同时用 id 兜底，保证排序稳定（否则同一毫秒写入的便签顺序会漂） */
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

/* 回收站过滤：recycledAt 非空 = 已回收 */
const isRecycled = n => !!n.recycledAt;
const filterRecycled = list => list.filter(n => !isRecycled(n));
const filterTrash = list => list.filter(isRecycled);

/* ── 数据规范化 ──
   便签来自用户输入与 JSON 导入，字段可能缺失或类型不对。
   在写入前统一收口，避免脏数据散落到渲染层（渲染层再兜底就晚了）。 */
const COLORS = ['moss', 'sand', 'slate', 'plum', 'teal'];
/* 回收标签：拖进回收站时自动打上（用户明确要求「同时打上 #已回收 的标签」）。
   用常量而不是散落各处的字面量，避免出现「#已回收」「# 已回收」「已回收」三种写法。 */
const RECYCLE_TAG = '已回收';
function normalizeNote(raw) {
  const n = raw && typeof raw === 'object' ? raw : {};
  const now = new Date().toISOString();
  const tags = Array.isArray(n.tags)
    ? Array.from(new Set(n.tags.map(t => String(t || '').trim()).filter(Boolean))).slice(0, 20)
    : [];
  return {
    id: String(n.id || ''),
    title: String(n.title || '').slice(0, 200),
    content: String(n.content || ''),
    color: COLORS.includes(n.color) ? n.color : COLORS[0],
    tags,
    pinned: n.pinned === true,
    /* 阶段 8：是否手动拖动排序过（仅用于卡片角标区分「置顶」与「手动排序」，不参与排序键） */
    manualSort: n.manualSort === true,
    /* order：手动拖拽排序的位置。用户要求「排列仅以手动拖拽为主，不按时间线分布」，
       所以它是主排序键。用数字而不是数组下标快照，重排时只需改受影响的两条。
       缺失时给 Number.MAX_SAFE_INTEGER，让老数据（没有 order）排在手动排过的后面，
       首次拖拽时再统一补齐（见 ensureOrder）。 */
    order: Number.isFinite(n.order) ? n.order : Number.MAX_SAFE_INTEGER,
    /* recycledAt：非空表示在回收站。用时间戳而不是布尔，
       这样以后要做「回收站保留 30 天自动清理」不用再改模型。 */
    recycledAt: typeof n.recycledAt === 'string' && n.recycledAt ? n.recycledAt : '',
    createdAt: typeof n.createdAt === 'string' && n.createdAt ? n.createdAt : now,
    updatedAt: typeof n.updatedAt === 'string' && n.updatedAt ? n.updatedAt : now,
    /* fileName 只在文件目录模式有意义；IndexedDB 模式留空字符串，保持模型形状一致 */
    fileName: String(n.fileName || '')
  };
}

/* ── 适配器：IndexedDB 实现 ──
   接口形状按规格 5.1 设计，将来 FileSystemNativeAdapter 照这个签名实现即可，
   上层 noteStore 与所有视图代码一行都不用改。 */
const IndexedDBAdapter = {
  name: 'idb',
  label: '浏览器本地库',

  async init() { await openDB(); return true; },

  async listNotes() { return sortNotes(await readAll()); },

  /* 分页版：给浏览列表用（limit/offset），不把整表交给页面。 */
  async listNotesPage({ limit = 100, offset = 0 } = {}) {
    const all = await this.listNotes();
    return { items: all.slice(offset, offset + limit), total: all.length, offset, limit };
  },

  async summaryCounts() {
    const all = await readAll();
    const live = filterRecycled(all);
    const pinned = live.filter(n => n.pinned).length;
    return { total: live.length, pinned, trash: all.length - live.length, updatedAt: sortNotes(live)[0]?.updatedAt || null };
  },

  async getNote(id) {
    if (cache.has(id)) return cache.get(id);
    const run = () => tx('readonly', os => ({ __rq: os.get(id) }));
    let r = null;
    try { r = await withTimeout(run(), 1200, null); } catch { r = null; }
    if (r === null) { try { r = await withTimeout(run(), 2500, null); } catch { r = null; } }
    if (r) cache.set(r.id, r);
    return r || null;
  },

  async saveNote(note) {
    const rec = normalizeNote(note);
    if (!rec.id) throw new Error('便签缺少 id');
    cache.set(rec.id, rec);
    await tx('readwrite', os => os.put(rec));
    return rec;
  },

  async deleteNote(id) {
    cache.delete(id);
    await tx('readwrite', os => os.delete(id));
    return true;
  },

  /* 存储概况：条数与占用。占用用 JSON 字节数估算而不是 navigator.storage.estimate()，
     因为后者返回的是整个 origin 的总量，把图书馆的几十 MB 书籍也算进去，数字没有意义。 */
  async info() {
    const rows = await readAll();
    let bytes = 0;
    for (const r of rows) {
      try { bytes += new TextEncoder().encode(JSON.stringify(r)).length; } catch {}
    }
    const live = filterRecycled(rows).length;
    return {
      adapter: 'idb',
      label: this.label,
      count: live,
      /* 回收站条数单独报，设置页据此显示「主列表 N 条 · 回收站 M 条」 */
      recycledCount: rows.length - live,
      bytes,
      /* IndexedDB 模式下位置不可选，设置页据此显示「不可更改」并说明原因 */
      locationEditable: false,
      location: '浏览器本地数据库（IndexedDB）'
    };
  },

  /* 更换存储位置：IndexedDB 模式没有「位置」概念，明确拒绝而不是假装成功。
     调用方（设置页）据此提示用户「当前模式不支持，打包桌面版后可用」。 */
  async changeLocation() {
    throw new Error('当前使用浏览器本地库，不支持更换存储位置');
  }
};

/* ── 适配器：服务端实现（数据迁移 Stage 4） ──
   与 IndexedDBAdapter 同签名。差异只在数据放哪：
   便签本身是纯 JSON，没有 Blob，所以全部走 JSON 接口，不需要流式。 */
const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';
async function request(method, url, body) {
  const headers = { 'x-wb-token': token() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `随手记服务返回 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON 用状态码 */ }
    throw new Error(msg);
  }
  return r.json();
}
const notesUrl = q => '/api/data/notes/notes' + (q || '');

const ServerAdapter = {
  name: 'server',
  label: '本地服务数据目录',

  /* 首次接管（阶段 5.4 起带迁移完成标记，走 runMarkedMigration）：
     · 已完成且旧库 count() 指纹未变 → 直接跳过（不读记录/不上传/不拍快照）；
     · 首次 / 旧库有变化 / 上次中断 → begin（拍快照 + in_progress）→ 按 id 合并旧便签
       （只补服务端没有的，不覆盖服务端已有数据，也不再用「服务端非空就跳过」）→ 校验 → complete；
     · 读旧库失败按「没有旧数据」处理（countLegacy 返回 0）。 */
  async init() {
    return runMarkedMigration({
      module: 'notes',
      request,
      legacyCounts: async () => ({ notes: await countLegacy() }),
      migrate: async () => {
        let legacy = [];
        try { legacy = await readAll(); } catch { legacy = []; }
        const rows = legacy.map(normalizeNote).filter(n => n.id);
        if (!rows.length) return { eligibleCounts: { notes: 0 } };
        /* 服务端已有便签的 id 集合（分页读全量）：只补旧库里多出来的，不能整集合替换 */
        const known = new Set();
        for (let offset = 0; ; offset += 1000) {
          const r = await request('GET', notesUrl(`?limit=1000&offset=${offset}`));
          const items = r.items || [];
          for (const it of items) known.add(String(it.id));
          if (!items.length || offset + items.length >= (r.total || 0) || offset > 200000) break;
        }
        const missing = rows.filter(n => !known.has(String(n.id)));
        for (let i = 0; i < missing.length; i += 1000) {
          await request('POST', notesUrl('/batch'), {
            ops: missing.slice(i, i + 1000).map(record => ({ op: 'put', record }))
          });
        }
        return { eligibleCounts: { notes: rows.length } };
      },
      verify: async ({ eligibleCounts, manifest }) => {
        const have = (manifest && manifest.counts && manifest.counts.notes && manifest.counts.notes.notes) || 0;
        const need = (eligibleCounts && eligibleCounts.notes) || 0;
        return have >= need ? { ok: true } : { ok: false, reason: `便签服务端 ${have} < 旧库 ${need}` };
      }
    });
  },

  async listNotes() {
    const r = await request('GET', notesUrl('?limit=1000'));
    return sortNotes(r.items || []);
  },

  async listNotesPage({ limit = 100, offset = 0, filter = '' } = {}) {
    const u = notesUrl(`?limit=${Number(limit)}&offset=${Number(offset)}&sort=${encodeURIComponent('-pinned,-updatedAt,id')}`
      + (filter ? '&filter=' + encodeURIComponent(filter) : ''));
    const r = await request('GET', u);
    return { items: r.items || [], total: r.total || 0, offset, limit };
  },

  /* 首页汇总专用：全走 count 查询，不把整张便签表拉下来。 */
  async summaryCounts() {
    const [all, live, pinned, top] = await Promise.all([
      request('GET', notesUrl('?countOnly=1')),
      request('GET', notesUrl('?countOnly=1&filter=' + encodeURIComponent('recycledAt:'))),
      request('GET', notesUrl('?countOnly=1&filter=' + encodeURIComponent('recycledAt:,pinned:true'))),
      this.listNotesPage({ limit: 1, offset: 0, filter: 'recycledAt:' })
    ]);
    return {
      total: live.total,
      pinned: pinned.total,
      trash: all.total - live.total,
      updatedAt: top.items?.[0]?.updatedAt || null
    };
  },

  async getNote(id) {
    const r = await request('GET', notesUrl('?ids=' + encodeURIComponent(id)));
    return (r.items && r.items[0]) || null;
  },

  async saveNote(note) {
    const rec = normalizeNote(note);
    if (!rec.id) throw new Error('便签缺少 id');
    const r = await request('PUT', notesUrl('/' + encodeURIComponent(rec.id)), rec);
    return r.item || rec;
  },

  async deleteNote(id) {
    await request('DELETE', notesUrl('/' + encodeURIComponent(id)));
    return true;
  },

  /* 批量写（阶段 4.3）：POST /api/data/notes/notes/batch，整批一次读 → 一次原子写。
     ops 形如 [{op:'put',record}|{op:'patch',id,patch}|{op:'delete',id}]。
     由门面层在「当前适配器是 server」时调用；IDB 适配器没有此方法（继续逐条写）。 */
  async batchOps(ops) {
    const list = Array.isArray(ops) ? ops : [];
    if (!list.length) return { ok: true, applied: 0 };
    return request('POST', notesUrl('/batch'), { ops: list });
  },

  async info() {
    /* recycledAt 为空串 = 在主列表；非空 = 在回收站。用 filter=recycledAt: 数主列表，
       回收站条数 = 总数 - 主列表。不用把整表拉下来。 */
    const [total, live] = await Promise.all([
      request('GET', notesUrl('?countOnly=1')),
      request('GET', notesUrl('?countOnly=1&filter=recycledAt:'))
    ]);
    return {
      adapter: 'server',
      label: this.label,
      count: live.total,
      recycledCount: total.total - live.total,
      /* 字节数暂不统计：服务端要扫全表算，而设置页显示这个数字的价值不高。
         给 0 并在界面上如实说明，比给一个假数字好。 */
      bytes: 0,
      locationEditable: false,
      location: 'data/notes/notes.json（由本地服务托管）'
    };
  },

  async changeLocation() {
    throw new Error('当前使用本地服务存储，不支持更换存储位置（由 MW_DATA_DIR 配置）');
  }
};

/* 适配器选择。
   规则与任务模块一致：
   探针页 / mw.data.mode='idb' → IndexedDB；否则先试服务端，连不上回退 IndexedDB。
   只判定一次并缓存——每次操作都探一次服务端会让 UI 每个动作都多一次往返。 */
let activePromise = null;function pickAdapter() {
  if (activePromise) return activePromise;
  activePromise = (async () => {
    if (isProbePage() || isIdbMode()) return IndexedDBAdapter;
    try {
      await ServerAdapter.init();
      setDataMode('server');
      return ServerAdapter;
    } catch (e) {
      console.warn('随手记服务不可用，回退到浏览器本地库：', e && e.message || e);
      return IndexedDBAdapter;
    }
  })();
  return activePromise;
}

/* 委托对象：下面所有 active.xxx() 的写法保持不变，内部按需解析实际适配器。 */
const active = {
  async init() { return (await pickAdapter()).init(); },
  async listNotes() { return (await pickAdapter()).listNotes(); },
  async listNotesPage(options) { return (await pickAdapter()).listNotesPage(options); },
  async summaryCounts() { return (await pickAdapter()).summaryCounts(); },
  async getNote(id) { return (await pickAdapter()).getNote(id); },
  async saveNote(n) { return (await pickAdapter()).saveNote(n); },
  async deleteNote(id) { return (await pickAdapter()).deleteNote(id); },
  async info() { return (await pickAdapter()).info(); },
  async changeLocation(d) { return (await pickAdapter()).changeLocation(d); }
};

/* ── 对外门面 ──
   视图层只认这个对象，方法名与规格 5.1 的 StorageAdapter 接口一一对应。 */
export const noteStore = {
  COLORS,
  RECYCLE_TAG,
  isRecycled,
  filterRecycled,
  filterTrash,

  async init() { const a = await pickAdapter(); await a.init(); return a.name; },

  /* 释放旧数据用：关闭缓存的 IndexedDB 连接。不关的话 deleteDatabase 会被本页面自己阻塞。 */
  async closeIdb() { try { const d = await dbPromise; if (d) d.close(); } catch { /* 已关闭 */ } dbPromise = null; },

  /* 给探针/诊断用：当前实际选中的适配器名。不参与业务逻辑。 */
  async activeAdapter() { return (await pickAdapter()).name; },

  async listNotes() { return active.listNotes(); },
  async listNotesPage(options) { return active.listNotesPage(options); },
  async summaryCounts() { return active.summaryCounts(); },

  async getNote(id) { return active.getNote(id); },

  async saveNote(note) { return active.saveNote(note); },

  async deleteNote(id) { return active.deleteNote(id); },

  async info() { return active.info(); },

  async changeLocation(dirHandle) { return active.changeLocation(dirHandle); },

  /* ── 手动排序 ──
     reorder(orderedIds) 接收「拖完之后的完整 id 顺序」，按数组下标重写 order。
     为什么传全量顺序而不是「把 A 移到 B 前面」：拖拽落点可能跨列跨行，
     调用方已经知道最终顺序，再让存储层去推断插入位置只会多一层易错逻辑。
     只写 order 变了的那些（常见情况只动 1–2 条）。
     阶段 4.3：服务端模式下一次 POST /batch 只 patch {order}（1 次请求代替 N 次 PUT）。 */
  async reorder(orderedIds) {
    const all = await active.listNotes();
    const byId = new Map(all.map(n => [n.id, n]));
    const writes = [];
    orderedIds.forEach((id, i) => {
      const n = byId.get(id);
      if (n && n.order !== i) writes.push({ ...n, order: i });
    });
    if (!writes.length) return 0;
    const a = await pickAdapter();
    if (a.name === 'server' && typeof a.batchOps === 'function') {
      await a.batchOps(writes.map(n => ({ op: 'patch', id: n.id, patch: { order: n.order } })));
    } else {
      for (const n of writes) await active.saveNote(n);
    }
    return writes.length;
  },

  /* 首次拖拽时把没有 order 的老数据补齐：
     否则它们全是 MAX_SAFE_INTEGER，新拖的位置永远排在它们前面，看起来像没生效。 */
  async ensureOrder() {
    const all = filterRecycled(await active.listNotes());
    /* 按当前显示顺序编号，保证补齐后视觉顺序不变 */
    const writes = [];
    let i = 0;
    for (const n of all) {
      if (!Number.isFinite(n.order) || n.order === Number.MAX_SAFE_INTEGER) {
        writes.push({ ...n, order: i });
      }
      i++;
    }
    if (!writes.length) return 0;
    const a = await pickAdapter();
    if (a.name === 'server' && typeof a.batchOps === 'function') {
      await a.batchOps(writes.map(n => ({ op: 'patch', id: n.id, patch: { order: n.order } })));
    } else {
      for (const n of writes) await active.saveNote(n);
    }
    return writes.length;
  },

  /* ── 回收站 ──
     回收 = 打上 #已回收 标签 + 记 recycledAt（用户要求「同时打上 #已回收 的标签」）。
     为什么用 recycledAt 而不是真删：用户拖进去可能后悔，恢复要能一键。
     标签是显式的用户可见标记，recycledAt 是内部状态，两者都要有。 */
  async recycle(id) {
    const n = await active.getNote(id);
    if (!n) return null;
    const tags = n.tags.includes(RECYCLE_TAG) ? n.tags : [...n.tags, RECYCLE_TAG];
    return active.saveNote({ ...n, tags, recycledAt: new Date().toISOString() });
  },

  /* 恢复：清掉 recycledAt 与 #已回收 标签。
     注意只移除这一个标签，用户自己打的其它标签要保留。 */
  async restore(id) {
    const n = await active.getNote(id);
    if (!n) return null;
    const tags = n.tags.filter(t => t !== RECYCLE_TAG);
    return active.saveNote({ ...n, tags, recycledAt: '' });
  },

  /* 彻底删除（回收站里再删） */
  async purge(id) { return active.deleteNote(id); },

  /* 清空回收站 */
  async purgeAll() {
    const rows = filterTrash(await active.listNotes());
    if (!rows.length) return 0;
    const a = await pickAdapter();
    if (a.name === 'server' && typeof a.batchOps === 'function') {
      /* 阶段 4.3：1 次批量 delete（服务端一次原子写）代替 N 次 DELETE */
      await a.batchOps(rows.map(n => ({ op: 'delete', id: n.id })));
    } else {
      for (const n of rows) await active.deleteNote(n.id);
    }
    return rows.length;
  },

  /* 导出：按规格 4.2-4 支持 Markdown 与 JSON 两种。
     纯本地动作，只生成字符串交给调用方下载，不发起任何网络请求。 */
  async exportAll(format = 'md') {
    const rows = await active.listNotes();
    if (format === 'json') {
      return {
        fileName: `随手记备份-${new Date().toISOString().slice(0, 10)}.json`,
        mime: 'application/json;charset=utf-8',
        content: JSON.stringify({ __app: 'my-workbench-notes', version: 1, exportedAt: new Date().toISOString(), notes: rows }, null, 2)
      };
    }
    /* Markdown 导出：一条便签一个二级标题段，便于丢进任何笔记软件 */
    const parts = rows.map(n => {
      const head = n.title ? `## ${n.title}` : '## （无标题）';
      const meta = [
        `创建：${n.createdAt}`,
        `更新：${n.updatedAt}`,
        n.tags.length ? `标签：${n.tags.map(t => '#' + t).join(' ')}` : '',
        n.pinned ? '置顶：是' : ''
      ].filter(Boolean).join('　·　');
      return `${head}\n\n> ${meta}\n\n${n.content}\n`;
    });
    return {
      fileName: `随手记备份-${new Date().toISOString().slice(0, 10)}.md`,
      mime: 'text/markdown;charset=utf-8',
      content: parts.join('\n---\n\n') || '（还没有便签）\n'
    };
  },

  /* 导入 JSON 备份：给「换机器」留的入口。
     先用 normalizeNote 做字段收口，再写库。
     阶段 4.3：服务端模式按 500 条一批 POST /batch（put op）→ 1000 条从 1000 次 PUT 降到 2 次请求；
     IDB 模式仍逐条 saveNote。 */
  async importJSON(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 文件'); }
    if (!data || data.__app !== 'my-workbench-notes' || !Array.isArray(data.notes)) {
      throw new Error('不是随手记的备份文件');
    }
    const recs = [];
    for (const raw of data.notes) {
      const rec = normalizeNote(raw);
      /* 没有 id 的脏记录跳过：给它编一个 id 只会制造无法追溯的幽灵便签 */
      if (!rec.id) continue;
      recs.push(rec);
    }
    if (!recs.length) return 0;
    const a = await pickAdapter();
    if (a.name === 'server' && typeof a.batchOps === 'function') {
      const CHUNK = 500;
      for (let i = 0; i < recs.length; i += CHUNK) {
        await a.batchOps(recs.slice(i, i + CHUNK).map(rec => ({ op: 'put', record: rec })));
      }
    } else {
      for (const rec of recs) await active.saveNote(rec);
    }
    return recs.length;
  }
};
