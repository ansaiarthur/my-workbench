/* 探针 52：书架层视觉改造（第四阶段B）
   验收点：① 封面哈希稳定且分布均匀 ② 待复习角标（有才显示）
           ③ 掌握度进度条比例 ④ 书籍状态标签
           ⑤ 顶部通栏可进全局队列 ⑥ 点击封面进书内列表
           ⑦ 深色主题下封面不是刺眼亮块、书名可读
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
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const P = 'p52-';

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

  /* 造 4 本书，覆盖不同状态：
     A 有待复习 + 有已掌握
     B 全部已掌握
     C 无待复习、有学习中
     D 单张卡、无待复习 */
  const books = [
    mkBook(P + 'a', '定投十年财务自由'),
    mkBook(P + 'b', '指数基金投资指南'),
    mkBook(P + 'c', '穷查理宝典'),
    mkBook(P + 'd', '夜航西飞')
  ];
  for (const b of books) await storage.putBook(b);

  /* A: 2 到期 + 1 已掌握(interval 30) */
  await storage.putCard(mkCard(P + 'a1', P + 'a', { due: now - DAY, interval: 5 }));
  await storage.putCard(mkCard(P + 'a2', P + 'a', { due: now - DAY, interval: 6 }));
  await storage.putCard(mkCard(P + 'a3', P + 'a', { due: now + 30 * DAY, interval: 30 }));
  /* B: 全部已掌握（3 张 interval 都 >= 21） */
  await storage.putCard(mkCard(P + 'b1', P + 'b', { interval: 25, due: now + 25 * DAY }));
  await storage.putCard(mkCard(P + 'b2', P + 'b', { interval: 40, due: now + 40 * DAY }));
  await storage.putCard(mkCard(P + 'b3', P + 'b', { interval: 60, due: now + 60 * DAY }));
  /* C: 学习中，无到期 */
  await storage.putCard(mkCard(P + 'c1', P + 'c', { state: 'learning', lastGrade: 2, interval: 1, due: now + 5 * DAY }));
  /* D: 单张，无到期 */
  await storage.putCard(mkCard(P + 'd1', P + 'd', { interval: 3, due: now + 3 * DAY }));
  await wait(600);

  /* ① listCardsByBook 的新字段 */
  const agg = await storage.listCardsByBook();
  const rowA = agg.find(r => r.bookId === P + 'a');
  const rowB = agg.find(r => r.bookId === P + 'b');
  check('聚合有 masteredCount 字段', rowA && 'masteredCount' in rowA, rowA ? Object.keys(rowA).join(',') : 'no row');
  check('聚合有 pausedCount 字段', rowA && 'pausedCount' in rowA);
  check('A 书 masteredCount=1', rowA?.masteredCount === 1, rowA?.masteredCount);
  check('B 书 masteredCount=3', rowB?.masteredCount === 3, rowB?.masteredCount);
  check('A 书 dueCount=2', rowA?.dueCount === 2, rowA?.dueCount);

  /* 渲染书架 */
  mount(document.getElementById('app'));
  await wait(1500);
  state.screen = 'review';
  const idxMod = await import('../../assets/js/views/library/index.js');
  idxMod.mount(document.getElementById('app'));
  await wait(1200);

  const body = $('#libBody');
  const text = () => (body?.textContent || '').replace(/\s+/g, ' ');

  /* ② 顶部通栏 */
  check('有「今日混合复习」通栏', /今日混合复习/.test(text()), text().slice(0, 100));
  check('有「开始混合复习」按钮', !!$$('#libBody button').find(b => /开始混合复习/.test(b.textContent)));

  /* ③ 封面网格 */
  const covers = $$('.review-cover');
  check('渲染了 4 个封面', covers.length === 4, covers.length);
  check('有书架标题「我的书架」', /我的书架/.test(text()));

  /* ④ data-cover 属性与哈希稳定性 */
  const coverAttrs = covers.map(c => c.dataset.cover);
  check('每个封面都有 data-cover', coverAttrs.every(v => v !== undefined && v !== ''), coverAttrs.join(','));
  check('data-cover 取值在 0-7', coverAttrs.every(v => +v >= 0 && +v <= 7), coverAttrs.join(','));
  /* 4 本书不应全同色（分布均匀性粗检） */
  check('4 本书颜色不全相同', new Set(coverAttrs).size > 1, coverAttrs.join(','));

  /* ⑤ 待复习角标 */
  const badges = $$('.review-cover-badge');
  check('有待复习角标', badges.length > 0, badges.length);
  const badgeTexts = badges.map(b => b.textContent.trim());
  check('角标只出现在有待复习的书上', badges.length === 1, badgeTexts.join(','));
  check('角标数字是 2（A 书）', badgeTexts[0] === '2', badgeTexts[0]);

  /* ⑥ 进度条 */
  const bars = $$('.review-cover-bar > i');
  check('有掌握度进度条', bars.length === 4, bars.length);
  const barWidths = bars.map(b => b.style.width);
  check('进度条有宽度值', barWidths.every(w => /\d/.test(w)), barWidths.join(','));
  /* B 书 3/3 = 100% */
  const bIdx = covers.findIndex(c => /指数基金投资指南/.test(c.textContent));
  if (bIdx >= 0) {
    check('B 书进度条 100%', barWidths[bIdx] === '100%', barWidths[bIdx]);
  }

  /* ⑦ 状态标签 */
  check('有状态标签', /已掌握|复习中|学习中/.test(text()), text().slice(0, 150));
  check('B 书显示已掌握', /已掌握/.test(text()));

  /* ⑧ 点击封面进书内列表 */
  const firstCover = covers[0];
  firstCover?.click();
  await wait(1200);
  check('点封面进入书内列表', /共 \d+ 张卡片/.test(text()), text().slice(0, 100));
  check('书内列表有「开始复习」', !!$$('#libBody button').find(b => /开始复习/.test(b.textContent)));

  /* ⑨ 返回书架 */
  const backBtn = $$('#libBody button').find(b => /文件夹/.test(b.textContent));
  backBtn?.click();
  await wait(1000);
  check('能返回书架', $$('.review-cover').length === 4, $$('.review-cover').length);

  /* ⑩ 深色主题对比度 */
  applyTheme('yehang');
  await wait(800);
  const darkCovers = $$('.review-cover');
  check('深色主题下封面仍在', darkCovers.length === 4, darkCovers.length);
  if (darkCovers.length) {
    const bg = getComputedStyle(darkCovers[0]).backgroundColor;
    const fg = getComputedStyle(darkCovers[0]).color;
    check('深色下封面有背景色', bg && bg !== 'rgba(0, 0, 0, 0)', bg);
    check('深色下封面有文字色', fg && fg !== 'rgba(0, 0, 0, 0)', fg);
    /* 粗检亮度：封面背景不应是接近纯白的高亮块 */
    const m = bg.match(/\d+/g);
    if (m && m.length >= 3) {
      const [r, g, b] = m.slice(0, 3).map(Number);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      check('深色下封面不是亮块（亮度<140）', lum < 140, 'lum=' + Math.round(lum) + ' bg=' + bg);
    }
  }

  /* 恢复浅色并清理 */
  applyTheme('chenwu');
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
