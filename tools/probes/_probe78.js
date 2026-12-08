/* 探针 78：设置迁移到服务端（数据迁移 Stage 2）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 探针页能从首页 HTML 拿到令牌（否则后面所有接口都是 401）
   ② 首次接管：本地有设置、服务端为空 → 上传到服务端并置 mw.data.mode=server
   ③ 换浏览器场景：本地为空、服务端有值 → 从服务端回填
   ④ 本地与服务端冲突 → 本地优先（本地是最近的写缓存）
   ⑤ installSettingsSync 之后改设置 → 防抖推到服务端
   ⑥ 回滚到 mw.data.mode=idb → 不再写服务端
   ⑦ 服务端 settings/shell.json 的 theme 被注入首页 <html data-theme="...">（首屏不闪）

   重要：本探针会真的改服务端设置，所以开头先快照、结尾恢复。
   运行前建议确认没有别的页面正在改设置。 */
import { shellSettings, SETTINGS_SCOPES } from '../../assets/js/lib/settings.js';
import { hydrateSettings, installSettingsSync, settingsMode } from '../../assets/js/lib/settingsSync.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

const MODE_KEY = 'mw.data.mode';
const tok = () => document.querySelector('meta[name="wb-token"]')?.content || '';

async function api(method, path, body) {
  const headers = { 'x-wb-token': tok() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api/data' + path, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

/* 清掉本地四个 store：clear() 同时删 localStorage key 并让内存缓存失效 */
function resetLocal() {
  for (const s of SETTINGS_SCOPES) s.store.clear();
}

const original = {};

try {
  await wait(200);

  /* ① 令牌：探针页没有 meta，从首页 HTML 里抠出来再塞进文档 */
  const homeHtml = await (await fetch('/')).text();
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(homeHtml);
  check('token-from-index', !!m);
  if (m) {
    const meta = document.createElement('meta');
    meta.name = 'wb-token'; meta.content = m[1];
    document.head.appendChild(meta);
  }
  check('token-in-dom', tok().length >= 32, tok().length);

  /* 先快照服务端设置，结尾原样恢复——探针不能把用户真实设置改掉 */
  for (const s of SETTINGS_SCOPES) {
    const r = await api('GET', '/settings/' + s.scope);
    original[s.scope] = r.json || {};
  }
  /* 清空服务端，给测试一个确定起点 */
  for (const s of SETTINGS_SCOPES) await api('PUT', '/settings/' + s.scope, {});

  /* ② 首次接管：本地有值 → 上传 */
  resetLocal();
  localStorage.removeItem(MODE_KEY);
  localStorage.setItem('mw.shell', JSON.stringify({ theme: 'yehang', privacyNoticeShown: true }));
  check('mode-before-hydrate', localStorage.getItem(MODE_KEY) === null, localStorage.getItem(MODE_KEY));
  const r1 = await hydrateSettings();
  check('hydrate-mode-server', r1.mode === 'server', j(r1));
  check('hydrate-uploaded-shell', r1.uploaded >= 1, j(r1));
  const s1 = await api('GET', '/settings/shell');
  check('server-wrote-theme', s1.json?.theme === 'yehang', j(s1.json));

  /* ③ 换浏览器：本地为空、服务端有值 → 回填 */
  resetLocal();
  localStorage.removeItem(MODE_KEY);
  localStorage.setItem(MODE_KEY, 'server');
  const r2 = await hydrateSettings();
  check('hydrate-adopted', r2.adopted >= 1, j(r2));
  check('local-refilled-theme', shellSettings.get().theme === 'yehang', shellSettings.get().theme);
  check('localStorage-refilled', JSON.parse(localStorage.getItem('mw.shell') || '{}').theme === 'yehang',
    localStorage.getItem('mw.shell'));

  /* ④ 冲突：本地有值时不覆盖 */
  await api('PUT', '/settings/shell', { theme: 'moye' });
  shellSettings.clear();            // 清内存缓存 + 删 key，模拟「这个浏览器有自己的本地值」
  localStorage.setItem('mw.shell', JSON.stringify({ theme: 'taimi' }));
  await hydrateSettings();
  check('local-wins-on-conflict', shellSettings.get().theme === 'taimi', shellSettings.get().theme);
  const s2 = await api('GET', '/settings/shell');
  check('server-not-overwritten-by-hydrate', s2.json?.theme === 'moye', j(s2.json));

  /* ⑤ 写透：改设置 → 防抖后到服务端 */
  localStorage.setItem(MODE_KEY, 'server');
  installSettingsSync();
  shellSettings.save({ theme: 'zhuyue' });
  await wait(600);
  const s3 = await api('GET', '/settings/shell');
  check('sync-pushed-theme', s3.json?.theme === 'zhuyue', j(s3.json));

  /* ⑥ 回滚到 idb：不再写服务端 */
  localStorage.setItem(MODE_KEY, 'idb');
  shellSettings.save({ theme: 'xuanzhi' });
  await wait(600);
  const s4 = await api('GET', '/settings/shell');
  check('idb-mode-does-not-push', s4.json?.theme === 'zhuyue', j(s4.json));
  const r3 = await hydrateSettings();
  check('idb-mode-hydrate-skipped', r3.mode === 'idb', j(r3));

  /* ⑦ 首屏主题注入：服务端 theme 要出现在首页 HTML 里 */
  localStorage.setItem(MODE_KEY, 'server');
  await api('PUT', '/settings/shell', { theme: 'shentan' });
  const home2 = await (await fetch('/')).text();
  check('index-injects-theme', /data-theme="shentan"/.test(home2), /data-theme="[^"]*"/.exec(home2)?.[0]);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  /* 恢复快照。恢复失败只记日志，不掩盖测试结论 */
  try {
    for (const s of SETTINGS_SCOPES) await api('PUT', '/settings/' + s.scope, original[s.scope] || {});
  } catch (e) { log('RESTORE_FAIL=' + (e && e.message)); }
  window.__probeDone = true;
}
