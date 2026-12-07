/* 学习与复习统计纯函数单测
   node assets/js/views/library/study/reviewStats.test.mjs */
import { summarizeReviewLogs, summarizeStudySessions, summarizeReviewsByBook, summarizeCardStates } from './reviewStats.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log('FAIL[' + name + ']\n  got =' + g + '\n  want=' + w); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('FAIL[' + name + ']' + (extra !== undefined ? ' =' + extra : '')); }
};

const now = new Date(2026, 11, 7, 12, 0, 0).getTime();
const day = 86400000;

/* ── reviewLogs ── */
const logs = [
  { id: 'l1', cardId: 'c1', ts: now, grade: 4, latencyMs: 1000 },
  { id: 'l2', cardId: 'c2', ts: now - day, grade: 2, latencyMs: 3000 },
  { id: 'l3', cardId: 'c1', ts: now - 40 * day, grade: 5, latencyMs: 9999 },
  { id: 'l4', cardId: 'c1', ts: now, grade: 5, latencyMs: 2000 }
];
const rs = summarizeReviewLogs(logs, { now, days: 30 });
eq('review-total', rs.total, 3);
eq('review-graded', rs.graded, 3);
eq('review-correct', rs.correct, 2);
ok('review-rate', Math.abs(rs.correctRate - 2 / 3) < 1e-9, rs.correctRate);
eq('review-latency', rs.avgLatencyMs, 2000);
eq('review-day-today', rs.byDay['2026-12-07'], { total: 2, correct: 2 });
eq('review-day-yesterday', rs.byDay['2026-12-06'], { total: 1, correct: 0 });

const noGrade = summarizeReviewLogs([{ id: 'x', ts: now }], { now });
ok('review-null-rate', noGrade.correctRate === null);

/* ── studySessions ── */
const sessions = [
  { id: 's1', bookId: 'b1', startedAt: now, durationMs: 60000, cardsGenerated: 2, kind: 'reading' },
  { id: 's2', bookId: 'b1', startedAt: now - day, durationMs: 30000, cardsGenerated: 0, kind: 'companion' },
  { id: 's3', bookId: 'b2', startedAt: now - 40 * day, durationMs: 999999, kind: 'reading' }
];
const ss = summarizeStudySessions(sessions, { now, days: 30 });
eq('study-count', ss.count, 2);
eq('study-total-ms', ss.totalMs, 90000);
eq('study-cards', ss.cardsGenerated, 2);
eq('study-kinds', ss.byKind, { reading: 1, companion: 1 });
eq('study-day', ss.byDay['2026-12-07'], { count: 1, ms: 60000 });

/* ── by book ── */
const cards = [
  { id: 'c1', bookId: 'b1' },
  { id: 'c2', bookId: 'b2' }
];
const byBook = summarizeReviewsByBook([
  { id: 'x1', cardId: 'c1', ts: now, grade: 4 },
  { id: 'x2', cardId: 'c2', ts: now, grade: 2 },
  { id: 'x3', cardId: 'c1', ts: now, grade: 5 }
], cards, { now, days: 30 });
eq('by-book-b1', [byBook.b1.total, byBook.b1.correct, byBook.b1.correctRate], [2, 2, 1]);
eq('by-book-b2', [byBook.b2.total, byBook.b2.correct, byBook.b2.correctRate], [1, 0, 0]);
ok('by-book-last-ts', byBook.b1.lastTs === now, byBook.b1.lastTs);

/* ── 卡片状态分布 ── */
const cardStates = summarizeCardStates([
  { id: 'c1', state: 'new', due: now - 1, interval: 0 },
  { id: 'c2', state: 'learning', due: now + 1000, interval: 1 },
  { id: 'c3', state: 'review', due: now, interval: 21 },
  { id: 'c4', state: 'suspended', due: now - 1, interval: 30 },
  { id: 'c5', state: 'weird', due: now, interval: 2 }
], { now });
eq('card-state-counts', [cardStates.total, cardStates.new, cardStates.learning, cardStates.review, cardStates.suspended],
  [5, 2, 1, 1, 1]);
eq('card-state-due', cardStates.due, 3);
eq('card-state-mastered', cardStates.mastered, 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
