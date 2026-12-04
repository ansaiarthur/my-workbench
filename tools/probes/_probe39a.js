/* 探针 39a：仅验证 storage v2 迁移与新访问器（不依赖复习 UI）
   这样可以在 UI 完成前先确认存储层正确，缩小排错范围 */
import { storage } from '../../assets/js/lib/storage.js';
import { schedule, GRADE } from '../../assets/js/views/library/study/scheduler.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; log('FAIL[' + name + ']' + (extra !== undefined ? '=' + extra : '')); }
};
const DAY = 86400000;

try {
  /* 必须先让 storage 自己触发迁移：不带版本号的 indexedDB.open 会先建出一个空的 v1 库，
     之后模块的 v2 升级逻辑就没机会跑了（这个坑探针第一版踩过） */
  await storage.listBooks();
  await new Promise(r => setTimeout(r, 600));

  /* ① 迁移 */
  const d = await new Promise((ok, no) => {
    const rq = indexedDB.open('my-workbench');
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error);
  });
  check('version=2', d.version === 2, d.version);
  const names = Array.from(d.objectStoreNames);
  check('10 stores', names.length === 10, names.length);
  const idx = s => Array.from(d.transaction(s, 'readonly').objectStore(s).indexNames).sort();
  check('cards 索引', JSON.stringify(idx('cards')) === JSON.stringify(['bookId', 'due', 'state']), idx('cards').join(','));
  check('reviewLogs 索引', JSON.stringify(idx('reviewLogs')) === JSON.stringify(['cardId', 'ts']), idx('reviewLogs').join(','));
  check('studySessions 索引', JSON.stringify(idx('studySessions')) === JSON.stringify(['bookId', 'startedAt']), idx('studySessions').join(','));
  check('annotations 未变', JSON.stringify(idx('annotations')) === JSON.stringify(['bookId']));
  d.close();

  /* ② CRUD */
  const now = Date.now();
  const mk = (id, over) => ({
    id, bookId: 'bk1', chapterId: '0', chapterTitle: '第一章',
    cfi: '', question: 'Q' + id, answer: 'A' + id, keyPoints: ['k1'], excerpt: 'ex',
    createdAt: now, due: now + DAY, interval: 1, ease: 2.5, reps: 0, lapses: 0,
    state: 'new', lastGrade: null, ...over
  });
  for (const [id, over] of [['c1', {}], ['c2', { due: now - DAY }], ['c3', { due: now - 2 * DAY }],
                            ['c4', { due: now - 3 * DAY, state: 'suspended' }], ['c5', { due: now + 10 * DAY }]]) {
    await storage.putCard(mk(id, over));
  }
  check('listCards=5', (await storage.listCards()).length === 5);
  check('listCards(bk1)=5', (await storage.listCards('bk1')).length === 5);
  check('listCards(其他书)=0', (await storage.listCards('bkX')).length === 0);
  check('getCard', (await storage.getCard('c1'))?.id === 'c1');
  check('getCard 不存在=null', (await storage.getCard('zz')) === null);

  /* ③ 到期查询 */
  const due = await storage.listDueCards(now);
  check('due=2（排除 suspended 与未到期）', due.length === 2, due.length);
  check('due 升序', due[0].due <= due[1].due);
  check('due 首项 c3', due[0]?.id === 'c3', due[0]?.id);
  check('limit=1', (await storage.listDueCards(now, 1)).length === 1);
  check('countDue=2', (await storage.countDueCards(now)) === 2, await storage.countDueCards(now));

  /* ④ 删除 */
  await storage.deleteCard('c5');
  check('删除后 listCards=4', (await storage.listCards()).length === 4, (await storage.listCards()).length);

  /* ⑤ 评分串联 */
  const c3 = await storage.getCard('c3');
  const n3 = schedule(c3, GRADE.GOOD, now);
  await storage.putCard(n3);
  const r3 = await storage.getCard('c3');
  check('评分后 interval=1', r3.interval === 1, r3.interval);
  check('评分后 due 延后', r3.due > now);
  check('评分后到期数=1', (await storage.listDueCards(now)).length === 1, (await storage.listDueCards(now)).length);

  /* ⑥ 日志与会话 */
  await storage.putReviewLog({ id: 'r1', cardId: 'c3', ts: now, grade: 4, mode: 'self', latencyMs: 3000 });
  check('reviewLog(c3)=1', (await storage.listReviewLogs('c3')).length === 1);
  check('reviewLog 全部=1', (await storage.listReviewLogs()).length === 1);
  await storage.putStudySession({ id: 's1', bookId: 'bk1', chapterIds: ['0'], startedAt: now, endedAt: now + 1000, durationMs: 1000, cardsGenerated: 1 });
  check('studySession=1', (await storage.listStudySessions('bk1')).length === 1);

  /* ⑦ 备份覆盖 */
  const ex = await storage.exportAll();
  check('exportAll 10 表', Object.keys(ex.tables).length === 10, Object.keys(ex.tables).length);
  check('exportAll 含 cards', (ex.tables.cards || []).length === 4, (ex.tables.cards || []).length);
  check('exportAll 含 reviewLogs', (ex.tables.reviewLogs || []).length === 1);
  check('exportAll 含 studySessions', (ex.tables.studySessions || []).length === 1);

  /* ⑧ 老 store 未受影响 */
  check('listBooks', Array.isArray(await storage.listBooks()));
  check('listSkills', Array.isArray(await storage.listSkills()));
  check('getMeta 不存在=null', (await storage.getMeta('nope')) === null);

  log('RESULT pass=' + pass + ' fail=' + fail);
  const done = document.createElement('div'); done.id = '__probeDone'; document.body.append(done);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const done = document.createElement('div'); done.id = '__probeDone'; document.body.append(done);
}
