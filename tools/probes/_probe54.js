/* 探针 54：排版「尊重原书」语义验证（方案 A）
   验收点：
     ① 书自己声明 text-indent:2em 时，兜底值（indent=0）不能盖掉它 → 仍是 2em
     ② 书没声明缩进的段落，才用兜底值 → indent 设置生效
     ③ 书的字号链（.calibre 0.875em → .calibre2 1.14286em）保留，但整体随 html 字号缩放
     ④ 标题（书里 text-indent:0）不被兜底值污染
     ⑤ 勾选 overrideLayout 后，兜底值反压书（!important 生效）
     ⑥ 主题色始终强制（深色主题下书的白底黑字不能漏出来）

   用 assets/_typeset-book.epub（自造，仿 calibre 输出：正文缩进写在 class 上、
   字号用 em 链、标题居中且 indent:0）。不用真实版权书，保证任何人 clone 后都能复现。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { readerCSS } from '../../assets/js/views/library/state.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const P = 'p54-';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  const blob = await (await fetch('/assets/_typeset-book.epub')).blob();
  const bookId = P + 'typeset';
  const now = Date.now();
  await storage.putBook({
    id: bookId, hash: 'h-' + bookId, title: '排版测试书', author: '测试', publisher: '', published: '',
    language: 'zh', isbn: '', cover: null, file: new File([blob], 'typeset.epub', { type: 'application/epub+zip' }),
    size: blob.size, addedAt: now, lastOpen: now, progress: 0, lastLoc: null, status: 'unread',
    fav: false, tags: [], group: '', chapters: 6, words: 1000, indexed: false
  });

  const root = $('#app');
  mount(root);
  await wait(300);
  const { enterReader } = await import('../../assets/js/views/library/reader.js');
  await enterReader(root, bookId);
  await wait(2200);

  /* 首页是第 1 节，本身就有正文；保险起见按 href 跳到第 2 节（foliate 没有 nextSection） */
  const toc = state.view?.book?.toc || [];
  const target = toc.find(t => /第 2 节/.test(t.label || '')) || toc[0];
  if (target?.href) {
    try { await state.view.goTo(target.href); } catch (e) { log('GOTO-ERR=' + e.message); }
    await wait(1600);
  }

  const doc = () => state.view?.renderer?.getContents?.()[0]?.doc;
  const cs = (el) => doc().defaultView.getComputedStyle(el);
  const ps = () => Array.from(doc().querySelectorAll('p')).filter(p => (p.textContent || '').length > 30);

  check('doc-ready', !!doc());
  if (!doc()) throw new Error('no doc');

  /* ---------- ① 书声明了缩进 → 兜底值不能盖掉 ---------- */
  const p0 = ps()[0];
  check('para-found', !!p0);
  const indentA = parseFloat(cs(p0).textIndent);
  const fsA = parseFloat(cs(p0).fontSize);
  log('DEFAULT-MODE indent=' + indentA + ' fs=' + fsA + ' ratio=' + (indentA / fsA).toFixed(2));
  check('book-indent-wins', Math.abs(indentA / fsA - 2) < 0.3, (indentA / fsA).toFixed(2));

  /* 把兜底值改成 0，书仍应是 2em（证明兜底没压过书） */
  const keepIndent = state.layout.indent;
  state.layout.indent = 0;
  const { applyAppearance } = await import('../../assets/js/views/library/state.js');
  await applyAppearance();
  await wait(400);
  const indentB = parseFloat(cs(p0).textIndent);
  log('FALLBACK0 indent=' + indentB + ' ratio=' + (indentB / fsA).toFixed(2));
  check('fallback-does-not-override-book', Math.abs(indentB / fsA - 2) < 0.3, (indentB / fsA).toFixed(2));

  /* 兜底值改成 4，书仍是 2em */
  state.layout.indent = 4;
  await applyAppearance();
  await wait(400);
  const indentC = parseFloat(cs(p0).textIndent);
  log('FALLBACK4 indent=' + indentC + ' ratio=' + (indentC / fsA).toFixed(2));
  check('fallback4-still-book', Math.abs(indentC / fsA - 2) < 0.3, (indentC / fsA).toFixed(2));

  /* ---------- ④ 标题不被污染 ---------- */
  const h = doc().querySelector('h2');
  if (h) {
    const hi = parseFloat(cs(h).textIndent);
    log('H2-INDENT=' + hi);
    check('heading-clean', hi === 0, hi);
    check('heading-centered', cs(h).textAlign === 'center', cs(h).textAlign);
  }

  /* ---------- ③ 字号链：整体随 html 字号缩放 ---------- */
  const fsBase = parseFloat(cs(p0).fontSize);
  state.layout.fs = 22;
  await applyAppearance();
  await wait(500);
  const fsBig = parseFloat(cs(p0).fontSize);
  log('FS 17→22 : ' + fsBase + ' → ' + fsBig);
  check('font-scales', fsBig > fsBase * 1.1, fsBase + '→' + fsBig);
  state.layout.fs = 17;
  await applyAppearance();
  await wait(500);

  /* ---------- ⑤ overrideLayout 打开后兜底值反压书 ---------- */
  state.layout.indent = 4;
  state.layout.overrideLayout = true;
  await applyAppearance();
  await wait(500);
  const indentD = parseFloat(cs(p0).textIndent);
  const fsD = parseFloat(cs(p0).fontSize);
  log('OVERRIDE indent=' + indentD + ' ratio=' + (indentD / fsD).toFixed(2));
  check('override-beats-book', Math.abs(indentD / fsD - 4) < 0.4, (indentD / fsD).toFixed(2));

  /* 关掉，回到尊重原书 */
  state.layout.overrideLayout = false;
  state.layout.indent = keepIndent;
  await applyAppearance();
  await wait(500);
  const indentE = parseFloat(cs(p0).textIndent);
  const fsE = parseFloat(cs(p0).fontSize);
  check('restore-book-mode', Math.abs(indentE / fsE - 2) < 0.3, (indentE / fsE).toFixed(2));

  /* ---------- ⑥ 深色主题下书的白底不能漏出来 ---------- */
  applyTheme('yehang');
  await wait(700);
  const bodyBg = doc().defaultView.getComputedStyle(doc().body).backgroundColor;
  const htmlBg = doc().defaultView.getComputedStyle(doc().documentElement).backgroundColor;
  log('DARK body-bg=' + bodyBg + ' html-bg=' + htmlBg);
  /* 夜航主题背景是深色，绝不能是 rgb(255,255,255) */
  check('dark-not-white', bodyBg !== 'rgb(255, 255, 255)' && htmlBg !== 'rgb(255, 255, 255)', bodyBg + '/' + htmlBg);
  applyTheme('chenwu');

  /* ---------- CSS 文本层自检 ---------- */
  state.layout.overrideLayout = false;
  const cssPlain = readerCSS();
  check('css-no-important-indent', !/text-indent:\s*[^;]*!important/.test(cssPlain), 'plain');
  state.layout.overrideLayout = true;
  const cssForce = readerCSS();
  check('css-has-important-indent', /text-indent:\s*[^;]*!important/.test(cssForce), 'force');
  check('css-bg-always-important', /background:[^;]*!important/.test(cssForce) && /background:[^;]*!important/.test(cssPlain));
  state.layout.overrideLayout = false;

  await storage.deleteBook(bookId);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
