/* 截图场景：折叠标记 + 页宽占满
   用法：node tools/shots/cdp-width-shot.js [outPrefix] */
import { mount } from '../../assets/js/views/library/index.js';
import { state, applyAppearance } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

(async () => {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  const blob = await (await fetch('/assets/_typeset-book.epub')).blob();
  const bookId = 'shot-width';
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

  const toc = state.view?.book?.toc || [];
  const findLeaf = (items) => {
    for (const it of items || []) {
      if (/1\.1 小节甲/.test(it.label || '')) return it;
      const r = it.subitems ? findLeaf(it.subitems) : null;
      if (r) return r;
    }
    return null;
  };
  const leaf = findLeaf(toc);
  if (leaf?.href) { try { await state.view.goTo(leaf.href); } catch {} await wait(1600); }
  state.leftTab = 'toc'; state.leftMode = 'open';
  state.layout.fs = 18;
  await applyAppearance();
  await wait(500);

  window.__setScene = async (name) => {
    if (name === '1-holds') {
      /* 展开状态，当前章高亮 */
      const openCaret = $$('#leftBody .toc-caret:not(.ghost)')[0];
      if (openCaret?.classList.contains('open')) openCaret.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(400);
      const c2 = $$('#leftBody .toc-caret:not(.ghost)')[0];
      if (c2 && !c2.classList.contains('open')) c2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
    } else if (name === '2-folded') {
      /* 收起「第一部分」，当前章 1.1 藏在里面，父项应带竖线 */
      const c = $$('#leftBody .toc-caret:not(.ghost)')[0];
      if (c?.classList.contains('open')) c.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
    } else if (name === '3-width-full') {
      state.layout.widthFull = true;
      await applyAppearance();
      $('#readerHost').style.maxWidth = 'none';
      state.view.renderer.setAttribute('max-inline-size', '99999px');
      await wait(900);
    }
  };
  window.__shotReady = true;
})();
