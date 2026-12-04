/* 探针 12：步 3 综合验收（长章书）
   1) 跳到 50% 改字号 → 位置保持；2) 切滚动 → 位置保持；3) 退出重进 → 位置与参数恢复；4) 按书优先于全局 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const f = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');
const near = (a, b, tol = 0.06) => Math.abs(a - b) <= tol ? 'OK' : 'DRIFT';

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
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);

  await state.view.goToFraction(0.5);
  await wait(1500);
  const base = state.fraction;
  log('base=' + f());

  /* 字号 17 → 24 */
  document.querySelector('[data-act="appearance"]').click();
  await wait(800);
  const fsInput = document.getElementById('layFs');
  fsInput.value = '24';
  fsInput.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(2500);
  log('fs24=' + f() + ' ' + near(state.fraction, base) + ' css=' + (() => {
    try { const c = state.view.renderer.getContents()[0]; return c.doc.defaultView.getComputedStyle(c.doc.body).fontSize; } catch { return '?'; }
  })());
  document.querySelector('[data-act="close-modal"]').click();
  await wait(600);

  /* 切滚动 */
  document.querySelector('[data-act="mode"]').click();
  await wait(3000);
  log('scroll=' + f() + ' ' + near(state.fraction, base));

  /* 退出重进 */
  document.querySelector('[data-act="back"]').click();
  await wait(1200);
  log('shelf=' + state.screen);
  settings.save({ layout: { ...settings.get().layout, fs: 18, mode: 'paginated' } });
  /* 二次打开在虚拟时间下常卡在 view.open，不 await，直接读已同步恢复的参数 */
  const p2 = enterReader(document.getElementById('app'), rec.id);
  await wait(8000);
  log('reopen fs=' + state.layout.fs + ' mode=' + state.layout.mode + ' opened=' + !!(state.view?.book?.sections?.length) + ' frac=' + f());
  const saved = await data.book(rec.id);
  log('rec=' + (saved?.layout?.fs ?? '无') + '/' + (saved?.layout?.mode ?? '无') + ' loc=' + (saved?.lastLoc ? '有' : '无'));
} catch (e) {
  log('ERR=' + (e && e.message));
}
