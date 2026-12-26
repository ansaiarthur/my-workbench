/* 阶段 5 · todayLearning 纯函数单测（node 直接跑，零依赖）
   覆盖：今日到期数 / 今日建议 1–3 个（沿用阶段 4 的优先级）/ 上次继续阅读 /
         待理解问题 / 近 7 天进展 / 今天真正理解了哪个知识点。 */
import assert from 'node:assert';
import { buildTodayLearning, latestSuccessCardId } from './todayLearning.js';

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();
const DAY = 86400000;

const mkCard = (id, over = {}) => ({
  id, bookId: 'b1', question: '问题 ' + id, chapterTitle: '第1章',
  due: NOW - DAY, state: 'review', interval: 3, ladderStep: 1, importance: 0, ...over
});
const mkBook = (id, over = {}) => ({ id, title: '书 ' + id, lastOpen: 0, progress: 0, ...over });

test('空输入：不抛错，全 0 / null', () => {
  const t = buildTodayLearning({ now: NOW });
  assert.strictEqual(t.dueCount, 0);
  assert.strictEqual(t.focusCount, 0);
  assert.deepStrictEqual(t.suggestions, []);
  assert.strictEqual(t.lastRead, null);
  assert.strictEqual(t.pendingQuestion, null);
  assert.strictEqual(t.dailyGoal, 3);
  assert.deepStrictEqual(t.recent, { reviewed7d: 0, success7d: 0, lastReviewedAt: null, understoodToday: '', todayReviewed: 0 });
});

test('今日建议最多 dailyGoal 个（默认 3）；按 逾期→重点→失败→due 排序', () => {
  const cards = [
    mkCard('today', { due: NOW - 1000 }),
    mkCard('old', { due: NOW - 5 * DAY }),
    mkCard('important', { due: NOW - 1000, importance: 1 }),
    mkCard('fails', { due: NOW - 1000, lapses: 2 }),
    mkCard('more', { due: NOW - 1000 })
  ];
  const t = buildTodayLearning({ dueCards: cards, dueCount: 9, books: [mkBook('b1')], now: NOW });
  assert.strictEqual(t.dueCount, 9, 'dueCount 用传入的真实总数（不被 suggestions 长度替代）');
  assert.strictEqual(t.dailyGoal, 3);
  assert.strictEqual(t.focusCount, 3);
  assert.strictEqual(t.suggestions.length, 3);
  assert.deepStrictEqual(t.suggestions.map(s => s.id), ['old', 'important', 'fails']);
  assert.strictEqual(t.suggestions[0].overdueDays, 5);
  assert.strictEqual(t.suggestions[1].importance, true);
  assert.strictEqual(t.suggestions[0].bookTitle, '书 b1');
});

test('dailyGoal 可调：1 个 / 5 个；非法 → 3；钳 1–20', () => {
  const cards = ['a', 'b', 'c', 'd', 'e'].map((id, i) => mkCard(id, { due: NOW - i * 1000 }));
  assert.strictEqual(buildTodayLearning({ dueCards: cards, dailyGoal: 1, now: NOW }).suggestions.length, 1);
  assert.strictEqual(buildTodayLearning({ dueCards: cards, dailyGoal: 5, now: NOW }).suggestions.length, 5);
  assert.strictEqual(buildTodayLearning({ dueCards: cards, dailyGoal: 'x', now: NOW }).dailyGoal, 3);
  assert.strictEqual(buildTodayLearning({ dueCards: cards, dailyGoal: 99, now: NOW }).dailyGoal, 20);
});

test('排除 suspended 与未到期', () => {
  const cards = [
    mkCard('ok', { due: NOW - 1000 }),
    mkCard('susp', { due: NOW - 2 * DAY, state: 'suspended' }),
    mkCard('future', { due: NOW + DAY })
  ];
  const t = buildTodayLearning({ dueCards: cards, dueCount: 1, now: NOW });
  assert.deepStrictEqual(t.suggestions.map(s => s.id), ['ok']);
});

test('上次继续阅读：取 lastOpen 最大的书（无 lastOpen → null）', () => {
  const books = [
    mkBook('b1', { lastOpen: 100, progress: 0.2 }),
    mkBook('b2', { lastOpen: 500, progress: 0.45 }),
    mkBook('b3', { lastOpen: 0 })
  ];
  const t = buildTodayLearning({ books, now: NOW });
  assert.strictEqual(t.lastRead.id, 'b2');
  assert.strictEqual(t.lastRead.title, '书 b2');
  assert.strictEqual(t.lastRead.progress, 0.45);
  assert.strictEqual(buildTodayLearning({ books: [mkBook('x')], now: NOW }).lastRead, null);
});

test('待理解问题透传（空 / 无 question → null）', () => {
  const t = buildTodayLearning({ pendingQuestion: { question: '为什么先回忆？', chapterTitle: '第 2 章', bookTitle: '书', createdAt: 123 }, now: NOW });
  assert.strictEqual(t.pendingQuestion.question, '为什么先回忆？');
  assert.strictEqual(t.pendingQuestion.chapterTitle, '第 2 章');
  assert.strictEqual(buildTodayLearning({ pendingQuestion: null, now: NOW }).pendingQuestion, null);
  assert.strictEqual(buildTodayLearning({ pendingQuestion: { question: '' }, now: NOW }).pendingQuestion, null);
});

test('近 7 天进展：只算窗口内；grade>=3 算成功；lastReviewedAt 最大 ts', () => {
  const logs = [
    { ts: NOW - 1000, grade: 4 },
    { ts: NOW - 2 * DAY, grade: 2 },
    { ts: NOW - 8 * DAY, grade: 5 },
    { ts: NOW - 3 * DAY, grade: 5 }
  ];
  const t = buildTodayLearning({ logs, now: NOW });
  assert.strictEqual(t.recent.reviewed7d, 3);
  assert.strictEqual(t.recent.success7d, 2);
  assert.strictEqual(t.recent.lastReviewedAt, NOW - 1000);
  assert.strictEqual(t.recent.todayReviewed, 1);
  assert.strictEqual(t.recent.understoodToday, '');
  const t2 = buildTodayLearning({ logs, understoodToday: ' 复利为什么会产生长期优势？ ', now: NOW });
  assert.strictEqual(t2.recent.understoodToday, '复利为什么会产生长期优势？');
});

test('latestSuccessCardId：今天最近一次 grade>=4 的 cardId；没有 → null', () => {
  const logs = [
    { cardId: 'c1', ts: NOW - 100, grade: 5 },
    { cardId: 'c2', ts: NOW - 1000, grade: 4 },
    { cardId: 'old', ts: NOW - DAY - 1000, grade: 5 },
    { cardId: 'low', ts: NOW - 50, grade: 2 }
  ];
  assert.strictEqual(latestSuccessCardId(logs, NOW), 'c1');
  assert.strictEqual(latestSuccessCardId([{ cardId: 'x', ts: NOW - 1000, grade: 2 }], NOW), null);
  assert.strictEqual(latestSuccessCardId([], NOW), null);
  assert.strictEqual(latestSuccessCardId(null, NOW), null);
});

/* ---------- 执行 ---------- */
for (const [name, fn] of cases) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log(`\n通过 ${passed}/${cases.length} 个用例`);
if (passed !== cases.length) {
  console.error(`失败 ${cases.length - passed} 个`);
  process.exit(1);
}
