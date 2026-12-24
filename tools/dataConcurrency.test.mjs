/* 阶段 1 并发写入测试：集合写队列 / 批量接口 / 失败隔离 / 跨集合并行 / 防嵌套死锁
   ────────────────────────────────────────────────────────────────
   为什么用真实 server + 并发 HTTP：
     要验证的正是「多个请求同时到达」时服务端的读-改-写是否串行。直接调函数模拟不出
     HTTP 层的并发到达；起真实 server + 临时 dataDir（绝不碰项目 data/）最贴近线上。
   怎么模拟「写入过程发生异常」：
     通过替换 CJS 模块 dataStore.atomicWrite（dataApi 每次按属性调用，所以替换生效）注入
     一次性故障；只影响本测试进程的临时目录，不改生产代码、不留测试钩子。

   运行：node tools/dataConcurrency.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = require(path.join(WORK, 'server.js'));
const dataStore = require(path.join(WORK, 'dataStore.js'));
const { createWriteQueue } = require(path.join(WORK, 'dataWriteQueue.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-concurrency-test-'));
const dataDir = path.join(tmpRoot, 'data');
let server = null;
let token = '';
let base = '';

function raw(method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const h = { ...headers };
    if (token) h['x-wb-token'] = token;
    if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    if (payload) h['Content-Length'] = payload.length;
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON 保持 null */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const getCol = async (mod, col) => (await raw('GET', `/api/data/${mod}/${col}?limit=1000`)).json;
const put = (mod, col, id, body) => raw('PUT', `/api/data/${mod}/${col}/${encodeURIComponent(id)}`, { body });
const del = (mod, col, id) => raw('DELETE', `/api/data/${mod}/${col}/${encodeURIComponent(id)}`);
const batch = (mod, col, ops) => raw('POST', `/api/data/${mod}/${col}/batch`, { body: { ops } });

async function seed(mod, col, prefix, n, extra = {}) {
  for (let i = 0; i < n; i++) {
    const r = await put(mod, col, `${prefix}${i}`, { title: `${prefix}${i}`, ...extra });
    if (r.status !== 200) throw new Error(`seed 失败 ${prefix}${i}: ${r.status} ${r.text}`);
  }
}

/* 计数/延迟包装 dataStore.atomicWrite（返回 restore） */
function wrapAtomicWrite(fn) {
  const orig = dataStore.atomicWrite;
  dataStore.atomicWrite = (root, rel, data) => fn({ root, rel, data, orig });
  return () => { dataStore.atomicWrite = orig; };
}

async function main() {
  server = startServer({ port: 0, dataDir });
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const home = await raw('GET', '/');
  token = (/name="wb-token" content="([0-9a-f]+)"/.exec(home.text) || [])[1] || '';
  ok('测试 server 已启动并拿到令牌', !!token);

  /* ── 1. 两个请求同时修改不同记录：不得互相覆盖 ── */
  await seed('library', 'cards', 'c', 12, { question: '原始问题' });
  {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      put('library', 'cards', `c${i}`, { question: `并发改-${i}`, marker: `m${i}` })));
    eq('并发改 12 条：全部 200', results.map(r => r.status), Array(12).fill(200));
    const col = await getCol('library', 'cards');
    eq('并发改 12 条：总数不变', col.total, 12);
    const byId = new Map(col.items.map(r => [r.id, r]));
    ok('并发改 12 条：每一条的修改都在（无 lost update）',
      Array.from({ length: 12 }, (_, i) => byId.get(`c${i}`)?.marker === `m${i}` && byId.get(`c${i}`)?.question === `并发改-${i}`).every(Boolean),
      JSON.stringify(col.items.map(r => [r.id, r.marker])));
  }

  /* ── 2. 多个请求同时新增记录 ── */
  {
    const results = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      put('library', 'cards', `new-${i}`, { question: `新增-${i}` })));
    eq('并发新增 24 条：全部 200', results.map(r => r.status), Array(24).fill(200));
    const col = await getCol('library', 'cards');
    eq('并发新增 24 条：总数 = 12 + 24', col.total, 36);
    const ids = new Set(col.items.map(r => r.id));
    ok('并发新增 24 条：每条都存在', Array.from({ length: 24 }, (_, i) => ids.has(`new-${i}`)).every(Boolean));
  }

  /* ── 3. 同时修改和删除不同记录 ── */
  await seed('library', 'annotations', 'a', 20, { text: '原始' });
  {
    const ops = [];
    for (let i = 0; i < 10; i++) ops.push(put('library', 'annotations', `a${i}`, { text: `更新-${i}` }));
    for (let i = 10; i < 20; i++) ops.push(del('library', 'annotations', `a${i}`));
    const results = await Promise.all(ops);
    eq('并发改 10 + 删 10：全部 200', results.map(r => r.status), Array(20).fill(200));
    const col = await getCol('library', 'annotations');
    eq('并发改+删后剩余 10 条', col.total, 10);
    const byId = new Map(col.items.map(r => [r.id, r]));
    ok('被改的 10 条保留新值', Array.from({ length: 10 }, (_, i) => byId.get(`a${i}`)?.text === `更新-${i}`).every(Boolean));
    ok('被删的 10 条确实删除', Array.from({ length: 10 }, (_, i) => !byId.has(`a${10 + i}`)).every(Boolean));
  }

  /* ── 4. 批量接口：一次读 → 内存应用 → 一次原子写 ── */
  await seed('library', 'cards', 'b', 60, { question: '批量种子' });
  {
    let writes = 0;
    const restore = wrapAtomicWrite(async ({ rel, data, orig }) => {
      if (rel === 'library/collections/cards.json') writes++;
      return orig(dataDir, rel, data);
    });
    let r;
    try {
      r = await batch('library', 'cards', Array.from({ length: 40 }, (_, i) =>
        ({ op: 'patch', id: `b${i}`, patch: { flagged: true, batchTag: 'x' } })));
    } finally { restore(); }
    eq('批量 patch 40 条 → 200', r.status, 200);
    eq('批量 patch 返回 applied=40', r.json.applied, 40);
    eq('批量 patch 40 条只触发 1 次集合文件写入', writes, 1);
    const col = await getCol('library', 'cards');
    const byId = new Map(col.items.map(x => [x.id, x]));
    ok('批量 patch 40 条全部生效且保留原字段', Array.from({ length: 40 }, (_, i) => byId.get(`b${i}`)?.flagged === true && byId.get(`b${i}`)?.question === '批量种子').every(Boolean));
    ok('批量未涉及的记录不受影响', byId.get('b40')?.flagged === undefined && byId.get('b40')?.question === '批量种子');
  }

  /* ── 5. 批量修改与单条修改同时执行：两类修改都不得丢 ── */
  {
    const ops = [];
    ops.push(batch('library', 'cards', [
      ...Array.from({ length: 30 }, (_, i) => ({ op: 'patch', id: `b${i}`, patch: { secondPass: true } })),
      ...Array.from({ length: 5 }, (_, i) => ({ op: 'delete', id: `b${55 + i}` })),
      { op: 'put', record: { id: 'bnew-0', question: '批量新增0' } },
      { op: 'put', record: { id: 'bnew-1', question: '批量新增1' } }
    ]));
    ops.push(put('library', 'cards', 'b40', { question: '单条改40', marker: 'single-40' }));
    ops.push(put('library', 'cards', 'b41', { question: '单条改41', marker: 'single-41' }));
    ops.push(del('library', 'cards', 'b42'));
    const results = await Promise.all(ops);
    eq('批量 + 单条并发：全部 200', results.map(x => x.status), [200, 200, 200, 200]);
    const col = await getCol('library', 'cards');
    const byId = new Map(col.items.map(x => [x.id, x]));
    ok('并发后：批量的 30 条 patch 都在', Array.from({ length: 30 }, (_, i) => byId.get(`b${i}`)?.secondPass === true).every(Boolean));
    ok('并发后：批量删除的 5 条不在了', Array.from({ length: 5 }, (_, i) => !byId.has(`b${55 + i}`)).every(Boolean));
    ok('并发后：批量新增 2 条在', byId.has('bnew-0') && byId.has('bnew-1'));
    ok('并发后：单条 PUT 的修改在', byId.get('b40')?.marker === 'single-40' && byId.get('b41')?.marker === 'single-41');
    ok('并发后：单条 DELETE 生效', !byId.has('b42'));
    ok('并发后：未涉及记录仍在', byId.has('b43') && byId.has('b50') && byId.get('b50')?.question === '批量种子');
  }

  /* ── 6. 批量校验/应用失败：整批不落盘；队列继续可用 ── */
  {
    const before = await getCol('library', 'cards');
    const r1 = await batch('library', 'cards', [{ op: 'put', record: { id: 'should-not-exist', question: 'x' } }, { op: 'explode', id: 'x' }]);
    eq('批量含非法 op → 400', r1.status, 400);
    const r2 = await batch('library', 'cards', [{ op: 'put', record: { id: 'should-not-exist-2', question: 'x' } }, { op: 'patch', id: 'no-such-id', patch: { a: 1 } }]);
    eq('批量 patch 目标不存在 → 404', r2.status, 404);
    const r3 = await batch('library', 'cards', []);
    eq('批量 ops 为空 → 400', r3.status, 400);
    eq('批量接口 GET → 405', (await raw('GET', '/api/data/library/cards/batch')).status, 405);
    const after = await getCol('library', 'cards');
    eq('失败批量：一条都没有写入', after.total, before.total);
    ok('失败批量：第一个合法 op 也没生效', !after.items.some(x => x.id === 'should-not-exist' || x.id === 'should-not-exist-2'));
  }

  /* ── 7. 写入过程发生异常：请求失败、原数据不变、后续写入不被卡死 ── */
  await seed('library', 'annotations', 'f', 2, { text: '旧值' });
  {
    let failLeft = 1;
    const restore = wrapAtomicWrite(async ({ rel, data, orig }) => {
      if (rel === 'library/collections/annotations.json' && failLeft > 0) {
        failLeft--;
        throw new Error('simulated disk failure');
      }
      return orig(dataDir, rel, data);
    });
    let bad, good;
    try {
      /* 第一个请求失败，第二个请求紧接着（同队列）——必须照常成功 */
      [bad, good] = await Promise.all([
        put('library', 'annotations', 'f0', { text: '失败的那次' }),
        put('library', 'annotations', 'f1', { text: '失败之后的写入' })
      ]);
    } finally { restore(); }
    eq('注入写盘异常：该请求返回 500', bad.status, 500);
    ok('错误信息说明是内部错误', /内部错误/.test(String(bad.json && bad.json.error || '')));
    eq('同一队列里的下一个请求照常成功（队列未卡死）', good.status, 200);
    const col = await getCol('library', 'annotations');
    const byId = new Map(col.items.map(x => [x.id, x]));
    eq('失败的写入没有污染原数据', byId.get('f0')?.text, '旧值');
    eq('失败之后的写入已持久化', byId.get('f1')?.text, '失败之后的写入');
  }

  /* ── 8. 不同集合可并行（不是全局一把锁） ── */
  {
    let slowStarted = false;
    const restore = wrapAtomicWrite(async ({ rel, data, orig }) => {
      if (rel === 'library/collections/annotations.json') {
        slowStarted = true;
        await sleep(300);
      }
      return orig(dataDir, rel, data);
    });
    try {
      const slow = put('library', 'annotations', 'slow-1', { text: '慢写' });
      /* 等慢写进入写盘阶段（证明它已经占住了 annotations 的队列） */
      for (let i = 0; i < 100 && !slowStarted; i++) await sleep(5);
      ok('慢写已进入写盘阶段', slowStarted);
      const t0 = Date.now();
      const fast = await put('library', 'cards', 'fast-1', { question: '快写' });
      const elapsed = Date.now() - t0;
      eq('并行验证：另一个集合的写入成功', fast.status, 200);
      ok('并行验证：cards 写入不等 annotations 的 300ms 慢写', elapsed < 200, `实际 ${elapsed}ms`);
      eq('并行验证：慢写随后也成功', (await slow).status, 200);
      const ann = await getCol('library', 'annotations');
      const cards = await getCol('library', 'cards');
      ok('并行验证：两个集合的写入都已持久化',
        ann.items.some(x => x.id === 'slow-1') && cards.items.some(x => x.id === 'fast-1'));
    } finally { restore(); }
  }

  /* ── 9. 迁移导入（整集合替换）走同一队列：与并发的单条 PUT 不交错 ── */
  await seed('library', 'studySessions', 's', 3, { kind: 'reading' });
  {
    let firstWrite = true;
    const restore = wrapAtomicWrite(async ({ rel, data, orig }) => {
      if (rel === 'library/collections/studySessions.json' && firstWrite) {
        firstWrite = false;
        await sleep(150);   // 让导入的写盘慢下来，期间到达的 PUT 只能排队
      }
      return orig(dataDir, rel, data);
    });
    try {
      const records = Array.from({ length: 30 }, (_, i) => ({ id: `imp-${i}`, kind: 'reading', durationMs: i }));
      const imp = raw('POST', '/api/data/migration/import', { body: { module: 'library', collection: 'studySessions', records, batchIndex: 0, totalBatches: 1 } });
      await sleep(30);
      const p = put('library', 'studySessions', 'extra-1', { kind: 'after-import' });
      const [ri, rp] = await Promise.all([imp, p]);
      eq('并发导入 → 200', ri.status, 200);
      eq('导入期间的 PUT → 200', rp.status, 200);
      const col = await getCol('library', 'studySessions');
      eq('导入后的 PUT 基于导入结果追加（total = 30 + 1）', col.total, 31);
      ok('导入的 30 条都在', Array.from({ length: 30 }, (_, i) => col.items.some(x => x.id === `imp-${i}`)).every(Boolean));
      ok('导入期间到达的 PUT 没有被导入覆盖', col.items.some(x => x.id === 'extra-1'));
    } finally { restore(); }
  }

  /* ── 10. 写队列本身：同键嵌套入队立即报错（不挂起）；不同键嵌套允许 ── */
  {
    const q = createWriteQueue();
    let nestedErr = null;
    try {
      await q.enqueue('k', async () => q.enqueue('k', async () => 'inner'));
    } catch (e) { nestedErr = e; }
    ok('同键嵌套入队被拒绝（防死锁）', !!nestedErr && /死锁/.test(nestedErr.message), nestedErr && nestedErr.message);
    eq('嵌套被拒后队列仍可继续使用', await q.enqueue('k', async () => 42), 42);
    eq('不同键的嵌套入队允许', await q.enqueue('a', async () => q.enqueue('b', async () => 'ok')), 'ok');

    /* 一个任务失败不影响同键后续任务 */
    const q2 = createWriteQueue();
    const order = [];
    const p1 = q2.enqueue('x', async () => { order.push(1); throw new Error('boom'); });
    const p2 = q2.enqueue('x', async () => { order.push(2); return 'second'; });
    let e1 = null;
    try { await p1; } catch (e) { e1 = e; }
    ok('队列任务失败：调用方拿到原始错误', !!e1 && e1.message === 'boom');
    eq('队列任务失败：后续任务照常执行并返回', await p2, 'second');
    eq('队列按到达顺序执行', order, [1, 2]);
    await q2.waitForIdle();
    eq('waitForIdle 后队列清空', q2.snapshot().queuedKeys, []);
    eq('waitForIdle 后 active 为空', q2.snapshot().active, {});
  }

  /* ── 11. 数据文件始终是合法 JSON（并发后无半截写） ── */
  {
    for (const rel of ['library/collections/cards.json', 'library/collections/annotations.json', 'library/collections/studySessions.json']) {
      let parsed = null;
      try { parsed = JSON.parse(fs.readFileSync(path.join(dataDir, rel), 'utf8')); } catch { /* parsed 保持 null */ }
      ok(`并发写入后 ${rel} 仍是合法 JSON 数组`, Array.isArray(parsed));
    }
    const tmpFiles = fs.readdirSync(path.join(dataDir, 'tmp')).filter(n => n.endsWith('.tmp'));
    eq('并发写入后 tmp/ 无残留 *.tmp 文件', tmpFiles, []);
  }
}

try {
  await main();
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
