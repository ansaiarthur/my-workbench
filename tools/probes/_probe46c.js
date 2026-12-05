/* 探针 46c：为「看原文」截图造数据 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { companionState } from '../../assets/js/views/library/study/companion.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const MOCK = 'http://127.0.0.1:8762';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  const theme = new URLSearchParams(location.search).get('_theme') || 'chenwu';
  settings.save({
    theme,
    linkMode: 'direct',
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'companion-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 },
    layout: { columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme(theme);
  mount(document.getElementById('app'));
  await wait(2200);

  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '定位演示.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe46c-demo', title: '定位演示书', author: '示例', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  const compTab = Array.from(document.querySelectorAll('#rightPane .pane-tab')).find(e => e.textContent.trim() === '陪读');
  compTab?.click();
  await wait(800);

  const uiMod = await import('../../assets/js/views/library/companionUI.js');
  await uiMod.runCompanion({ bookId: rec.id, chapterIndex: 0, chapterTitle: '第一章', bookTitle: '定位演示书', count: 3 });
  for (let i = 0; i < 20; i++) {
    await wait(500);
    if (companionState.phase === 'awaiting') break;
  }
  window.__phase = companionState.phase;
  window.__cfis = (companionState.questions || []).map(q => q.cfi);

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  window.__phase = 'error:' + (e && e.message);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
