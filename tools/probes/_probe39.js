/* 探针 39：AI 陪读与复习 · 第一阶段
   验收点：
   ① 迁移到 v2 后 10 个 store 都存在，三个新 store 索引正确
   ② cards/reviewLogs/studySessions 可增删改查
   ③ listDueCards 走 due 索引且按升序、过滤 suspended、尊重 limit
   ④ countDueCards 正确
   ⑤ schedule 与 storage 串联：评分后 due 更新且落库
   ⑥ 复习 Tab 渲染、自评流程、评分落库
   ⑦ 现有 7 个 store 未受影响
   用 tools/cdp-run.js 真实时间运行 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { schedule, GRADE, dueLabel } from '../../assets/js/views/library/study/scheduler.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const DAY = 86400000;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; }
  else { fail++; log('FAIL[' + name + ']' + (extra !== undefined ? '=' + extra : '')); }
};

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  mount(document.getElementById('app'));
  await wait(2200);

  /* ---------- ① 迁移与索引 ---------- */
  const dbs = await new Promise((ok, no) => {
    const rq = indexedDB.open('my-workbench');
    rq.onsuccess = () => { const d = rq.result; ok(d); };
    rq.onerror = () => no(rq.error);
  });
  check('db version = 2', dbs.version === 2, dbs.version);
  const names = Array.from(dbs.objectStoreNames);
  check('store 总数 = 10', names.length === 10, names.length);
  ['cards', 'reviewLogs', 'studySessions'].forEach(s => check('有 store ' + s, names.includes(s)));

  const idxOf = s => {
    const t = dbs.transaction(s, 'readonly');
    return Array.from(t.objectStore(s).indexNames).sort();
  };
  const ci = idxOf('cards');
  check('cards 索引 = bookId,due,state', JSON.stringify(ci) === JSON.stringify(['bookId', 'due', 'state']), ci.join(','));
  const ri = idxOf('reviewLogs');
  check('reviewLogs 索引 = cardId,ts', JSON.stringify(ri) === JSON.stringify(['cardId', 'ts']), ri.join(','));
  const si = idxOf('studySessions');
  check('studySessions 索引 = bookId,startedAt', JSON.stringify(si) === JSON.stringify(['bookId', 'startedAt']), si.join(','));
  /* 老 store 索引未被改坏 */
  check('annotations 仍只有 bookId', JSON.stringify(idxOf('annotations')) === JSON.stringify(['bookId']));
  check('books 仍无索引', idxOf('books').length === 0);
  dbs.close();

  /* ---------- ② 三个新 store 的读写 ---------- */
  const now = Date.now();
  const mk = (id, over) => ({
    id, bookId: 'bk1', chapterId: '0', chapterTitle: '第一章',
    cfi: 'epubcfi(/6/4!/4/2)', question: '问题 ' + id, answer: '答案 ' + id,
    keyPoints: ['要点一', '要点二'], excerpt: '摘录', createdAt: now,
    due: now + DAY, interval: 1, ease: 2.5, reps: 0, lapses: 0,
    state: 'new', lastGrade: null, ...over
  });
  await storage.putCard(mk('c1'));
  await storage.putCard(mk('c2', { due: now - DAY }));
  await storage.putCard(mk('c3', { due: now - 2 * DAY }));
  await storage.putCard(mk('c4', { due: now - 3 * DAY, state: 'suspended' }));
  await storage.putCard(mk('c5', { due: now + 10 * DAY }));
  const allCards = await storage.listCards();
  check('listCards 全部 = 5', allCards.length === 5, allCards.length);
  const byBook = await storage.listCards('bk1');
  check('listCards(bookId) = 5', byBook.length === 5, byBook.length);
  const one = await storage.getCard('c1');
  check('getCard 命中', one && one.id === 'c1');
  check('getCard 不存在的返回 null', (await storage.getCard('nope')) === null);

  /* ---------- ③ listDueCards：索引范围 + 过滤 + 升序 + limit ---------- */
  const due = await storage.listDueCards(now);
  /* 到期的是 c2/c3（c4 被 suspended 过滤，c1/c5 未到期） */
  check('listDueCards 数量 = 2', due.length === 2, due.length);
  check('listDueCards 不含 suspended', !due.some(c => c.id === 'c4'), due.map(c => c.id).join(','));
  check('listDueCards 按 due 升序', due[0].due <= due[1].due, due.map(c => c.due).join(','));
  check('listDueCards 首项是最早到期的 c3', due[0]?.id === 'c3', due[0]?.id);
  const limited = await storage.listDueCards(now, 1);
  check('limit=1 生效', limited.length === 1, limited.length);

  /* ---------- ④ countDueCards ---------- */
  const cnt = await storage.countDueCards(now);
  check('countDueCards = 2', cnt === 2, cnt);

  /* ---------- ⑤ schedule 与 storage 串联 ---------- */
  const before = await storage.getCard('c3');
  const after = schedule(before, GRADE.GOOD, now);
  await storage.putCard(after);
  const reread = await storage.getCard('c3');
  check('评分后 interval = 1', reread.interval === 1, reread.interval);
  check('评分后 reps = 1', reread.reps === 1, reread.reps);
  check('评分后 due 已延后', reread.due > now, reread.due - now);
  check('评分后 state = review', reread.state === 'review', reread.state);
  const dueAfter = await storage.listDueCards(now);
  check('评分后到期数减为 1', dueAfter.length === 1, dueAfter.length);

  /* 评分落 reviewLog */
  await storage.putReviewLog({ id: 'r1', cardId: 'c3', ts: now, grade: GRADE.GOOD, mode: 'self', latencyMs: 4200 });
  const logs = await storage.listReviewLogs('c3');
  check('reviewLog 落库', logs.length === 1 && logs[0].grade === 4, logs.length);
  const allLogs = await storage.listReviewLogs();
  check('listReviewLogs 全部 = 1', allLogs.length === 1, allLogs.length);

  /* studySession */
  await storage.putStudySession({ id: 's1', bookId: 'bk1', chapterIds: ['0'], startedAt: now, endedAt: now + 60000, durationMs: 60000, cardsGenerated: 3 });
  const ss = await storage.listStudySessions('bk1');
  check('studySession 落库', ss.length === 1, ss.length);

  /* ---------- ⑦ 现有 7 个 store 未受影响 ---------- */
  check('listBooks 可用', Array.isArray(await storage.listBooks()));
  check('listAnnotations 可用', Array.isArray(await storage.listAnnotations('bk1')));
  check('listSkills 可用', Array.isArray(await storage.listSkills()));
  check('getMeta 可用', (await storage.getMeta('nonexistent')) === null);
  const exported = await storage.exportAll();
  check('exportAll 含 10 张表', Object.keys(exported.tables).length === 10, Object.keys(exported.tables).length);
  check('exportAll 含 cards 数据', (exported.tables.cards || []).length === 5, (exported.tables.cards || []).length);
  check('exportAll 含 reviewLogs', (exported.tables.reviewLogs || []).length === 1);
  check('exportAll 含 studySessions', (exported.tables.studySessions || []).length === 1);

  /* ---------- ⑥ 复习 Tab ---------- */
  state.screen = 'review';
  const idxMod = await import('../../assets/js/views/library/index.js');
  idxMod.mount(document.getElementById('app'));
  await wait(900);
  const tabs = Array.from(document.querySelectorAll('#libTabs .tab')).map(e => e.textContent.trim());
  check('Tab 含「复习」', tabs.includes('复习'), tabs.join(','));
  const body = $('#libBody');
  check('复习 Tab 已渲染内容', !!body && body.innerHTML.length > 50, body ? body.innerHTML.length : 0);
  const hasDue = /待复习|到期|今日/.test(body?.textContent || '');
  check('复习页显示待复习信息', hasDue, (body?.textContent || '').slice(0, 60));

  /* 第二阶段起复习 Tab 首屏是「按书文件夹」，全局队列要点「全部书籍」才进得去。
     这里先验文件夹视图，再进全局队列验第一阶段的评分流程。 */
  const allBooksBtn = Array.from(document.querySelectorAll('#libBody button'))
    .find(b => /全部书籍/.test(b.textContent));
  check('首屏有「全部书籍」入口', !!allBooksBtn);
  if (allBooksBtn) {
    allBooksBtn.click();
    await wait(700);
  }

  /* 阶段 4 起队列是「主动回忆」流程：这里验「未尝试就看答案 → 不算成功回忆 → 仍写 reviewLog」。
     （阶段 4 的完整主动回忆 / 提示 / AI 评估 / 自评 / 阶梯见 _probe93。） */
  const showBtn = Array.from(document.querySelectorAll('#libBody button')).find(b => /显示答案|查看答案/.test(b.textContent));
  if (showBtn) {
    showBtn.click();
    await wait(300);
    check('看答案后提示「不算成功回忆」', /不会记为成功回忆/.test(document.querySelector('#libBody')?.textContent || ''));
    const contBtn = document.querySelector('#libBody [data-act="recall-peek-continue"]');
    check('有「按未记住安排」按钮', !!contBtn);
    if (contBtn) {
      const logsBefore = (await storage.listReviewLogs()).length;
      contBtn.click();
      await wait(700);
      const logsAfter = (await storage.listReviewLogs()).length;
      check('看答案后写入 reviewLog', logsAfter === logsBefore + 1, logsBefore + '->' + logsAfter);
      const allLogs2 = await storage.listReviewLogs();
      const peekLog = allLogs2.find(l => l.peeked === true);
      check('看过答案记为未提取成功（outcome=again）', !!peekLog && peekLog.outcome === 'again');
    }
  } else {
    check('存在「显示答案」按钮', false, '未找到');
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
