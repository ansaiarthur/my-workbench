/* 探针 40：按书归总的存储查询（第二阶段任务 A）
   验收点：① listCardsByBook 聚合正确 ② 排序正确 ③ suspended 不计入
           ④ lastReviewedAt 取最近 ⑤ 孤儿日志不造幽灵分组
           ⑥ listDueCardsByBook 只含该书、只含到期 ⑦ countDueCardsByBook 与队列长度一致
           ⑧ 缓存合并：刚 put 的卡立刻可见 */
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const DAY = 86400000;

try {
  /* 让 storage 自己完成迁移，不要先手动 open */
  await storage.listBooks();
  await new Promise(r => setTimeout(r, 500));

  const now = Date.now();
  const A = 'bA-' + now, B = 'bB-' + now, C = 'bC-' + now;

  const mk = (id, bookId, over) => ({
    id, bookId, chapterId: '0', chapterTitle: 'ch', cfi: '',
    question: 'q' + id, answer: 'a' + id, keyPoints: ['k'], excerpt: 'e',
    createdAt: now, due: now + DAY, interval: 1, ease: 2.5,
    reps: 0, lapses: 0, state: 'new', lastGrade: null, ...over
  });

  /* A 书 3 张（2 张到期），B 书 1 张（1 张到期），C 书 2 张（0 张到期，含 1 suspended） */
  await storage.putCard(mk('a1', A, { due: now - DAY }));
  await storage.putCard(mk('a2', A, { due: now - 2 * DAY }));
  await storage.putCard(mk('a3', A, { due: now + 5 * DAY }));
  await storage.putCard(mk('b1', B, { due: now - DAY }));
  await storage.putCard(mk('c1', C, { due: now + 3 * DAY }));
  await storage.putCard(mk('c2', C, { due: now - DAY, state: 'suspended' }));

  /* 复习日志：a1 最新，b1 较早；再造一条指向不存在卡片的孤儿日志 */
  await storage.putReviewLog({ id: 'l1', cardId: 'a1', ts: now - 1000, grade: 4, mode: 'self', latencyMs: 1 });
  await storage.putReviewLog({ id: 'l2', cardId: 'a1', ts: now - 100, grade: 5, mode: 'self', latencyMs: 1 });
  await storage.putReviewLog({ id: 'l3', cardId: 'b1', ts: now - 5000, grade: 4, mode: 'self', latencyMs: 1 });
  await storage.putReviewLog({ id: 'l4', cardId: 'ghost-card', ts: now, grade: 5, mode: 'self', latencyMs: 1 });
  await new Promise(r => setTimeout(r, 400));

  /* ① 聚合 */
  const agg = await storage.listCardsByBook();
  const by = id => agg.find(x => x.bookId === id);
  check('聚合含 3 本书', agg.length === 3, agg.length);
  check('A 书 total=3', by(A)?.total === 3, by(A)?.total);
  check('A 书 dueCount=2', by(A)?.dueCount === 2, by(A)?.dueCount);
  check('B 书 total=1 due=1', by(B)?.total === 1 && by(B)?.dueCount === 1, JSON.stringify(by(B)));
  check('C 书 total=2 due=0（suspended 不计）', by(C)?.total === 2 && by(C)?.dueCount === 0, JSON.stringify(by(C)));

  /* ③ suspended 确实被排除 */
  check('C 书 dueCount 不含 suspended', by(C)?.dueCount === 0);

  /* ④ lastReviewedAt 取最近 */
  check('A 书 lastReviewedAt 取最大 ts', by(A)?.lastReviewedAt === now - 100, by(A)?.lastReviewedAt);
  check('B 书 lastReviewedAt 有值', by(B)?.lastReviewedAt === now - 5000, by(B)?.lastReviewedAt);
  check('C 书没复习过为 null', by(C)?.lastReviewedAt === null, by(C)?.lastReviewedAt);

  /* ⑤ 孤儿日志不造幽灵分组 */
  check('无 ghost 分组', !agg.some(x => x.bookId === 'ghost-card'), agg.map(x => x.bookId).join(','));

  /* ② 排序：dueCount 降序 */
  check('排序：A 在前（dueCount 2）', agg[0]?.bookId === A, agg.map(x => x.bookId + ':' + x.dueCount).join(','));

  /* ⑥ 书内到期队列 */
  const dueA = await storage.listDueCardsByBook(A, now);
  check('A 书到期 2 张', dueA.length === 2, dueA.length);
  check('A 书队列只含 A', dueA.every(c => c.bookId === A));
  check('A 书队列按 due 升序', dueA[0].due <= dueA[1].due);
  check('A 书队列首项 a2（更早到期）', dueA[0].id === 'a2', dueA[0].id);
  const dueC = await storage.listDueCardsByBook(C, now);
  check('C 书到期 0 张（suspended 排除）', dueC.length === 0, dueC.length);
  const dueB1 = await storage.listDueCardsByBook(B, now, 1);
  check('limit=1 生效', dueB1.length === 1);
  const dueNone = await storage.listDueCardsByBook('no-such-book', now);
  check('不存在的书返回空数组', Array.isArray(dueNone) && dueNone.length === 0);

  /* ⑦ 计数与队列一致 */
  const cntA = await storage.countDueCardsByBook(A, now);
  check('A 书 count=2 与队列一致', cntA === dueA.length, cntA + ' vs ' + dueA.length);
  const cntC = await storage.countDueCardsByBook(C, now);
  check('C 书 count=0', cntC === 0, cntC);

  /* ⑧ 缓存合并：新 put 的卡立刻出现在书内队列 */
  const D = 'bD-' + now;
  await storage.putCard(mk('d1', D, { due: now - DAY }));
  const dueD = await storage.listDueCardsByBook(D, now);
  check('刚 put 的卡立刻在书内队列', dueD.length === 1, dueD.length);
  const agg2 = await storage.listCardsByBook();
  check('刚 put 的卡立刻进聚合', agg2.some(x => x.bookId === D), agg2.map(x => x.bookId).join(','));

  /* 清理 */
  for (const c of await storage.listCards()) await storage.deleteCard(c.id);
  for (const l of await storage.listReviewLogs()) await storage.deleteReviewLog(l.id);

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
