/* 探针 14：标注闭环（步 4）—— 划词高亮/下划线/笔记/摘录、书签、主题重放、导出、删除 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const toasts = [];
new MutationObserver(muts => {
  for (const m of muts) for (const n of m.addedNodes) if (n.classList?.contains('toast')) toasts.push(n.textContent);
}).observe(document.getElementById('toastWrap'), { childList: true });

function selectPara(i, s = 0, e = 18) {
  try {
    const doc = state.view.renderer.getContents()[0].doc;
    const ps = doc.body.querySelectorAll('p');
    const node = ps[i]?.firstChild;
    if (!node || node.nodeType !== 3) return null;
    const r = doc.createRange();
    r.setStart(node, Math.min(s, node.length));
    r.setEnd(node, Math.min(e, node.length));
    const sel = doc.defaultView.getSelection();
    sel.removeAllRanges(); sel.addRange(r);
    doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return r.toString().slice(0, 12);
  } catch (err) { log('selERR=' + err.message); return null; }
}
const annos = () => data.annotations(state.bookId);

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

  /* 1. 划词 → 浮条出现 */
  log('sel=' + selectPara(1));
  await wait(400);
  const bar = document.getElementById('selBar');
  log('barShown=' + (bar && !bar.hidden) + ' btns=' + bar.querySelectorAll('[data-act]').length);

  /* 2. 四色中的琥珀高亮 */
  bar.querySelector('[data-act="hl"][data-c="y"]').click();
  await wait(600);
  log('a1=' + (await annos()).map(a => a.kind + '/' + a.color).join(','));

  /* 3. 下划线 */
  selectPara(2, 0, 16);
  await wait(300);
  bar.querySelector('[data-act="underline"]').click();
  await wait(600);

  /* 4. 笔记（浮条 → 写笔记 → 弹窗保存） */
  selectPara(3, 0, 14);
  await wait(300);
  bar.querySelector('[data-act="note"]').click();
  await wait(900);
  const qn = document.getElementById('quickNote');
  log('noteModal=' + !!qn);
  if (qn) { qn.value = '这是我的备注'; document.querySelector('[data-act="quick-note-save"]').click(); await wait(700); }

  /* 5. 摘录 */
  selectPara(4, 0, 20);
  await wait(300);
  bar.querySelector('[data-act="excerpt-one"]').click();
  await wait(600);
  const list = await annos();
  log('annos=' + list.length + ':' + list.map(a => `${a.kind}/${a.color}${a.note ? '+note' : ''}`).join(','));

  /* 6. 书签（Ctrl+B） */
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
  await wait(700);
  log('marks=' + (await data.bookmarks(state.bookId)).length);

  /* 7. 主题重放：捕获 addAnnotation 参数（治待修 #1 的验收点） */
  const replay = [];
  const v = state.view;
  const origAdd = v.addAnnotation.bind(v), origDel = v.deleteAnnotation.bind(v);
  v.addAnnotation = a => { replay.push((a.kind || '?') + '/' + (a.key || '-')); return origAdd(a); };
  v.deleteAnnotation = a => { replay.push('del'); return origDel(a); };
  window.dispatchEvent(new CustomEvent('wb:theme'));
  await wait(1200);
  log('replay=' + replay.join(','));

  /* 8. 导出摘录（Markdown） */
  const tabBtn = document.querySelector('#leftPane [data-act="tab"][data-tab="notes"]');
  log('tabBtn=' + !!tabBtn);
  tabBtn?.click();
  await wait(2500);
  const expBtn = document.querySelector('[data-act="export-excerpts"]');
  log('expBtn=' + !!expBtn);
  expBtn?.click();
  await wait(900);
  const mdBtn = document.querySelector('[data-act="exp-md"]');
  log('mdBtn=' + !!mdBtn);
  /* headless 下真实下载会挂住浏览器：拦掉 a.click，记录文件名与内容长度即可验证导出链路 */
  const grabbed = [];
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { grabbed.push(this.download + ':' + (this.href ? 'blob' : '?')); };
  mdBtn?.click();
  await wait(1000);
  HTMLAnchorElement.prototype.click = origClick;
  log('download=' + grabbed.join(','));

  /* 9. 删除一条笔记 */
  const before = (await annos()).length;
  const delBtn = document.querySelector('[data-act="del-note"]');
  log('delBtn=' + !!delBtn);
  delBtn?.click();
  await wait(900);
  log('del=' + before + '->' + (await annos()).length);
  log('toasts=' + toasts.join('；').slice(0, 160));
} catch (e) {
  log('ERR=' + (e && e.message));
}
