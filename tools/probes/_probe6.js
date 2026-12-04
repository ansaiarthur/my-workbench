/* 探针 6：模式切换位置保持 —— 在书中间（45%）切换，比较章节与 book-level 进度 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const snap = tag => log(tag + ' sec=' + state.sectionIndex + ' frac=' + (state.fraction != null ? state.fraction.toFixed(3) : 'null') + ' mode=' + state.layout.mode + ' cfi=' + (state.lastCfi || '').slice(0, 26));

try {
  mount(document.getElementById('app'));
  await wait(9000);
  let books = await data.books();
  for (let i = 0; i < 4 && !books.length; i++) { await wait(2000); books = await data.books(); }
  log('books=' + books.length);
  if (!books.length) throw new Error('空书库');
  await enterReader(document.getElementById('app'), books[0].id);
  await wait(2500);

  /* 跳到书中部 45% 作为基准 */
  await state.view.goToFraction(0.45);
  await wait(1500);
  snap('base');

  /* UI 按钮切到滚动 */
  document.querySelector('[data-act="mode"]').click();
  await wait(3000);
  snap('toScroll');

  /* 再切回分页 */
  document.querySelector('[data-act="mode"]').click();
  await wait(3000);
  snap('toPage');
} catch (e) {
  log('ERR=' + (e && e.message));
}
