/* 探针 83：字体管理（删除 / 「至少保留一个」/ 恢复默认）
   ────────────────────────────────────────────────────────────────
   为什么只测内置字体：自定义字体要 `new FontFace(name, buf)` + `face.load()`，
   探针里没有真实字体文件，硬造字节会失败。内置字体的删除走的是另一条分支
   （写 fontsHidden 列表），同样覆盖「列表变化 / 持久化 / 数量保护 / 恢复」。
   自定义字体的「删文件 + 删 meta」由 dataApi 的 DELETE 测试与代码审查覆盖。

   本探针在 IndexedDB 模式下跑（探针页默认），不碰服务端 data/。 */
import { fontProvider } from '../../assets/js/lib/fontProvider.js';
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);
const ids = () => fontProvider.list().map(f => f.id);

try {
  await wait(400);

  /* 先清干净：隐藏列表与自定义字体都归零，保证起点确定 */
  await fontProvider.restoreDefaults();
  await storage.putMeta('fonts', []);

  /* ① 初始：4 个内置字体 */
  check('init-count', fontProvider.list().length === 4, j(ids()));
  check('init-has-builtin-flag', fontProvider.list().every(f => f.builtin === true), j(fontProvider.list().map(f => f.builtin)));

  /* ② 删除一个内置字体 */
  await fontProvider.remove('kai');
  check('remove-builtin-gone', !ids().includes('kai'), j(ids()));
  check('remove-builtin-count', ids().length === 3, j(ids()));
  check('hasHidden-true', fontProvider.hasHidden() === true);

  /* ③ 持久化：新模块实例 restore() 后仍然少一个 */
  const fresh = await import('../../assets/js/lib/fontProvider.js?p83=' + Date.now());
  await fresh.fontProvider.restore();
  check('persisted-after-reload', !fresh.fontProvider.list().map(f => f.id).includes('kai'),
    j(fresh.fontProvider.list().map(f => f.id)));
  check('persisted-count', fresh.fontProvider.list().length === 3, fresh.fontProvider.list().length);

  /* ④ 数量保护：删到只剩 1 个后必须拒绝 */
  await fontProvider.remove('serif');
  await fontProvider.remove('sans');
  check('down-to-one', ids().length === 1, j(ids()));
  let blocked = '';
  try { await fontProvider.remove('mono'); } catch (e) { blocked = e.message; }
  check('guard-blocks-last-font', blocked.includes('至少要保留一个字体'), blocked);
  check('guard-keeps-list', ids().length === 1, j(ids()));

  /* ⑤ 恢复默认 */
  await fontProvider.restoreDefaults();
  check('restore-defaults-count', fontProvider.list().length === 4, j(ids()));
  check('restore-defaults-kai-back', ids().includes('kai'), j(ids()));
  check('hasHidden-false', fontProvider.hasHidden() === false);

  /* ⑥ css() 在字体被删后仍有兜底，不会返回 undefined */
  await fontProvider.remove('serif');
  const css = fontProvider.css('serif');
  check('css-fallback-not-undefined', typeof css === 'string' && css.length > 0, String(css));
  await fontProvider.restoreDefaults();

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
