/* 阶段 4 · 任务 4.5 测试（二）：客户端 settingsSync 多标签脏写检测（真实 server + 真实模块）
   ────────────────────────────────────────────────────────────────
   Node 里加载真实 `assets/js/lib/settingsSync.js` / `settings.js`（localStorage 用内存替身），
   fetch 指向真实 startServer（临时 dataDir）→ 验证：
     · hydrate：服务端空 → 本地上传（带空 rev）；记录基线版本
     · 正常写透（防抖 200ms）带版本头 → 200、无冲突
     · 另一标签页改过服务端 → 本窗口旧基线写透 → 409 → 记录冲突（不覆盖服务端），通知监听
     · 冲突未决期间继续本地改动：只更新冲突里的 local，不再重复 PUT
     · resolve('server') → 本地换成服务端值；resolve('local') → 覆盖服务端；再冲突时重新提示
     · 冲突持久化 localStorage；新实例 hydrate 读到遗留冲突并刷新 serverRev → 可解决
     · idb 模式不写；冷启动本地优先规则不变（baseRev 取服务端当前版本）
   不触碰项目 data/，无外网。

   运行：node tools/settingsSyncClient.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = require(path.join(WORK, 'server.js'));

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
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 环境替身（必须在 import 浏览器模块之前设好） ---------- */
const mem = new Map();
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: k => { mem.delete(k); }
};
mem.set('mw.data.mode', 'server');
const winListeners = new Map();
globalThis.window = {
  addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, new Set()); winListeners.get(type).add(fn); },
  removeEventListener(type, fn) { if (winListeners.has(type)) winListeners.get(type).delete(fn); },
  dispatchEvent() { return true; }
};

const nodeFetch = globalThis.fetch.bind(globalThis);
let base = '';
let token = '';
const putLog = [];   // 每次 PUT /api/data/settings/<scope> 的 scope
globalThis.fetch = (url, opts = {}) => {
  const method = String(opts.method || 'GET').toUpperCase();
  const u = String(url);
  if (method === 'PUT' && u.includes('/api/data/settings/')) putLog.push(u.split('/api/data/settings/')[1]);
  return nodeFetch(u.startsWith('/') ? base + u : u, opts);
};
globalThis.document = {
  querySelector: sel => (String(sel).includes('wb-token') ? { content: token } : null),
  addEventListener() {}, removeEventListener() {}
};
const putCount = scope => putLog.filter(x => x === scope).length;

async function rawGet(scope) {
  const r = await nodeFetch(`${base}/api/data/settings/${scope}`, { headers: { 'x-wb-token': token } });
  return { status: r.status, rev: r.headers.get('x-wb-settings-rev'), json: await r.json() };
}
async function rawPut(scope, body) {
  const r = await nodeFetch(`${base}/api/data/settings/${scope}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-wb-token': token }, body: JSON.stringify(body)
  });
  return { status: r.status, rev: r.headers.get('x-wb-settings-rev'), json: await r.json() };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-settings-sync-'));
const dataDir = path.join(tmpRoot, 'data');
let server = null;

try {
  server = startServer({ port: 0, dataDir });
  await new Promise(r => server.once('listening', r));
  await server.dataReady;
  base = 'http://127.0.0.1:' + server.address().port;
  token = (/name="wb-token" content="([0-9a-f]+)"/.exec(await (await nodeFetch(base + '/')).text()) || [])[1] || '';
  ok('测试 server 启动并取得令牌', !!token);

  /* 初始本地设置（模拟这个浏览器已有本地缓存） */
  mem.set('mw.shell', JSON.stringify({ theme: 'taimi', privacyNoticeShown: false }));
  mem.set('mw.module.notes', JSON.stringify({ wallColumns: 5, viewMode: 'wall' }));

  const { shellSettings } = await import(pathToFileURL(path.join(WORK, 'assets/js/lib/settings.js')).href);
  const syncUrl = pathToFileURL(path.join(WORK, 'assets/js/lib/settingsSync.js')).href;
  const sync = await import(syncUrl);

  console.log('\n[1] hydrate：服务端为空 → 本地上传（带空版本基线）');
  {
    const r1 = await sync.hydrateSettings();
    eq('hydrate 后 mode=server', r1.mode, 'server');
    ok('uploaded ≥ 1（本地 shell / notes 被上传）', r1.uploaded >= 1, JSON.stringify(r1));
    eq('hydrate 无冲突', r1.conflicts, 0);
    const s1 = await rawGet('shell');
    eq('服务端 shell = 本地上传的值', s1.json, { theme: 'taimi', privacyNoticeShown: false });
    ok('服务端 rev 已生成', /^[0-9a-f]{16}$/.test(s1.rev || ''), s1.rev);
    eq('本地读取仍是 taimi', shellSettings.get().theme, 'taimi');
  }

  console.log('\n[2] installSettingsSync + 正常写透（防抖 200ms，带版本头）');
  sync.installSettingsSync();
  {
    shellSettings.save({ theme: 'zhuyue' });
    await sleep(380);
    const s2 = await rawGet('shell');
    eq('正常写透：服务端 theme = zhuyue', s2.json.theme, 'zhuyue');
    eq('正常写透不产生冲突', sync.getSettingsConflicts().length, 0);
  }

  console.log('\n[3] 另一标签页先改 → 本窗口旧基线写透 → 409 冲突且不覆盖');
  let notified = null;
  const offNotify = sync.onSettingsConflict(c => { notified = c; });
  {
    const other = await rawPut('shell', { theme: 'from-other-tab', privacyNoticeShown: false });
    eq('模拟其它标签页写入 → 200', other.status, 200);
    shellSettings.save({ theme: 'my-stale-change' });
    await sleep(380);
    const cs = sync.getSettingsConflicts();
    eq('产生 1 个冲突', cs.length, 1);
    eq('冲突 scope=shell', cs[0].scope, 'shell');
    eq('冲突 server.theme = 其它窗口写入的值', cs[0].server.theme, 'from-other-tab');
    eq('冲突 local.theme = 本机刚改的值', cs[0].local.theme, 'my-stale-change');
    ok('冲突带服务端 rev（16 位）', /^[0-9a-f]{16}$/.test(cs[0].serverRev || ''), cs[0].serverRev);
    ok('onSettingsConflict 监听被通知', !!notified && notified.scope === 'shell' && notified.server.theme === 'from-other-tab', JSON.stringify(notified && notified.scope));
    const srv = await rawGet('shell');
    eq('服务端没有被旧缓存覆盖（仍是 from-other-tab）', srv.json.theme, 'from-other-tab');
    eq('冲突 rev 就是当前服务端 rev', cs[0].serverRev, srv.rev);
    ok('冲突已持久化到 localStorage', JSON.parse(mem.get('mw.settings.conflicts') || '{}').shell?.server?.theme === 'from-other-tab');
  }

  console.log('\n[4] 冲突未决期间：本地继续改动只更新冲突记录，不再重复 PUT');
  {
    const before = putCount('shell');
    shellSettings.save({ theme: 'my-stale-change-2' });
    await sleep(380);
    eq('冲突未决期间没有新的 PUT settings/shell', putCount('shell'), before);
    eq('冲突里的 local 更新为最新本机值', sync.getSettingsConflicts()[0].local.theme, 'my-stale-change-2');
    eq('服务端仍是 from-other-tab', (await rawGet('shell')).json.theme, 'from-other-tab');
  }

  console.log('\n[5] resolve(server)：采用其它窗口的设置');
  {
    const r = await sync.resolveSettingsConflict('shell', 'server');
    ok('resolve server → ok/resolved/choice', r.ok === true && r.resolved === true && r.choice === 'server', JSON.stringify(r));
    eq('本地 theme 换成服务端值', shellSettings.get().theme, 'from-other-tab');
    eq('冲突清空', sync.getSettingsConflicts().length, 0);
    eq('localStorage 冲突键已移除', mem.has('mw.settings.conflicts'), false);
    shellSettings.save({ theme: 'after-resolve' });
    await sleep(380);
    eq('解决后正常写透成功', (await rawGet('shell')).json.theme, 'after-resolve');
    eq('无新冲突', sync.getSettingsConflicts().length, 0);
  }

  console.log('\n[6] resolve(local)：保留本机设置并覆盖服务端');
  {
    await rawPut('shell', { theme: 'other-2', privacyNoticeShown: false });
    shellSettings.save({ theme: 'mine-2' });
    await sleep(380);
    eq('再次冲突（1 个）', sync.getSettingsConflicts().length, 1);
    const r2 = await sync.resolveSettingsConflict('shell', 'local');
    ok('resolve local → ok/choice=local', r2.ok === true && r2.resolved === true && r2.choice === 'local', JSON.stringify(r2));
    eq('服务端被本机值覆盖', (await rawGet('shell')).json.theme, 'mine-2');
    eq('冲突清空', sync.getSettingsConflicts().length, 0);
    shellSettings.save({ theme: 'after-local-resolve' });
    await sleep(380);
    eq('解决后正常写透成功（基线已更新）', (await rawGet('shell')).json.theme, 'after-local-resolve');
  }

  console.log('\n[7] resolve(local) 期间服务端又被改 → 重新提示，再选一次成功');
  {
    await rawPut('shell', { theme: 'other-3', privacyNoticeShown: false });
    shellSettings.save({ theme: 'mine-3' });
    await sleep(380);
    eq('冲突 A', sync.getSettingsConflicts().length, 1);
    await rawPut('shell', { theme: 'other-3b', privacyNoticeShown: false });   // 又有人改
    const r3 = await sync.resolveSettingsConflict('shell', 'local');
    ok('resolve local 遇到新版本 → conflict:true（不覆盖）', r3.ok === false && r3.conflict === true, JSON.stringify(r3));
    eq('冲突仍在，server 刷新为 other-3b', sync.getSettingsConflicts()[0].server.theme, 'other-3b');
    eq('服务端此时仍是 other-3b', (await rawGet('shell')).json.theme, 'other-3b');
    const r3b = await sync.resolveSettingsConflict('shell', 'local');
    ok('用新 rev 再 resolve local → 成功', r3b.ok === true, JSON.stringify(r3b));
    eq('服务端最终 = mine-3', (await rawGet('shell')).json.theme, 'mine-3');
    eq('冲突清空', sync.getSettingsConflicts().length, 0);
  }

  console.log('\n[8] 冲突持久化：新实例 hydrate 读到遗留冲突并刷新 serverRev');
  {
    await rawPut('shell', { theme: 'other-4', privacyNoticeShown: false });
    shellSettings.save({ theme: 'mine-4' });
    await sleep(380);
    ok('冲突已持久化', !!JSON.parse(mem.get('mw.settings.conflicts') || '{}').shell);
    const fresh = await import(syncUrl + '?reload=1');
    const fr = await fresh.hydrateSettings();
    eq('新实例 hydrate 返回 conflicts=1', fr.conflicts, 1);
    const fcs = fresh.getSettingsConflicts();
    eq('新实例读到遗留冲突（scope=shell）', [fcs.length, fcs[0].scope], [1, 'shell']);
    const curRev = (await rawGet('shell')).rev;
    eq('hydrate 刷新了冲突里的 serverRev', fcs[0].serverRev, curRev);
    eq('hydrate 刷新了冲突里的 server 值', fcs[0].server.theme, 'other-4');
    const fr2 = await fresh.resolveSettingsConflict('shell', 'server');
    ok('新实例 resolve(server) 成功', fr2.ok === true, JSON.stringify(fr2));
    eq('本地 theme = 服务端值 other-4', shellSettings.get().theme, 'other-4');
    eq('新实例冲突清空', fresh.getSettingsConflicts().length, 0);
    eq('localStorage 冲突键移除', mem.has('mw.settings.conflicts'), false);
    /* 测试里同时存在两个模块实例（模拟刷新前的旧实例 + 刷新后的新实例）；
       真实刷新只会留新实例。这里把旧实例的同一条冲突也按 server 解决掉，保持后续状态干净。 */
    const oldResolved = await sync.resolveSettingsConflict('shell', 'server');
    ok('旧实例冲突同步清理', oldResolved.ok === true && sync.getSettingsConflicts().length === 0, JSON.stringify(oldResolved));
  }

  console.log('\n[9] idb 模式不写服务端；冷启动本地优先规则不变');
  {
    mem.set('mw.data.mode', 'idb');
    const before = await rawGet('shell');
    shellSettings.save({ theme: 'idb-only' });
    await sleep(380);
    eq('idb 模式：服务端 theme 不变', (await rawGet('shell')).json.theme, before.json.theme);
    mem.set('mw.data.mode', 'server');
  }
  {
    await rawPut('shell', { theme: 'server-side', privacyNoticeShown: false });
    shellSettings.clear();                 // 清内存缓存 + 删 localStorage
    mem.set('mw.shell', JSON.stringify({ theme: 'local-side', privacyNoticeShown: false }));
    const h = await sync.hydrateSettings();
    eq('冷启动本地有值 → 本地优先（既有规则）', shellSettings.get().theme, 'local-side');
    eq('服务端未被 hydrate 覆盖', (await rawGet('shell')).json.theme, 'server-side');
    eq('本地优先不记为冲突', sync.getSettingsConflicts().length, 0);
    shellSettings.save({ theme: 'local-side-2' });
    await sleep(380);
    eq('之后本地再改 → 带最新基线写透成功', (await rawGet('shell')).json.theme, 'local-side-2');
    eq('仍无冲突', sync.getSettingsConflicts().length, 0);
  }
  offNotify();

  console.log('\n[10] 接线检查：app.js 的冲突提示 UI');
  {
    const appSrc = fs.readFileSync(path.join(WORK, 'assets/js/app.js'), 'utf8');
    ok('app.js 注册 onSettingsConflict 监听', /onSettingsConflict\(/.test(appSrc));
    ok('app.js 启动后调用 showSettingsConflicts()', /showSettingsConflicts\(\);/.test(appSrc));
    ok('app.js 提供「使用其它窗口的设置」与「保留本机设置」两个选择', /data-act="conflict-server"/.test(appSrc) && /data-act="conflict-local"/.test(appSrc));
    ok('app.js 用 resolveSettingsConflict 处理用户选择', /resolveSettingsConflict\(/.test(appSrc));
    ok('app.js 选择服务端后对 shell 重新应用主题', /applyTheme\(settings\.get\(\)\.theme/.test(appSrc));
  }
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
