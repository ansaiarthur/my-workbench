/* 探针 28：阅读性能 —— 打开耗时 / 翻页耗时 / 书内搜索首屏 / 10000 条标注加载与笔记面板
   真实时间，CDP 跑 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { search } from '../../assets/js/views/library/search.js';
import { storage } from '../../assets/js/lib/storage.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const now = () => performance.now();
const tok = t => { const s = t.replace(/[\s\p{P}\p{S}]+/gu, ''); const set = new Set(); for (let i = 0; i < s.length; i++) { set.add(s[i]); if (i + 1 < s.length) set.add(s.slice(i, i + 2)); } return Array.from(set).slice(0, 160); };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  mount(document.getElementById('app'));
  await wait(2500);
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: true
  };
  await data.saveBook(rec);

  /* 打开耗时 */
  const t0 = now();
  const ok = await enterReader(document.getElementById('app'), rec.id);
  log('open=' + Math.round(now() - t0) + 'ms ok=' + ok);
  await wait(1200);

  /* 翻页耗时（5 次平均 / 最大） */
  const turns = [];
  for (let i = 0; i < 5; i++) { const t = now(); await state.view.next(); turns.push(now() - t); }
  log('turn avg=' + Math.round(turns.reduce((a, b) => a + b, 0) / turns.length) + 'ms max=' + Math.round(Math.max(...turns)) + 'ms');

  /* 书内搜索：放 2000 块再搜，模拟大书 */
  const chunks = Array.from({ length: 2000 }, (_, i) => {
    const text = `阅读长文本时第 ${i + 1} 块：注意力会随时间衰减，重读变难。`;
    return { index: i, bookId: rec.id, chapter: '第一章 长章', chapterIndex: 0, href: 'OEBPS/ch1.xhtml', cfi: '', text, tokens: tok(text), vector: null };
  });
  await storage.putChunks(rec.id, chunks);
  const t1 = now();
  const rows = await search('阅读', 'book', rec.id);
  const t1a = Math.round(now() - t1);
  const t1b0 = now();
  const rows2 = await search('阅读', 'book', rec.id);
  log('search cold=' + t1a + 'ms warm=' + Math.round(now() - t1b0) + 'ms rows=' + rows.length + '/' + rows2.length);

  /* 10000 条标注 */
  const t2 = now();
  for (let i = 0; i < 10000; i++) {
    await data.saveAnnotation({ id: 'a' + i, bookId: rec.id, cfi: 'epubcfi(/6/2!/4/2/1:' + i + ')', kind: 'highlight', color: 'y', text: '标注样本 ' + i, chapter: '第一章', createdAt: Date.now() });
  }
  const tCreate = now() - t2;
  const t3 = now();
  const list = await data.annotations(rec.id);
  const tList = now() - t3;
  const t3b = now();
  await data.annotations(rec.id);
  const tListWarm = now() - t3b;
  /* 笔记面板渲染 */
  state.leftTab = 'notes';
  const t4 = now();
  await (await import('./js/views/library/reader.js')).renderPanes();
  const tRender = now() - t4;
  const cards = document.querySelectorAll('#leftBody .note-card').length;
  log('anno create=' + Math.round(tCreate) + 'ms list=' + Math.round(tList) + '/warm=' + Math.round(tListWarm) + 'ms n=' + list.length + ' render=' + Math.round(tRender) + 'ms cards=' + cards);
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
