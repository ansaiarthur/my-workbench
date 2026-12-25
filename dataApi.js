/* 我的工作台 · 数据接口（数据迁移 Stage 1）
   ────────────────────────────────────────────────────────────────
   把 data/ 目录以 HTTP 接口暴露给页面，替代页面直接读写 IndexedDB。
   本文件只做「请求 → 数据层」的翻译，真正的路径安全与原子写入在 dataStore.js。

   几处刻意的设计：
   1. 路由表手写、按「具体 → 通用」顺序匹配，不引入框架。接口只有十几条，
      引入路由库的收益不足以抵消「多一个依赖 + 多一层抽象」。
   2. 集合整体以 JSON 数组落盘，读改写都在服务端完成。个人规模（单集合 < 5 万条）
      这样最简单；将来真到瓶颈，把单个集合换成 SQLite 只改这一层的 read/write。
   3. 二进制（书籍/封面/字体）走流式，不经过 readBody 的 8MB JSON 上限。
      JSON 接口保持 8MB，二进制另设 512MB 上限——两套上限各管各的，不互相迁就。
   4. 所有来自 URL 的路径片段先过 safeSegment，再过 dataStore.inDataRoot。
      safeSegment 挡「看起来像合法 id 但含分隔符/控制字符」的输入，inDataRoot 兜底防越界。
   5. 备份/恢复是整个 data/ 的快照，恢复前先把当前目录整份复制到 backups/pre-restore-<时间>/，
      确保「恢复错了还能退回去」。 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const dataStore = require('./dataStore.js');
const { createWriteQueue } = require('./dataWriteQueue.js');
const { createCollectionRepository } = require('./collectionRepository.js');
const { SERVER_LOCK_NAME } = require('./dataDirLock.js');
const { createDataGate } = require('./dataGate.js');

/* ---------- 数据布局（与 docs/DATA-MIGRATION.md 3.2 一致） ---------- */

const SETTINGS_SCOPES = new Set(['shell', 'library', 'notes', 'tasks']);

/* 每个模块允许的集合。白名单而不是「任意字符串」：拼错的集合名应该 404，
   而不是悄悄创建一个空文件——后者会让「数据丢了」和「路径写错了」难以区分。 */
const COLLECTIONS = {
  library: new Set(['books', 'annotations', 'bookmarks', 'sessions', 'skills',
    'cards', 'reviewLogs', 'studySessions', 'meta']),
  notes: new Set(['notes']),
  tasks: new Set(['tasks'])
};

/* 备份保留份数（性能契约 C4：自动备份保留最近 10 份） */
const KEEP_BACKUPS = 10;

/* 单次批量写入的 ops 上限（与迁移导入单批 5000 条对齐） */
const MAX_BATCH_OPS = 5000;

/* ---------- 写入串行化 + 集合仓库（阶段 1 / 阶段 4.1） ----------
   · 集合的读 / 改 / 写统一走 CollectionRepository（collectionRepository.js）：
       路径映射、进程内读缓存（stat stamp 校验）、按集合串行队列（读-改-写整段在队列任务内）、
       写后更新缓存、写失败不污染缓存。
   · dataWriteQueue 是**进程内**按 key 串行化的 Promise 队列：
       同集合的 PUT / DELETE / 批量 / 迁移导入 → 同一个 key，按到达顺序执行，互不覆盖；
       不同集合互不等待；跨进程由 dataDirLock.js 的「同一 dataDir 只允许一个 server 实例」保证。
     ⚠ 不要在队列任务里再次 enqueue 同一个 key（会死锁）；dataWriteQueue 会用 AsyncLocalStorage 检测。
   · 下面的 writeQueue 只用于 manifest.json 的迁移日志（file:manifest.json）；
     集合队列由各 dataDir 的 repository 自己持有。恢复前要等两者都空闲（waitForAllWritesIdle）。 */
const writeQueue = createWriteQueue();
/* 恢复期间的读写闸门（阶段 2）：恢复请求独占执行；期间其它 /api/data/* 请求一律 503。
   server.js 在进入数据接口前用 dataApi.gate.tryEnter() 计数，流式响应在 finish/close 时释放。 */
const dataGate = createDataGate();
/* 仅供测试注入故障钩子（生产为空对象）；见 restoreEngine.js 文件头说明。 */
const _restoreHooks = {};
const MANIFEST_QUEUE_KEY = 'file:manifest.json';
/* 每个 dataDir 一个 repository：缓存必须跨请求共享，不能每次请求新建。
   测试会依次使用多个临时 dataDir → 按解析后的绝对路径做 key；server 关闭时 release。 */
const repositories = new Map();
function repositoryFor(dataDir) {
  const root = path.resolve(dataDir);
  let repo = repositories.get(root);
  if (!repo) {
    repo = createCollectionRepository({ dataDir: root });
    repositories.set(root, repo);
  }
  return repo;
}
/* 恢复（目录切换/回滚）与启动崩溃恢复之后：显式作废全部集合缓存，下次读重新从盘加载。
   平时靠 stat stamp 变化也能发现；这里是同毫秒同大小等极端巧合的兜底。 */
function invalidateAllCollectionCaches() {
  for (const repo of repositories.values()) repo.invalidateAll();
}
function releaseRepository(dataDir) {
  const root = path.resolve(dataDir);
  const repo = repositories.get(root);
  if (repo) { repo.invalidateAll(); repositories.delete(root); }
}
async function waitForAllWritesIdle() {
  await writeQueue.waitForIdle();
  await Promise.all([...repositories.values()].map(r => r.waitForIdle()));
}

const MIME = {
  '.epub': 'application/epub+zip', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf'
};
const FONT_EXTS = new Set(['woff2', 'woff', 'ttf', 'otf']);

/* ---------- 路径与校验 ---------- */

/* URL 里的单段路径（bookId / 文件名 / 集合名）。
   为什么不用 encodeURIComponent 的逆运算就完事：恶意输入可能是
   `..%2F..%2Fetc%2Fpasswd`（解出来带分隔符）、`a:b`（NTFS 数据流）、
   `CON`（Windows 设备名）。这些在段名层面就该拒，不该留给下游。 */
function safeSegment(raw, label) {
  const s = String(raw == null ? '' : raw);
  if (!s) throw new HttpError(400, `缺少${label}`);
  if (s === '.' || s === '..') throw new HttpError(400, `${label}不合法：${s}`);
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(s)) throw new HttpError(400, `${label}含非法字符：${s}`);
  /* Windows 会忽略结尾的点和空格（`a.` 与 `a` 是同一个文件），用一个名字能写到另一个，
     后面若真出现重名会很难查，直接拒绝。 */
  if (/[. ]$/.test(s)) throw new HttpError(400, `${label}不能以点或空格结尾：${s}`);
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)) throw new HttpError(400, `${label}是系统保留名：${s}`);
  if (s.length > 180) throw new HttpError(400, `${label}过长`);
  return s;
}

function safeExt(raw, fallback) {
  const e = String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return e || fallback;
}

function settingsPath(scope) {
  return `settings/${scope}.json`;
}

/* ---------- 杂项 ---------- */

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function parseOffsetLimit(query) {
  const limit = Math.min(1000, Math.max(1, Number(query.get('limit')) || 200));
  const offset = Math.max(0, Number(query.get('offset')) || 0);
  return { offset, limit };
}

/* `since` 比较用：记录里常见的时间字段不统一（updatedAt / ts / startedAt / addedAt），
   取第一个存在的。都没有就跳过该记录（无从判断新旧）。 */
function recordTime(rec) {
  for (const k of ['updatedAt', 'ts', 'startedAt', 'addedAt', 'createdAt', 'doneAt']) {
    const v = rec && rec[k];
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

async function fileStatOrNull(abs) {
  try { return await fsp.stat(abs); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}

/* 找「<id>.<ext>」形式的实际文件：先试首选扩展名，再扫目录兜底其他扩展名。
   为什么要扫：前端上传时可能给的是 png 封面，而调用方不一定记得传 ?ext。
   每本书打开只走一次，代价可接受；不用缓存是为了避免又出现一个无上限 Map。 */
async function resolveBinary(dataDir, dirRel, id, preferredExt) {
  const first = dataStore.inDataRoot(dataDir, `${dirRel}/${id}.${preferredExt}`);
  const st = await fileStatOrNull(first);
  if (st && st.isFile()) return { abs: first, stat: st, ext: '.' + preferredExt };
  let names = [];
  try { names = await fsp.readdir(path.join(dataDir, dirRel)); } catch { return null; }
  const hit = names.find(n => n.startsWith(id + '.') && !n.endsWith('.tmp'));
  if (!hit) return null;
  const abs = dataStore.inDataRoot(dataDir, `${dirRel}/${hit}`);
  const stat = await fileStatOrNull(abs);
  return stat && stat.isFile() ? { abs, stat, ext: path.extname(hit).toLowerCase() } : null;
}

/* ---------- 删除文件 ---------- */

/* 删除一个已经过 dataStore.inDataRoot 校验的绝对路径。
   为什么删除要幂等：删除接口会被页面重试（网络抖动、用户连点「删除」），
   「文件已经不在了」是删除成功后的正常终态，不该报 404/500；
   所以目标不存在返回 false 而不是抛错，调用方可以安全地重复调用。 */
async function unlinkFileAt(abs) {
  const st = await fileStatOrNull(abs);
  if (!st || !st.isFile()) return false;
  try {
    await fsp.unlink(abs);
    return true;
  } catch (e) {
    /* stat 与 unlink 之间可能被另一个并发 DELETE 抢先删掉：ENOENT 视为目标状态已达成 */
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
    throw e;
  }
}

/* 按相对路径删除单个文件（索引、字体）。路径始终先过 dataStore.inDataRoot，
   与读取接口同一套校验，不因为新增删除能力就放宽。 */
async function deleteFileIfExists(dataDir, rel) {
  return unlinkFileAt(dataStore.inDataRoot(dataDir, rel));
}

/* 删除某本书/封面的所有「<id>.<任意扩展名>」文件。
   为什么必须扫扩展名：上传时实际文件名是 <id>.<ext>，扩展名由 ?ext 决定
   （封面可能是 .jpg 也可能是 .png），而 DELETE 的 URL 里只有 <id>。
   若像 GET 那样只按默认扩展名删，换了扩展名的文件就会继续留在磁盘上变成孤儿，
   所以这里扫目录、删掉所有匹配项，而不是只删一个。
   为什么不能直接复用 resolveBinary：它只返回「第一个命中」的文件，且优先返回默认扩展名；
   一本书同时存在 .epub 与 .png 时，用它只会删掉其中一个，另一个依旧是孤儿。
   为什么删除要幂等：前端删除书籍通常是「删记录 + 删文件」两步，重试可能重发 DELETE；
   目标不存在属于正常终态，返回 deleted:false 而不是 404/500，调用方可安全重试。 */
async function deleteBinaryAll(dataDir, dirRel, id) {
  const dirAbs = dataStore.inDataRoot(dataDir, dirRel);
  let names;
  try {
    names = await fsp.readdir(dirAbs);
  } catch (e) {
    /* 目录不存在 = 没有任何可删的文件，等价于「目标不存在」 */
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
    throw e;
  }
  const prefix = id + '.';
  let deleted = false;
  for (const name of names) {
    /* Windows 文件名不区分大小写：id 的大小写与磁盘上的实际文件名不一致时也要能删到。
       前缀带「.」且只比前缀：删 bk1 不会误伤 bk10.epub。 */
    const key = process.platform === 'win32' ? name.toLowerCase() : name;
    const want = process.platform === 'win32' ? prefix.toLowerCase() : prefix;
    if (!key.startsWith(want) || key.endsWith('.tmp')) continue;

    let abs;
    try {
      abs = dataStore.inDataRoot(dataDir, `${dirRel}/${name}`);
    } catch {
      /* 目录里若有当前平台不允许的文件名（如保留设备名），不把它当作可删除目标；
         跳过比让整个 DELETE 变成 500 更符合「尽力清理孤儿」的语义。 */
      continue;
    }
    if (await unlinkFileAt(abs)) deleted = true;
  }
  return deleted;
}

/* Range 只做单区间（bytes=start-end / bytes=start- / bytes=-suffix）。
   多区间（parts）在阅读器场景用不到，明确不支持比半吊子实现好。 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return { unsatisfiable: true };
  return { start, end };
}

/* 二进制响应：不用 dataStore 的原子写，纯读 + 流式回传。
   no-store 是必须的：开发期改书/换封面后浏览器不能拿旧缓存。 */
async function sendBinary(req, res, abs, stat, ext) {
  const type = MIME[ext] || 'application/octet-stream';
  const range = parseRange(req.headers.range, stat.size);
  if (range && range.unsatisfiable) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  if (!range) {
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    return fs.createReadStream(abs).pipe(res);
  }
  headers['Content-Length'] = range.end - range.start + 1;
  headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
  res.writeHead(206, headers);
  return fs.createReadStream(abs, { start: range.start, end: range.end }).pipe(res);
}

/* 读请求体上限：备份恢复要收整包 zip，比 JSON 的 8MB 大得多。
   仍然是「先读进内存」——个人数据规模下 zip 通常几十 MB，可接受；
   真正的大库应改成边收边解，那是后续优化，不在 Stage 1 假装已解决。 */
const MAX_RAW_BODY = 512 * 1024 * 1024;
function readRawBody(req, max = MAX_RAW_BODY) {
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > max) { no(new HttpError(413, `请求体超过上限 ${max} 字节`)); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', no);
  });
}

/* ---------- 各接口实现 ---------- */

/* 各集合的记录数。manifest 与 migration/verify 共用。
   阶段 4.1 起走 repository.count()：命中读缓存时只做一次 stat，不读盘不解析；
   只有缓存未命中（首次 / 文件被外部改动）才真正读文件。 */
async function collectCounts(dataDir) {
  const repo = repositoryFor(dataDir);
  const counts = {};
  for (const [mod, set] of Object.entries(COLLECTIONS)) {
    counts[mod] = {};
    for (const col of set) {
      counts[mod][col] = await repo.count(mod, col);
    }
  }
  return counts;
}

async function getManifest(res, ctx) {
  const m = await dataStore.readJson(ctx.dataDir, 'manifest.json', null);
  const counts = await collectCounts(ctx.dataDir);
  ctx.send(res, 200, { ...(m || {}), counts });
}

async function handleSettings(req, res, parts, ctx) {
  if (parts.length !== 2) throw new HttpError(404, '设置接口路径应为 /api/data/settings/<scope>');
  const scope = parts[1];
  if (!SETTINGS_SCOPES.has(scope)) throw new HttpError(404, `未知的设置范围：${scope}`);
  if (req.method === 'GET') {
    const v = await dataStore.readJson(ctx.dataDir, settingsPath(scope), {});
    return ctx.send(res, 200, v);
  }
  if (req.method === 'PUT') {
    const body = await ctx.readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '设置必须是 JSON 对象');
    await dataStore.atomicWrite(ctx.dataDir, settingsPath(scope), body);
    return ctx.send(res, 200, { ok: true });
  }
  throw new HttpError(405, '设置接口只支持 GET / PUT');
}

async function handleCollection(req, res, parts, ctx, query) {
  const [module, collection] = parts;
  const set = COLLECTIONS[module];
  if (!set || !set.has(collection)) throw new HttpError(404, `未知的数据集合：${module}/${collection}`);

  if (parts.length === 2 && req.method === 'GET') {
    /* repository 返回缓存数组（只读视图）：下面只用 filter/slice/sort(拷贝) 生成新数组，不改原数组 */
    const rows = await repositoryFor(ctx.dataDir).read(module, collection);
    const ids = query.get('ids');
    const since = query.get('since');
    const filter = query.get('filter');
    let filtered = rows;
    if (ids) {
      const want = new Set(ids.split(',').map(s => s.trim()).filter(Boolean));
      filtered = filtered.filter(r => r && want.has(String(r.id)));
    }
    if (since) {
      filtered = filtered.filter(r => {
        const t = recordTime(r);
        return t && t >= since;
      });
    }
    /* filter=done:false,due:2026-12-08 —— 多条件是 AND。
       值支持数值比较前缀 <= >= < >（卡片到期是「due <= now」这种范围查询，
       JSON 文件没有索引，服务端线性扫一遍比把整表传给前端再筛仍划算）。
       只支持「单字段与字面量比较」，够现有模块用；复杂查询应由模块加专用接口，
       不要把这里做成半个查询语言。 */
    if (filter) {
      const conds = filter.split(',').map(s => s.trim()).filter(Boolean).map(s => {
        const i = s.indexOf(':');
        if (i <= 0) throw new HttpError(400, `filter 格式应为 字段:值 —— ${s}`);
        const key = s.slice(0, i);
        let op = '=', val = s.slice(i + 1);
        for (const cand of ['<=', '>=', '<', '>']) {
          if (val.startsWith(cand)) { op = cand; val = val.slice(cand.length); break; }
        }
        return { key, op, val };
      });
      filtered = filtered.filter(r => conds.every(({ key, op, val }) => {
        if (!r) return false;
        const actual = r[key];
        if (op === '=') {
          if (typeof actual === 'boolean' || typeof actual === 'number') return String(actual) === val;
          return String(actual == null ? '' : actual) === val;
        }
        const a = Number(actual), b = Number(val);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
        if (op === '<=') return a <= b;
        if (op === '>=') return a >= b;
        if (op === '<') return a < b;
        return a > b;
      }));
    }
    /* sort=-pinned,-updatedAt,id —— 客户端分页需要确定的顺序（便签：置顶→更新时间→id）。
       只支持简单字段：数值/布尔按大小，其余按字符串；前缀 '-' 为降序。 */
    const sort = query.get('sort');
    if (sort) {
      const specs = sort.split(',').filter(Boolean).map(s => {
        const neg = s.startsWith('-');
        return { key: neg ? s.slice(1) : s, neg };
      });
      filtered = filtered.slice().sort((a, b) => {
        for (const { key, neg } of specs) {
          let av = a?.[key], bv = b?.[key];
          if (typeof av === 'boolean') av = av ? 1 : 0;
          if (typeof bv === 'boolean') bv = bv ? 1 : 0;
          if (av == null) av = '';
          if (bv == null) bv = '';
          const cmp = (typeof av === 'number' && typeof bv === 'number')
            ? av - bv : String(av).localeCompare(String(bv), 'zh-CN');
          if (cmp) return neg ? -cmp : cmp;
        }
        return 0;
      });
    }
    /* countOnly=1 只回总数：首页只要一个数字，没必要把整表序列化给前端 */
    if (query.get('countOnly') === '1') return ctx.send(res, 200, { total: filtered.length });
    const { offset, limit } = parseOffsetLimit(query);
    return ctx.send(res, 200, {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      offset,
      limit
    });
  }

  if (parts.length === 3) {
    /* 批量写入：POST /api/data/:module/:collection/batch（见下方 handleCollectionBatch）。
       放在单条 id 分支之前，因为 URL 第三段是固定字面量 batch 而不是记录 id。 */
    if (parts[2] === 'batch') {
      if (req.method !== 'POST') throw new HttpError(405, '批量接口只支持 POST');
      return await handleCollectionBatch(req, res, ctx, module, collection);
    }
    const id = safeSegment(parts[2], '记录 id');
    if (req.method === 'PUT') {
      const rec = await ctx.readBody(req);
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) throw new HttpError(400, '记录必须是 JSON 对象');
      /* id 以 URL 为准：body 里的 id 若不一致，静默改掉会让调用方以为写到了另一条。
         直接覆盖成 URL 的 id 并保留 body 其它字段，语义最可预期。 */
      const row = { ...rec, id };
      /* 读-改-写整段进同一个队列任务：并发 PUT 不同记录时不会互相覆盖（阶段 1） */
      const result = await repositoryFor(ctx.dataDir).mutate(module, collection, rows => {
        const i = rows.findIndex(r => r && String(r.id) === id);
        if (i >= 0) rows[i] = row; else rows.push(row);
        return { result: { ok: true, item: row } };
      });
      return ctx.send(res, 200, result);
    }
    if (req.method === 'DELETE') {
      const result = await repositoryFor(ctx.dataDir).mutate(module, collection, rows => {
        const next = rows.filter(r => !(r && String(r.id) === id));
        const deleted = next.length !== rows.length;
        if (!deleted) return { changed: false, result: { ok: true, deleted: false } };
        return { rows: next, result: { ok: true, deleted: true } };
      });
      return ctx.send(res, 200, result);
    }
    throw new HttpError(405, '单条记录只支持 PUT / DELETE');
  }

  throw new HttpError(404, '集合接口路径应为 /api/data/<module>/<collection>[/<id>]');
}

/* ---------- 批量写入（阶段 1） ----------
   POST /api/data/:module/:collection/batch
   body: { ops: [ { op:'put', record:{ id, ... } }
                | { op:'patch', id, patch:{ ... } }
                | { op:'delete', id } ] }
   为什么放在这里：批量操作与单条 PUT/DELETE 共用同一个集合写队列（enqueueCollectionWrite），
   整批 ops 在一个队列任务里「一次读 → 内存里按顺序应用 → 一次原子写」：
     · 批量与单条并发时不会互相覆盖（后执行的任务会读到前一个已落盘的结果）；
     · 一批 N 条修改只写一次文件，而不是 N 次 PUT 各写一遍全量 JSON
       （阶段 4 的批量接口与前端批量操作会改用它）；
     · 任一条 op 校验或应用失败 → 整批不落盘（不会半批生效）。
   结构校验（op 类型、id 合法性、record 形状）在入队前完成；「目标是否存在」只能在队列内
   读到最新数据后判断（patch 目标不存在 → 404，整批不写）。
   注意：批量接口是「整批原子」的增量语义（put/patch/delete），不是整集合替换；
   整集合替换仍走 /api/data/migration/import 的最后一批写入。 */

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function normalizeBatchOp(raw, index) {
  const at = `ops[${index}]`;
  if (!isPlainObject(raw)) throw new HttpError(400, `${at} 必须是对象`);
  if (raw.op === 'put') {
    if (!isPlainObject(raw.record)) throw new HttpError(400, `${at}.record 必须是对象`);
    if (typeof raw.record.id !== 'string' || !raw.record.id) throw new HttpError(400, `${at}.record.id 必须是非空字符串`);
    const id = safeSegment(raw.record.id, `${at}.record.id`);
    return { op: 'put', id, record: { ...raw.record, id } };
  }
  if (raw.op === 'patch') {
    if (typeof raw.id !== 'string' || !raw.id) throw new HttpError(400, `${at}.id 必须是非空字符串`);
    if (!isPlainObject(raw.patch)) throw new HttpError(400, `${at}.patch 必须是对象`);
    const id = safeSegment(raw.id, `${at}.id`);
    return { op: 'patch', id, patch: raw.patch };
  }
  if (raw.op === 'delete') {
    if (typeof raw.id !== 'string' || !raw.id) throw new HttpError(400, `${at}.id 必须是非空字符串`);
    return { op: 'delete', id: safeSegment(raw.id, `${at}.id`) };
  }
  throw new HttpError(400, `${at}.op 只支持 put / patch / delete`);
}

/* 在内存里把 ops 应用到 rows（rows 是 readCollection 刚解析出的新数组，可安全就地改）。
   顺序语义：按 ops 顺序逐条应用，后面的 op 能看到前面 op 的结果。 */
function applyBatchOps(rows, ops) {
  const counts = { put: 0, patch: 0, delete: 0, deleted: 0 };
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.op === 'put') {
      const idx = rows.findIndex(r => r && String(r.id) === o.id);
      if (idx >= 0) rows[idx] = o.record; else rows.push(o.record);
      counts.put++;
    } else if (o.op === 'patch') {
      const idx = rows.findIndex(r => r && String(r.id) === o.id);
      if (idx < 0) throw new HttpError(404, `批量 patch 的目标记录不存在：${o.id}（ops[${i}]）`);
      /* 合并式 patch：保留未提到的字段（例如卡片调度状态），id 以 op 为准不可改 */
      rows[idx] = { ...rows[idx], ...o.patch, id: o.id };
      counts.patch++;
    } else {
      const idx = rows.findIndex(r => r && String(r.id) === o.id);
      if (idx >= 0) { rows.splice(idx, 1); counts.deleted++; }
      counts.delete++;
    }
  }
  return counts;
}

async function handleCollectionBatch(req, res, ctx, module, collection) {
  const body = await ctx.readBody(req);
  if (!isPlainObject(body) || !Array.isArray(body.ops)) throw new HttpError(400, '批量请求体应为 { ops: [...] }');
  if (body.ops.length === 0) throw new HttpError(400, 'ops 不能为空');
  if (body.ops.length > MAX_BATCH_OPS) throw new HttpError(413, `单次批量最多 ${MAX_BATCH_OPS} 条（收到 ${body.ops.length}）`);
  const normalized = body.ops.map((o, i) => normalizeBatchOp(o, i));
  const result = await repositoryFor(ctx.dataDir).mutate(module, collection, rows => {
    const counts = applyBatchOps(rows, normalized);
    return { result: { ok: true, applied: normalized.length, total: rows.length, counts } };
  });
  return ctx.send(res, 200, result);
}

async function handleBookBinary(req, res, parts, ctx, query, kind) {
  /* /api/data/library/books/<id>/file 或 /cover */
  const id = safeSegment(parts[2], '书籍 id');
  const dirRel = kind === 'file' ? 'library/books' : 'library/covers';
  const defaultExt = kind === 'file' ? 'epub' : 'jpg';

  if (req.method === 'GET') {
    const hit = await resolveBinary(ctx.dataDir, dirRel, id, defaultExt);
    if (!hit) throw new HttpError(404, `${kind === 'file' ? '书籍文件' : '封面'}不存在：${id}`);
    return sendBinary(req, res, hit.abs, hit.stat, hit.ext);
  }
  if (req.method === 'PUT') {
    const ext = safeExt(query.get('ext'), defaultExt);
    const target = `${dirRel}/${id}.${ext}`;
    const r = await dataStore.atomicWriteStream(ctx.dataDir, target, req);
    return ctx.send(res, 200, { ok: true, path: target, size: r.size });
  }
  if (req.method === 'DELETE') {
    /* 不能只删默认扩展名：同一本书可能先后以不同扩展名上传过，全部清掉才算真删除 */
    const deleted = await deleteBinaryAll(ctx.dataDir, dirRel, id);
    return ctx.send(res, 200, { ok: true, deleted });
  }
  throw new HttpError(405, '二进制接口只支持 GET / PUT / DELETE');
}

async function handleIndex(req, res, parts, ctx) {
  const bookId = safeSegment(parts[2], 'bookId');
  const rel = `library/index/${bookId}.json`;
  if (req.method === 'GET') {
    const v = await dataStore.readJson(ctx.dataDir, rel, null);
    if (v === null) throw new HttpError(404, `索引不存在：${bookId}`);
    return ctx.send(res, 200, v);
  }
  if (req.method === 'PUT') {
    const body = await ctx.readBody(req);
    /* 允许直接传数组（chunks）或 {chunks:[...]}；两种都收，调用方不必迁就形状 */
    const chunks = Array.isArray(body) ? body : (body && Array.isArray(body.chunks) ? body.chunks : null);
    if (!chunks) throw new HttpError(400, '索引必须是数组，或 { chunks: [...] }');
    await dataStore.atomicWrite(ctx.dataDir, rel, chunks);
    return ctx.send(res, 200, { ok: true, count: chunks.length });
  }
  if (req.method === 'DELETE') {
    /* 只删 <bookId>.json 这一个文件：不能扫目录按前缀删，否则会误伤别的书的索引 */
    const deleted = await deleteFileIfExists(ctx.dataDir, rel);
    return ctx.send(res, 200, { ok: true, deleted });
  }
  throw new HttpError(405, '索引接口只支持 GET / PUT / DELETE');
}

async function handleFonts(req, res, parts, ctx) {
  const name = safeSegment(parts[2], '字体文件名');
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!FONT_EXTS.has(ext)) throw new HttpError(400, `字体扩展名只支持 ${[...FONT_EXTS].join(' / ')}`);
  const rel = `library/fonts/${name}`;
  if (req.method === 'GET') {
    const abs = dataStore.inDataRoot(ctx.dataDir, rel);
    const st = await fileStatOrNull(abs);
    if (!st || !st.isFile()) throw new HttpError(404, `字体不存在：${name}`);
    return sendBinary(req, res, abs, st, '.' + ext);
  }
  if (req.method === 'PUT') {
    const r = await dataStore.atomicWriteStream(ctx.dataDir, rel, req);
    return ctx.send(res, 200, { ok: true, path: rel, size: r.size });
  }
  if (req.method === 'DELETE') {
    /* 字体名自带扩展名，按完整文件名直接删；rel 只来自 safeSegment + inDataRoot */
    const deleted = await deleteFileIfExists(ctx.dataDir, rel);
    return ctx.send(res, 200, { ok: true, deleted });
  }
  throw new HttpError(405, '字体接口只支持 GET / PUT / DELETE');
}

/* ---------- 迁移导入 ---------- */

/* 分批导入的暂存区：key = module/collection。
   为什么暂存在服务端内存：外部方案要求「收到最后一批时才原子覆盖」——
   中途失败时目标文件必须保持原样。分批先攒、最后一次性写，正好满足这个语义。
   进程重启会丢暂存区，迁移可以从 batchIndex=0 重来（幂等，见下）。 */
const MIGRATION_BUFFERS = new Map();

async function logMigration(dataDir, module, collection, count, durationMs) {
  /* manifest.json 是多集合同享的元数据：并发迁移日志的「读-改-写」同样要串行，
     否则两个集合同时完成导入时后写的那条会吞掉先写的那条迁移记录。
     用独立 key（file:manifest.json）排队，不占用任何集合的队列（避免与集合队列嵌套死锁）。 */
  await writeQueue.enqueue(MANIFEST_QUEUE_KEY, async () => {
    const man = (await dataStore.readJson(dataDir, 'manifest.json', {})) || {};
    const at = new Date().toISOString();
    man.migrations = Array.isArray(man.migrations) ? man.migrations : [];
    man.migrations.push({ at, module, collection, count, durationMs });
    /* lastMigration 是「最近一次完成的迁移」，Stage 6 完成后设置页要读它显示「可释放旧数据」 */
    man.lastMigration = { at, module, collection, count };
    await dataStore.atomicWrite(dataDir, 'manifest.json', man);
  });
}

async function handleMigrationImport(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '迁移导入只支持 POST');
  const body = await ctx.readBody(req);
  const module = String(body && body.module || '');
  const collection = String(body && body.collection || '');
  if (!COLLECTIONS[module] || !COLLECTIONS[module].has(collection)) {
    throw new HttpError(400, `未知的数据集合：${module}/${collection}`);
  }
  if (!Array.isArray(body.records)) throw new HttpError(400, 'records 必须是数组');
  const totalBatches = Number(body.totalBatches);
  const batchIndex = Number(body.batchIndex);
  if (!Number.isInteger(totalBatches) || totalBatches < 1 || totalBatches > 10000) {
    throw new HttpError(400, 'totalBatches 必须是 1–10000 的整数');
  }
  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= totalBatches) {
    throw new HttpError(400, 'batchIndex 必须是 0 到 totalBatches-1 的整数');
  }
  if (body.records.length > 5000) throw new HttpError(413, '单批最多 5000 条，请减小批次');

  const key = `${module}/${collection}`;
  /* batchIndex=0 表示「从头开始」：直接重置暂存区，使重复执行安全（幂等）。 */
  if (batchIndex === 0) MIGRATION_BUFFERS.set(key, { total: totalBatches, batches: new Map(), startedAt: Date.now() });
  const st = MIGRATION_BUFFERS.get(key);
  if (!st) throw new HttpError(409, '缺少起始批次，请从 batchIndex=0 重新导入');
  if (st.total !== totalBatches) {
    throw new HttpError(409, `totalBatches 与本次迁移不一致（已收到 ${st.total}），请从 batchIndex=0 重试`);
  }
  st.batches.set(batchIndex, body.records);
  if (st.batches.size < totalBatches) {
    return ctx.send(res, 200, { ok: true, done: false, received: st.batches.size, total: totalBatches });
  }

  /* 最后一批：按顺序拼接。不能依赖 Map 的插入顺序——批次可能并发到达。 */
  const all = [];
  for (let i = 0; i < totalBatches; i++) {
    const part = st.batches.get(i);
    if (!part) throw new HttpError(409, `缺少第 ${i} 批，请从 batchIndex=0 重新导入`);
    all.push(...part);
  }
  for (let i = 0; i < all.length; i++) {
    const r = all[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new HttpError(400, `第 ${i} 条记录不是对象`);
    if (typeof r.id !== 'string' || !r.id) throw new HttpError(400, `第 ${i} 条记录缺少字符串 id`);
  }
  const t0 = Date.now();
  /* 整集合替换也走该集合的写队列：与并发的单条 PUT/DELETE 串行，
     不会出现「导入写完、同时来的 PUT 又按旧数组写回」的覆盖。 */
  await repositoryFor(ctx.dataDir).replaceAll(module, collection, all);
  await logMigration(ctx.dataDir, module, collection, all.length, Date.now() - t0);
  MIGRATION_BUFFERS.delete(key);
  return ctx.send(res, 200, { ok: true, done: true, count: all.length });
}

async function handleMigrationVerify(req, res, ctx) {
  if (req.method !== 'POST' && req.method !== 'GET') throw new HttpError(405, '迁移校验只支持 GET / POST');
  const counts = await collectCounts(ctx.dataDir);
  return ctx.send(res, 200, { ok: true, counts });
}

/* ---------- 备份 / 恢复 ---------- */

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function handleBackup(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '备份只支持 POST');
  const zipStore = require('./zipStore.js');
  const { redactSecretsWithReport } = require('./dataSecrets.js');
  /* 可选 body：{ includeSecrets?: boolean }（默认 false = 剔除 apiKey 等敏感字段） */
  let body = {};
  try { body = await ctx.readBody(req); } catch (e) { throw new HttpError(400, e.message || '请求体不是合法 JSON'); }
  const includeSecrets = !!(body && body.includeSecrets === true);

  /* 跳过运行期文件与历史备份：
       · .server.lock 是单写者锁，不属于用户数据；
       · backups/ 里的历史 zip 不进新备份——旧实现没排除它，每次备份都会把之前的备份再打进去
         （体积滚雪球），恢复时又会被跳过，毫无意义。 */
  let buf = await zipStore.zipDirectory(ctx.dataDir, { skipRootNames: [SERVER_LOCK_NAME, 'backups'] });

  /* 默认脱敏：settings/*.json 里的 apiKey / tavilyKey 等清空为 ''（保留字段形状）。
     只有显式 includeSecrets:true 才保留明文。 */
  const redacted = [];
  if (!includeSecrets) {
    const entries = zipStore.readZip(buf);
    let changed = false;
    for (const e of entries) {
      if (!/^settings\/[a-z0-9_-]+\.json$/i.test(e.name)) continue;
      let obj;
      try { obj = JSON.parse(e.data.toString('utf8').replace(/^\uFEFF/, '')); } catch { continue; }
      const r = redactSecretsWithReport(obj);
      if (r.redacted.length) {
        e.data = Buffer.from(JSON.stringify(r.value, null, 2), 'utf8');
        const scope = e.name.slice('settings/'.length, -'.json'.length);
        for (const k of r.redacted) redacted.push(`${scope}.${k}`);
        changed = true;
      }
    }
    if (changed) buf = zipStore.createZip(entries);
  }

  const name = `backup-${stamp()}.zip`;
  const rel = `backups/${name}`;
  await dataStore.atomicWrite(ctx.dataDir, rel, buf);
  await pruneBackups(ctx.dataDir);
  return ctx.send(res, 200, { ok: true, file: rel, size: buf.length, includeSecrets, redacted });
}

/* 只保留最近 KEEP_BACKUPS 份 backup-*.zip。pre-restore-* 目录不参与淘汰：
   那是「恢复前的后悔药」，删掉就失去了恢复失败时的退路。 */
async function pruneBackups(dataDir) {
  const dir = path.join(dataDir, 'backups');
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return; }
  const zips = names.filter(n => /^backup-.*\.zip$/.test(n)).sort();
  const extra = zips.slice(0, Math.max(0, zips.length - KEEP_BACKUPS));
  for (const n of extra) {
    try { await fsp.rm(path.join(dir, n), { force: true }); } catch { /* 清理失败不阻断备份本身 */ }
  }
}

async function handleRestore(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '恢复只支持 POST');
  const restoreEngine = require('./restoreEngine.js');
  const ct = String(req.headers['content-type'] || '');
  let buf;
  if (/application\/zip|application\/octet-stream/i.test(ct)) {
    buf = await readRawBody(req);
  } else {
    const body = await ctx.readBody(req);
    const file = String(body && body.file || '');
    if (!file) throw new HttpError(400, '请提供 { file } 或直接上传 zip');
    /* 只允许从 backups/ 下取 zip：允许任意路径等于把「恢复」变成「读服务器任意文件」。 */
    if (!/^backups\/[^/\\]+\.zip$/.test(file)) throw new HttpError(400, 'file 必须形如 backups/xxx.zip');
    buf = await fsp.readFile(dataStore.inDataRoot(ctx.dataDir, file));
  }

  /* 事务化恢复（阶段 2）：
       1) 关闸（runExclusive）→ 新到的数据请求一律 503；等已在处理的请求结束；
       2) 等写队列清空（已在排队的集合写入完成）；
       3) restoreEngine.performRestore：只读校验 → staging → 快照 → 覆盖 → 校验 → 切换 → 清理；
          任何失败自动回滚（或留下 journal 让下次启动恢复）。
     校验失败时当前数据一个字节都不会改。 */
  let result;
  try {
    result = await dataGate.runExclusive(async () => {
      /* 等 manifest 队列 + 各 dataDir 的集合写队列都清空（已在排队的集合写入先完成） */
      await waitForAllWritesIdle();
      try {
        return await restoreEngine.performRestore({ dataDir: ctx.dataDir, zipBuffer: buf, hooks: _restoreHooks });
      } finally {
        /* 成功（目录已切换）、回滚或失败：集合读缓存都可能与磁盘不一致 → 全部作废，
           下次读重新从盘加载。写队列在恢复期间是空的（新请求被闸门 503），不会丢写。 */
        invalidateAllCollectionCaches();
      }
    });
  } catch (e) {
    if (e && e.code === 'GATE_BUSY') throw new HttpError(409, e.message);
    if (e && e.isRestoreError) throw new HttpError(e.status || 500, e.message);
    throw e;
  }
  return ctx.send(res, 200, result);
}

/* ---------- 入口 ---------- */

/* 返回 true 表示这条请求已被数据接口处理；false 交给 server.js 继续走 404。
   抛 HttpError 时由 server.js 统一转成 JSON 错误响应。 */
async function handle(req, res, pathname, ctx) {
  const prefix = '/api/data/';
  if (!pathname.startsWith(prefix)) return false;
  const rest = pathname.slice(prefix.length);
  if (!rest) throw new HttpError(404, '数据接口根路径无内容');

  /* decodeURIComponent 对畸形转义（如 %ZZ）会抛 URIError，转成 400 比 500 准确 */
  let parts;
  try {
    parts = rest.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new HttpError(400, '请求路径含非法转义');
  }

  const query = ctx.query;
  const head = parts[0];

  if (head === 'manifest' && parts.length === 1) {
    if (req.method !== 'GET') throw new HttpError(405, 'manifest 只支持 GET');
    return await getManifest(res, ctx), true;
  }
  if (head === 'settings') {
    await handleSettings(req, res, parts, ctx);
    return true;
  }
  if (head === 'backup') {
    await handleBackup(req, res, ctx);
    return true;
  }
  if (head === 'migration') {
    if (parts[1] === 'import') { await handleMigrationImport(req, res, ctx); return true; }
    if (parts[1] === 'verify') { await handleMigrationVerify(req, res, ctx); return true; }
    throw new HttpError(404, `未知的迁移接口：${parts[1] || ''}`);
  }
  if (head === 'restore') {
    await handleRestore(req, res, ctx);
    return true;
  }
  if (head === 'library' && parts[1] === 'books' && parts.length === 4 && (parts[3] === 'file' || parts[3] === 'cover')) {
    await handleBookBinary(req, res, parts, ctx, query, parts[3]);
    return true;
  }
  if (head === 'library' && parts[1] === 'index' && parts.length === 3) {
    await handleIndex(req, res, parts, ctx);
    return true;
  }
  if (head === 'library' && parts[1] === 'fonts' && parts.length === 3) {
    await handleFonts(req, res, parts, ctx);
    return true;
  }
  if (COLLECTIONS[head]) {
    await handleCollection(req, res, parts, ctx, query);
    return true;
  }
  return false;
}

/* gate：server.js 在进入数据接口前做读写闸门计数（恢复期间 503）。
   _restoreHooks：仅测试用的恢复故障注入点（生产为空对象）。 */
module.exports = {
  handle, HttpError, COLLECTIONS, SETTINGS_SCOPES, gate: dataGate, _restoreHooks,
  invalidateAllCollectionCaches, releaseRepository
};
