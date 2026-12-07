/* 探针 77：P3 复习统计面板
   ────────────────────────────────────────────────────────────────
   仅验证统计页展示链路（数据聚合的纯函数由 reviewStats.test.mjs 覆盖）：
   卡片状态 / 复习次数 / 正确率 / 平均耗时 / 学习时长 / 按书复习。 */
import { storage } from '../../assets/js/lib/storage.js';
import { state } from '../../assets/js/views/library/state.js';
import { mountStats } from '../../assets/js/views/library/stats.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const now = Date.now();

try {
  await wait(400);
  await storage.putBook({ id: 'p3-book', title: '统计测试书', author: '测试', status: 'reading', addedAt: now });
  const cards = [
    { id: 'p3-c1', bookId: 'p3-book', state: 'new', due: now - 1000, interval: 0, createdAt: now },
    { id: 'p3-c2', bookId: 'p3-book', state: 'review', due: now + 86400000, interval: 21, createdAt: now },
    { id: 'p3-c3', bookId: 'p3-book', state: 'learning', due: now + 1000, interval: 1, createdAt: now },
    { id: 'p3-c4', bookId: 'p3-book', state: 'suspended', due: now - 1000, interval: 30, createdAt: now }
  ];
  for (const c of cards) await storage.putCard(c);
  for (const l of [
    { id: 'p3-l1', cardId: 'p3-c1', ts: now, grade: 4, latencyMs: 1000 },
    { id: 'p3-l2', cardId: 'p3-c1', ts: now - 1000, grade: 2, latencyMs: 3000 },
    { id: 'p3-l3', cardId: 'p3-c2', ts: now - 2000, grade: 5, latencyMs: 800 }
  ]) await storage.putReviewLog(l);
  await storage.putStudySession({ id: 'p3-s1', bookId: 'p3-book', startedAt: now, durationMs: 60000, cardsGenerated: 2, kind: 'reading' });
  await storage.putStudySession({ id: 'p3-s2', bookId: 'p3-book', startedAt: now - 86400000, durationMs: 120000, cardsGenerated: 0, kind: 'companion' });
  await wait(400);

  const root = document.createElement('div');
  document.body.appendChild(root);
  state.screen = 'stats';
  state.bookId = null;
  await mountStats(root);
  const text = root.textContent || '';
  log('TEXT=' + text.replace(/\s+/g, ' ').slice(0, 240));
  check('panel-title', text.includes('复习统计（近 30 天）'));
  check('review-count', text.includes('复习次数') && text.includes('3'));
  check('correct-rate', text.includes('67%'));
  check('card-total', text.includes('卡片总数') && text.includes('4'));
  check('due-count', text.includes('待复习'));
  check('review-chart', !!root.querySelector('svg[aria-label="近 14 天复习次数"]'));
  check('study-chart', !!root.querySelector('svg[aria-label="近 14 天学习时长"]'));
  check('study-summary', text.includes('2 次学习会话') && text.includes('3 分钟'));
  check('by-book', text.includes('按书复习') && text.includes('统计测试书'));
  check('book-review-line', text.includes('复习 3 次') && text.includes('正确率 67%'));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
