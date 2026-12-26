/* 阶段 4 · 任务 4.3 测试：前端批量操作接入 /batch（请求次数 + 语义 + SM-2 字段不被洗掉）
   ────────────────────────────────────────────────────────────────
   在 Node 里加载真实浏览器模块 storage.js / noteStore.js / taskStore.js：
     · document / localStorage / location / window / fetch 用最小替身；
     · fetch 指向一个「内存假后端」，记录每次请求（method / url / body）并真实应用 batch ops；
     · 断言：批量操作从「N 次 PUT/DELETE」变成「1 次 POST /batch」，结果正确，
       且只 patch 需要改的字段（state / order），不破坏其它字段。
   不触碰项目 data/，无外网访问。

   运行：node tools/batchClient.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 项目 package.json 无 "type":"module"（Electron 主进程需要 CJS），动态 import .js 里的 ESM
   会打 MODULE_TYPELESS_PACKAGE_JSON 警告——预期噪声，静音（其它 warning 照常）。 */
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}

/* ---------- 内存假后端 ---------- */

const db = { cards: new Map(), notes: new Map(), tasks: new Map() };
const calls = [];
let failNextBatchStatus = 0;
function resetCalls() { calls.length = 0; }
function resetDb() { db.cards.clear(); db.notes.clear(); db.tasks.clear(); }

function jsonRes(status, obj) {
  return { ok: status >= 200 && status < 400, status, json: async () => obj, text: async () => JSON.stringify(obj) };
}
function applyOps(map, ops) {
  for (const op of ops) {
    if (op.op === 'put') map.set(op.record.id, JSON.parse(JSON.stringify(op.record)));
    else if (op.op === 'patch') {
      const cur = map.get(op.id);
      if (!cur) return jsonRes(404, { error: `批量 patch 的目标记录不存在：${op.id}` });
      map.set(op.id, { ...cur, ...op.patch, id: op.id });
    } else if (op.op === 'delete') map.delete(op.id);
    else return jsonRes(400, { error: `unknown op ${op.op}` });
  }
  return jsonRes(200, { ok: true, applied: ops.length, total: map.size, counts: {} });
}
function listRes(map, query) {
  let items = [...map.values()];
  const ids = query.get('ids');
  if (ids) { const want = new Set(ids.split(',')); items = items.filter(x => want.has(String(x.id))); }
  if (query.get('countOnly') === '1') return jsonRes(200, { total: items.length });
  return jsonRes(200, { items, total: items.length, offset: 0, limit: 1000 });
}

globalThis.fetch = async (url, opts = {}) => {
  const method = opts.method || 'GET';
  const u = new URL(url, 'http://fake.local');
  const p = u.pathname;
  let body;
  if (typeof opts.body === 'string' && opts.body) { try { body = JSON.parse(opts.body); } catch { body = undefined; } }
  calls.push({ method, path: p, url: p + u.search, query: u.searchParams, body, headers: opts.headers || {} });

  if (method === 'GET' && p === '/api/data/library/cards') return listRes(db.cards, u.searchParams);
  if (method === 'GET' && p === '/api/data/library/books') return jsonRes(200, { items: [], total: 0, offset: 0, limit: 1000 });
  /* 阶段 5.4：迁移完成标记端点（storage / noteStore / taskStore 首次 pickAdapter 时调用） */
  if (method === 'GET' && p === '/api/data/manifest') {
    return jsonRes(200, {
      dataVersion: 1, migrations: [],
      counts: { library: {}, notes: { notes: db.notes.size }, tasks: { tasks: db.tasks.size } }
    });
  }
  if (method === 'POST' && p === '/api/data/migration/begin') {
    return jsonRes(200, { ok: true, snapshot: 'backups/pre-migration-test.zip', resumed: false, startedAt: new Date().toISOString() });
  }
  if (method === 'POST' && p === '/api/data/migration/complete') {
    return jsonRes(200, { ok: true, completedAt: new Date().toISOString(), migrationVersion: 1 });
  }
  if (method === 'POST' && p === '/api/data/library/cards/batch') {
    if (failNextBatchStatus) { const s = failNextBatchStatus; failNextBatchStatus = 0; return jsonRes(s, { error: 'simulated batch failure' }); }
    return applyOps(db.cards, body.ops);
  }
  if (method === 'GET' && p === '/api/data/notes/notes') return listRes(db.notes, u.searchParams);
  if (method === 'POST' && p === '/api/data/notes/notes/batch') return applyOps(db.notes, body.ops);
  if (method === 'GET' && p === '/api/data/tasks/tasks') return listRes(db.tasks, u.searchParams);
  if (method === 'POST' && p === '/api/data/migration/import') {
    const map = body.collection === 'tasks' ? db.tasks : body.collection === 'notes' ? db.notes : db.cards;
    map.clear();
    for (const r of body.records) map.set(r.id, r);
    return jsonRes(200, { ok: true, done: true, count: body.records.length });
  }
  /* 单条写：记录但不应用（测试断言这些路径不应被批量操作使用） */
  if (p.startsWith('/api/data/library/cards/') && method === 'PUT') return jsonRes(200, { ok: true, item: body });
  if (p.startsWith('/api/data/library/cards/') && method === 'DELETE') return jsonRes(200, { ok: true, deleted: true });
  if (p.startsWith('/api/data/notes/notes/') && method === 'PUT') return jsonRes(200, { ok: true, item: body });
  if (p.startsWith('/api/data/notes/notes/') && method === 'DELETE') return jsonRes(200, { ok: true, deleted: true });
  if (p.startsWith('/api/data/tasks/tasks/') && method === 'PUT') return jsonRes(200, { ok: true, item: body });
  if (p.startsWith('/api/data/tasks/tasks/') && method === 'DELETE') return jsonRes(200, { ok: true, deleted: true });
  return jsonRes(404, { error: `fake backend: unhandled ${method} ${p}` });
};

/* 浏览器环境最小替身 */
const mem = new Map([['mw.data.mode', 'server']]);
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: k => { mem.delete(k); }
};
globalThis.location = { pathname: '/index.html' };
globalThis.document = { querySelector: sel => (String(sel).includes('wb-token') ? { content: 'test-token' } : null) };
globalThis.window = { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };

const importRel = rel => import(pathToFileURL(path.join(WORK, rel)).href);

try {
  const { storage } = await importRel('assets/js/lib/storage.js');
  const { noteStore } = await importRel('assets/js/lib/noteStore.js');
  const { taskStore } = await importRel('assets/js/views/tasks/taskStore.js');

  /* 预热适配器：首次 pickAdapter 会跑一次旧库接管探测（GET books 等），不计入下面的请求计数 */
  await storage.activeAdapter();
  await noteStore.activeAdapter();
  await taskStore.summaryCounts();

  /* ══════════ 1. storage.setCardsState：1 GET(ids) + 1 POST /batch，代替 N 次 PUT ══════════ */
  console.log('\n[1] storage.setCardsState 批量改状态');
  {
    resetDb(); resetCalls();
    db.cards.set('c1', { id: 'c1', state: 'review', ease: 2.5, interval: 6, due: 123, reps: 3, lapses: 1, question: 'q1' });
    db.cards.set('c2', { id: 'c2', state: 'learning', ease: 2.3, interval: 1, due: 456, reps: 0, lapses: 2, question: 'q2' });
    const res = await storage.setCardsState(['c1', 'c2', 'c3-not-exist'], 'suspended');
    eq('返回实际更新条数（跳过不存在的 c3）', res, { updated: 2 });
    eq('请求次数：1 次 GET + 1 次 POST batch，没有 PUT/DELETE', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/library/cards', 'POST /api/data/library/cards/batch']);
    eq('GET 用 ?ids= 批量取（不拉全表）', calls[0].query.get('ids'), 'c1,c2,c3-not-exist');
    eq('batch ops：只 patch state，不整条覆盖', calls[1].body.ops, [
      { op: 'patch', id: 'c1', patch: { state: 'suspended' } },
      { op: 'patch', id: 'c2', patch: { state: 'suspended' } }
    ]);
    eq('c1 的 state 已改', db.cards.get('c1').state, 'suspended');
    eq('c1 的 SM-2 调度字段原样保留（ease/interval/due/reps/lapses）', [db.cards.get('c1').ease, db.cards.get('c1').interval, db.cards.get('c1').due, db.cards.get('c1').reps, db.cards.get('c1').lapses], [2.5, 6, 123, 3, 1]);
    eq('c2 的 SM-2 字段原样保留', [db.cards.get('c2').ease, db.cards.get('c2').interval, db.cards.get('c2').due, db.cards.get('c2').reps, db.cards.get('c2').lapses], [2.3, 1, 456, 0, 2]);
    ok('不存在的 c3 没有被创建', !db.cards.has('c3-not-exist'));
    eq('没有发生任何单条 PUT/DELETE', calls.filter(c => c.method !== 'GET' && !c.path.endsWith('/batch')).length, 0);
  }
  {
    resetCalls();
    eq('空 ids → {updated:0} 且零请求', await storage.setCardsState([], 'suspended'), { updated: 0 });
    eq('空 ids 请求数 0', calls.length, 0);
    eq('全是 null → 零请求', await storage.setCardsState([null, undefined], 'suspended'), { updated: 0 });
    eq('全是 null 请求数 0', calls.length, 0);
  }
  {
    resetCalls();
    eq('重复 id 去重后只 patch 一次', await storage.setCardsState(['c1', 'c1', 'c2'], 'review'), { updated: 2 });
    eq('去重后 GET ids 只有 2 个', calls[0].query.get('ids'), 'c1,c2');
    eq('去重后 ops 只有 2 条', calls[1].body.ops.length, 2);
  }
  {
    resetCalls();
    eq('所有 id 都不存在 → 1 GET、0 POST、updated 0', await storage.setCardsState(['nope1', 'nope2'], 'suspended'), { updated: 0 });
    eq('不存在时不发 batch', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/library/cards']);
  }
  {
    /* 85 张卡：旧实现 = 3 GET（每 40 个一段）+ 85 PUT = 88 请求；新实现 = 3 GET + 1 POST batch = 4 请求 */
    resetDb(); resetCalls();
    for (let i = 0; i < 85; i++) db.cards.set(`k${i}`, { id: `k${i}`, state: 'review', ease: 2.5, interval: 3, due: i });
    const ids = Array.from({ length: 85 }, (_, i) => `k${i}`);
    const res = await storage.setCardsState(ids, 'suspended');
    eq('85 张：updated = 85', res, { updated: 85 });
    const puts = calls.filter(c => c.method === 'PUT' || c.method === 'DELETE').length;
    const batchPosts = calls.filter(c => c.method === 'POST' && c.path === '/api/data/library/cards/batch').length;
    const gets = calls.filter(c => c.method === 'GET').length;
    eq('85 张：0 次 PUT/DELETE（旧实现 85 次）', puts, 0);
    eq('85 张：1 次 POST batch', batchPosts, 1);
    eq('85 张：GET 分 3 段（40/40/5）', gets, 3);
    eq('85 张：总请求 4（旧 88）', calls.length, 4);
    eq('85 张：batch ops = 85 条 patch', calls[calls.length - 1].body.ops.length, 85);
    eq('85 张：全部 state 已改且 due 保留', [db.cards.get('k84').state, db.cards.get('k84').due], ['suspended', 84]);
  }
  {
    /* 批量写失败 → 抛错，且假后端没改（真实服务端整批原子） */
    resetDb(); resetCalls();
    db.cards.set('e1', { id: 'e1', state: 'review', ease: 2.5, due: 1 });
    failNextBatchStatus = 500;
    let err = null;
    try { await storage.setCardsState(['e1'], 'suspended'); } catch (e) { err = e; }
    ok('batch 500 → setCardsState 抛错', !!err && /500|simulated/.test(err.message), err && err.message);
    eq('失败时卡片状态未变（服务端整批原子）', db.cards.get('e1').state, 'review');
  }

  /* ══════════ 2. storage.putCards：一次生成多张卡片 → 1 次 batch put ══════════ */
  console.log('\n[2] storage.putCards 批量新增');
  {
    resetDb(); resetCalls();
    const recs = [
      { id: 'g1', question: 'q1', answer: 'a1' },
      { id: 'g2', question: 'q2', answer: 'a2' },
      { id: 'g3', question: 'q3', answer: 'a3' }
    ];
    eq('putCards 返回写入数量', await storage.putCards(recs), 3);
    eq('请求：仅 1 次 POST batch', calls.map(c => `${c.method} ${c.path}`), ['POST /api/data/library/cards/batch']);
    eq('ops 全为 put', calls[0].body.ops.map(o => o.op), ['put', 'put', 'put']);
    eq('ops record 完整', calls[0].body.ops.map(o => o.record.id), ['g1', 'g2', 'g3']);
    eq('假后端已写入 3 张', [...db.cards.keys()].sort(), ['g1', 'g2', 'g3']);
    resetCalls();
    eq('空数组 → 0 且无请求', await storage.putCards([]), 0);
    eq('空数组请求数 0', calls.length, 0);
    ok('storage 门面暴露 putCards', typeof storage.putCards === 'function');
  }

  /* ══════════ 3. noteStore 批量操作 ══════════ */
  console.log('\n[3] noteStore 批量操作（reorder / ensureOrder / purgeAll / importJSON）');
  const note = (id, extra = {}) => ({
    id, title: id, content: 'c-' + id, color: 'yellow', tags: [], pinned: false, order: 0,
    recycledAt: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', fileName: '', ...extra
  });
  {
    resetDb(); resetCalls();
    db.notes.set('n1', note('n1', { order: 0, updatedAt: '2026-12-03T00:00:00.000Z' }));
    db.notes.set('n2', note('n2', { order: 1, updatedAt: '2026-12-02T00:00:00.000Z' }));
    db.notes.set('n3', note('n3', { order: 2, updatedAt: '2026-12-01T00:00:00.000Z' }));
    eq('reorder 返回实际改动条数（2）', await noteStore.reorder(['n2', 'n1', 'n3']), 2);
    eq('reorder 请求：1 次列表 GET + 1 次 POST batch，无 PUT', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/notes/notes', 'POST /api/data/notes/notes/batch']);
    eq('reorder ops：只 patch order 变了的 2 条', calls[1].body.ops, [
      { op: 'patch', id: 'n2', patch: { order: 0 } },
      { op: 'patch', id: 'n1', patch: { order: 1 } }
    ]);
    eq('order 已更新', [db.notes.get('n2').order, db.notes.get('n1').order, db.notes.get('n3').order], [0, 1, 2]);
    eq('其它字段不受影响', [db.notes.get('n1').title, db.notes.get('n1').content, db.notes.get('n1').tags], ['n1', 'c-n1', []]);

    resetCalls();
    eq('reorder 顺序未变 → 0 改动、不写库', await noteStore.reorder(['n2', 'n1', 'n3']), 0);
    eq('reorder 无改动时只 1 次 GET', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/notes/notes']);
  }
  {
    resetDb(); resetCalls();
    db.notes.set('a', note('a', { order: Number.MAX_SAFE_INTEGER, updatedAt: '2026-12-03T00:00:00.000Z' }));
    db.notes.set('b', note('b', { order: 5, updatedAt: '2026-12-02T00:00:00.000Z' }));
    db.notes.set('c', note('c', { order: undefined, updatedAt: '2026-12-01T00:00:00.000Z' }));
    delete db.notes.get('c').order;
    eq('ensureOrder 返回补齐条数（2）', await noteStore.ensureOrder(), 2);
    eq('ensureOrder：1 GET + 1 POST batch', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/notes/notes', 'POST /api/data/notes/notes/batch']);
    eq('ensureOrder ops：a→0、c→2（b 已有 order 5 不动）', calls[1].body.ops, [
      { op: 'patch', id: 'a', patch: { order: 0 } },
      { op: 'patch', id: 'c', patch: { order: 2 } }
    ]);
    eq('ensureOrder 后 order 值', [db.notes.get('a').order, db.notes.get('b').order, db.notes.get('c').order], [0, 5, 2]);
  }
  {
    resetDb(); resetCalls();
    db.notes.set('t1', note('t1', { recycledAt: '2026-12-20T00:00:00.000Z', tags: ['#已回收'] }));
    db.notes.set('live', note('live', { recycledAt: '' }));
    db.notes.set('t2', note('t2', { recycledAt: '2026-12-21T00:00:00.000Z', tags: ['#已回收'] }));
    eq('purgeAll 返回清空条数（2）', await noteStore.purgeAll(), 2);
    eq('purgeAll：1 GET + 1 POST batch，无 DELETE 请求', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/notes/notes', 'POST /api/data/notes/notes/batch']);
    eq('purgeAll ops：delete 两条回收站便签', calls[1].body.ops, [{ op: 'delete', id: 't1' }, { op: 'delete', id: 't2' }]);
    eq('回收站已清空，正常便签保留', [...db.notes.keys()], ['live']);
    resetCalls();
    eq('回收站为空 → 0 条且不写库', await noteStore.purgeAll(), 0);
    eq('空回收站只 1 次 GET', calls.map(c => `${c.method} ${c.path}`), ['GET /api/data/notes/notes']);
  }
  {
    resetDb(); resetCalls();
    const payload = JSON.stringify({ __app: 'my-workbench-notes', version: 1, notes: [
      { id: 'i1', title: '导入1', content: 'x', tags: ['a'], pinned: true },
      { id: 'i2', title: '导入2', content: 'y' },
      { title: '没有 id 的脏记录' }
    ] });
    eq('importJSON 返回导入条数（跳过无 id 的）', await noteStore.importJSON(payload), 2);
    eq('importJSON：1 次 POST batch，无 PUT', calls.map(c => `${c.method} ${c.path}`), ['POST /api/data/notes/notes/batch']);
    eq('ops 全为 put 且为归一化后的记录', calls[0].body.ops.map(o => [o.op, o.record.id]), [['put', 'i1'], ['put', 'i2']]);
    ok('归一化生效（tags 数组 / pinned 布尔 / recycledAt 空串 / order 数字）',
      Array.isArray(calls[0].body.ops[0].record.tags) && calls[0].body.ops[0].record.pinned === true &&
      calls[0].body.ops[1].record.pinned === false && calls[0].body.ops[1].record.recycledAt === '' &&
      typeof calls[0].body.ops[1].record.order === 'number',
      JSON.stringify(calls[0].body.ops[1].record));
    eq('假后端已写入 2 条', [...db.notes.keys()].sort(), ['i1', 'i2']);

    /* 大批量：1201 条 → 3 个 batch（500/500/201），无 PUT */
    resetDb(); resetCalls();
    const big = { __app: 'my-workbench-notes', version: 1, notes: Array.from({ length: 1201 }, (_, i) => ({ id: `big-${i}`, title: `t${i}`, content: 'x' })) };
    eq('importJSON 1201 条返回 1201', await noteStore.importJSON(JSON.stringify(big)), 1201);
    const posts = calls.filter(c => c.method === 'POST');
    eq('1201 条：3 个 batch（500/500/201）', posts.map(c => c.body.ops.length), [500, 500, 201]);
    eq('1201 条：0 次 PUT（旧实现 1201 次）', calls.filter(c => c.method === 'PUT').length, 0);
    eq('1201 条：全部入库', db.notes.size, 1201);

    resetCalls();
    let badErr = null;
    try { await noteStore.importJSON('{not json'); } catch (e) { badErr = e; }
    ok('非法 JSON 仍抛错且不发请求', !!badErr && /不是有效的 JSON/.test(badErr.message) && calls.length === 0, badErr && badErr.message);
    badErr = null;
    try { await noteStore.importJSON(JSON.stringify({ __app: 'other', notes: [] })); } catch (e) { badErr = e; }
    ok('非随手记备份仍抛错', !!badErr && /不是随手记的备份文件/.test(badErr.message) && calls.length === 0);
  }

  /* ══════════ 4. taskStore.replaceAll：已走 migration/import（单次替换），确认未被改成多 PUT ══════════ */
  console.log('\n[4] taskStore.replaceAll 仍是单次批量替换');
  {
    resetDb(); resetCalls();
    db.tasks.set('old', { id: 'old', title: '旧任务' });
    eq('replaceAll 返回条数', await taskStore.replaceAll([{ id: 't1', title: 'A' }, { id: 't2', title: 'B', done: true }]), 2);
    const nonGet = calls.filter(c => c.method !== 'GET');
    eq('只发 1 次 POST migration/import（无 PUT/DELETE）', nonGet.map(c => `${c.method} ${c.path}`), ['POST /api/data/migration/import']);
    eq('替换后只剩新任务', [...db.tasks.keys()].sort(), ['t1', 't2']);
    ok('任务记录已归一化（done=false / createdAt ISO 字符串 / priority 默认值）',
      db.tasks.get('t1').done === false && typeof db.tasks.get('t1').createdAt === 'string' &&
      !Number.isNaN(Date.parse(db.tasks.get('t1').createdAt)) && db.tasks.get('t1').priority === 'normal',
      JSON.stringify(db.tasks.get('t1')));
  }

  /* ══════════ 5. 接线检查（源码级） ══════════ */
  console.log('\n[5] 调用点接线检查');
  {
    /* 阶段 5.2a：reader.js 拆成 reader/ 目录（reader.js 只做兼容门面）；把门面 + 子模块拼起来做静态检查 */
    const readerDir = path.join(WORK, 'assets/js/views/library/reader');
    const reader = [fs.readFileSync(path.join(WORK, 'assets/js/views/library/reader.js'), 'utf8'),
      ...fs.readdirSync(readerDir).filter(f => f.endsWith('.js')).sort().map(f => fs.readFileSync(path.join(readerDir, f), 'utf8'))].join('\n');
    ok('reader 模块生成卡片改走 storage.putCards(cards)', /await storage\.putCards\(cards\)/.test(reader));
    ok('reader 模块不再逐张 putCard 循环', !/for \(const c of cards\) await storage\.putCard\(c\)/.test(reader));
    const review = fs.readFileSync(path.join(WORK, 'assets/js/views/library/review.js'), 'utf8');
    ok('review.js 批量暂停/恢复仍走 storage.setCardsState', (review.match(/storage\.setCardsState\(/g) || []).length >= 2);
  }
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
