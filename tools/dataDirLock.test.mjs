/* 阶段 1 跨进程写入保护测试：数据目录单写者锁（dataDirLock.js + server.startServer）
   ────────────────────────────────────────────────────────────────
   为什么必须起子进程：进程内 Promise 队列测不出「两个 Node 进程同时写同一 dataDir」。
   这里用真实子进程持锁 → 父进程启动必须被拒 → 杀掉子进程（模拟崩溃，锁残留）
   → 父进程应识别陈旧锁并接管 → 关闭后锁释放 → 同进程可再次启动。
   另验证：锁文件不进备份 zip、不进恢复前快照、恢复不覆盖当前锁。
   全部使用 os.tmpdir() 临时目录，不触碰项目 data/。

   运行：node tools/dataDirLock.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PATH = path.join(WORK, 'server.js');
const { startServer } = require(SERVER_PATH);
const zipStore = require(path.join(WORK, 'zipStore.js'));
const { SERVER_LOCK_NAME, lockPathFor } = require(path.join(WORK, 'dataDirLock.js'));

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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-dirlock-test-'));
const lockDir = path.join(tmpRoot, 'data');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function closeServer(s) {
  return new Promise(resolve => {
    if (!s) return resolve();
    s.close(() => resolve());
    /* close 事件在回调前发出；保险起见最多等 1s */
    setTimeout(resolve, 1000);
  });
}

/* 找一个确定不存在的 PID（用于模拟「上次崩溃残留的锁」） */
function findDeadPid() {
  for (let pid = 900000; pid < 900500; pid++) {
    try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return pid; }
  }
  return 999999;
}

function spawnLockHolder(dataDir) {
  const code = [
    "const { startServer } = require(process.argv[1]);",
    "const s = startServer({ port: 0, dataDir: process.argv[2] });",
    "s.once('listening', () => process.stdout.write('CHILD_READY ' + s.address().port + '\\n'));",
    "s.once('error', e => { process.stdout.write('CHILD_ERR ' + e.message + '\\n'); process.exit(1); });",
    "setInterval(() => {}, 1000);"
  ].join('\n');
  const child = spawn(process.execPath, ['-e', code, SERVER_PATH, dataDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { err += d; });
  const ready = new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (out.includes('CHILD_READY')) { clearInterval(timer); resolve(); }
      else if (out.includes('CHILD_ERR') || child.exitCode !== null || Date.now() - t0 > 15000) {
        clearInterval(timer);
        reject(new Error(`子进程未就绪：out=${out.trim()} err=${err.trim()} code=${child.exitCode}`));
      }
    }, 30);
  });
  return { child, ready, getOut: () => out, getErr: () => err };
}

function readLock() {
  try { return JSON.parse(fs.readFileSync(lockPathFor(lockDir), 'utf8')); } catch { return null; }
}

let server = null;

try {
  /* ── 1. 子进程持锁时，父进程启动必须被拒绝 ── */
  const holder = spawnLockHolder(lockDir);
  await holder.ready;
  ok('子进程已持锁并启动', fs.existsSync(lockPathFor(lockDir)));
  const childLock = readLock();
  ok('锁文件记录了子进程 PID', childLock && childLock.pid === holder.child.pid, JSON.stringify(childLock));
  eq('锁文件名固定为 .server.lock', path.basename(lockPathFor(lockDir)), SERVER_LOCK_NAME);

  let blockedErr = null;
  try { startServer({ port: 0, dataDir: lockDir }); } catch (e) { blockedErr = e; }
  ok('第二个进程启动被拒绝', !!blockedErr, blockedErr ? '' : '竟然启动成功了');
  ok('拒绝信息说明「数据目录已被另一个实例占用」', blockedErr && /数据目录已被另一个「我的工作台」服务实例占用/.test(blockedErr.message), blockedErr && blockedErr.message);
  ok('拒绝信息带持有者 PID', blockedErr && blockedErr.message.includes('PID ' + holder.child.pid), blockedErr && blockedErr.message);
  ok('被拒后子进程的锁没有被破坏', readLock() && readLock().pid === holder.child.pid);

  /* ── 2. 杀掉子进程（模拟崩溃，锁残留）→ 父进程识别陈旧锁并接管 ── */
  holder.child.kill();
  await new Promise(resolve => holder.child.once('exit', resolve));
  await sleep(80);
  ok('子进程被杀后锁文件仍残留（模拟崩溃）', fs.existsSync(lockPathFor(lockDir)));
  ok('残留锁的 PID 已不是活进程', (() => { try { process.kill(childLock.pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } })());

  server = startServer({ port: 0, dataDir: lockDir });
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  await server.dataReady;
  const mine = readLock();
  ok('陈旧锁被识别并接管：锁文件 PID = 当前进程', mine && mine.pid === process.pid, JSON.stringify(mine));
  eq('接管后 dataDir 可正常写入', (await (async () => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/data/settings/shell`, { method: 'GET' });
    return r.status;
  })()), 401); // 没带令牌 → 401 说明服务正常在跑（令牌校验生效）

  /* 取令牌后做一次备份 + 恢复，检查锁文件不进入备份/快照，恢复也不覆盖当前锁 */
  const homeText = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
  const token = (/name="wb-token" content="([0-9a-f]+)"/.exec(homeText) || [])[1];
  ok('拿到令牌', !!token);
  const base = `http://127.0.0.1:${server.address().port}`;
  const h = { 'x-wb-token': token, 'Content-Type': 'application/json' };
  const seedRes = await fetch(base + '/api/data/library/cards/t1', { method: 'PUT', headers: h, body: JSON.stringify({ question: '锁测试种子' }) });
  ok('接管后可正常写入集合', seedRes.status === 200);
  const bk = await (await fetch(base + '/api/data/backup', { method: 'POST', headers: h })).json();
  ok('备份成功', bk.ok === true && /^backups\/backup-.*\.zip$/.test(bk.file || ''), JSON.stringify(bk));
  const zipBuf = fs.readFileSync(path.join(lockDir, bk.file));
  const names = zipStore.readZip(zipBuf).map(e => String(e.name).replace(/\\/g, '/'));
  ok('备份 zip 不含 .server.lock', !names.some(n => n === SERVER_LOCK_NAME || n.endsWith('/' + SERVER_LOCK_NAME)), names.slice(0, 5).join(','));
  ok('备份 zip 含用户数据（library 集合）', names.some(n => n.startsWith('library/collections/')));

  const rs = await (await fetch(base + '/api/data/restore', { method: 'POST', headers: h, body: JSON.stringify({ file: bk.file }) })).json();
  ok('恢复成功', rs.ok === true, JSON.stringify(rs));
  const snapAbs = path.join(lockDir, rs.snapshot);
  const snapEntries = fs.readdirSync(snapAbs);
  ok('恢复前快照不含 .server.lock', !snapEntries.includes(SERVER_LOCK_NAME), snapEntries.join(','));
  ok('恢复后当前锁仍属于本进程', readLock() && readLock().pid === process.pid);

  /* ── 3. 正常关闭 → 锁释放；同进程可再次启动（close 后重置实例） ── */
  await closeServer(server);
  server = null;
  ok('正常关闭后锁文件被删除', !fs.existsSync(lockPathFor(lockDir)));

  /* ── 4. 陈旧锁（死 PID）可直接启动；损坏/异主机的锁保守拒绝 ── */
  const deadPid = findDeadPid();
  fs.writeFileSync(lockPathFor(lockDir), JSON.stringify({ app: 'my-workbench', pid: deadPid, hostname: os.hostname(), startedAt: '2026-01-01T00:00:00.000Z' }));
  server = startServer({ port: 0, dataDir: lockDir });
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  await server.dataReady;
  ok('死 PID 的陈旧锁：启动成功并接管', readLock() && readLock().pid === process.pid);
  await closeServer(server);
  server = null;

  fs.writeFileSync(lockPathFor(lockDir), 'not-a-json');
  let corruptErr = null;
  try { startServer({ port: 0, dataDir: lockDir }); } catch (e) { corruptErr = e; }
  ok('损坏的锁文件：保守拒绝启动', !!corruptErr && /占用/.test(corruptErr.message), corruptErr && corruptErr.message);
  fs.rmSync(lockPathFor(lockDir), { force: true });

  fs.writeFileSync(lockPathFor(lockDir), JSON.stringify({ app: 'my-workbench', pid: 12345, hostname: 'another-host-xyz', startedAt: '2026-01-01T00:00:00.000Z' }));
  let foreignErr = null;
  try { startServer({ port: 0, dataDir: lockDir }); } catch (e) { foreignErr = e; }
  ok('异主机持有的锁：保守拒绝启动', !!foreignErr && /占用/.test(foreignErr.message), foreignErr && foreignErr.message);
  fs.rmSync(lockPathFor(lockDir), { force: true });

  /* ── 5. 同一进程重复启动仍被拒绝（原有约束不变） ── */
  server = startServer({ port: 0, dataDir: lockDir });
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  await server.dataReady;
  let dupErr = null;
  try { startServer({ port: 0, dataDir: lockDir }); } catch (e) { dupErr = e; }
  ok('同一进程重复 startServer 仍抛「服务已启动」', !!dupErr && /服务已启动/.test(dupErr.message), dupErr && dupErr.message);
  ok('重复启动失败没有破坏当前锁', readLock() && readLock().pid === process.pid);
  await closeServer(server);
  server = null;
  ok('最后一次关闭后锁被释放', !fs.existsSync(lockPathFor(lockDir)));
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
} finally {
  if (server) await closeServer(server);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
