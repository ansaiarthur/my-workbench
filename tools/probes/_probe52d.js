/* 探针 52d：书架层状态推导与边界情况
   验收点：① 全暂停的书 → 已掌握（不能误判成学习中）
           ② 全掌握的书 → 已掌握
           ③ 有到期的书 → 复习中
           ④ 既无到期也无掌握的书 → 学习中
           ⑤ 空状态（无任何卡片）引导文案 + 通栏仍在
           ⑥ 角标为 0 时不渲染节点
           ⑦ 进度条比例 = masteredCount / total
   不依赖模型。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const P = 'p52d-';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  const now = Date.now();
  const DAY = 86400000;
  const mkBook = (id, title) => ({
    id, hash: 'h' + id, title, author: '作者', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file: null, size: 1000, addedAt: now, lastOpen: now, progress: 0.3, lastLoc: null,
    status: 'reading', fav: false, tags: [], group: '', chapters: 5, words: 50000, indexed: false
  });
  const mkCard = (id, bookId, over) => ({
    id, bookId, chapterId: '0', chapterTitle: '第1章', cfi: '',
    question: 'q' + id, answer: 'a' + id, keyPoints: [], excerpt: '',
    createdAt: now, due: now + DAY, interval: 5, ease: 2.4, reps: 2, lapses: 0,
    state: 'review', lastGrade: 4, generatedBy: 'ai', updatedAt: now, ...over
  });

  /* --- 先验空状态：一张卡都没有 --- */
  mount(document.getElementById('app'));
  await wait(1200);
  state.screen = 'review';
  let idxMod = await import('../../assets/js/views/library/index.js');
  idxMod.mount(document.getElementById('app'));
  await wait(1200);
  let body = document.getElementById('libBody');
  let text = () => (body?.textContent || '').replace(/\s+/g, ' ');
  check('空状态：有引导文案', /还没有任何卡片/.test(text()), text().slice(0, 80));
  check('空状态：通栏仍在', /今日混合复习/.test(text()), text().slice(0, 80));
  check('空状态：有去书库按钮', !!$$('#libBody button').find(b => /去书库读书/.test(b.textContent)));
  check('空状态：无封面', $$('.review-cover').length === 0, $$('.review-cover').length);

  /* --- 造 4 本覆盖四种状态的书 --- */
  /* A：全暂停（3 张 suspended，interval 都很长）→ 必须判成「已掌握」 */
  /* B：全掌握（3 张 interval >= 21）→ 已掌握 */
  /* C：2 张到期 → 复习中 */
  /* D：无到期、无掌握、无暂停 → 学习中 */
  const books = [
    mkBook(P + 'a', '全部暂停的书'),
    mkBook(P + 'b', '全部掌握的书'),
    mkBook(P + 'c', '有待复习的书'),
    mkBook(P + 'd', '刚建卡片的书')
  ];
  for (const b of books) await storage.putBook(b);

  for (let i = 0; i < 3; i++) {
    await storage.putCard(mkCard(P + 'a' + i, P + 'a', { state: 'suspended', interval: 40, due: now + 40 * DAY }));
  }
  for (let i = 0; i < 3; i++) {
    await storage.putCard(mkCard(P + 'b' + i, P + 'b', { interval: 25 + i, due: now + (25 + i) * DAY }));
  }
  await storage.putCard(mkCard(P + 'c1', P + 'c', { due: now - DAY, interval: 3 }));
  await storage.putCard(mkCard(P + 'c2', P + 'c', { due: now - DAY, interval: 3 }));
  await storage.putCard(mkCard(P + 'c3', P + 'c', { due: now + 5 * DAY, interval: 3 }));
  await storage.putCard(mkCard(P + 'c4', P + 'c', { due: now + 5 * DAY, interval: 3 }));
  await storage.putCard(mkCard(P + 'd1', P + 'd', { due: now + 5 * DAY, interval: 2, state: 'learning' }));
  await storage.putCard(mkCard(P + 'd2', P + 'd', { due: now + 5 * DAY, interval: 2, state: 'learning' }));
  await wait(700);

  /* 聚合字段自检 */
  const agg = await storage.listCardsByBook();
  const rowA = agg.find(r => r.bookId === P + 'a');
  check('A 书 pausedCount=3', rowA?.pausedCount === 3, rowA?.pausedCount);
  check('A 书 masteredCount=0（暂停与掌握不相交）', rowA?.masteredCount === 0, rowA?.masteredCount);

  state.screen = 'review';
  idxMod.mount(document.getElementById('app'));
  await wait(1400);
  body = document.getElementById('libBody');

  const covers = $$('.review-cover');
  check('渲染 4 个封面', covers.length === 4, covers.length);

  const byTitle = t => covers.find(c => c.textContent.includes(t));
  const tagOf = coverEl => {
    const book = coverEl?.closest('.review-shelf-book');
    const tag = book?.querySelector('.review-cover-tag');
    return tag ? tag.textContent.trim() : '(无)';
  };

  const coverA = byTitle('全部暂停的书');
  check('A 全暂停书 → 已掌握（不是学习中）', tagOf(coverA) === '已掌握', tagOf(coverA));
  check('B 全掌握书 → 已掌握', tagOf(byTitle('全部掌握的书')) === '已掌握', tagOf(byTitle('全部掌握的书')));
  check('C 有待复习 → 复习中', tagOf(byTitle('有待复习的书')) === '复习中', tagOf(byTitle('有待复习的书')));
  check('D 刚建卡片 → 学习中', tagOf(byTitle('刚建卡片的书')) === '学习中', tagOf(byTitle('刚建卡片的书')));

  /* 状态标签的 data-st 属性也要对上（CSS 靠它上色） */
  const tagAttr = coverEl => coverEl?.closest('.review-shelf-book')?.querySelector('.review-cover-tag')?.dataset.st;
  check('A 标签 data-st=mastered', tagAttr(coverA) === 'mastered', tagAttr(coverA));
  check('C 标签 data-st=review', tagAttr(byTitle('有待复习的书')) === 'review', tagAttr(byTitle('有待复习的书')));
  check('D 标签 data-st=learning', tagAttr(byTitle('刚建卡片的书')) === 'learning', tagAttr(byTitle('刚建卡片的书')));

  /* 角标：只有 C 有到期（2 张） */
  const badges = $$('.review-cover-badge');
  check('角标只 1 个（只有 C 有到期）', badges.length === 1, badges.length + ':' + badges.map(b => b.textContent).join(','));
  check('角标数字=2', badges[0]?.textContent.trim() === '2', badges[0]?.textContent);
  check('A 无角标', !coverA?.querySelector('.review-cover-badge'));

  /* 进度条：B 全掌握 = 100%，A 全暂停 = 0%（掌握数 0），C = 0%，D = 0% */
  const barOf = coverEl => coverEl?.querySelector('.review-cover-bar > i');
  check('B 进度条 100%', barOf(byTitle('全部掌握的书'))?.style.width === '100%', barOf(byTitle('全部掌握的书'))?.style.width);
  check('A 进度条 0%（暂停不算掌握）', barOf(coverA)?.style.width === '0%', barOf(coverA)?.style.width);
  check('C 进度条 0%', barOf(byTitle('有待复习的书'))?.style.width === '0%', barOf(byTitle('有待复习的书'))?.style.width);

  /* 哈希稳定性：同一书名渲染两次必须同色 */
  const slotOf = t => covers.find(c => c.textContent.includes(t))?.dataset.cover;
  const slots1 = covers.map(c => c.dataset.cover).join(',');
  idxMod.mount(document.getElementById('app'));
  await wait(1200);
  const covers2 = $$('.review-cover');
  const slots2 = covers2.map(c => c.dataset.cover).join(',');
  check('重渲染后色相完全一致（哈希稳定）', slots1 === slots2, slots1 + ' vs ' + slots2);
  check('4 本书色相不全相同', new Set(covers2.map(c => c.dataset.cover)).size > 1, slots2);

  /* 空书边界：手动塞一条 total=0 的聚合走不到，这里直接验 folderHTML 的兜底分支不存在于正常路径；
     改为验证「无卡片时不渲染封面」已经在上面的空状态里覆盖了。 */

  /* 清理 */
  for (const b of books) {
    for (const c of await storage.listCards(b.id)) await storage.deleteCard(c.id);
    await storage.deleteBook(b.id);
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
