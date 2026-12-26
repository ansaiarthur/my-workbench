/* 阶段 4 · 任务 4.5 测试（一）：设置接口版本号 / 409 冲突语义（服务端，真实 HTTP）
   ────────────────────────────────────────────────────────────────
   覆盖：
     · GET 响应头 x-wb-settings-rev（16 位十六进制内容哈希）；响应体仍是原样设置对象（无新增字段）
     · PUT 不带版本头 → 旧语义无条件覆盖（向后兼容）
     · PUT 带匹配 rev → 200 + 新 rev；带过期 rev → 409 SETTINGS_CONFLICT（含 server/rev），不写盘
     · 并发两个 PUT 带同一旧 rev → 恰好一个 200、一个 409
     · 相同内容重写 rev 稳定；非法 body 400；scope 互不影响；恢复（restore）后 rev 变化使旧 rev 409
     · 设置文件损坏 → 500（不把损坏当空）
   临时数据目录（os.tmpdir），不触碰项目 data/。
   运行：node tools/settingsConflict.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-settings-conflict-'));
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
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const getS = async scope => raw('GET', `/api/data/settings/${scope}`);
const putS = (scope, body, rev) => raw('PUT', `/api/data/settings/${scope}`, {
  body, headers: rev !== undefined ? { 'x-wb-settings-rev': rev } : {}
});

async function main() {
  server = startServer({ port: 0, dataDir });
  await new Promise(r => server.once('listening', r));
  await server.dataReady;
  base = 'http://127.0.0.1:' + server.address().port;
  token = (/name="wb-token" content="([0-9a-f]+)"/.exec((await raw('GET', '/')).text) || [])[1] || '';
  ok('测试 server 启动', !!token);

  console.log('\n[1] GET 版本头 + 响应体形状不变');
  const g0 = await getS('shell');
  eq('不存在的设置 GET → {}', g0.json, {});
  ok('GET 返回 x-wb-settings-rev（16 位十六进制）', /^[0-9a-f]{16}$/.test(g0.headers['x-wb-settings-rev'] || ''), g0.headers['x-wb-settings-rev']);
  const emptyRev = g0.headers['x-wb-settings-rev'];
  const g0b = await getS('shell');
  eq('同一内容 rev 稳定', g0b.headers['x-wb-settings-rev'], emptyRev);
  eq('GET 响应体没有 rev/meta 等额外字段', Object.keys(g0.json), []);

  console.log('\n[2] PUT 不带版本头 = 旧语义无条件覆盖（向后兼容）');
  const p1 = await putS('shell', { theme: 'chenwu', n: 1 });
  eq('无版本头 PUT → 200', p1.status, 200);
  ok('PUT 响应带新 rev（≠ 空 rev）', /^[0-9a-f]{16}$/.test(p1.headers['x-wb-settings-rev'] || '') && p1.headers['x-wb-settings-rev'] !== emptyRev, p1.headers['x-wb-settings-rev']);
  eq('PUT 响应体 {ok:true, rev}', p1.json, { ok: true, rev: p1.headers['x-wb-settings-rev'] });
  const r1 = p1.json.rev;
  const g1 = await getS('shell');
  eq('GET 读回原样对象（无新增字段）', g1.json, { theme: 'chenwu', n: 1 });
  eq('GET rev = PUT 返回的 rev', g1.headers['x-wb-settings-rev'], r1);
  const p1b = await putS('shell', { theme: 'overwritten-without-rev', n: 2 });   // 不带 rev，即使 rev 已变也能写
  eq('再次不带版本头 → 200（旧调用方仍可无条件写）', p1b.status, 200);
  const r2 = p1b.json.rev;
  ok('内容变了 rev 也变', r2 !== r1);

  console.log('\n[3] 带版本头：匹配 200 / 过期 409 且不写盘');
  const p2 = await putS('shell', { theme: 'zhuyue', n: 3 }, r2);
  eq('带当前 rev PUT → 200', p2.status, 200, p2.text);
  const r3 = p2.json.rev;
  ok('新 rev ≠ 旧 rev', r3 !== r2);
  eq('响应头 rev = body.rev', p2.headers['x-wb-settings-rev'], r3);
  eq('GET 读回新值', (await getS('shell')).json, { theme: 'zhuyue', n: 3 });

  const stale = await putS('shell', { theme: 'stale-tab-write', n: 99 }, r2);   // 用旧 rev 写
  eq('过期 rev PUT → 409', stale.status, 409);
  eq('409 code = SETTINGS_CONFLICT', stale.json.code, 'SETTINGS_CONFLICT');
  eq('409 携带当前服务端值', stale.json.server, { theme: 'zhuyue', n: 3 });
  eq('409 携带当前 rev', stale.json.rev, r3);
  ok('409 错误文案说明版本冲突/其它窗口', /其它窗口|版本冲突/.test(stale.json.error || ''), stale.json.error);
  const g2 = await getS('shell');
  eq('409 没有写盘：值仍是原值', g2.json, { theme: 'zhuyue', n: 3 });
  eq('409 没有改 rev', g2.headers['x-wb-settings-rev'], r3);

  const p3 = await putS('shell', { theme: 'zhuyue', n: 4 }, r3);   // 用当前 rev 重试
  eq('用 409 返回的 rev 重试 → 200', p3.status, 200, p3.text);
  const r4 = p3.json.rev;

  console.log('\n[4] 边界：非法 body / 相同内容 / scope 隔离 / 损坏文件');
  const bad = await putS('shell', [1, 2, 3], r4);
  eq('数组 body（带 rev）→ 400', bad.status, 400);
  eq('400 不改 rev', (await getS('shell')).headers['x-wb-settings-rev'], r4);

  const same1 = await putS('shell', { theme: 'zhuyue', n: 4 }, r4);   // 相同内容
  eq('相同内容重写 → 200 且 rev 不变（内容哈希）', [same1.status, same1.json.rev], [200, r4]);

  const libRev0 = (await getS('library')).headers['x-wb-settings-rev'];
  eq('其它 scope（library）未写过：空 rev', libRev0, emptyRev);
  const lib1 = await putS('library', { layout: { fs: 18 } }, libRev0);
  eq('library 带空 rev 首次写 → 200', lib1.status, 200);
  eq('写 library 不影响 shell 的 rev', (await getS('shell')).headers['x-wb-settings-rev'], r4);
  eq('shell 旧 rev 对 library 无效：用 shell 的 r4 写 library → 409', (await putS('library', { layout: { fs: 20 } }, r4)).status, 409);

  fs.writeFileSync(path.join(dataDir, 'settings', 'tasks.json'), '{broken json');
  eq('设置文件损坏 → GET 500（不把损坏当空）', (await getS('tasks')).status, 500);
  eq('设置文件损坏 → 带 rev PUT 500', (await putS('tasks', { a: 1 }, emptyRev)).status, 500);
  fs.writeFileSync(path.join(dataDir, 'settings', 'tasks.json'), '{}');

  console.log('\n[5] 并发：两个 PUT 带同一旧 rev → 恰好一个成功、一个 409');
  {
    const cur = await getS('notes');
    const rev = cur.headers['x-wb-settings-rev'];
    const [a, b] = await Promise.all([
      putS('notes', { wallColumns: 5, who: 'A' }, rev),
      putS('notes', { wallColumns: 6, who: 'B' }, rev)
    ]);
    const statuses = [a.status, b.status].sort();
    eq('并发结果 = [200, 409]', statuses, [200, 409]);
    const winner = a.status === 200 ? a : b;
    const loser = a.status === 200 ? b : a;
    eq('409 的 body.rev = 200 的新 rev', loser.json.rev, winner.json.rev);
    const after = await getS('notes');
    eq('最终值 = 成功那次写入的内容', after.json, a.status === 200 ? { wallColumns: 5, who: 'A' } : { wallColumns: 6, who: 'B' });
    eq('最终 rev = 成功那次的 rev', after.headers['x-wb-settings-rev'], winner.json.rev);
  }

  console.log('\n[6] 恢复备份后 rev 变化 → 旧客户端 rev 409');
  {
    const bk = await raw('POST', '/api/data/backup', { body: {} });
    eq('备份 → 200', bk.status, 200);
    const revBefore = (await getS('library')).headers['x-wb-settings-rev'];
    await putS('library', { layout: { fs: 21 } }, revBefore);
    const revChanged = (await getS('library')).headers['x-wb-settings-rev'];
    ok('修改后 rev 变化', revChanged !== revBefore);
    const rs = await raw('POST', '/api/data/restore', { body: { file: bk.json.file } });
    eq('恢复 → 200', rs.status, 200, rs.text);
    const revAfter = (await getS('library')).headers['x-wb-settings-rev'];
    eq('恢复后 library 内容 = 备份时（fs 18）', (await getS('library')).json, { layout: { fs: 18 } });
    eq('恢复后 rev 回到备份内容对应的版本', revAfter, revBefore);
    const staleAfterRestore = await putS('library', { layout: { fs: 99 } }, revChanged);
    eq('用恢复前的 rev 写 → 409（旧缓存不会覆盖恢复结果）', staleAfterRestore.status, 409);
    eq('409 返回的 server 是恢复后的值', staleAfterRestore.json.server, { layout: { fs: 18 } });
    eq('恢复后的 rev 可以正常写入', (await putS('library', { layout: { fs: 22 } }, revAfter)).status, 200);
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
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
