/* 探针 5：排版与模式（HANDOFF 第 4 节步 3）· 单会话版（不依赖跨 run 磁盘持久）
   验收：调字号后位置保持；分页↔滚动；退出重进恢复位置与参数；按书优先于全局默认。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const frac = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');
const bodyFs = () => {
  try {
    const c = state.view.renderer.getContents()[0];
    return c ? c.doc.defaultView.getComputedStyle(c.doc.body).fontSize : '?';
  } catch (e) { return 'n/a'; }
};
const flow = () => { try { return state.view.renderer.getAttribute('flow'); } catch { return '?'; } };
const cfi = () => (state.lastCfi ? state.lastCfi.slice(0, 34) : 'null');

try {
  mount(document.getElementById('app'));
  await wait(9000);
  let books = await data.books();
  for (let i = 0; i < 4 && !books.length; i++) { await wait(2000); books = await data.books(); }
  log('books=' + books.length);
  if (!books.length) throw new Error('书库为空');
  const bookA = books[0];

  /* 1. 打开书 */
  log('openA=' + await enterReader(document.getElementById('app'), bookA.id));
  await wait(2500);
  log('A0 fs=' + state.layout.fs + ' mode=' + state.layout.mode + ' flow=' + flow() + ' frac=' + frac() + ' cfi=' + cfi());
  log('A0 css=' + bodyFs());

  /* 2. 字号调到 24：位置应保持 */
  document.querySelector('[data-act="appearance"]').click();
  await wait(800);
  const fsInput = document.getElementById('layFs');
  log('appearanceOpen=' + !!fsInput);
  if (fsInput) {
    fsInput.value = '24';
    fsInput.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(2500);
    log('A1 fs=' + state.layout.fs + ' css=' + bodyFs() + ' frac=' + frac() + ' cfi=' + cfi());
    document.querySelector('[data-act="close-modal"]').click();
    await wait(600);
  }

  /* 3. 切滚动模式：位置应保持 */
  document.querySelector('[data-act="mode"]').click();
  await wait(2500);
  log('A2 mode=' + state.layout.mode + ' flow=' + flow() + ' frac=' + frac() + ' cfi=' + cfi());

  /* 4. 退出 → 改全局默认（模拟另一本书/新默认）→ 重进，书自己的参数应优先 */
  document.querySelector('[data-act="back"]').click();
  await wait(1500);
  log('back=' + state.screen);
  settings.save({ layout: { ...settings.get().layout, fs: 18, mode: 'paginated' } });
  log('globalNow=' + settings.get().layout.fs + '/' + settings.get().layout.mode);
  log('openA2=' + await enterReader(document.getElementById('app'), bookA.id));
  await wait(3000);
  log('A3 fs=' + state.layout.fs + ' mode=' + state.layout.mode + ' frac=' + frac() + ' cfi=' + cfi() + ' ch=' + state.chapter);
  const saved = await data.book(bookA.id);
  log('bookRec=' + (saved?.layout?.fs ?? '无') + '/' + (saved?.layout?.mode ?? '无') + ' lastLoc=' + (saved?.lastLoc ? '有' : '无'));
} catch (e) {
  log('ERR=' + (e && e.message));
}
