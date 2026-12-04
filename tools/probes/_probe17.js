/* 探针 17：主题同步（步 5）—— 切夜航/墨夜/深潭，量 iframe 内外颜色 + 高亮色 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data, hlColor } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const rgbSum = s => (s.match(/\d+/g) || []).slice(0, 3).reduce((a, b) => a + (+b), 0);

function iframeColors() {
  try {
    const c = state.view.renderer.getContents()[0];
    const cs = c.doc.defaultView.getComputedStyle(c.doc.body);
    return cs.backgroundColor + ' / ' + cs.color;
  } catch (e) { return 'n/a'; }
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

  /* 先加一条高亮，看深色下的高亮色 */
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);
  const doc = state.view.renderer.getContents()[0].doc;
  const node = doc.body.querySelectorAll('p')[1].firstChild;
  const r = doc.createRange(); r.setStart(node, 0); r.setEnd(node, 16);
  const sel = doc.defaultView.getSelection(); sel.removeAllRanges(); sel.addRange(r);
  doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  await wait(400);
  document.querySelector('#selBar [data-act="hl"][data-c="y"]')?.click();
  await wait(600);
  log('annos=' + (await data.annotations(state.bookId)).length + ' var=' + getComputedStyle(document.documentElement).getPropertyValue('--overlayer-highlight-opacity').trim());
  log('annos=' + (await data.annotations(state.bookId)).length + ' var=' + getComputedStyle(document.documentElement).getPropertyValue('--overlayer-highlight-opacity').trim());

  log('light=' + iframeColors() + ' body=' + getComputedStyle(document.body).backgroundColor);

  for (const id of ['yehang', 'moye', 'shentan']) {
    applyTheme(id);
    await wait(1500);
    const d2 = state.view.renderer.getContents()[0].doc;
    log(id + '=' + iframeColors() + ' body=' + getComputedStyle(document.body).backgroundColor +
      ' hl=' + hlColor('y') + ' dark=' + (rgbSum(getComputedStyle(document.body).backgroundColor) < 300));
  }
  /* 切回浅色也应恢复 */
  applyTheme('chenwu');
  await wait(1200);
  log('back=' + iframeColors());
  /* 截图留在夜航 */
  applyTheme('yehang');
  await wait(1000);
  /* 截图留在夜航 */
  applyTheme('yehang');
  await wait(1000);
} catch (e) {
  log('ERR=' + (e && e.message));
}
