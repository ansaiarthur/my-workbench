/* 探针 18：全文搜索（步 6）—— 建索引 / 书内搜索 / 结果分页 / 点击直达 / 全库搜索弹窗 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { buildIndex, search } from '../../assets/js/views/library/search.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const f = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');

try {
  mount(document.getElementById('app'));
  await wait(4000);
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);

  /* 1. 建索引 */
  const r = await buildIndex(rec.id, file);
  log('index chunks=' + r.chunks.length + ' words=' + r.words + ' chapters=' + r.chapters);

  /* 2. 直连检索 */
  const hit = await search('阅读', 'book', rec.id);
  log('search=' + hit.length + ' top=' + (hit[0] ? hit[0].chapter + '/' + hit[0].score : '-') + ' excerpt=' + (hit[0]?.excerpt || '').slice(0, 12));
  const allHit = await search('长章', 'all');
  log('allSearch=' + allHit.length);

  /* 3. 打开阅读器，书内搜索 UI */
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);
  document.querySelector('#leftPane [data-act="tab"][data-tab="search"]')?.click();
  await wait(800);
  const inp = document.getElementById('searchInput');
  log('searchTab=' + !!inp);
  if (inp) {
    inp.value = '阅读';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(1200);
    const items = document.querySelectorAll('#searchResults .sr-item');
    log('uiResults=' + items.length + ' marks=' + document.querySelectorAll('#searchResults mark').length +
      ' page=' + (document.querySelector('#searchResults')?.textContent.match(/第 \d+\/\d+ 页/)?.[0] || '-'));
    const nextBtn = document.querySelector('[data-act="search-page"][data-d="1"]');
    log('hasNext=' + !!nextBtn);
    nextBtn?.click();
    await wait(500);
    log('page2=' + (document.querySelector('#searchResults')?.textContent.match(/第 \d+\/\d+ 页/)?.[0] || '-'));
    /* 点击第一条直达 */
    const before = f();
    document.querySelector('#searchResults .sr-item')?.click();
    await wait(1200);
    log('jump from=' + before + ' to=' + f() + ' sec=' + state.sectionIndex);
  }

  /* 4. 全库搜索弹窗（Ctrl K 的入口事件） */
  window.dispatchEvent(new CustomEvent('wb:global-search'));
  await wait(600);
  const g = document.getElementById('gSearch');
  log('globalModal=' + !!g);
  if (g) {
    g.value = '长章';
    g.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(1200);
    const rows = document.querySelectorAll('#gResults .sr-item');
    log('globalRows=' + rows.length + ' bookTitle=' + (document.querySelector('#gResults')?.textContent.includes('长章测试书') || false));
  }
} catch (e) {
  log('ERR=' + (e && e.message));
}
