/* 探针 85：书架分组（文件夹）与标签筛选
   ────────────────────────────────────────────────────────────────
   验证：
   ① 根层把 book.group 聚成文件夹卡片，未分组的书单独显示
   ② 点文件夹弹浮层（不切页面），浮层内可拖书移出分组
   ③ 标签 pill 只在有标签时出现，点它平铺筛选，点「清除」恢复
   ④ 把一本书拖到另一本书上弹框起名，两本一起进新分组（用户明确要的交互）
   ⑤ 拖到已有文件夹卡片上 → 加入该组

   全程在 IndexedDB 模式下跑（探针页默认），不碰服务端数据。 */
import { mountShelf } from '../../assets/js/views/library/shelf.js';
import { storage } from '../../assets/js/lib/storage.js';
import { state } from '../../assets/js/views/library/state.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);
const $ = s => document.querySelector(s);
const count = s => document.querySelectorAll(s).length;

const book = (id, title, extra = {}) => ({
  id, hash: 'h' + id, title, author: '作者' + id, publisher: '', published: '', language: 'zh',
  isbn: '', cover: null, file: null, size: 1024, addedAt: 1, lastOpen: 0, progress: 0, lastLoc: null,
  status: 'unread', fav: false, tags: [], group: '', chapters: 3, words: 100, indexed: true, ...extra
});

try {
  await wait(300);
  /* 导入遮罩的监听里有 inLibrary() 判断（只在本模块路由下响应）。
     探针页没有 hash 路由，得先把 hash 设成 #/library，否则那两条断言行同虚设。 */
  history.replaceState(null, '', '/#/library');
  localStorage.setItem('mw.data.mode', 'idb');
  const root = document.getElementById('view');
  mountShelf(root);
  await wait(600);

  /* 清空旧数据后重新种 5 本：2 本未分组、2 本在「投资」、1 本在「小说」且带标签 */
  const old = await storage.listBooks();
  for (const b of old) await storage.deleteBook(b.id);
  for (const [id, title, extra] of [
    ['b1', '未分组一', {}],
    ['b2', '未分组二', {}],
    ['b3', '投资书一', { group: '投资' }],
    ['b4', '投资书二', { group: '投资' }],
    ['b5', '小说书', { group: '小说', tags: ['经典'] }]
  ]) await storage.putBook(book(id, title, extra));
  /* 大组用于验证「书籍很多时浮层内部滚动、不撑破屏幕」 */
  const bigBooks = [];
  for (let i = 0; i < 20; i++) {
    const rec = book('big' + i, '大量书' + i, { group: '大组' });
    bigBooks.push(rec);
    await storage.putBook(rec);
  }
  mountShelf(root);
  await wait(600);

  /* ① 根层 */
  check('root-folders', count('.folder-card') === 3, count('.folder-card'));
  check('root-ungrouped-books', count('.book') === 2, count('.book'));
  const folderNames = [...document.querySelectorAll('.folder-card')].map(e => e.dataset.group).sort();
  check('folder-names', folderNames.join(',') === '大组,小说,投资', j(folderNames));

  /* 最近点击阅读优先：给 b2 一个最新的 lastOpen，根层第一本应是 b2 */
  await storage.putBook({ ...(await storage.getBook('b2')), lastOpen: 9999 });
  mountShelf(root); await wait(600);
  check('recent-book-first', $('.book')?.dataset.id === 'b2', $('.book')?.dataset.id);

  /* 大组：浮层高度受限，网格内部滚动，不溢出屏幕 */
  $('.folder-card[data-group="大组"]').click();
  await wait(700);
  const largePanel = $('.folder-fx-panel');
  const largeGrid = $('.folder-fx-grid');
  const lr = largePanel?.getBoundingClientRect();
  check('large-panel-in-viewport', !!lr && lr.top >= 0 && lr.left >= 0 && lr.bottom <= window.innerHeight && lr.right <= window.innerWidth,
    lr ? `${lr.left},${lr.top},${lr.right},${lr.bottom}/${window.innerWidth}x${window.innerHeight}` : 'no panel');
  check('large-grid-scrolls', !!largeGrid && largeGrid.scrollHeight > largeGrid.clientHeight,
    largeGrid ? `${largeGrid.scrollHeight}/${largeGrid.clientHeight}` : 'no grid');
  check('large-grid-4-cols', !!largeGrid && getComputedStyle(largeGrid).gridTemplateColumns.split(' ').length === 4,
    largeGrid ? getComputedStyle(largeGrid).gridTemplateColumns : 'no grid');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await wait(300);

  /* ② 点击文件夹 → 浮层（不切页面），浮层内可拖书移出分组 */
  $('.folder-card[data-group="投资"]').click();
  await wait(700);
  check('folder-fx-shown', !!$('.folder-fx-panel'), !!$('.folder-fx-panel'));
  check('folder-fx-title', ($('.folder-fx-title')?.textContent || '').includes('投资'), $('.folder-fx-title')?.textContent);
  check('folder-fx-books', count('.folder-fx-book') === 2, count('.folder-fx-book'));
  check('folder-fx-no-crumb', !$('.shelf-crumb'), !!$('.shelf-crumb'));

  /* 从浮层里拖一本书到「移出分组」区 → 直接回到书库根层 */
  const fxBook = $('.folder-fx-book[data-drag-id="b3"]');
  const fxDrop = $('.folder-fx-drop');
  const dtOut = new DataTransfer();
  fxBook.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dtOut }));
  fxDrop.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dtOut }));
  fxDrop.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtOut }));
  await wait(900);
  const b3 = await storage.getBook('b3');
  check('drag-out-of-folder', b3?.group === '', b3?.group);
  check('folder-fx-closed-after-drop', !$('.folder-fx-panel'), !!$('.folder-fx-panel'));
  mountShelf(root); await wait(600);
  check('back-to-root-folders-2', count('.folder-card') === 3, count('.folder-card'));
  check('back-to-root-books-3', count('.book') === 3, count('.book'));

  /* 浮层：Esc / 点遮罩可关闭 */
  $('.folder-card[data-group="小说"]').click();
  await wait(600);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await wait(300);
  check('folder-fx-esc-closed', !$('.folder-fx-panel'), !!$('.folder-fx-panel'));
  $('.folder-card[data-group="小说"]').click();
  await wait(600);
  $('.folder-fx-overlay')?.click();
  await wait(300);
  check('folder-fx-mask-closed', !$('.folder-fx-panel'), !!$('.folder-fx-panel'));
  $('.folder-card[data-group="小说"]').click();
  await wait(600);
  const fxPanel = $('.folder-fx-panel');
  check('folder-fx-radius', fxPanel && getComputedStyle(fxPanel).borderRadius === '24px', fxPanel ? getComputedStyle(fxPanel).borderRadius : 'no panel');
  check('folder-fx-transition', fxPanel && getComputedStyle(fxPanel).transitionDuration.includes('0.2'), fxPanel ? getComputedStyle(fxPanel).transitionDuration : 'no panel');
  $('.folder-fx-close')?.click();
  await wait(300);
  check('folder-fx-close-button', !$('.folder-fx-panel'), !!$('.folder-fx-panel'));

  /* ③ 标签筛选 */
  check('tag-pill-count', count('.shelf-tags .pill.tag') === 1, count('.shelf-tags .pill.tag'));
  $('.shelf-tags .pill.tag').click();
  await wait(500);
  check('tag-flat-no-folders', count('.folder-card') === 0, count('.folder-card'));
  check('tag-flat-one-book', count('.book') === 1, count('.book'));
  check('tag-book-title', ($('.book .book-name')?.textContent || '').includes('小说书'), $('.book .book-name')?.textContent);
  $('.shelf-tags [data-act="tag"][data-t=""]').click();
  await wait(500);
  check('tag-cleared', count('.folder-card') === 3, count('.folder-card'));

  /* ④ 拖 A 到 B → 弹框起名 → 两本一起进新组 */
  const dt = new DataTransfer();
  const src = $('.book[data-id="b1"]'), dst = $('.book[data-id="b2"]');
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));

  /* 关键回归 1：内部拖书时不能弹出「松手把 EPUB 放进书架」的全屏遮罩。
     那个遮罩 position:fixed; inset:0; z-index:700，一旦出现就盖住所有书卡，
     drop 永远落不到目标上——用户实测「拖了没反应」就是这个。
     这里刻意在 drag data 里塞一个 File 模拟「拖动带 <img> 封面的书卡」：
     浏览器拖图片时会把图片当文件塞进来，types 里就有 'Files'。
     所以判断必须看 state.__dragId，不能看 types。 */
  const imgDt = new DataTransfer();
  imgDt.items.add(new File(['x'], 'cover.jpg', { type: 'image/jpeg' }));
  document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: imgDt }));
  await wait(120);
  check('no-overlay-on-book-drag', document.getElementById('dropHint').hidden === true, document.getElementById('dropHint').hidden);

  /* 关键回归 2：真的从系统拖文件进来时必须弹遮罩。
     先派 dragend 清掉内部拖拽标记，否则会被当成内部拖拽。 */
  document.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  await wait(60);
  const fileDt = new DataTransfer();
  fileDt.items.add(new File(['x'], 'test.epub', { type: 'application/epub+zip' }));
  document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: fileDt }));
  await wait(120);
  check('overlay-on-file-drag', document.getElementById('dropHint').hidden === false, document.getElementById('dropHint').hidden);
  document.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: fileDt }));
  document.getElementById('dropHint').hidden = true;
  await wait(60);

  /* 重新发起一次内部拖书（前面的 dragend 把标记清了），完成建组 */
  const dt2 = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
  dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
  dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
  await wait(500);
  check('prompt-shown', !!$('#promptInput'), !!$('#promptInput'));
  check('prompt-prefilled-target-title', ($('#promptInput')?.value || '').includes('未分组二'), $('#promptInput')?.value);
  $('#promptInput').value = '新分组';
  $('[data-act="prompt-yes"]').click();
  await wait(900);
  const b1 = await storage.getBook('b1'), b2 = await storage.getBook('b2');
  check('drag-both-grouped', b1?.group === '新分组' && b2?.group === '新分组', j([b1?.group, b2?.group]));
  check('new-folder-visible', count('.folder-card') === 4, count('.folder-card'));

  /* ⑤ 拖一本书到已有文件夹卡片 → 加入该组 */
  const dt3 = new DataTransfer();
  /* 根层现在没有未分组的书了，先把 b5 移出分组，才能从根层拖它到文件夹上 */
  await storage.putBook({ ...(await storage.getBook('b5')), group: '' });
  mountShelf(root); await wait(600);
  const src3 = $('.book[data-id="b5"]');
  const targetFolder = $('.folder-card[data-group="投资"]');
  src3.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt3 }));
  targetFolder.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt3 }));
  targetFolder.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt3 }));
  await wait(900);
  const b5 = await storage.getBook('b5');
  check('drag-into-folder', b5?.group === '投资', b5?.group);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
