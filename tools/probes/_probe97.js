/* 探针 97：重复 enterReader 的监听泄漏回归（阶段 7 优先修复项 2）
   ────────────────────────────────────────────────────────────────
   修复前：events.js 的 bindEvents 每次 enterReader 都用匿名函数 addEventListener：
     window 'resize'、root 'click'、root 'wheel' 只增不减（开 N 次书挂 N 份）。
   修复后：命名 handler + 先 remove 再 add → 多次进入后活跃监听数不增长。
   本探针不依赖 mock-llm：反复 enterReader/leaveReader 3 次，统计活跃监听数。 */
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader, leaveReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + JSON.stringify(x) : '')); } };
async function waitUntil(fn, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(80); }
  return false;
}

const app = document.getElementById('app');
const winResize = new Set();
const appClick = new Set();
const appWheel = new Set();

const origWinAdd = window.addEventListener.bind(window);
const origWinRemove = window.removeEventListener.bind(window);
window.addEventListener = function (type, fn, opts) { if (type === 'resize') winResize.add(fn); return origWinAdd(type, fn, opts); };
window.removeEventListener = function (type, fn, opts) { if (type === 'resize') winResize.delete(fn); return origWinRemove(type, fn, opts); };
const origAppAdd = app.addEventListener.bind(app);
const origAppRemove = app.removeEventListener.bind(app);
app.addEventListener = function (type, fn, opts) {
  if (type === 'click') appClick.add(fn);
  if (type === 'wheel') appWheel.add(fn);
  return origAppAdd(type, fn, opts);
};
app.removeEventListener = function (type, fn, opts) {
  if (type === 'click') appClick.delete(fn);
  if (type === 'wheel') appWheel.delete(fn);
  return origAppRemove(type, fn, opts);
};

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu', linkMode: 'direct' });
  applyTheme('chenwu');

  const now = Date.now();
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '监听泄漏测试.epub', { type: 'application/epub+zip' });
  await data.saveBook({
    id: 'p97-book', hash: 'p97-hash', title: '监听泄漏测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: now, lastOpen: 0, progress: 0, lastLoc: null,
    status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  });
  await wait(300);

  const snap = () => ({ resize: winResize.size, click: appClick.size, wheel: appWheel.size });
  const before = snap();

  const counts = [];
  for (let i = 0; i < 3; i++) {
    await enterReader(app, 'p97-book');
    await waitUntil(() => !document.querySelector('#readerLoading'), 20000);
    await wait(300);
    counts.push(snap());
    leaveReader();
    await wait(300);
  }

  check('L1 第一次 enterReader 后挂了 resize 监听（sanity）', counts[0].resize > before.resize, JSON.stringify({ before, c0: counts[0] }));
  check('L2 第二次 enterReader 后 resize 监听数不增长', counts[1].resize === counts[0].resize, JSON.stringify(counts));
  check('L3 第三次 enterReader 后 resize 监听数不增长', counts[2].resize === counts[0].resize, JSON.stringify(counts));
  check('L4 root click 监听不随进入次数增长', counts[1].click === counts[0].click && counts[2].click === counts[0].click, JSON.stringify(counts));
  check('L5 root wheel 监听不随进入次数增长', counts[1].wheel === counts[0].wheel && counts[2].wheel === counts[0].wheel, JSON.stringify(counts));

  log('COUNTS=' + JSON.stringify({ before, counts }));
  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.addEventListener = origWinAdd;
  window.removeEventListener = origWinRemove;
  app.addEventListener = origAppAdd;
  app.removeEventListener = origAppRemove;
  window.__probeDone = true;
}
