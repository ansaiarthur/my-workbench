/* 探针 26：阅读统计（步 11）—— 前台计时 / 切后台暂停 / 60s 无操作暂停 / 统计页与图表渲染
   真实时间，单个会话约 2.5 分钟；用 tools/cdp-run.js 跑 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const secOf = async () => {
  const rec = await data.meta('stats');
  const v = rec?.value || {};
  return { total: Object.values(v.daily || {}).reduce((a, b) => a + b, 0), book: state.bookId ? (v.perBook?.[state.bookId]?.sec || 0) : 0 };
};
const tap = () => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
const markActivity = async (sec) => { const t0 = Date.now(); while (Date.now() - t0 < sec * 1000) { tap(); await wait(5000); } };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ linkMode: 'proxy', chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key' } });
  mount(document.getElementById('app'));
  await wait(3000);
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0.3, lastLoc: null, status: 'reading', fav: false, tags: [], group: '', chapters: 0, words: 8000, indexed: true
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2000);
  log('reader=' + (state.screen === 'reader'));
  const s0 = await secOf();

  /* 1. 前台 22s（每 5s 模拟一次交互）→ 应累计约 20s */
  await markActivity(22);
  const s1 = await secOf();
  log('fg=' + (s1.book - s0.book) + 's');

  /* 2. 切后台 25s（模拟 document.hidden）→ 不应累计 */
  let hiddenVal = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenVal });
  hiddenVal = true;
  await wait(25000);
  const s2 = await secOf();
  hiddenVal = false;
  tap();
  log('hidden=' + (s2.book - s1.book) + 's');

  /* 3. 80s 无任何操作 → 最多再计约 60s 就应停 */
  await wait(80000);
  const s3 = await secOf();
  log('idle80=' + (s3.book - s2.book) + 's');

  /* 4. 统计页渲染 */
  document.querySelector('[data-act="back"]').click();
  await wait(1200);
  document.querySelector('#libTabs [data-tab="stats"]').click();
  await wait(1500);
  const body = document.getElementById('libBody');
  const txt = body?.textContent || '';
  log('page cards=' + body.querySelectorAll('.stat-card').length +
    ' bars=' + body.querySelectorAll('svg[aria-label="近 7 天阅读时长"] rect').length +
    ' heat=' + body.querySelectorAll('svg[aria-label="近 12 周阅读热力图"] rect').length +
    ' perBook=' + txt.includes('长章测试书') + ' single=' + txt.includes('单本数据') +
    ' covers=' + (txt.includes('本周阅读') && txt.includes('连续阅读')));
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
