/* 探针 15：换字号 / 换模式后标注是否重绘（CFI 准确性的机制验证） */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));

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

  /* 一次高亮 */
  const doc = state.view.renderer.getContents()[0].doc;
  const node = doc.body.querySelectorAll('p')[1].firstChild;
  const r = doc.createRange(); r.setStart(node, 0); r.setEnd(node, 16);
  const sel = doc.defaultView.getSelection(); sel.removeAllRanges(); sel.addRange(r);
  doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  await wait(400);
  document.querySelector('#selBar [data-act="hl"][data-c="g"]')?.click();
  await wait(800);
  log('annos=' + (await data.annotations(state.bookId)).length);

  /* 监听重绘事件 */
  let draws = 0, overlays = 0;
  state.view.addEventListener('draw-annotation', () => draws++);
  state.view.addEventListener('create-overlay', () => overlays++);

  /* 换字号 17→24 */
  document.querySelector('[data-act="appearance"]').click();
  await wait(800);
  const fs = document.getElementById('layFs');
  fs.value = '24'; fs.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(2500);
  log('afterFs draws=' + draws + ' overlays=' + overlays);
  document.querySelector('[data-act="close-modal"]').click();
  await wait(500);

  /* 换模式 */
  document.querySelector('[data-act="mode"]').click();
  await wait(2500);
  log('afterMode draws=' + draws + ' overlays=' + overlays + ' frac=' + (state.fraction != null ? state.fraction.toFixed(3) : 'null'));
} catch (e) {
  log('ERR=' + (e && e.message));
}
