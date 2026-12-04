/* 探针 11：长章节滚动与位置保持 —— 手工构造书记录（绕过导入/建索引），单会话完成 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { uid } from '../../assets/js/lib/ui.js';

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
  await wait(4000);
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '',
    chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  log('bookSaved=true');
  const ok = await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);
  log('open=' + ok + ' sec=' + state.sectionIndex + ' frac=' + f());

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
  log('backPage=' + f());
} catch (e) {
  log('ERR=' + (e && e.message));
}
