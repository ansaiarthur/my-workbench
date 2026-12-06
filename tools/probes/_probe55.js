/* 探针 55：目录交互三问（用户 2026-12-06 反馈）
   ① 子标题被截断 → 悬停要能看到完整标题
   ② 正在读某子章节时，它的父章节收不起来；「第1章/第2章」展开时上级也收不起来
      —— 怀疑是 renderLeftBody 每次重绘都调 expandTocAncestors 把用户的手动折叠顶回来
   ③ 切换字体后正文字体没变化 —— 先测出到底有没有变、卡在哪一层

   用 assets/_typeset-book.epub（三级嵌套，层级形状与《漫步华尔街》一致）。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, applyAppearance } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const P = 'p55-';
const labels = () => $$('#leftBody .toc-item').map(el => (el.dataset.label || '').trim());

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
  await wait(2000);

  state.leftTab = 'toc'; state.leftMode = 'open';
  await wait(500);

  /* ================= ① 悬停显示完整标题 ================= */
  const rows = $$('#leftBody .toc-item');
  check('rows-rendered', rows.length === 6, rows.length);
  /* 测试书里 1.2 用了超长标题（仿《漫步华尔街》那种长小节名），
     先确认它在 240px 左栏里确实被截断了 —— 这是「需要悬停」的前提 */
  const longRow = rows.find(el => (el.dataset.label || '').includes('技术分析与基本面分析的本质区别'));
  check('long-label-row-exists', !!longRow, rows.map(r => r.dataset.label).join(' / '));
  if (longRow) {
    const lab = longRow.querySelector('.toc-label');
    const truncated = lab.scrollWidth > lab.clientWidth + 1;
    log('TRUNCATED=' + truncated + ' scrollW=' + lab.scrollWidth + ' clientW=' + lab.clientWidth
      + ' labelLen=' + (longRow.dataset.label || '').length);
    check('label-truncates', truncated, 'scrollW=' + lab.scrollWidth + ' clientW=' + lab.clientWidth);
    /* 核心断言：截断的那一行，title 必须是完整原文 */
    const t = longRow.getAttribute('title') || '';
    log('LONG-TITLE=' + t);
    check('truncated-row-title-is-full', t === longRow.dataset.label, t.length + ' vs ' + (longRow.dataset.label || '').length);
    check('title-longer-than-visible', t.length > 20, t.length);
  }

  /* title 必须逐行等于 label —— 原生 title 由浏览器负责显示，
     只要属性值正确，悬停就能看到完整标题（无法在探针里模拟原生浮层） */
  const rowEls = $$('#leftBody .toc-item');
  const titleMismatch = rowEls.filter(el => {
    const label = (el.querySelector('.toc-label')?.textContent || '').trim();
    return (el.getAttribute('title') || '') !== label;
  });
  log('TITLE-CHECK ' + (rowEls.length - titleMismatch.length) + '/' + rowEls.length + ' 行 title==label');
  check('every-row-has-title', titleMismatch.length === 0,
    titleMismatch.map(e => e.dataset.label).join(','));
  check('title-not-empty', rowEls.every(el => (el.getAttribute('title') || '').length > 0), 'empty-title');

  /* ================= ② 读子章节时父章节仍可收起 ================= */
  /* 先跳到「1.1 小节甲」（深度 2，祖先链：第一部分 → 第1章） */
  const toc = state.view?.book?.toc || [];
  const leaf = (function find(items) {
    for (const it of items || []) {
      if (/1\.1 小节甲/.test(it.label || '')) return it;
      const r = it.subitems ? find(it.subitems) : null;
      if (r) return r;
    }
    return null;
  })(toc);
  check('leaf-found', !!leaf, leaf?.label);
  if (leaf?.href) {
    try { await state.view.goTo(leaf.href); } catch (e) { log('GOTO-ERR=' + e.message); }
    await wait(1600);
  }
  state.leftTab = 'toc';
  await wait(400);
  log('AT-LEAF=[' + labels().join(' | ') + ']');
  /* 此时祖先应已自动展开：6 行全在 */
  check('ancestors-auto-expanded', labels().length === 6, labels().length);
  check('active-is-leaf', ($$('#leftBody .toc-item.on')[0]?.dataset.label || '').includes('1.1'), $$('#leftBody .toc-item.on')[0]?.dataset.label);

  /* 现在手动收起「第一部分」（它是当前章节的祖先） */
  const carets = $$('#leftBody .toc-caret:not(.ghost)');
  log('CARETS=' + carets.length);
  const firstCaret = carets[0];   // 第一个三角 = 第一部分
  check('caret-for-part1', !!firstCaret);
  if (firstCaret) {
    firstCaret.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(400);
    const after = labels();
    log('AFTER-COLLAPSE=[' + after.join(' | ') + ']');
    /* 收起后只应剩「前言 / 第一部分 / 第二部分」 */
    check('parent-collapsible-while-reading', after.length === 3, after.length);
    check('collapsed-keeps-part1', after[1] === '第一部分 基础', after[1]);

    /* 再点一次应展开回来 */
    const c2 = $$('#leftBody .toc-caret:not(.ghost)')[0];
    c2?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(400);
    check('reexpand-works', labels().length === 6, labels().length);
  }

  /* ================= ③ 字体切换 ================= */
  const doc = () => state.view?.renderer?.getContents?.()[0]?.doc;
  const p0 = doc()?.querySelector('p');
  check('doc-ready', !!doc());
  if (p0) {
    const famOf = () => doc().defaultView.getComputedStyle(p0).fontFamily;
    const bodyFamOf = () => doc().defaultView.getComputedStyle(doc().body).fontFamily;

    state.layout.font = 'serif';
    await applyAppearance();
    await wait(400);
    const fSerif = famOf(), bSerif = bodyFamOf();
    log('SERIF p=' + fSerif + ' body=' + bSerif);

    state.layout.font = 'mono';
    await applyAppearance();
    await wait(400);
    const fMono = famOf(), bMono = bodyFamOf();
    log('MONO  p=' + fMono + ' body=' + bMono);

    check('font-family-changed-on-body', bSerif !== bMono, bSerif + ' vs ' + bMono);
    check('font-family-changed-on-p', fSerif !== fMono, fSerif + ' vs ' + fMono);
    check('mono-actually-mono', /mono/i.test(fMono), fMono);

    /* 书里是否给 p / body 写了 font-family（若有，元素选择器会被压过） */
    let bookFontRules = [];
    try {
      for (const s of Array.from(doc().styleSheets || [])) {
        let list = [];
        try { list = Array.from(s.cssRules || []); } catch { continue; }
        for (const r of list) {
          if (r.style && r.style.fontFamily) bookFontRules.push(r.selectorText + ' → ' + r.style.fontFamily);
        }
      }
    } catch {}
    log('BOOK-FONT-RULES=' + (bookFontRules.length ? bookFontRules.join(' ;; ') : 'none'));

    state.layout.font = 'serif';
    await applyAppearance();
  }

  await storage.deleteBook(bookId);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
