/* 探针 19：书内/全库搜索 UI 链路（用构造 chunks 避开「同会话 makeBook 后再 open 必挂」）
   真实索引正确性由探针 18 的直连 search() 验证。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { storage } from '../../assets/js/lib/storage.js';
import { search } from '../../assets/js/views/library/search.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const toasts = [];
new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('toast')) toasts.push(n.textContent); }).observe(document.getElementById('toastWrap'), { childList: true });
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && (e.reason.message || e.reason))); document.getElementById('out').textContent = out.join(' | '); });
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && (e.reason.message || e.reason))); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const f = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');
const tok = t => { const s = t.replace(/[\s\p{P}\p{S}]+/gu, ''); const set = new Set(); for (let i = 0; i < s.length; i++) { set.add(s[i]); if (i + 1 < s.length) set.add(s.slice(i, i + 2)); } return Array.from(set).slice(0, 160); };

try {
  mount(document.getElementById('app'));
  await wait(4000);
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: true
  };
  await data.saveBook(rec);

  /* 构造 15 个索引块，href 用真实章节 id（打开后取 sections[0].id 校准） */
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);
  const secId = state.view?.book?.sections?.[0]?.id || 'OEBPS/ch1.xhtml';
  log('secId=' + secId);
  const chunks = Array.from({ length: 15 }, (_, i) => {
    const text = `阅读长文本时第 ${i + 1} 块：滚动模式应该让整章内容连续展开。这是一段用于搜索验证的文字。`;
    return { index: i, bookId: rec.id, chapter: '第一章 长章', chapterIndex: 0, href: secId, cfi: '', text, tokens: tok(text), vector: null };
  });
  await storage.putChunks(rec.id, chunks);
  log('chunks=' + (await storage.listChunks(rec.id)).length);
  const direct = await search('阅读', 'book', rec.id);
  log('direct=' + direct.length + ' scope=' + state.searchScope + ' bid=' + (state.bookId === rec.id));

  /* 书内搜索 UI
     三栏布局后左栏是「常驻图标条 + 滑出面板」：图标用 data-act="rail"，
     面板里的 Tab 才是 data-act="tab"。这个探针原先按旧结构点 [data-act="tab"]，
     三栏改版（_probe35）后就一直找不到元素，属于探针未跟上、不是功能回归。 */
  document.querySelector('#leftRail [data-act="rail"][data-tab="search"]')?.click();
  await wait(900);
  const inp = document.getElementById('searchInput');
  log('searchTab=' + !!inp);
  /* 明确报出「面板没开」而不是让下面的 inp.value 抛一个看不出所以然的空引用错误 */
  if (!inp) throw new Error('左栏搜索面板未打开：找不到 #searchInput');
  inp.value = '阅读';
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  for (let i = 0; i < 8; i++) { await wait(1000); log('poll' + i + '=' + (state.searchResults || []).length); if ((state.searchResults || []).length) break; }
  const pageTxt = () => document.querySelector('#searchResults')?.textContent.match(/第 \d+\/\d+ 页/)?.[0] || '-';
  log('uiResults=' + document.querySelectorAll('#searchResults .sr-item').length +
    ' marks=' + document.querySelectorAll('#searchResults mark').length + ' ' + pageTxt());
  document.querySelector('[data-act="search-page"][data-d="1"]')?.click();
  await wait(500);
  log('page2=' + pageTxt());

  /* 点击直达：先跑到 60%，再点结果应回到章节开头附近 */
  await state.view.goToFraction(0.6);
  await wait(1500);
  const before = f();
  document.querySelector('#searchResults .sr-item')?.click();
  await wait(1500);
  log('jump=' + before + '->' + f() + ' sec=' + state.sectionIndex);

  /* 全库搜索弹窗 */
  window.dispatchEvent(new CustomEvent('wb:global-search'));
  await wait(600);
  const g = document.getElementById('gSearch');
  g.value = '阅读';
  g.dispatchEvent(new Event('input', { bubbles: true }));
  for (let i = 0; i < 8; i++) { await wait(1000); if (document.querySelectorAll('#gResults .sr-item').length) break; }
  log('globalRows=' + document.querySelectorAll('#gResults .sr-item').length +
    ' title=' + (document.querySelector('#gResults')?.textContent.includes('长章测试书') || false));
  await state.view.goToFraction(0.6);
  await wait(1200);
  const allItems = Array.from(document.querySelectorAll('#gResults .sr-item'));
  const item = allItems.find(x => x.dataset.book === state.bookId);
  log('rows=' + allItems.length + ' sameBookRow=' + !!item + ' href=' + (item?.dataset.href || '?').slice(0, 20));
  item?.click();
  await wait(1800);
  log('globalJump frac=' + f() + ' modalClosed=' + !document.getElementById('gSearch') + ' toasts=' + toasts.slice(-2).join(';'));
} catch (e) {
  log('ERR=' + (e && e.message));
}
