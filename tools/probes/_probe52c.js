/* 探针 52c：为书架截图造数据 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  const theme = new URLSearchParams(location.search).get('_theme') || 'chenwu';
  settings.save({ theme });
  applyTheme(theme);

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

  const P = 'p52c-';
  const books = [
    mkBook(P + 'a', '定投十年财务自由'),
    mkBook(P + 'b', '指数基金投资指南'),
    mkBook(P + 'c', '穷查理宝典'),
    mkBook(P + 'd', '夜航西飞'),
    mkBook(P + 'e', '漫步华尔街')
  ];
  for (const b of books) await storage.putBook(b);

  /* A: 14 张，3 张到期，部分已掌握 —— 对应示意图的「待复习 3」 */
  for (let i = 0; i < 14; i++) {
    await storage.putCard(mkCard(P + 'a' + i, P + 'a', {
      due: i < 3 ? now - DAY : now + (i % 5 + 1) * DAY,
      interval: i > 9 ? 25 + i : 5
    }));
  }
  /* B: 12 张，1 张到期 */
  for (let i = 0; i < 12; i++) {
    await storage.putCard(mkCard(P + 'b' + i, P + 'b', {
      due: i < 1 ? now - DAY : now + (i % 4 + 1) * DAY,
      interval: i > 8 ? 30 : 6
    }));
  }
  /* C: 20 张，全部已掌握，无到期 */
  for (let i = 0; i < 20; i++) {
    await storage.putCard(mkCard(P + 'c' + i, P + 'c', { interval: 30 + i, due: now + (30 + i) * DAY }));
  }
  /* D: 8 张，无到期，学习中 */
  for (let i = 0; i < 8; i++) {
    await storage.putCard(mkCard(P + 'd' + i, P + 'd', { interval: 2, due: now + 2 * DAY, state: 'learning', lastGrade: 2 }));
  }
  /* E: 5 张，2 张到期 */
  for (let i = 0; i < 5; i++) {
    await storage.putCard(mkCard(P + 'e' + i, P + 'e', { due: i < 2 ? now - DAY : now + 7 * DAY }));
  }
  /* 让 A 显示「上次复习」 */
  await storage.putReviewLog({ id: 'lg52c', cardId: P + 'a0', ts: now - 32 * 60000, grade: 4, mode: 'self', latencyMs: 3000 });
  await wait(600);

  mount(document.getElementById('app'));
  await wait(1600);
  state.screen = 'review';
  const mod = await import('../../assets/js/views/library/index.js');
  mod.mount(document.getElementById('app'));
  await wait(1400);

  window.__phase = 'shelf';
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  window.__phase = 'error:' + (e && e.message);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
