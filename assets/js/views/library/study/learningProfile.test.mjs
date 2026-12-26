/* 阶段 6 · learningProfile 单元测试（node 直接跑，零依赖）
   覆盖：四档掌握状态只由证据推导（阅读时长/卡片数不参与）/ 每本书知识点状态 /
         每周总结（近 7 天窗口）/ 盲区 / 下周复习建议 / 空数据不编造。 */
import assert from 'node:assert';
import {
  MASTERY_LEVELS, MASTERY_LABELS, MASTERY_NOTES,
  logOutcome, isRecallSuccess, isRecallFailure,
  cardMastery, buildBookProfiles, buildWeeklySummary
} from './learningProfile.js';

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();
const DAY = 86400000;
const mkCard = (id, over = {}) => ({ id, bookId: 'b1', question: '问题 ' + id, chapterTitle: '第1章', due: NOW - DAY, state: 'review', ...over });
const log = (id, cardId, over = {}) => ({ id, cardId, ts: NOW - 1000, grade: 4, outcome: 'good', ...over });

test('四档常量：已阅读 → 已解释 → 延迟回忆成功 → 能够迁移', () => {
  assert.deepStrictEqual([...MASTERY_LEVELS], ['read', 'explained', 'recalled', 'transfer']);
  assert.strictEqual(MASTERY_LABELS.read, '已阅读');
  assert.strictEqual(MASTERY_LABELS.explained, '已解释');
  assert.strictEqual(MASTERY_LABELS.recalled, '延迟回忆成功');
  assert.strictEqual(MASTERY_LABELS.transfer, '能够迁移');
  for (const k of MASTERY_LEVELS) assert.ok(MASTERY_NOTES[k]);
});

test('logOutcome：新日志用 outcome；旧日志回退 grade 口径', () => {
  assert.strictEqual(logOutcome({ outcome: 'transfer' }), 'transfer');
  assert.strictEqual(logOutcome({ grade: 5 }), 'good');
  assert.strictEqual(logOutcome({ grade: 2 }), 'partial');
  assert.strictEqual(logOutcome({ grade: 0 }), 'again');
  assert.strictEqual(logOutcome({}), '');
  assert.strictEqual(logOutcome(null), '');
  assert.ok(isRecallSuccess({ outcome: 'strong' }));
  assert.ok(isRecallSuccess({ grade: 4 }));
  assert.ok(!isRecallSuccess({ outcome: 'partial' }));
  assert.ok(isRecallFailure({ outcome: 'again' }));
  assert.ok(!isRecallFailure({ outcome: 'good' }));
});

test('cardMastery：没有证据 → 已阅读（不等于理解）', () => {
  const m = cardMastery(mkCard('c1'), []);
  assert.strictEqual(m.level, 'read');
  assert.strictEqual(m.label, '已阅读');
  assert.strictEqual(m.evidence.recalls, 0);
  assert.strictEqual(m.evidence.explained, false);
});

test('cardMastery：解释证据（firstExplanation / generatedBy feynman / understanding）→ 已解释', () => {
  assert.strictEqual(cardMastery(mkCard('c1', { firstExplanation: '我的解释' }), []).level, 'explained');
  assert.strictEqual(cardMastery(mkCard('c1', { generatedBy: 'feynman' }), []).level, 'explained');
  assert.strictEqual(cardMastery(mkCard('c1', { understanding: 'basic' }), []).level, 'explained');
  assert.strictEqual(cardMastery(mkCard('c1', { understanding: 'unknown' }), []).level, 'read');
});

test('cardMastery：成功回忆 → 延迟回忆成功；transfer / elaboration 回答 → 能够迁移', () => {
  assert.strictEqual(cardMastery(mkCard('c1'), [log('l1', 'c1', { outcome: 'good' })]).level, 'recalled');
  assert.strictEqual(cardMastery(mkCard('c1'), [log('l1', 'c1', { outcome: 'strong' })]).level, 'recalled');
  assert.strictEqual(cardMastery(mkCard('c1'), [log('l1', 'c1', { outcome: 'transfer' })]).level, 'transfer');
  const elab = cardMastery(mkCard('c1'), [log('l1', 'c1', { outcome: 'good', elaboration: { kind: 'phenomenon', answer: '能解释熬夜' } })]);
  assert.strictEqual(elab.level, 'transfer', '写了 elaboration 回答 = 迁移证据');
  assert.strictEqual(elab.evidence.transfers, 1);
  assert.strictEqual(elab.evidence.recalls, 1);
  assert.deepStrictEqual(elab.evidence.logIds, ['l1']);
});

test('cardMastery：partial / again 不算成功；只取本卡日志', () => {
  const c = mkCard('c1');
  const logs = [log('l1', 'c1', { outcome: 'partial' }), log('l2', 'c1', { outcome: 'again' }), log('l3', 'other', { outcome: 'transfer' })];
  const m = cardMastery(c, logs);
  assert.strictEqual(m.level, 'read');
  assert.strictEqual(m.evidence.recalls, 0);
  assert.strictEqual(m.evidence.transfers, 0);
  assert.deepStrictEqual(m.evidence.logIds, ['l1', 'l2']);
});

test('buildBookProfiles：按书分组 + 四档计数 + 缺书兜底', () => {
  const cards = [
    mkCard('a', { bookId: 'b1' }),
    mkCard('b', { bookId: 'b1', firstExplanation: 'x' }),
    mkCard('c', { bookId: 'b1' }),
    mkCard('d', { bookId: 'b2' })
  ];
  const logs = [log('l1', 'c', { outcome: 'good' }), log('l2', 'c', { outcome: 'transfer' })];
  const profiles = buildBookProfiles({ cards, logs, books: [{ id: 'b1', title: '书一' }] });
  assert.strictEqual(profiles.length, 2);
  const b1 = profiles.find(p => p.bookId === 'b1');
  assert.strictEqual(b1.title, '书一');
  assert.strictEqual(b1.total, 3);
  assert.deepStrictEqual(b1.counts, { read: 1, explained: 1, recalled: 0, transfer: 1 });
  const b2 = profiles.find(p => p.bookId === 'b2');
  assert.strictEqual(b2.title, '已删除的书');
  assert.deepStrictEqual(b2.counts, { read: 1, explained: 0, recalled: 0, transfer: 0 });
  /* 每个点都有依据字段 */
  for (const p of b1.points) assert.ok('cardId' in p && 'level' in p && 'label' in p && Array.isArray(p.logIds));
  assert.deepStrictEqual(buildBookProfiles({ cards: [], logs: [], books: [] }), []);
});

test('buildWeeklySummary：空数据 → hasAnything=false，不编造', () => {
  const w = buildWeeklySummary({ cards: [], logs: [], sessions: [], books: [], now: NOW });
  assert.strictEqual(w.hasAnything, false);
  assert.strictEqual(w.reading.sessions, 0);
  assert.strictEqual(w.reading.durationMs, 0);
  assert.deepStrictEqual(w.recalls, []);
  assert.deepStrictEqual(w.gaps, []);
  assert.deepStrictEqual(w.suggestions, []);
  assert.strictEqual(w.guide.sessions, 0);
});

test('buildWeeklySummary：近 7 天窗口（更早的记录不算）', () => {
  const cards = [mkCard('c1', { due: NOW + 10 * DAY })];
  const logs = [
    log('in', 'c1', { ts: NOW - DAY, outcome: 'good' }),
    log('old', 'c1', { ts: NOW - 8 * DAY, outcome: 'strong' })
  ];
  const w = buildWeeklySummary({ cards, logs, sessions: [], books: [], now: NOW });
  assert.strictEqual(w.counts.reviewed, 1);
  assert.strictEqual(w.recalls.length, 1);
  assert.strictEqual(w.recalls[0].cardId, 'c1');
  assert.strictEqual(w.recalls[0].successes, 1);
  assert.ok(w.hasAnything);
});

test('buildWeeklySummary：阅读 / 理解练习 / 陪读来自 studySessions（kind）', () => {
  const sessions = [
    { kind: 'reading', bookId: 'b1', startedAt: NOW - DAY, durationMs: 60000, chapterIds: ['0', '1'] },
    { kind: 'reading', bookId: 'b2', startedAt: NOW - 2 * DAY, durationMs: 30000, chapterIds: ['0'] },
    { kind: 'guide', bookId: 'b1', startedAt: NOW - DAY, durationMs: 20000 },
    { kind: 'companion', bookId: 'b1', startedAt: NOW - DAY, durationMs: 10000 },
    { kind: 'reading', bookId: 'b1', startedAt: NOW - 30 * DAY, durationMs: 99999, chapterIds: ['9'] }
  ];
  const w = buildWeeklySummary({ sessions, books: [{ id: 'b1', title: '书一' }, { id: 'b2', title: '书二' }], now: NOW });
  assert.strictEqual(w.reading.sessions, 2);
  assert.strictEqual(w.reading.durationMs, 90000);
  assert.deepStrictEqual(w.reading.bookTitles.sort(), ['书一', '书二'].sort());
  assert.strictEqual(w.reading.chapters, 2);
  assert.strictEqual(w.guide.sessions, 1);
  assert.strictEqual(w.companion.sessions, 1);
});

test('buildWeeklySummary：理解练习卡（feynman）与延迟回忆成功 / 反复盲区', () => {
  const cards = [
    mkCard('c1', { generatedBy: 'feynman', firstExplanation: '我的解释', updatedAt: NOW - 1000 }),
    mkCard('c2', { updatedAt: NOW - DAY }),
    mkCard('c3')
  ];
  const logs = [
    log('l1', 'c2', { outcome: 'good', ts: NOW - 1000 }),
    log('l2', 'c3', { outcome: 'partial', ts: NOW - 2000 }),
    log('l3', 'c3', { outcome: 'again', ts: NOW - 3000 }),
    log('l4', 'c1', { outcome: 'transfer', ts: NOW - 4000 })
  ];
  const w = buildWeeklySummary({ cards, logs, now: NOW });
  assert.strictEqual(w.guide.explanations, 1);
  assert.strictEqual(w.guide.items[0].cardId, 'c1');
  assert.strictEqual(w.guide.items[0].question, '问题 c1');
  assert.ok(w.recalls.some(r => r.cardId === 'c2'));
  assert.ok(w.recalls.some(r => r.cardId === 'c1' && r.transfers === 1));
  assert.strictEqual(w.gaps.length, 1);
  assert.strictEqual(w.gaps[0].cardId, 'c3');
  assert.strictEqual(w.gaps[0].failures, 2);
});

test('buildWeeklySummary：下周建议来自当前到期卡（优先级 + 逾期理由），最多 dailyGoal 个', () => {
  const cards = [
    mkCard('old', { due: NOW - 5 * DAY }),
    mkCard('important', { due: NOW - DAY, importance: 1 }),
    mkCard('today', { due: NOW - 1000 }),
    mkCard('future', { due: NOW + 5 * DAY }),
    mkCard('susp', { due: NOW - 9 * DAY, state: 'suspended' })
  ];
  const w = buildWeeklySummary({ cards, now: NOW, dailyGoal: 2 });
  assert.strictEqual(w.suggestions.length, 2);
  assert.strictEqual(w.suggestions[0].cardId, 'old');
  assert.strictEqual(w.suggestions[0].overdueDays, 5);
  assert.ok(/已逾期 5 天/.test(w.suggestions[0].reason));
  assert.strictEqual(w.suggestions[1].cardId, 'important');
  assert.ok(w.suggestions[1].importance);
  assert.ok(!w.suggestions.some(s => s.cardId === 'future' || s.cardId === 'susp'));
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
