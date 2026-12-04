/* 探针 27：大书导入性能（2000 章 / 1.77MB）—— 导入 + 建索引耗时、事件循环最大停顿
   真实时间，CDP 跑。注：50MB 全量因环境内存/时间风险未测，SELF-TEST 如实记录。 */
import { mount, importFiles } from '../../assets/js/views/library/index.js';
import { data } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));

try {
  mount(document.getElementById('app'));
  await wait(2500);
  const blob = await (await fetch('/assets/_big-book.epub')).blob();
  const file = new File([blob], '大红书.epub', { type: 'application/epub+zip' });
  log('file=' + (file.size / 1048576).toFixed(2) + 'MB');

  /* 事件循环停顿监测：每 50ms 打点，记录最大间隔 */
  let maxGap = 0, last = Date.now();
  const probe = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 50);

  const t0 = performance.now();
  await importFiles([file]);
  const tAdded = performance.now() - t0;
  /* 等 enrich 建完索引（book.indexed === true） */
  let book = null, waited = 0;
  while (waited < 240000) {
    const books = await data.books();
    book = books.find(b => /大红书/.test(b.title)) || books[0];
    if (book?.indexed) break;
    await wait(1000); waited += 1000;
  }
  const tAll = performance.now() - t0;
  clearInterval(probe);
  const chunks = book ? (await storage.listChunks(book.id)).length : 0;
  log('added=' + Math.round(tAdded / 1000) + 's indexed=' + Math.round(tAll / 1000) + 's chunks=' + chunks + ' chapters=' + (book?.chapters || 0) + ' words=' + (book?.words || 0));
  log('maxGap=' + maxGap + 'ms');
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
