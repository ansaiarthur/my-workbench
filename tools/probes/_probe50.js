/* 探针 50：卡片管理纯函数 + 批量状态（真实浏览器）
   为什么必须在浏览器里跑：cardManage.js 依赖 ui.js 的 uid()，而 ui.js 顶层就有
   document.addEventListener，node 直接 import 会报 document is not defined。
   同时 storage 的批量事务必须在真实 IndexedDB 上验证——
   模拟桩测不出「事务里有没有 await」这类真实约束。
   验收点：
     ① applyEdit 只改内容字段，调度字段原样保留（用户核心要求）
     ② 暂停 / 恢复语义正确，pausedFrom 正确记录与清除
     ③ newCard 默认值、通用卡片、必填校验
     ④ isMastered 边界
     ⑤ setCardsState 真实事务：批量改状态、调度字段不被覆盖、缺失 id 跳过
     ⑥ getCards 批量读
     ⑦ 事务原子性：批量操作后所有卡片状态一致 */
import { storage } from '../../assets/js/lib/storage.js';
import {
  applyEdit, pauseCard, resumeCard, resumeTargetState, newCard, isMastered
} from '../../assets/js/views/library/study/cardManage.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const eq = (n, a, b) => check(n, JSON.stringify(a) === JSON.stringify(b), 'got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b));

try {
  await storage.listBooks();
  await new Promise(r => setTimeout(r, 500));

  /* ---------- ① applyEdit 调度字段保护 ---------- */
  const base = {
    id: 'cm1', bookId: 'bk1', chapterId: '3', chapterTitle: '第4章', cfi: '',
    question: 'Q', answer: 'A', keyPoints: ['k'], excerpt: 'e',
    createdAt: 1000, due: 5000, interval: 7, ease: 2.6, reps: 3, lapses: 1,
    state: 'review', lastGrade: 4, generatedBy: 'ai', updatedAt: 1000
  };
  const edited = applyEdit(base, { question: 'Q2', answer: 'A2' });
  check('编辑：question 已改', edited.question === 'Q2');
  check('编辑：due 保留', edited.due === 5000, edited.due);
  check('编辑：interval 保留', edited.interval === 7, edited.interval);
  check('编辑：ease 保留', edited.ease === 2.6, edited.ease);
  check('编辑：reps 保留', edited.reps === 3, edited.reps);
  check('编辑：lapses 保留', edited.lapses === 1, edited.lapses);
  check('编辑：state 保留', edited.state === 'review', edited.state);
  check('编辑：id 保留', edited.id === 'cm1');

  /* 试图改调度字段必须被忽略 */
  const evil = applyEdit(base, { due: 1, interval: 999, state: 'suspended', id: 'HACK', bookId: 'HACK', ease: 9 });
  check('防改：due', evil.due === 5000, evil.due);
  check('防改：interval', evil.interval === 7, evil.interval);
  check('防改：state', evil.state === 'review', evil.state);
  check('防改：id', evil.id === 'cm1', evil.id);
  check('防改：bookId', evil.bookId === 'bk1', evil.bookId);
  check('防改：ease', evil.ease === 2.6, evil.ease);

  /* 不改入参 */
  const snap = JSON.stringify(base);
  applyEdit(base, { question: 'X' });
  check('编辑不改入参', JSON.stringify(base) === snap);

  /* ---------- ② 暂停 / 恢复 ---------- */
  const paused = pauseCard(base);
  check('暂停 state', paused.state === 'suspended', paused.state);
  check('暂停记 pausedFrom', paused.pausedFrom === 'review', paused.pausedFrom);
  check('重复暂停不覆盖', pauseCard(paused).pausedFrom === 'review');
  const resumed = resumeCard(paused);
  check('恢复回原状态', resumed.state === 'review', resumed.state);
  check('恢复清 pausedFrom', resumed.pausedFrom === undefined, resumed.pausedFrom);
  eq('推断 new', resumeTargetState({ reps: 0 }), 'new');
  eq('推断 learning', resumeTargetState({ reps: 2, lastGrade: 2 }), 'learning');
  eq('推断 review', resumeTargetState({ reps: 2, lastGrade: 4 }), 'review');

  /* ---------- ③ newCard ---------- */
  const nc = newCard({ bookId: 'bk1', question: '新问题', answer: '新答案', chapterId: '2', chapterTitle: '第3章' });
  check('新卡 state=new', nc.state === 'new', nc.state);
  check('新卡 interval=0', nc.interval === 0);
  check('新卡 ease=2.5', nc.ease === 2.5);
  check('新卡 generatedBy=manual', nc.generatedBy === 'manual', nc.generatedBy);
  check('新卡 due 是数字', typeof nc.due === 'number');
  check('新卡有 id', typeof nc.id === 'string' && nc.id.length > 0);
  const generic = newCard({ bookId: 'bk1', question: 'Q', answer: 'A', chapterId: '' });
  check('通用卡片 chapterTitle=通用', generic.chapterTitle === '通用', generic.chapterTitle);
  let threw = false;
  try { newCard({ bookId: 'bk1', question: '', answer: 'A' }); } catch { threw = true; }
  check('空 question 抛错', threw);
  threw = false;
  try { newCard({ bookId: 'bk1', question: 'Q', answer: '' }); } catch { threw = true; }
  check('空 answer 抛错', threw);

  /* ---------- ④ isMastered ---------- */
  check('interval=20 未掌握', isMastered({ interval: 20, state: 'review' }) === false);
  check('interval=21 已掌握', isMastered({ interval: 21, state: 'review' }) === true);
  check('suspended 不算掌握', isMastered({ interval: 30, state: 'suspended' }) === false);

  /* ---------- ⑤⑥⑦ 真实 IndexedDB 批量操作 ---------- */
  const now = Date.now();
  const mk = (id, over) => ({
    id, bookId: 'bk-batch', chapterId: '0', chapterTitle: 'ch', cfi: '',
    question: 'q' + id, answer: 'a' + id, keyPoints: [], excerpt: '',
    createdAt: now, due: now + 86400000, interval: 5, ease: 2.4, reps: 2,
    lapses: 0, state: 'review', lastGrade: 4, generatedBy: 'ai', updatedAt: now, ...over
  });
  await storage.putCard(mk('bt1'));
  await storage.putCard(mk('bt2'));
  await storage.putCard(mk('bt3'));
  await new Promise(r => setTimeout(r, 400));

  /* 批量暂停 */
  const r1 = await storage.setCardsState(['bt1', 'bt2'], 'suspended');
  check('批量暂停返回 updated=2', r1?.updated === 2, JSON.stringify(r1));
  const [b1, b2, b3] = await Promise.all([
    storage.getCard('bt1'), storage.getCard('bt2'), storage.getCard('bt3')
  ]);
  check('bt1 已暂停', b1?.state === 'suspended', b1?.state);
  check('bt2 已暂停', b2?.state === 'suspended', b2?.state);
  check('bt3 未受影响', b3?.state === 'review', b3?.state);
  /* 关键：批量改状态不能动调度字段 */
  check('批量后 interval 保留', b1?.interval === 5, b1?.interval);
  check('批量后 ease 保留', b1?.ease === 2.4, b1?.ease);
  check('批量后 reps 保留', b1?.reps === 2, b1?.reps);
  check('批量后 due 保留', b1?.due === now + 86400000, b1?.due);
  check('批量后 question 保留', b1?.question === 'qbt1', b1?.question);

  /* 批量恢复 */
  const r2 = await storage.setCardsState(['bt1', 'bt2'], 'review');
  check('批量恢复 updated=2', r2?.updated === 2, JSON.stringify(r2));
  const b1b = await storage.getCard('bt1');
  check('恢复后 state=review', b1b?.state === 'review', b1b?.state);

  /* 缺失 id 跳过不抛错 */
  let err = null;
  let r3 = null;
  try { r3 = await storage.setCardsState(['bt1', 'no-such-card-xyz'], 'suspended'); } catch (e) { err = e; }
  check('缺失 id 不抛错', !err, err && err.message);
  check('缺失 id 只计存在的', r3?.updated === 1, JSON.stringify(r3));

  /* 空入参 */
  let r4 = null;
  try { r4 = await storage.setCardsState([], 'suspended'); } catch (e) { err = e; }
  check('空数组不抛错', !err && r4?.updated === 0, JSON.stringify(r4));

  /* ⑥ getCards 批量读 */
  const got = await storage.getCards(['bt1', 'bt2', 'bt3']);
  check('getCards 返回 3 张', Array.isArray(got) && got.length === 3, got?.length);
  check('getCards 内容正确', got.every(c => c.bookId === 'bk-batch'));
  const partial = await storage.getCards(['bt1', 'ghost-xx']);
  check('getCards 缺失 id 跳过', partial.length === 1, partial.length);

  /* ⑦ 原子性：一次批量后状态必须全部一致 */
  await storage.setCardsState(['bt1', 'bt2', 'bt3'], 'suspended');
  const allThree = await storage.getCards(['bt1', 'bt2', 'bt3']);
  check('批量后三张状态一致', allThree.every(c => c.state === 'suspended'), allThree.map(c => c.state).join(','));
  check('批量后调度字段全保留', allThree.every(c => c.interval === 5 && c.ease === 2.4));

  /* 清理 */
  for (const c of await storage.listCards()) await storage.deleteCard(c.id);
  await new Promise(r => setTimeout(r, 300));

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
