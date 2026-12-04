/* 探针 10：长章节滚动与位置保持 —— 只开书不导入（书先用 _probe9 导入） */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const f = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');
const metrics = () => {
  try {
    const c = state.view.renderer.getContents()[0];
    const frame = c.doc.defaultView.frameElement;
    return 'frameH=' + Math.round(frame.clientHeight) + ' docH=' + Math.round(c.doc.documentElement.scrollHeight) + ' winH=' + Math.round(c.doc.defaultView.innerHeight);
  } catch (e) { return 'n/a'; }
};

try {
  mount(document.getElementById('app'));
  await wait(9000);
  let books = await data.books();
  for (let i = 0; i < 5 && !books.length; i++) { await wait(2000); books = await data.books(); }
  log('books=' + books.length + ':' + books.map(b => b.title).join(','));
  const book = books.find(b => /长章/.test(b.title));
  if (!book) throw new Error('没有长章书，先跑 _probe9');
  await enterReader(document.getElementById('app'), book.id);
  await wait(3000);

  await state.view.goToFraction(0.5);
  await wait(1500);
  log('base=' + f() + ' ' + metrics());

  document.querySelector('[data-act="mode"]').click();
  await wait(3000);
  log('scrolled=' + f() + ' ' + metrics());

  await state.view.goToFraction(0.75);
  await wait(1500);
  log('jump75=' + f());

  document.querySelector('[data-act="mode"]').click();
  await wait(3000);
  log('paginated=' + f());
} catch (e) {
  log('ERR=' + (e && e.message));
}
