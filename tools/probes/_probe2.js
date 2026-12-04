/* 探针 2：书库交互（HANDOFF 第 4 节步 2）—— 导入 / 去重 / 视图切换 / 弹窗保存链路
   输出写进 #out，用 --dump-dom 读取。易卡的 demo 导入放最后，关键步骤先跑。 */
import { mount, importFiles } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
/* toast 稍纵即逝，用 MutationObserver 抓历史 */
const toasts = [];
new MutationObserver(muts => {
  for (const m of muts) for (const n of m.addedNodes) if (n.classList?.contains('toast')) toasts.push(n.textContent);
}).observe(document.getElementById('toastWrap'), { childList: true });

const snap = () => data.books().then(bs => bs.map(b => `${b.title}/${b.indexed ? 'idx' : 'noidx'}`).join(','));

try {
  mount(document.getElementById('app'));
  await wait(4000);
  log('base=' + (await data.books()).length);

  /* 1. 导入第二本书 */
  const t = await (await fetch('/assets/_test-book.epub')).blob();
  await importFiles([new File([t], '夜航手记.epub', { type: 'application/epub+zip' })]);
  await wait(8000);
  log('afterImport=' + (await data.books()).length);
  log('detail=' + await snap());

  /* 2. 重复导入同一本书（真实哈希去重） */
  const t2 = await (await fetch('/assets/_test-book.epub')).blob();
  await importFiles([new File([t2], '夜航手记-副本.epub', { type: 'application/epub+zip' })]);
  await wait(2000);
  log('dupTest=' + (await data.books()).length);

  /* 3. 书籍管理弹窗：点弹窗内部非按钮区域（输入框）不应关闭；重命名 + 收藏 */
  const books = await data.books();
  const target = books.find(b => /夜航/.test(b.title)) || books[0];
  let menuBtn = null;
  for (let i = 0; i < 12 && !menuBtn; i++) {
    menuBtn = document.querySelector(`[data-act="book-menu"][data-id="${target.id}"]`);
    if (!menuBtn) await wait(500);
  }
  log('menuBtnFound=' + !!menuBtn);
  menuBtn?.click();
  await wait(1500);
  const titleInput = document.getElementById('bkTitle');
  log('menuOpen=' + !!titleInput);
  if (titleInput) {
    titleInput.click();
    await wait(600);
    log('clickInsideKeeps=' + !!document.querySelector('#bkTitle'));
    titleInput.value = '夜航手记·改名测试';
    document.querySelector('[data-act="bk-save"]').click();
    await wait(1200);
    log('renamed=' + (await data.book(target.id)).title);
    document.querySelector(`[data-act="book-menu"][data-id="${target.id}"]`)?.click();
    await wait(1500);
    document.querySelector('[data-act="bk-fav"]')?.click();
    await wait(1200);
    log('faved=' + (await data.book(target.id)).fav);
  }

  /* 4. 网格 ↔ 列表 */
  document.querySelector('[data-act="view"][data-v="list"]').click();
  await wait(2000);
  log('listView=' + !!document.querySelector('.book-list') + '/' + !document.querySelector('.book-grid'));
  document.querySelector('[data-act="view"][data-v="grid"]').click();
  await wait(2000);
  log('gridBack=' + !document.querySelector('.book-list'));

  /* 5. 筛选：收藏（改名测试那本已收藏 → fav 过滤应只显示它） */
  document.querySelector('[data-act="filter"][data-k="fav"]').click();
  await wait(2000);
  log('favFilter=' + document.querySelectorAll('.book').length + '本/' + document.body.textContent.includes('改名测试'));

  /* 6. 书名搜索 */
  const inp = document.getElementById('shelfSearch');
  inp.value = '夜航';
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(1500);
  log('search=' + document.querySelectorAll('.book').length);

  /* 7. 手动导入 demo-book：修复后应命中去重，数量不变（放最后，虚拟时间下这步偶发卡住） */
  const d = await (await fetch('/demo-book.epub')).blob();
  await importFiles([new File([d], '深读练习册-手动.epub', { type: 'application/epub+zip' })]);
  await wait(2000);
  log('dupDemo=' + (await data.books()).length);
  log('toasts=' + toasts.join('；'));
} catch (e) {
  log('ERR=' + (e && e.message));
}
