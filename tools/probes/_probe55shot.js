/* 截图场景搭建：复用探针 55 的准备流程，暴露 __setScene 供 cdp-toc-shot.js 调用 */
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
  settings.save({ theme: 'chenwu', layout: { ...settings.get().layout, fs: 17, overrideLayout: false } });
  applyTheme('chenwu');

  const blob = await (await fetch('/assets/_typeset-book.epub')).blob();
  const bookId = 'shot-typeset';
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

  /* 跳到 1.1 小节（深度 2），这样父章节处于展开态，便于演示折叠 */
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
  await wait(600);

  window.__setScene = async (name) => {
    if (name === '1-toc') {
      state.layout.font = 'serif'; state.layout.fs = 17;
      await applyAppearance(); await wait(400);
    } else if (name === '2-collapsed') {
      state.layout.font = 'serif'; state.layout.fs = 17;
      await applyAppearance(); await wait(300);
      /* 点「第一部分」的三角收起 */
      const c = $$('#leftBody .toc-caret:not(.ghost)')[0];
      c?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
    } else if (name === '3-font') {
      state.layout.font = 'mono'; state.layout.fs = 19;
      await applyAppearance(); await wait(500);
    }
  };
  window.__shotReady = true;
})();
