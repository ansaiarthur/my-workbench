/* 探针 53：排版与目录问题诊断（只诊断，不改代码）
   目的：把用户报的两个问题变成可复现的断言，而不是靠肉眼猜。

   问题 A「目录做的不完整」
     reader.js 的 renderLeftBody 用「先列本层全部、再列下一层全部」的拼法，
     不是深度优先。真实书的 NCX 子项挂在父项内部，于是顺序会错成
     前言 → 第一部分 → 第二部分 → 第1章 → 1.1 → 1.2。
     断言：TOC 渲染出的标签序列必须与 NCX 的文档序一致。

   问题 B「正文没有首行缩进」
     readerCSS() 只设了 p/li/dd/blockquote 的 line-height/margin，
     没设 text-indent。书的缩进写在 .calibre2 这类 class 上，
     主题 CSS 里 p { margin-bottom } 之类的规则不会覆盖它 —— 但 readerCSS
     也没有把 text-indent 统一到用户设置，所以「按 epub 原文排布」这条无从谈起。
     断言：段落计算样式的 text-indent 必须是非 0（书自己声明的 2em 应保留），
           并且标题必须仍然是 0（不能被无差别套上缩进）。

   不依赖模型。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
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

const P = 'p53-';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  /* ---------- 准备：把测试书塞进库 ---------- */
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
  const ok = await enterReader(root, bookId);
  check('enter-reader', ok === true || ok === undefined, ok);
  await wait(1600);

  /* ---------- A：目录结构 ---------- */
  const toc = state.view?.book?.toc || [];
  /* 顶层 3 项：前言 / 第一部分（内含第1章→1.1,1.2）/ 第二部分 */
  check('toc-parsed', toc.length === 3, 'top-level=' + toc.length);
  /* 书的真实层级：前言 / 第一部分(第1章(1.1,1.2)) / 第二部分 */
  const flat = [];
  const flatten = (items, d = 0) => { for (const t of items) { flat.push({ label: t.label, depth: d }); if (t.subitems) flatten(t.subitems, d + 1); } };
  flatten(toc);
  check('toc-flat-count', flat.length === 6, 'flat=' + flat.length + ' [' + flat.map(f => f.label).join(' / ') + ']');
  check('toc-order-1', flat[0]?.label === '前言', flat[0]?.label);
  check('toc-order-2', flat[1]?.label === '第一部分 基础', flat[1]?.label);
  check('toc-order-3', flat[2]?.label === '第1章 入门', flat[2]?.label);
  check('toc-order-4', flat[3]?.label === '1.1 小节甲', flat[3]?.label);
  /* 测试书里 1.2 用的是超长标题（仿真实书的长小节名），断言按前缀匹配即可 —— 
     标题全文由 probe55 专门验证（截断 + title 完整） */
  check('toc-order-5', /^1\.2 /.test(flat[4]?.label || ''), flat[4]?.label);
  check('toc-order-6', flat[5]?.label === '第二部分 进阶', flat[5]?.label);
  check('toc-depth-1', flat[2]?.depth === 1, flat[2]?.depth);
  check('toc-depth-2', flat[3]?.depth === 2, flat[3]?.depth);

  /* 真实渲染出来的顺序 */
  state.leftTab = 'toc';
  state.leftMode = 'open';
  await wait(400);
  const rendered = $$('#leftBody .toc-item').map(el => (el.dataset.label || '').trim());
  log('RENDERED=[' + rendered.join(' | ') + ']');
  check('render-count', rendered.length === 6, rendered.length);
  check('render-order-1', rendered[0] === '前言', rendered[0]);
  check('render-order-2', rendered[1] === '第一部分 基础', rendered[1]);
  check('render-order-3', rendered[2] === '第1章 入门', rendered[2]);
  check('render-order-4', rendered[3] === '1.1 小节甲', rendered[3]);
  check('render-order-5', /^1\.2 /.test(rendered[4] || ''), rendered[4]);
  check('render-order-6', rendered[5] === '第二部分 进阶', rendered[5]);

  /* 缩进层级：depth 越大 padding-left 越大 */
  const pads = $$('#leftBody .toc-item').map(el => parseFloat(el.style.paddingLeft) || 0);
  log('PADS=' + pads.join(','));
  check('indent-increases', pads[2] > pads[1] && pads[3] > pads[2], pads.join(','));

  /* 折叠：点「第一部分」的三角应只隐藏其子树（第1章/1.1/1.2），前言与第二部分仍在 */
  const caret = $$('#leftBody .toc-caret:not(.ghost)')[0];
  check('caret-exists', !!caret);
  if (caret) {
    caret.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(300);
    /* 折叠「第一部分」后：它自身仍显示，只隐藏子树（第1章/1.1/1.2），
       前言与第二部分不受影响 —— 剩 3 行而不是 2 行 */
    const afterFold = $$('#leftBody .toc-item').map(el => (el.dataset.label || '').trim());
    log('AFTER-FOLD=[' + afterFold.join(' | ') + ']');
    check('fold-hides-children', afterFold.length === 3, afterFold.length);
    check('fold-keeps-siblings',
      afterFold[0] === '前言' && afterFold[1] === '第一部分 基础' && afterFold[2] === '第二部分 进阶',
      afterFold.join(','));
    /* 再点一次展开回来 */
    const caret2 = $$('#leftBody .toc-caret:not(.ghost)')[0];
    caret2?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(300);
    check('unfold-restores', $$('#leftBody .toc-item').length === 6, $$('#leftBody .toc-item').length);
  }

  /* ---------- B：首行缩进 ---------- */
  const doc = state.view?.renderer?.getContents?.()[0]?.doc;
  check('doc-ready', !!doc);
  if (doc) {
    /* 诊断：书自带的样式表到底有没有进来 */
    const sheets = Array.from(doc.styleSheets || []);
    log('SHEETS=' + sheets.length);
    for (const s of sheets) {
      let n = -1;
      try { n = s.cssRules.length; } catch { n = -2; }
      log('SHEET[' + (s.href ? s.href.slice(-28) : 'inline') + '] rules=' + n);
    }
    /* 直接问：哪条规则命中了 .calibre2 的 text-indent */
    try {
      const rules = [];
      for (const s of sheets) {
        let list = [];
        try { list = Array.from(s.cssRules || []); } catch { continue; }
        for (const r of list) {
          if (r.selectorText && /calibre2/.test(r.selectorText)) rules.push(r.selectorText + ' {' + r.style.cssText + '}');
        }
      }
      log('MATCH-RULES=' + (rules.length ? rules.join(' ;; ') : 'none'));
    } catch (e) { log('RULE-ERR=' + e.message); }
    /* 段落实际 class 列表，确认选择器能对上 */
    const p0 = doc.querySelector('p');
    log('P0-CLASS=' + (p0?.className || '(none)') + ' TAG=' + (p0?.tagName));
    /* 书的 <link rel=stylesheet> 还在不在？href 解析成了什么？ */
    const links = Array.from(doc.querySelectorAll('link'));
    log('LINKS=' + links.length + ' :: ' + links.map(l => l.getAttribute('rel') + '=' + l.getAttribute('href')).join(' , '));
    const styles = Array.from(doc.querySelectorAll('style'));
    log('STYLE-TAGS=' + styles.length + ' lens=' + styles.map(s => (s.textContent || '').length).join(','));
    log('DOC-URL=' + (doc.URL || '(none)'));
    /* 标题字号：书里声明 1.42857em，若没生效说明书 CSS 整体缺失 */
    const h0 = doc.querySelector('h2');
    if (h0) {
      const hc = doc.defaultView.getComputedStyle(h0);
      log('H2-FONTSIZE=' + hc.fontSize + ' WEIGHT=' + hc.fontWeight + ' ALIGN=' + hc.textAlign);
    }
  }
  if (doc) {
    const ps = Array.from(doc.querySelectorAll('p.calibre2'));
    check('para-count', ps.length >= 2, ps.length);
    const indents = ps.map(p => doc.defaultView.getComputedStyle(p).textIndent);
    log('P-INDENT=[' + indents.join(',') + ']');
    /* 书的 CSS 写了 text-indent:2em；字号 17px 时应约 34px */
    check('para-indent-nonzero', indents.every(v => v && parseFloat(v) > 0), indents.join(','));
    const first = ps[0];
    if (first) {
      const px = parseFloat(doc.defaultView.getComputedStyle(first).textIndent);
      const fs = parseFloat(doc.defaultView.getComputedStyle(first).fontSize);
      log('INDENT-PX=' + px + ' FONT-PX=' + fs + ' RATIO=' + (px / fs).toFixed(2));
      /* 2em 应约等于 2 倍字号 */
      check('para-indent-2em', Math.abs(px / fs - 2) < 0.25, (px / fs).toFixed(2));
    }
    /* 标题不能被套上缩进 */
    const h = doc.querySelector('h2.calibre1');
    if (h) {
      const hi = doc.defaultView.getComputedStyle(h).textIndent;
      log('H2-INDENT=' + hi);
      check('heading-no-indent', parseFloat(hi) === 0, hi);
    }
    /* 书自带字号 1.14286em 是否被主题覆盖（用户抱怨「没按 epub 原文排布」） */
    const p2 = ps[1] || ps[0];
    if (p2) {
      const cs = doc.defaultView.getComputedStyle(p2);
      log('P-FONTSIZE=' + cs.fontSize + ' LINEHEIGHT=' + cs.lineHeight + ' TEXTALIGN=' + cs.textAlign);
      /* 正文基准字号应是用户设置 17px；书声明 1.14286em → 约 19.4px */
      const px = parseFloat(cs.fontSize);
      check('font-size-applied', px > 0, cs.fontSize);
    }
  }

  /* ---------- 收尾 ---------- */
  await storage.deleteBook(bookId);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
