/* 探针 8：滚动模式能不能滚 —— iframe 尺寸、内容高度、滚动尝试 */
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
  await wait(1000);
  log('base=' + f());

  document.querySelector('[data-act="mode"]').click();
  await wait(2500);
  const c = state.view.renderer.getContents()[0];
  const frame = c.doc.defaultView.frameElement;
  log('iframe h=' + Math.round(frame.clientHeight) + ' docH=' + c.doc.documentElement.scrollHeight + ' winH=' + c.doc.defaultView.innerHeight);
  log('renderer h=' + Math.round(state.view.renderer.getBoundingClientRect().height));
  /* 尝试在 iframe 内部滚动 */
  c.doc.defaultView.scrollTo(0, 600);
  await wait(800);
  log('afterIframeScroll=' + f() + ' iframeScrollTop=' + Math.round(c.doc.defaultView.scrollY));
  /* 尝试 view.next() */
  await state.view.next();
  await wait(800);
  log('afterNext=' + f());
} catch (e) {
  log('ERR=' + (e && e.message));
}
