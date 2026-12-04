/* 探针 16：点笔记条目跳回标注位置 + 四色高亮取值区分 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data, hlColor } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const f = () => (state.fraction != null ? state.fraction.toFixed(3) : 'null');

function selectPara(i, s, e) {
  const doc = state.view.renderer.getContents()[0].doc;
  const node = doc.body.querySelectorAll('p')[i].firstChild;
  const r = doc.createRange(); r.setStart(node, s); r.setEnd(node, e);
  const sel = doc.defaultView.getSelection(); sel.removeAllRanges(); sel.addRange(r);
  doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}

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

  /* 四色取值应互不相同（来自主题语义变量派生，不写死） */
  log('colors=' + ['y', 'g', 'b', 'r'].map(k => hlColor(k)).join('|'));

  /* 在第 2 段建一条高亮 */
  selectPara(1, 0, 16);
  await wait(400);
  document.querySelector('#selBar [data-act="hl"][data-c="r"]')?.click();
  await wait(900);
  const list = await data.annotations(state.bookId);
  log('anno=' + list.length + '/' + list[0]?.kind + '/' + list[0]?.color);

  /* 跳到 60%，再点笔记条目跳回 */
  await state.view.goToFraction(0.6);
  await wait(1500);
  const far = state.fraction;
  document.querySelector('#leftPane [data-act="tab"][data-tab="notes"]').click();
  await wait(2000);
  const card = document.querySelector('[data-act="goto-note"]');
  log('card=' + !!card);
  card?.click();
  await wait(1500);
  log('jump far=' + (far != null ? far.toFixed(3) : '?') + ' back=' + f());
} catch (e) {
  log('ERR=' + (e && e.message));
}
