/* 阶段 4 · 任务 4.1 测试：CollectionRepository 读缓存 / 写后更新 / 外部变更检测 / 写失败不污染 / 队列 / HTTP 一致性
   ────────────────────────────────────────────────────────────────
   全部使用 os.tmpdir() 临时数据目录，不触碰项目 data/。
   运行：node tools/collectionRepository.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataStore = require(path.join(WORK, 'dataStore.js'));
const { createCollectionRepository, collectionRelPath } = require(path.join(WORK, 'collectionRepository.js'));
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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-repo-test-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* dataStore.readJson 调用计数（过滤到指定集合文件） */
function spyReadJson() {
  const orig = dataStore.readJson;
  const calls = [];
  dataStore.readJson = async (root, rel, fb) => { calls.push(String(rel)); return orig(root, rel, fb); };
  return {
    calls,
    countFor: rel => calls.filter(c => c === rel).length,
    restore: () => { dataStore.readJson = orig; }
  };
}
/* dataStore.atomicWrite 计数 + 故障注入 */
function spyAtomicWrite(onCall) {
  const orig = dataStore.atomicWrite;
  const calls = [];
  dataStore.atomicWrite = async (root, rel, data) => {
    calls.push(String(rel));
    if (onCall) return onCall({ root, rel, data, orig });
    return orig(root, rel, data);
  };
  return {
    calls,
    countFor: rel => calls.filter(c => c === rel).length,
    restore: () => { dataStore.atomicWrite = orig; }
  };
}

async function main() {
  /* ══════════ A. Repository 单元测试 ══════════ */
  const dirA = path.join(tmpRoot, 'repoA');
  await dataStore.ensureDataDir(dirA);
  const repo = createCollectionRepository({ dataDir: dirA });
  const cardsRel = collectionRelPath('library', 'cards');

  console.log('\n[A1] 路径映射');
  eq('library 集合路径', collectionRelPath('library', 'cards'), 'library/collections/cards.json');
  eq('notes 路径', collectionRelPath('notes', 'notes'), 'notes/notes.json');
  eq('tasks 路径', collectionRelPath('tasks', 'tasks'), 'tasks/tasks.json');

  console.log('\n[A2] 空集合 + 读缓存命中');
  {
    let spy = spyReadJson();
    const r1 = await repo.read('library', 'cards');
    eq('空集合读 → []', r1, []);
    /* 文件不存在 → 直接得到 []（不调用 readJson）；这是一次 miss，结果会缓存 */
    eq('首次读：未命中（文件不存在不读盘）', [spy.countFor(cardsRel), repo.stats().misses, repo.stats().hits], [0, 1, 0]);
    const r2 = await repo.read('library', 'cards');
    const r3 = await repo.read('library', 'cards');
    eq('后续读：不读盘（缓存命中）', spy.countFor(cardsRel), 0);
    eq('缓存命中计数', repo.stats().hits, 2);
    ok('缓存命中返回同一数组（不重复解析）', r2 === r1 && r3 === r1);
    spy.restore();
  }

  console.log('\n[A3] mutate：写后缓存更新（后续读不再读盘）');
  {
    let spy = spyReadJson();
    const res = await repo.mutate('library', 'cards', rows => { rows.push({ id: 'c1', q: 'one' }); return { result: { ok: true } }; });
    eq('mutate 返回 result', res, { ok: true });
    eq('写盘 1 次', spy.countFor(cardsRel), 0); // readJson 不是写；下面用 atomicWrite 计数
    const rows = await repo.read('library', 'cards');
    eq('写后读：新数据可见', rows, [{ id: 'c1', q: 'one' }]);
    eq('写后读：没有重新读盘（缓存已由写更新）', spy.countFor(cardsRel), 0);
    eq('writes 计数', repo.stats().writes, 1);
    spy.restore();
  }

  console.log('\n[A4] 外部修改 / 删除 / 重建：stat stamp 变化自动失效');
  {
    let spy = spyReadJson();
    const abs = path.join(dirA, cardsRel);
    fs.writeFileSync(abs, JSON.stringify([{ id: 'ext1', q: '外部编辑' }, { id: 'ext2', q: 'x' }]));
    const rows = await repo.read('library', 'cards');
    eq('外部修改后读到新内容', rows.map(r => r.id), ['ext1', 'ext2']);
    eq('外部修改触发一次重读', spy.countFor(cardsRel), 1);
    await repo.read('library', 'cards');
    eq('重读后再次命中缓存', spy.countFor(cardsRel), 1);

    fs.rmSync(abs, { force: true });
    eq('外部删除文件 → 空数组', await repo.read('library', 'cards'), []);
    fs.writeFileSync(abs, JSON.stringify([{ id: 'back' }]));
    eq('外部重建文件 → 读到新内容', (await repo.read('library', 'cards')).map(r => r.id), ['back']);
    /* 外部修改 1 次 + 重建 1 次读盘；删除（文件不存在）直接得 []，无需读盘 */
    eq('外部修改/重建共触发 2 次读盘（删除文件不需读盘）', spy.countFor(cardsRel), 2);
    spy.restore();
  }

  console.log('\n[A5] 写失败不污染缓存（不把未落盘数据当已保存返回）');
  {
    await repo.replaceAll('library', 'cards', [{ id: 'keep', q: '旧值' }]);
    const writesBefore = repo.stats().writes;
    let fail = true;
    const spy = spyAtomicWrite(async ({ rel, data, orig }) => {
      if (fail && rel === cardsRel) throw new Error('simulated disk full');
      return orig(dirA, rel, data);
    });
    let err = null;
    try {
      await repo.mutate('library', 'cards', rows => { rows.push({ id: 'ghost' }); rows[0] = { id: 'keep', q: '新值' }; return { result: 1 }; });
    } catch (e) { err = e; }
    ok('写失败 → mutate 抛错', !!err && /simulated disk full/.test(err.message), err && err.message);
    eq('写失败后缓存仍是旧值（条数 1）', (await repo.read('library', 'cards')).length, 1);
    eq('写失败后缓存内容仍是旧值', (await repo.read('library', 'cards'))[0].q, '旧值');
    eq('writeFailures 计数 +1', repo.stats().writeFailures, 1);
    eq('写失败不增加 writes 计数', repo.stats().writes, writesBefore);

    /* 同队列下一个写正常（队列未卡死），成功后缓存更新 */
    fail = false;
    await repo.mutate('library', 'cards', rows => { rows.push({ id: 'real' }); return { result: 2 }; });
    eq('失败后下一次写成功并更新缓存', (await repo.read('library', 'cards')).map(r => r.id), ['keep', 'real']);
    spy.restore();
  }

  console.log('\n[A6] mutate changed:false 不写盘；replaceAll 整集合替换');
  {
    const before = repo.stats().writes;
    const spy = spyAtomicWrite();
    const r = await repo.mutate('library', 'cards', () => ({ changed: false, result: { ok: true, deleted: false } }));
    eq('changed:false 返回 result', r, { ok: true, deleted: false });
    eq('changed:false 不触发 atomicWrite', spy.countFor(cardsRel), 0);
    eq('changed:false 不增加 writes', repo.stats().writes, before);

    const rr = await repo.replaceAll('library', 'cards', [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]);
    eq('replaceAll 返回 total', rr, { total: 3 });
    eq('replaceAll 触发一次原子写', spy.countFor(cardsRel), 1);
    eq('replaceAll 后读到新数组', (await repo.read('library', 'cards')).map(r => r.id), ['n1', 'n2', 'n3']);
    spy.restore();
  }

  console.log('\n[A7] 同仓库并发 mutate：按队列串行、不丢更新');
  {
    const repo2 = createCollectionRepository({ dataDir: dirA });
    await repo2.replaceAll('tasks', 'tasks', []);
    const N = 20;
    await Promise.all(Array.from({ length: N }, (_, i) => repo2.mutate('tasks', 'tasks', rows => {
      rows.push({ id: `t${i}`, n: i });
      return { result: i };
    })));
    const rows = await repo2.read('tasks', 'tasks');
    eq('并发 20 次 mutate：全部 20 条都在', rows.length, N);
    eq('并发 20 次 mutate：id 集合完整', rows.map(r => r.id).sort(), Array.from({ length: N }, (_, i) => `t${i}`).sort());
    await repo2.waitForIdle();
    eq('waitForIdle 后队列清空', repo2.stats().queued, 0);
    eq('waitForIdle 后无 active', repo2.stats().active, 0);
  }

  console.log('\n[A8] 损坏文件（非数组）→ 报错，不缓存空数组');
  {
    const badRel = collectionRelPath('library', 'annotations');
    fs.writeFileSync(path.join(dirA, badRel), '{"not":"array"}');
    let err = null;
    try { await repo.read('library', 'annotations'); } catch (e) { err = e; }
    ok('非数组文件 → 抛错', !!err && err.code === 'COLLECTION_CORRUPT' && /不是数组/.test(err.message), err && err.message);
    let err2 = null;
    try { await repo.read('library', 'annotations'); } catch (e) { err2 = e; }
    ok('再次读取仍然报错（没有把损坏当空数组缓存）', !!err2 && err2.code === 'COLLECTION_CORRUPT');
    /* 修复文件后可正常读取 */
    fs.writeFileSync(path.join(dirA, badRel), JSON.stringify([{ id: 'ok1' }]));
    eq('修复后正常读', (await repo.read('library', 'annotations')).map(r => r.id), ['ok1']);
  }

  console.log('\n[A9] invalidate / invalidateAll / count');
  {
    let spy = spyReadJson();
    await repo.read('library', 'cards');          // 命中缓存
    const before = spy.countFor(cardsRel);
    repo.invalidate('library', 'cards');
    await repo.read('library', 'cards');          // 失效后重新读盘
    eq('invalidate 后下次读重新读盘', spy.countFor(cardsRel), before + 1);
    const n = await repo.count('library', 'cards');
    eq('count 返回条数', n, 3);
    eq('count 命中缓存（不再读盘）', spy.countFor(cardsRel), before + 1);
    repo.invalidateAll();
    await repo.read('library', 'cards');
    eq('invalidateAll 后重新读盘', spy.countFor(cardsRel), before + 2);
    spy.restore();
  }

  console.log('\n[A10] 不同 dataDir 的仓库缓存互相隔离');
  {
    const dirB = path.join(tmpRoot, 'repoB');
    await dataStore.ensureDataDir(dirB);
    const repoB = createCollectionRepository({ dataDir: dirB });
    await repo.replaceAll('library', 'cards', [{ id: 'fromA' }]);
    await repoB.replaceAll('library', 'cards', [{ id: 'fromB' }]);
    eq('repoA 读到自己的数据', (await repo.read('library', 'cards')).map(r => r.id), ['fromA']);
    eq('repoB 读到自己的数据', (await repoB.read('library', 'cards')).map(r => r.id), ['fromB']);
  }

  /* ══════════ B. HTTP 集成：缓存与接口一致 ══════════ */
  console.log('\n[B] HTTP 集成：重复 GET 不读盘 / 写后立即可见 / 外部修改 / 恢复失效 / 故障不污染');
  const dataDir = path.join(tmpRoot, 'data');
  let server = null, token = '', base = '';
  function raw(method, p, { body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(base + p);
      const h = { ...headers };
      if (token) h['x-wb-token'] = token;
      let payload = null;
      if (body !== undefined) {
        if (Buffer.isBuffer(body)) payload = body;
        else { payload = Buffer.from(JSON.stringify(body), 'utf8'); if (!h['Content-Type']) h['Content-Type'] = 'application/json'; }
      }
      if (payload) h['Content-Length'] = payload.length;
      const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* 非 JSON */ }
          resolve({ status: res.statusCode, json, text });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }
  const put = (p, body) => raw('PUT', p, { body });
  const get = async p => (await raw('GET', p)).json;
  const cardsHttp = 'library/collections/cards.json';

  try {
    server = startServer({ port: 0, dataDir });
    await new Promise(r => server.once('listening', r));
    await server.dataReady;
    base = 'http://127.0.0.1:' + server.address().port;
    token = (/name="wb-token" content="([0-9a-f]+)"/.exec((await raw('GET', '/')).text) || [])[1] || '';
    ok('HTTP 测试 server 启动', !!token);

    await put('/api/data/library/cards/h1', { question: 'HTTP-1' });
    await put('/api/data/library/cards/h2', { question: 'HTTP-2' });

    /* B1：连续 GET 不再读盘（缓存命中） */
    {
      const spy = spyReadJson();
      const g1 = await get('/api/data/library/cards?limit=100');
      const g2 = await get('/api/data/library/cards?limit=100');
      const g3 = await get('/api/data/library/cards?ids=h1');
      const g4 = await get('/api/data/library/cards?countOnly=1');
      eq('重复 GET / ids / countOnly 全部命中缓存：不调用 readJson', spy.countFor(cardsHttp), 0);
      eq('GET 结果正确（2 条）', [g1.total, g2.total, g3.total, g4.total], [2, 2, 1, 2]);
      spy.restore();
    }

    /* B2：写后缓存更新，GET 立即看到新值且不读盘 */
    {
      const spy = spyReadJson();
      const p = await put('/api/data/library/cards/h1', { question: 'HTTP-1-改' });
      eq('PUT → 200', p.status, 200);
      const g = await get('/api/data/library/cards?ids=h1');
      eq('写后 GET 看到新值', g.items[0].question, 'HTTP-1-改');
      eq('写后 GET 不需要重新读盘', spy.countFor(cardsHttp), 0);
      spy.restore();
    }

    /* B3：批量 / 迁移导入后缓存一致 */
    {
      const b = await raw('POST', '/api/data/library/cards/batch', { body: { ops: [
        { op: 'patch', id: 'h2', patch: { question: '批量改' } },
        { op: 'put', record: { id: 'h3', question: '批量新增' } },
        { op: 'delete', id: 'h1' }
      ] } });
      eq('batch → 200', b.status, 200);
      const g = await get('/api/data/library/cards?limit=100');
      eq('批量后 GET 立即可见（h1 删、h2 改、h3 增）', g.items.map(x => `${x.id}:${x.question}`).sort(), ['h2:批量改', 'h3:批量新增']);
      const imp = await raw('POST', '/api/data/migration/import', { body: { module: 'library', collection: 'cards', records: [{ id: 'imp1', question: '导入1' }, { id: 'imp2', question: '导入2' }], batchIndex: 0, totalBatches: 1 } });
      eq('migration import → 200', imp.status, 200);
      const g2 = await get('/api/data/library/cards?limit=100');
      eq('迁移导入后 GET 立即可见', g2.items.map(x => x.id).sort(), ['imp1', 'imp2']);
      const man = await get('/api/data/manifest');
      eq('manifest.counts 与缓存一致（cards=2）', man.counts.library.cards, 2);
    }

    /* B4：外部直接改文件 → HTTP GET 自动发现（不返回旧缓存） */
    {
      fs.writeFileSync(path.join(dataDir, cardsHttp), JSON.stringify([{ id: 'ext-http', question: '外部改文件' }]));
      const g = await get('/api/data/library/cards?limit=100');
      eq('外部修改文件后 GET 返回新内容', g.items.map(x => x.id), ['ext-http']);
      eq('外部修改后 total 也更新', g.total, 1);
    }

    /* B5：写失败（注入 atomicWrite 异常）→ 500、GET 仍是旧缓存值、后续写恢复 */
    {
      let failNext = true;
      const orig = dataStore.atomicWrite;
      dataStore.atomicWrite = async (root, rel, data) => {
        if (failNext && rel === cardsHttp) { failNext = false; throw new Error('simulated disk failure'); }
        return orig(root, rel, data);
      };
      try {
        const bad = await put('/api/data/library/cards/ghost', { question: '不应存在' });
        eq('注入写失败 → PUT 500', bad.status, 500);
        const g = await get('/api/data/library/cards?limit=100');
        eq('写失败后 GET 仍是旧值（没有被未落盘数据污染）', g.items.map(x => x.id), ['ext-http']);
        const good = await put('/api/data/library/cards/real2', { question: '真实写入' });
        eq('失败后下一次写成功 → 200', good.status, 200);
        const g2 = await get('/api/data/library/cards?limit=100');
        eq('后续 GET 看到新写入（含旧数据）', g2.items.map(x => x.id).sort(), ['ext-http', 'real2']);
      } finally { dataStore.atomicWrite = orig; }
    }

    /* B6：恢复后缓存不陈旧（目录切换 → invalidateAll → 读新数据） */
    {
      await put('/api/data/library/cards/restore-me', { question: '恢复前' });
      const zip = zipStore.createZip([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify({ dataVersion: 1, migrations: [] })) },
        { name: 'library/collections/cards.json', data: Buffer.from(JSON.stringify([{ id: 'after-restore', question: '来自备份' }])) }
      ].map(e => ({ ...e, mtime: new Date(2026, 11, 25) })));
      const r = await raw('POST', '/api/data/restore', { body: zip, headers: { 'Content-Type': 'application/zip' } });
      eq('恢复 → 200', r.status, 200, r.text);
      const g = await get('/api/data/library/cards?limit=100');
      eq('恢复后 GET 返回恢复的数据（缓存已失效）', g.items.map(x => x.id), ['after-restore']);
    }

    /* B7：关闭 server 释放仓库缓存；重启后首次 GET 从盘重新加载 */
    {
      await new Promise(r => server.close(r));
      server = null;
      const spy = spyReadJson();
      server = startServer({ port: 0, dataDir });
      await new Promise(r => server.once('listening', r));
      await server.dataReady;
      base = 'http://127.0.0.1:' + server.address().port;
      token = (/name="wb-token" content="([0-9a-f]+)"/.exec((await raw('GET', '/')).text) || [])[1] || '';
      const g = await get('/api/data/library/cards?limit=100');
      eq('重启后首次 GET 从盘加载（缓存已随 server 释放）', g.items.map(x => x.id), ['after-restore']);
      ok('重启后首次读确实读了盘', spy.countFor(cardsHttp) >= 1, String(spy.countFor(cardsHttp)));
      spy.restore();
    }
  } finally {
    if (server) await new Promise(r => server.close(r));
  }
}

try {
  await main();
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
