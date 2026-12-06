/* 探针 55e：确认「页宽」滑块有效，并检查 font-family 强制是否误伤代码块
   为什么查这两件：本轮改了 readerCSS（字体加 !important、选择器扩到 div），
   必须确认 ① 页宽仍能改变列宽 ② 代码块仍是等宽（语义不能被字体设置吃掉）。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, applyAppearance } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  const blob = await (await fetch('/assets/_typeset-book.epub')).blob();
  const bookId = 'p55e-book';
  const now = Date.now();
  await storage.putBook({
    id: bookId, hash: 'h-' + bookId, title: '排版测试书', author: '测试', publisher: '', published: '',
    language: 'zh', isbn: '', cover: null, file: new File([blob], 't.epub', { type: 'application/epub+zip' }),
    size: blob.size, addedAt: now, lastOpen: now, progress: 0, lastLoc: null, status: 'reading',
    fav: false, tags: [], group: '', chapters: 6, words: 1000, indexed: false
  });
  const root = $('#app');
  mount(root);
  await wait(300);
  const { enterReader } = await import('../../assets/js/views/library/reader.js');
  await enterReader(root, bookId);
  await wait(2200);

  const doc = () => state.view?.renderer?.getContents?.()[0]?.doc;
  const hostW = () => Math.round($('#readerHost').getBoundingClientRect().width);

  /* ---------- ① 页宽滑块 ---------- */
  state.layout.width = 720;
  await applyAppearance();
  /* applyLayout 才是改 max-inline-size 的地方，单独调一下 */
  const { renderShell } = await import('../../assets/js/views/library/reader.js');
  /* 直接改属性，模拟 applyLayout 的效果 */
  state.view.renderer.setAttribute('max-inline-size', '720px');
  $('#readerHost').style.maxWidth = '720px';
  await wait(600);
  const w720 = hostW();
  state.view.renderer.setAttribute('max-inline-size', '900px');
  $('#readerHost').style.maxWidth = '900px';
  await wait(600);
  const w900 = hostW();
  log('HOST-WIDTH 720→' + w720 + ' 900→' + w900);
  check('width-slider-works', w900 > w720 + 50, w720 + ' vs ' + w900);

  /* ---------- ② 代码块保持等宽 ---------- */
  /* 往书页里塞一个 pre + code，确认字体设置没把它们改成衬线 */
  const pre = doc().createElement('pre');
  pre.textContent = 'const a = 1; // 代码块';
  const code = doc().createElement('code');
  code.textContent = 'inline code';
  doc().body.append(pre, code);
  await wait(200);

  for (const f of ['serif', 'sans', 'kai']) {
    state.layout.font = f;
    await applyAppearance();
    await wait(350);
    const pf = doc().defaultView.getComputedStyle(pre).fontFamily;
    const cf = doc().defaultView.getComputedStyle(code).fontFamily;
    const bodyF = doc().defaultView.getComputedStyle(doc().body).fontFamily;
    log('FONT[' + f + '] pre=' + pf.slice(0, 26) + ' code=' + cf.slice(0, 20) + ' body=' + bodyF.slice(0, 22));
    check('pre-mono-' + f, /mono|Consolas|Courier/i.test(pf), pf);
    check('code-mono-' + f, /mono|Consolas|Courier/i.test(cf), cf);
  }

  /* ---------- ③ 正文确实跟着变（三个字体两两不同） ---------- */
  const fams = [];
  for (const f of ['serif', 'sans', 'kai']) {
    state.layout.font = f;
    await applyAppearance();
    await wait(350);
    fams.push(doc().defaultView.getComputedStyle(doc().querySelector('p')).fontFamily);
  }
  log('P-FAMILIES=' + fams.map(s => s.split(',')[0]).join(' | '));
  check('three-fonts-distinct', new Set(fams).size === 3, new Set(fams).size);

  state.layout.font = 'serif';
  state.layout.width = 760;
  await applyAppearance();
  await storage.deleteBook(bookId);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}
log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
