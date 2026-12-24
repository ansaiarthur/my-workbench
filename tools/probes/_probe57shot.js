/* 截图场景：左栏可拖 + 页宽百分比 + 数值实时显示
   用法：node tools/shots/cdp-panel-shot.js [outPrefix] */
import { mount } from '../../assets/js/views/library/index.js';
import { state, applyAppearance } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);

(async () => {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  const blob = await (await fetch('/assets/_typeset-book.epub')).blob();
  const bookId = 'shot-panel';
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
  const { enterReader, reflowWidth } = await import('../../assets/js/views/library/reader.js');
  await enterReader(root, bookId);
  await wait(2200);
  state.leftTab = 'toc'; state.leftMode = 'open';
  state.layout.widthMode = 'pct'; state.layout.widthPct = 100;
  await applyAppearance();
  await wait(600);

  window.__setScene = async (name) => {
    if (name === '1-left-drag') {
      /* 把左栏拉宽到 330，正文应自动收窄（pct 模式） */
      state.ui.leftWidth = 330;
      const c = $('#readerCols');
      c.style.setProperty('--left-w', '330px');
      reflowWidth();
      await wait(900);
    } else if (name === '2-panel-values') {
      /* 打开排版面板，把字号拖到 22，让实时数值可见 */
      document.querySelector('[data-act="appearance"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(600);
      const fs = $('#layFs');
      if (fs) { fs.value = '22'; fs.dispatchEvent(new Event('input', { bubbles: true })); }
      const lh = $('#layLh');
      if (lh) { lh.value = '2.1'; lh.dispatchEvent(new Event('input', { bubbles: true })); }
      await wait(700);
    }
  };
  window.__shotReady = true;
})();
