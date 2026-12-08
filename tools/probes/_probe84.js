/* 探针 84：释放旧数据（数据迁移 Stage 7）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 模式不是 server 时拒绝释放（否则会删掉正在用的库）
   ② 服务端条数少于浏览器时拒绝，并报出是哪一项、差多少
   ③ 满足条件时允许释放
   ④ releaseLegacy 会先备份（返回 backups/xxx.zip）、再删库、再删遗留 key
   ⑤ 当前仍在用的设置 key（mw.shell / mw.module.*）不能被误删

   计数是动态算的：先读服务端现有标注数，再往浏览器旧库塞「服务端数 + 1」条，
   这样无论用户本来有多少标注，都一定能造出「服务端少一条」的缺口。
   只操作本 profile 的 IndexedDB；服务端只加一条测试标注，结尾删掉。 */
import { inspectLegacy, releaseLegacy } from '../../assets/js/lib/legacyCleanup.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

const tok = () => document.querySelector('meta[name="wb-token"]')?.content || '';
async function api(method, path, body) {
  const headers = { 'x-wb-token': tok() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api/data' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const EXTRA_ID = 'p84-extra-' + Date.now();

try {
  history.replaceState(null, '', '/');
  await wait(200);
  const homeHtml = await (await fetch('/')).text();
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(homeHtml);
  check('token-from-index', !!m);
  if (m) { const meta = document.createElement('meta'); meta.name = 'wb-token'; meta.content = m[1]; document.head.appendChild(meta); }

  const man = (await api('GET', '/manifest')).json;
  const serverAnn = man.counts?.library?.annotations ?? 0;

  /* ① 以 idb 模式往旧库塞「服务端数 + 1」条标注 */
  localStorage.setItem('mw.data.mode', 'idb');
  const seed = await import('../../assets/js/lib/storage.js?p84=' + Date.now());
  for (let i = 0; i <= serverAnn; i++) {
    await seed.storage.putAnnotation({ id: `p84-${Date.now()}-${i}`, bookId: 'p84book', text: '旧标注', cfi: 'c', color: 'yellow', ts: 1 });
  }
  /* 关键：关掉 seed 实例的 IDB 连接，否则后面 deleteDatabase 会被自己 onblocked */
  await seed.storage.closeIdb();

  /* ② 不是 server 模式 → 拒绝 */
  const r1 = await inspectLegacy();
  check('legacy-db-visible', r1.dbs.some(d => d.name === 'my-workbench' && d.total >= 1), j(r1.dbs));
  check('idb-mode-not-safe', r1.safe === false, j(r1));
  check('idb-mode-reason', String(r1.reason).includes('浏览器本地库'), r1.reason);

  /* ③ 切 server，服务端少一条 → 报缺口 */
  localStorage.setItem('mw.data.mode', 'server');
  const r2 = await inspectLegacy();
  check('shortfall-detected', r2.safe === false, j(r2));
  check('shortfall-lists-store', r2.shortfall.some(s => s.store === 'annotations' && s.idb === serverAnn + 1 && s.server === serverAnn), j(r2.shortfall));
  check('shortfall-reason', String(r2.reason).includes('服务端数据不完整'), r2.reason);

  /* ④ 服务端补一条 → 允许释放 */
  await api('PUT', '/library/annotations/' + EXTRA_ID, { id: EXTRA_ID, bookId: 'p84book', text: '补齐', cfi: 'c', color: 'yellow', ts: 1 });
  const r3 = await inspectLegacy();
  check('safe-after-server-covered', r3.safe === true, j(r3));

  /* ⑤ 遗留 key 要删，仍在用的 key 要留 */
  localStorage.setItem('mw.settings', '{"theme":"old"}');
  localStorage.setItem('mw.shell', '{"theme":"keepme"}');

  const rr = await releaseLegacy();
  check('release-returns-backup', /^backups\/.*\.zip$/.test(rr.backup || ''), j(rr.backup));
  check('release-deleted-ok', rr.deleted.every(d => d.ok !== false), j(rr.deleted));
  check('legacy-key-removed', localStorage.getItem('mw.settings') === null);
  check('legacy-mark-removed', localStorage.getItem('mw.settings.migrated') === null);
  check('live-key-kept', localStorage.getItem('mw.shell') === '{"theme":"keepme"}', localStorage.getItem('mw.shell'));

  /* ⑥ 再 inspect：没有旧库，safe=true */
  const r4 = await inspectLegacy();
  check('after-release-no-dbs', r4.dbs.length === 0, j(r4.dbs));
  check('after-release-safe', r4.safe === true, j(r4));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  await api('DELETE', '/library/annotations/' + EXTRA_ID).catch(() => {});
  window.__probeDone = true;
}
