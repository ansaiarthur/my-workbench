/* 阶段 5.4 测试：迁移完成标记（migrationVersion / completedAt / legacySource）
   ────────────────────────────────────────────────────────────────
   两部分：
   A. 服务端端点（真实 startServer + 临时 dataDir）：
      /api/data/migration/begin  → 迁移前快照 + in_progress（不写完成标记）
      /api/data/migration/complete → 服务端独立核对 count ≥ 旧库 count 才写完成标记（否则 409）
      · 快照在 in_progress 之前拍、文件真实存在、内容含 manifest.json；
      · 中断后重复 begin 复用未完成快照（resumed:true）；已完成模块再 begin 拍新快照；
      · 多模块并发 begin 不丢模块；顶层 migrationVersion/completedAt/legacySource 只在成功后出现；
      · 入参校验 400。
   B. 浏览器端编排 runMarkedMigration（assets/js/lib/migrationMarker.js，纯逻辑 + 假 request）：
      · 首次 → begin → migrate → verify → complete；
      · 指纹未变 → 只读 manifest 就跳过（不调 migrate/verify/begin/complete）；
      · 旧库有变化 → 不跳过，重新迁移并更新指纹（「不能仅凭标记忽略尚未迁移的旧数据」）；
      · 上次 in_progress 中断 → 重跑并恢复；
      · 校验失败 / complete 被拒 → 抛错、不写完成标记（保持 in_progress 等下次重试）；
      · stableFingerprint 与键顺序无关、负值/小数归一。
   运行：node tools/migrationMarker.test.mjs */
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

/* 项目 package.json 无 "type":"module"（Electron 主进程需要 CJS）；动态 import .js 里的 ESM
   会打 MODULE_TYPELESS_PACKAGE_JSON 警告——预期噪声，静音（其它 warning 照常）。 */
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = require(path.join(WORK, 'server.js'));
const zipStore = require(path.join(WORK, 'zipStore.js'));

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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-migration-marker-test-'));
const dataDir = path.join(tmpRoot, 'data');
let server = null;
let token = '';
let base = '';

function raw(method, p, { body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const h = {};
    if (token) h['x-wb-token'] = token;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    if (payload) h['Content-Length'] = payload.length;
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, json, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function serverTests() {
  const man0 = (await raw('GET', '/api/data/manifest')).json;
  ok('初始 manifest 没有完成标记', man0.migrationVersion === undefined && man0.migration === undefined);

  /* ── begin：拍迁移前快照 + in_progress（不写顶层完成标记） ── */
  const b1 = await raw('POST', '/api/data/migration/begin', {
    body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: 2 } }
  });
  eq('begin 200', b1.status, 200, b1.text);
  ok('begin 返回快照路径', /^backups\/pre-migration-.*-tasks\.zip$/.test(b1.json.snapshot || ''), b1.json.snapshot);
  eq('begin resumed=false', b1.json.resumed, false);
  ok('快照文件真实存在', fs.existsSync(path.join(dataDir, b1.json.snapshot)));
  const snapEntries = zipStore.readZip(fs.readFileSync(path.join(dataDir, b1.json.snapshot)));
  ok('快照含 manifest.json', snapEntries.some(e => e.name === 'manifest.json'));
  const snapMan = JSON.parse(snapEntries.find(e => e.name === 'manifest.json').data.toString('utf8'));
  ok('快照拍在 in_progress 之前（快照里的 manifest 无 migration）', snapMan.migration === undefined);
  const man1 = (await raw('GET', '/api/data/manifest')).json;
  ok('begin 后不写 migrationVersion（完成标记不能提前）', man1.migrationVersion === undefined && man1.completedAt === undefined);
  eq('begin 后 migration.status', man1.migration.status, 'in_progress');
  eq('begin 后 modules.tasks.status', man1.migration.modules.tasks.status, 'in_progress');
  eq('begin 记录 legacyCounts', man1.migration.modules.tasks.legacyCounts, { tasks: 2 });

  /* ── 服务端 count 不足 → complete 409，不写完成标记 ── */
  const c1 = await raw('POST', '/api/data/migration/complete', {
    body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: 2 }, fingerprint: '{"tasks":2}' }
  });
  eq('count 不足时 complete 409', c1.status, 409, c1.text);
  const man1b = (await raw('GET', '/api/data/manifest')).json;
  ok('409 后没有写 migrationVersion', man1b.migrationVersion === undefined);
  eq('409 后仍 in_progress', man1b.migration.modules.tasks.status, 'in_progress');

  /* ── 导入 2 条任务 → complete 成功，写完成标记 ── */
  const imp = await raw('POST', '/api/data/tasks/tasks/batch', {
    body: { ops: [{ op: 'put', record: { id: 't1', title: 'A' } }, { op: 'put', record: { id: 't2', title: 'B' } }] }
  });
  eq('批量导入 tasks 200', imp.status, 200, imp.text);
  const c2 = await raw('POST', '/api/data/migration/complete', {
    body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: 2 }, fingerprint: '{"tasks":2}' }
  });
  eq('complete 200', c2.status, 200, c2.text);
  const man2 = (await raw('GET', '/api/data/manifest')).json;
  eq('顶层 migrationVersion=1', man2.migrationVersion, 1);
  eq('顶层 legacySource=indexeddb', man2.legacySource, 'indexeddb');
  ok('顶层 completedAt 是 ISO', /^\d{4}-\d{2}-\d{2}T/.test(man2.completedAt || ''), man2.completedAt);
  eq('migration.status=completed', man2.migration.status, 'completed');
  eq('migration.version=1', man2.migration.version, 1);
  eq('modules.tasks.status=completed', man2.migration.modules.tasks.status, 'completed');
  eq('modules.tasks.fingerprint', man2.migration.modules.tasks.fingerprint, '{"tasks":2}');
  eq('modules.tasks.legacyCounts', man2.migration.modules.tasks.legacyCounts, { tasks: 2 });
  ok('modules.tasks.completedAt 与顶层一致', man2.migration.modules.tasks.completedAt === man2.completedAt);

  /* ── 第二模块 begin：新快照 + in_progress；重复 begin 复用快照（中断恢复） ── */
  const b2 = await raw('POST', '/api/data/migration/begin', {
    body: { module: 'notes', legacySource: 'indexeddb', legacyCounts: { notes: 1 } }
  });
  eq('notes begin 200', b2.status, 200, b2.text);
  ok('notes 新快照（不复用 tasks 的）', b2.json.snapshot !== b1.json.snapshot && /-notes\.zip$/.test(b2.json.snapshot), b2.json.snapshot);
  const b2b = await raw('POST', '/api/data/migration/begin', {
    body: { module: 'notes', legacySource: 'indexeddb', legacyCounts: { notes: 1 } }
  });
  eq('重复 begin 复用未完成快照 resumed=true', b2b.json.resumed, true);
  eq('重复 begin 快照路径相同', b2b.json.snapshot, b2.json.snapshot);
  const man3 = (await raw('GET', '/api/data/manifest')).json;
  eq('有 in_progress 模块时 migration.status=in_progress', man3.migration.status, 'in_progress');
  eq('tasks 模块仍 completed', man3.migration.modules.tasks.status, 'completed');
  eq('notes 模块 in_progress', man3.migration.modules.notes.status, 'in_progress');

  /* 中断恢复：notes 还没导入 → complete 409；导入 1 条 → complete 200 → 回到 completed */
  const c3 = await raw('POST', '/api/data/migration/complete', {
    body: { module: 'notes', legacySource: 'indexeddb', legacyCounts: { notes: 1 }, fingerprint: '{"notes":1}' }
  });
  eq('notes count 不足 → 409', c3.status, 409);
  await raw('POST', '/api/data/notes/notes/batch', { body: { ops: [{ op: 'put', record: { id: 'n1', title: 'N' } }] } });
  const c4 = await raw('POST', '/api/data/migration/complete', {
    body: { module: 'notes', legacySource: 'indexeddb', legacyCounts: { notes: 1 }, fingerprint: '{"notes":1}' }
  });
  eq('notes complete 200', c4.status, 200, c4.text);
  const man4 = (await raw('GET', '/api/data/manifest')).json;
  eq('全部完成后 migration.status=completed', man4.migration.status, 'completed');
  eq('两个模块都 completed', [man4.migration.modules.tasks.status, man4.migration.modules.notes.status], ['completed', 'completed']);

  /* ── 已完成模块再次 begin（旧库指纹变了 → 重新迁移）：拍新快照，不复用旧快照 ── */
  const b3 = await raw('POST', '/api/data/migration/begin', {
    body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: 3 } }
  });
  eq('已完成模块再次 begin 200', b3.status, 200, b3.text);
  eq('已完成模块再次 begin 拍新快照（resumed=false）', b3.json.resumed, false);
  ok('新快照路径不同', b3.json.snapshot !== b1.json.snapshot, b3.json.snapshot);
  const c5 = await raw('POST', '/api/data/migration/complete', {
    body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: 2 }, fingerprint: '{"tasks":3}' }
  });
  eq('再次 complete 200', c5.status, 200, c5.text);
  const man5 = (await raw('GET', '/api/data/manifest')).json;
  eq('再次 complete 后 fingerprint 更新', man5.migration.modules.tasks.fingerprint, '{"tasks":3}');
  eq('再次 complete 后 migration.status=completed', man5.migration.status, 'completed');

  /* ── 入参校验 ── */
  eq('begin 未知模块 → 400', (await raw('POST', '/api/data/migration/begin', { body: { module: 'x', legacySource: 'indexeddb' } })).status, 400);
  eq('begin 错误 legacySource → 400', (await raw('POST', '/api/data/migration/begin', { body: { module: 'tasks', legacySource: 'fs' } })).status, 400);
  eq('begin 负数 count → 400', (await raw('POST', '/api/data/migration/begin', { body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: -1 } } })).status, 400);
  eq('complete 缺 fingerprint → 400', (await raw('POST', '/api/data/migration/complete', { body: { module: 'tasks', legacySource: 'indexeddb', legacyCounts: { tasks: 2 } } })).status, 400);
  eq('未知 migration 子路径 → 404', (await raw('POST', '/api/data/migration/nope', { body: {} })).status, 404);

  /* ── 并发 begin（library + notes 同时）：串行队列不丢模块 ── */
  const [bl, bn] = await Promise.all([
    raw('POST', '/api/data/migration/begin', { body: { module: 'library', legacySource: 'indexeddb', legacyCounts: { books: 0 } } }),
    raw('POST', '/api/data/migration/begin', { body: { module: 'notes', legacySource: 'indexeddb', legacyCounts: { notes: 1 } } })
  ]);
  eq('并发 begin 都 200', [bl.status, bn.status], [200, 200]);
  const man6 = (await raw('GET', '/api/data/manifest')).json;
  ok('并发 begin 两个模块都在 in_progress', man6.migration.modules.library.status === 'in_progress' && man6.migration.modules.notes.status === 'in_progress',
    JSON.stringify(Object.keys(man6.migration.modules)));
  ok('并发 begin 各自有快照', bl.json.snapshot !== bn.json.snapshot && fs.existsSync(path.join(dataDir, bl.json.snapshot)) && fs.existsSync(path.join(dataDir, bn.json.snapshot)));
  ok('library begin 的 legacyCounts 补齐 10 个 store 键', Object.keys(man6.migration.modules.library.legacyCounts).length === 10 && man6.migration.modules.library.legacyCounts.books === 0,
    JSON.stringify(man6.migration.modules.library.legacyCounts));
}

/* ---------- B. 浏览器端编排（假 request / 内存 manifest） ---------- */
function makeFakeServer() {
  const state = { manifest: { dataVersion: 1, migrations: [] }, counts: { notes: 0 }, calls: [] };
  const request = async (method, url, body) => {
    state.calls.push(method + ' ' + url);
    if (method === 'GET' && url === '/api/data/manifest') {
      return JSON.parse(JSON.stringify({ ...state.manifest, counts: { notes: { notes: state.counts.notes } } }));
    }
    if (method === 'POST' && url === '/api/data/migration/begin') {
      const m = state.manifest.migration || { status: 'in_progress', modules: {} };
      m.modules = m.modules || {};
      const prev = m.modules[body.module];
      const resumed = !!(prev && prev.status === 'in_progress' && prev.snapshot);
      const snapshot = resumed ? prev.snapshot : 'backups/pre-migration-fake-' + body.module + '.zip';
      m.modules[body.module] = { ...(prev || {}), status: 'in_progress', snapshot, legacyCounts: body.legacyCounts };
      m.status = 'in_progress';
      state.manifest.migration = m;
      return { ok: true, snapshot, resumed };
    }
    if (method === 'POST' && url === '/api/data/migration/complete') {
      const m = state.manifest.migration || { modules: {} };
      const need = (body.legacyCounts && body.legacyCounts.notes) || 0;
      if ((state.counts.notes || 0) < need) throw new Error('409 迁移校验未通过');
      const at = new Date().toISOString();
      m.modules = m.modules || {};
      m.modules[body.module] = { ...(m.modules[body.module] || {}), status: 'completed', completedAt: at, legacyCounts: body.legacyCounts, fingerprint: body.fingerprint };
      m.status = 'completed'; m.completedAt = at; m.version = 1; m.legacySource = 'indexeddb';
      state.manifest.migration = m;
      state.manifest.migrationVersion = 1; state.manifest.legacySource = 'indexeddb'; state.manifest.completedAt = at;
      return { ok: true, completedAt: at, migrationVersion: 1 };
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  return { state, request };
}

async function orchestratorTests() {
  const mod = await import(pathToFileURL(path.join(WORK, 'assets/js/lib/migrationMarker.js')).href);
  const { runMarkedMigration, stableFingerprint } = mod;

  eq('fingerprint 与键顺序无关', stableFingerprint({ b: 2, a: 1 }), stableFingerprint({ a: 1, b: 2 }));
  eq('fingerprint 负值/小数/字符串归一', stableFingerprint({ a: -3, b: 2.9, c: '4' }), '{"a":0,"b":2,"c":4}');
  eq('空 counts 指纹', stableFingerprint({}), '{}');

  const fake = makeFakeServer();
  fake.state.legacy = 2;
  let migrateCalls = 0, verifyCalls = 0;
  const opts = {
    module: 'notes',
    request: fake.request,
    legacyCounts: async () => ({ notes: fake.state.legacy }),
    migrate: async ({ legacyCounts }) => {
      migrateCalls++;
      const add = Math.max(0, legacyCounts.notes - fake.state.counts.notes);
      fake.state.counts.notes += add;
      return { eligibleCounts: { notes: legacyCounts.notes } };
    },
    verify: async ({ eligibleCounts, manifest }) => {
      verifyCalls++;
      const have = (manifest.counts && manifest.counts.notes && manifest.counts.notes.notes) || 0;
      return have >= eligibleCounts.notes ? { ok: true } : { ok: false, reason: 'count' };
    }
  };

  /* ① 首次：begin → migrate → verify → complete */
  const r1 = await runMarkedMigration(opts);
  eq('首次运行 skipped=false', r1.skipped, false);
  eq('首次调用顺序（begin → 迁移 → 再读 manifest 校验 → complete）', fake.state.calls,
    ['GET /api/data/manifest', 'POST /api/data/migration/begin', 'GET /api/data/manifest', 'POST /api/data/migration/complete']);
  eq('首次后服务端条数', fake.state.counts.notes, 2);
  eq('manifest 写入 migrationVersion', fake.state.manifest.migrationVersion, 1);
  eq('模块完成状态', fake.state.manifest.migration.modules.notes.status, 'completed');
  eq('指纹写入', fake.state.manifest.migration.modules.notes.fingerprint, '{"notes":2}');

  /* ② 指纹未变：只读 manifest → 跳过（不 migrate / 不 verify / 不 begin / 不 complete） */
  fake.state.calls.length = 0; migrateCalls = 0; verifyCalls = 0;
  const r2 = await runMarkedMigration(opts);
  eq('指纹未变 → skipped=true', r2.skipped, true);
  eq('指纹未变只读 manifest', fake.state.calls, ['GET /api/data/manifest']);
  eq('指纹未变未调用 migrate/verify', [migrateCalls, verifyCalls], [0, 0]);

  /* ③ 旧库有变化（2 → 3）：不跳过，重新迁移并更新指纹 */
  fake.state.legacy = 3; fake.state.calls.length = 0; migrateCalls = 0;
  const r3 = await runMarkedMigration(opts);
  eq('旧库变化 → 不跳过', r3.skipped, false);
  eq('旧库变化后调用 begin + complete', fake.state.calls.filter(c => c.startsWith('POST')).length, 2);
  eq('旧库变化后服务端补到 3', fake.state.counts.notes, 3);
  eq('指纹更新为 3', fake.state.manifest.migration.modules.notes.fingerprint, '{"notes":3}');

  /* ④ 上次 in_progress 中断：指纹相同也要重跑，begin 返回 resumed:true */
  const fake2 = makeFakeServer();
  fake2.state.legacy = 1;
  fake2.state.manifest.migration = { status: 'in_progress', modules: { notes: { status: 'in_progress', snapshot: 'backups/pre-migration-fake-notes.zip', legacyCounts: { notes: 1 } } } };
  let m2 = 0;
  const r4 = await runMarkedMigration({
    module: 'notes', request: fake2.request,
    legacyCounts: async () => ({ notes: 1 }),
    migrate: async () => { m2++; fake2.state.counts.notes = 1; return { eligibleCounts: { notes: 1 } }; },
    verify: async ({ manifest }) => ({ ok: manifest.counts.notes.notes >= 1 })
  });
  ok('中断后仍会重跑（in_progress 不跳过）', r4.skipped === false && r4.resumed === true && m2 === 1, JSON.stringify(r4));
  eq('中断恢复后模块 completed', fake2.state.manifest.migration.modules.notes.status, 'completed');

  /* ⑤ verify 失败：抛错、不调用 complete、不写完成标记（保持 in_progress 供下次重试） */
  const fake3 = makeFakeServer();
  fake3.state.legacy = 2;
  let completeCalled = false;
  const req3 = async (m, u, b) => { if (String(u).endsWith('/complete')) completeCalled = true; return fake3.request(m, u, b); };
  let err5 = null;
  try {
    await runMarkedMigration({
      module: 'notes', request: req3,
      legacyCounts: async () => ({ notes: 2 }),
      migrate: async () => ({ eligibleCounts: { notes: 2 } }),
      verify: async () => ({ ok: false, reason: '人为失败' })
    });
  } catch (e) { err5 = e; }
  ok('校验失败会抛错', !!err5 && /迁移校验失败/.test(err5.message), err5 && err5.message);
  eq('校验失败不调用 complete', completeCalled, false);
  eq('校验失败后仍 in_progress（下次重试）', fake3.state.manifest.migration.modules.notes.status, 'in_progress');
  ok('校验失败不写 migrationVersion', fake3.state.manifest.migrationVersion === undefined);

  /* ⑥ complete 被服务端拒绝（409）：抛错、不写完成标记 */
  const fake4 = makeFakeServer();
  let err6 = null;
  try {
    await runMarkedMigration({
      module: 'notes', request: fake4.request,
      legacyCounts: async () => ({ notes: 5 }),
      migrate: async () => ({ eligibleCounts: { notes: 5 } }),   // 没真的写入 → 服务端 count 0 < 5
      verify: async () => ({ ok: true })
    });
  } catch (e) { err6 = e; }
  ok('complete 被服务端拒绝会抛错', !!err6, err6 && err6.message);
  eq('complete 拒绝后不写完成标记', fake4.state.manifest.migration.modules.notes.status, 'in_progress');

  /* ⑦ legacyCounts 读取失败 → 按空 counts 处理（不阻断首次接管） */
  const fake5 = makeFakeServer();
  const r8 = await runMarkedMigration({
    module: 'notes', request: fake5.request,
    legacyCounts: async () => { throw new Error('idb broken'); },
    migrate: async ({ legacyCounts }) => ({ eligibleCounts: legacyCounts }),
    verify: async () => ({ ok: true })
  });
  ok('旧库读取失败按空处理仍可完成', r8.skipped === false && fake5.state.manifest.migration.modules.notes.fingerprint === '{}',
    fake5.state.manifest.migration.modules.notes.fingerprint);
}

try {
  server = startServer({ port: 0, dataDir });
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const home = await raw('GET', '/');
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(home.text || '');
  ok('首页注入 wb-token', !!m);
  token = m ? m[1] : '';
  await serverTests();
  await orchestratorTests();
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
} finally {
  if (server) await new Promise(r => server.close(r));
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
