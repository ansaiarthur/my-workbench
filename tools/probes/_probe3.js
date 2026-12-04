/* 探针 3：modal 行为专项 —— 点弹窗内部非按钮区域是否误关弹窗 */
import { mount } from '../../assets/js/views/library/index.js';
import { data } from '../../assets/js/views/library/state.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
  mount(document.getElementById('app'));
  await wait(5000);
  const books = await data.books();
  log('books=' + books.length);
  if (books.length) {
    document.querySelector(`[data-act="book-menu"][data-id="${books[0].id}"]`).click();
    await wait(1500);
    log('menuOpen=' + !!document.getElementById('bkTitle'));
    document.getElementById('bkTitle')?.click();
    await wait(800);
    log('clickInsideKeeps=' + !!document.getElementById('bkTitle'));
    /* 点遮罩空白应关闭 */
    document.querySelector('.modal-mask')?.click();
    await wait(800);
    log('maskClickCloses=' + !document.querySelector('.modal-mask'));
    /* 删除流程：弹窗 → 确认框 → 级联删除 */
    const chunksBefore = await data.chunks(books[0].id);
    document.querySelector(`[data-act="book-menu"][data-id="${books[0].id}"]`)?.click();
    await wait(1200);
    document.querySelector('[data-act="bk-del"]')?.click();
    await wait(800);
    log('confirmShown=' + !!document.querySelector('[data-act="confirm-yes"]'));
    document.querySelector('[data-act="confirm-yes"]')?.click();
    let n = -1;
    for (let i = 0; i < 8; i++) { await wait(1000); n = (await data.books()).length; if (n === 0) break; }
    log('afterDel=' + n + ' chunksWas=' + chunksBefore.length);
  }
} catch (e) { log('ERR=' + (e && e.message)); }
