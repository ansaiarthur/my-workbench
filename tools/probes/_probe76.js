/* 探针 76：P1 学习埋点
   ────────────────────────────────────────────────────────────────
   ① 阅读计时停止时写 studySessions（bookId / chapterIds / durationMs /
      cardsGenerated / kind）
   ② 记录本轮访问章节与生成卡片数
   ③ reviewLogs 被读取并聚合（次数 / 正确率 / 按天）
   ④ 统计页出现「学习与复习」区块并显示对应数字 */
import { state } from '../../assets/js/views/library/state.js';
import { startTimer, stopTimer, noteChapterVisit, recordCardsGenerated, mountStats } from '../../assets/js/views/library/stats.js';
import { storage } from '../../assets/js/lib/storage.js';
import { summarizeReviewLogs } from '../../assets/js/views/library/study/reviewStats.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  await wait(500);
  const bookId = 'probe-study-book';
  for (const s of await storage.listStudySessions(bookId)) await storage.deleteStudySession(s.id);
  for (const l of await storage.listReviewLogs()) await storage.deleteReviewLog(l.id);

  /* ① 阅读计时：不真的开 EPUB，直接给 stats.js 提供 reader 状态。 */
  state.screen = 'reader';
  state.bookId = bookId;
  state.sectionIndex = 2;
  startTimer();
  await wait(200);
  noteChapterVisit(3);
  recordCardsGenerated(2);
  await wait(10300);   // 跨过一个 10s tick，activeMs 至少 10000
  stopTimer();
  await wait(500);

  const sessions = await storage.listStudySessions(bookId);
  log('SESSIONS=' + JSON.stringify(sessions));
  check('study-session-count', sessions.length === 1, sessions.length);
  const s = sessions[0] || {};
  check('study-session-book', s.bookId === bookId, s.bookId);
  check('study-session-duration', Number(s.durationMs) >= 10000, s.durationMs);
  check('study-session-chapters', Array.isArray(s.chapterIds) && s.chapterIds.includes('2') && s.chapterIds.includes('3'), s.chapterIds?.join(','));
  check('study-session-cards', s.cardsGenerated === 2, s.cardsGenerated);
  check('study-session-kind', s.kind === 'reading', s.kind);
  check('study-session-times', Number.isFinite(s.startedAt) && Number.isFinite(s.endedAt) && s.endedAt >= s.startedAt, `${s.startedAt}|${s.endedAt}`);

  /* ② reviewLogs 聚合：3 条记录中 2 条 grade>=3 */
  const now = Date.now();
  await storage.putReviewLog({ id: 'pr-1', cardId: 'pc-1', ts: now, grade: 4, latencyMs: 1200 });
  await storage.putReviewLog({ id: 'pr-2', cardId: 'pc-1', ts: now - 1000, grade: 2, latencyMs: 3000 });
  await storage.putReviewLog({ id: 'pr-3', cardId: 'pc-2', ts: now - 2000, grade: 5, latencyMs: 800 });
  const logs = await storage.listReviewLogs();
  const rs = summarizeReviewLogs(logs, { now, days: 30 });
  log('REVIEW=' + JSON.stringify(rs));
  check('review-read-count', rs.total === 3, rs.total);
  check('review-read-correct', rs.correct === 2, rs.correct);
  check('review-read-rate', Math.round(rs.correctRate * 100) === 67, rs.correctRate);

  /* ③ 统计页渲染：学习会话 + 复习次数 + 正确率 */
  const root = document.createElement('div');
  document.body.appendChild(root);
  state.screen = 'stats';
  await mountStats(root);
  const text = root.textContent || '';
  log('STATS=' + text.replace(/\s+/g, ' ').slice(0, 180));
  check('stats-block', text.includes('学习与复习'));
  check('stats-study-count', text.includes('学习会话') && text.includes('1'), text.slice(0, 100));
  check('stats-review-count', text.includes('复习次数') && text.includes('3'), text.slice(0, 100));
  check('stats-review-rate', text.includes('67%'), text.slice(0, 160));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
