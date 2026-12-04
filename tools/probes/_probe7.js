/* 探针 7：模式切换时序 —— 切后逐秒记录 frac/cfi，并在第 4 秒手动 goToFraction 看是否生效 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const f = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');

try {
  mount(document.getElementById('app'));
  await wait(9000);
  let books = await data.books();
  for (let i = 0; i < 4 && !books.length; i++) { await wait(2000); books = await data.books(); }
  if (!books.length) throw new Error('空书库');
  await enterReader(document.getElementById('app'), books[0].id);
  await wait(2500);
  await state.view.goToFraction(0.45);
  await wait(1200);
  log('base=' + f());
  document.querySelector('[data-act="mode"]').click();
  const t0 = Date.now();
  for (let i = 1; i <= 6; i++) { await wait(700); log('t' + Math.round((Date.now() - t0) / 100) / 10 + 's=' + f()); }
  /* 晚点再手动定位 */
  await state.view.goToFraction(0.45);
  await wait(1200);
  log('manual=' + f());
  await wait(1200);
  log('manual2=' + f());
} catch (e) {
  log('ERR=' + (e && e.message));
}
