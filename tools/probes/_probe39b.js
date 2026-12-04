/* 探针 39b：级联删除验证 —— 删书后 cards / reviewLogs / studySessions 不留孤儿 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  mount(document.getElementById('app'));
  await wait(2000);

  const now = Date.now();
  const bkA = 'book-A-' + now, bkB = 'book-B-' + now;
  await storage.putBook({ id: bkA, hash: 'hA', title: 'A书', size: 1, addedAt: now, progress: 0, status: 'unread', fav: false, tags: [] });
  await storage.putBook({ id: bkB, hash: 'hB', title: 'B书', size: 1, addedAt: now, progress: 0, status: 'unread', fav: false, tags: [] });

  /* A 书：2 张卡 + 2 条复习记录 + 1 个学习会话 + 1 条标注
     B 书：1 张卡 + 1 条复习记录，用来确认删 A 不影响 B */
  const mkCard = (id, bookId) => ({
    id, bookId, chapterId: '0', chapterTitle: 'c', cfi: '', question: 'q' + id, answer: 'a' + id,
    keyPoints: [], excerpt: '', createdAt: now, due: now, interval: 0, ease: 2.5,
    reps: 0, lapses: 0, state: 'new', lastGrade: null
  });
  await storage.putCard(mkCard('ca1', bkA));
  await storage.putCard(mkCard('ca2', bkA));
  await storage.putCard(mkCard('cb1', bkB));
  await storage.putReviewLog({ id: 'la1', cardId: 'ca1', ts: now, grade: 4, mode: 'self', latencyMs: 1 });
  await storage.putReviewLog({ id: 'la2', cardId: 'ca2', ts: now, grade: 5, mode: 'self', latencyMs: 1 });
  await storage.putReviewLog({ id: 'lb1', cardId: 'cb1', ts: now, grade: 4, mode: 'self', latencyMs: 1 });
  await storage.putStudySession({ id: 'sa1', bookId: bkA, chapterIds: ['0'], startedAt: now, endedAt: now, durationMs: 1, cardsGenerated: 2 });
  await storage.putAnnotation({ id: 'aa1', bookId: bkA, cfi: 'x', text: 't', color: 'y', kind: 'highlight', createdAt: now });

  check('前置：A 书 2 张卡', (await storage.listCards(bkA)).length === 2);
  check('前置：B 书 1 张卡', (await storage.listCards(bkB)).length === 1);
  check('前置：复习记录 3 条', (await storage.listReviewLogs()).length === 3);
  check('前置：学习会话 1 个', (await storage.listStudySessions(bkA)).length === 1);

  /* 删 A 书 */
  await data.removeBook(bkA);
  await wait(600);

  check('A 书卡片已清空', (await storage.listCards(bkA)).length === 0, (await storage.listCards(bkA)).length);
  check('A 书学习会话已清空', (await storage.listStudySessions(bkA)).length === 0);
  check('A 书标注已清空', (await storage.listAnnotations(bkA)).length === 0);
  const logsLeft = await storage.listReviewLogs();
  check('A 书的 2 条复习记录已清', !logsLeft.some(l => l.cardId === 'ca1' || l.cardId === 'ca2'), logsLeft.map(l => l.cardId).join(','));
  check('B 书复习记录仍在', logsLeft.some(l => l.cardId === 'cb1'), logsLeft.length);

  /* B 书必须毫发无损 */
  check('B 书卡片仍在', (await storage.listCards(bkB)).length === 1);
  check('B 书本身仍在', !!(await storage.getBook(bkB)));

  /* 清理 */
  await data.removeBook(bkB);
  await wait(400);

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
