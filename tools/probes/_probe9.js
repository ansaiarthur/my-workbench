/* 探针 9：长章节下滚动模式与位置保持（判定「切模式掉章首」是真丢还是章节太短） */
import { mount, importFiles } from '../../assets/js/views/library/index.js';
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
  for (let i = 0; i < 4 && !books.length; i++) { await wait(2000); books = await data.books(); }
  log('books=' + books.length);
  const hasLong = books.some(b => /长章/.test(b.title));
  if (!hasLong) {
    const t = await (await fetch('/assets/_long-book.epub')).blob();
    await importFiles([new File([t], '长章测试书.epub', { type: 'application/epub+zip' })]);
    await wait(12000);
    books = await data.books();
  }
  log('seeded=' + books.map(b => b.title).join(','));
} catch (e) {
  log('ERR=' + (e && e.message));
}
