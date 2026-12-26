/* 阶段 4 · recallSchedule 单元测试（node 直接跑，零依赖）
   覆盖：可配置阶梯 / 档位推断 / 五档结果 → 下一档 / 自评+AI 合成 / 逾期处理 /
         每日重点队列排序 / 延期 / 复习记录字段 / 本地自然日 due。 */
import assert from 'node:assert';
import {
  DEFAULT_LADDER, DEFAULT_DAILY_GOAL, MAX_DAILY_GOAL,
  OUTCOMES, OUTCOME_LABELS, OUTCOME_GRADE,
  normalizeLadder, parseLadder, clampDailyGoal, normalizeOutcome, isOutcome,
  dueAtLocalDay, overdueDaysOf, ladderStepOf, nextStepFor,
  combineRecallOutcome, scheduleDecision, scheduleRecall, explainDecision,
  buildDailyQueue, compareQueueCards, failureCountOf, snoozeCard, buildReviewLog
} from './recallSchedule.js';

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const localDay = (y, m, d, h = 12, mi = 0) => new Date(y, m - 1, d, h, mi, 0, 0).getTime();
const newCard = (over = {}) => ({
  id: 'c1', bookId: 'b1', question: 'Q', answer: 'A', keyPoints: ['k1', 'k2'],
  interval: 0, ease: 2.5, reps: 0, lapses: 0, state: 'new', lastGrade: null, due: 0, ...over
});

/* ---------- 1. 配置清洗 ---------- */

test('默认阶梯是冻结的 1/3/7/16/35，默认每日目标 3', () => {
  assert.deepStrictEqual([...DEFAULT_LADDER], [1, 3, 7, 16, 35]);
  assert.ok(Object.isFrozen(DEFAULT_LADDER));
  assert.strictEqual(DEFAULT_DAILY_GOAL, 3);
  assert.strictEqual(MAX_DAILY_GOAL, 20);
});

test('normalizeLadder：数组 / 文本都能读，去重排序', () => {
  assert.deepStrictEqual(normalizeLadder([1, 3, 7, 16, 35]), [1, 3, 7, 16, 35]);
  assert.deepStrictEqual(normalizeLadder('1,3,7,16,35'), [1, 3, 7, 16, 35]);
  assert.deepStrictEqual(normalizeLadder(' 7 3 1 '), [1, 3, 7]);
  assert.deepStrictEqual(normalizeLadder('1、3、7'), [1, 3, 7]);
  assert.deepStrictEqual(normalizeLadder('3,1,3,7'), [1, 3, 7], '去重 + 升序');
  assert.deepStrictEqual(normalizeLadder('1，4，9'), [1, 4, 9], '中文逗号');
});

test('normalizeLadder：非法输入回退默认值（不抛错）', () => {
  assert.deepStrictEqual(normalizeLadder(''), [...DEFAULT_LADDER]);
  assert.deepStrictEqual(normalizeLadder(null), [...DEFAULT_LADDER]);
  assert.deepStrictEqual(normalizeLadder(undefined), [...DEFAULT_LADDER]);
  assert.deepStrictEqual(normalizeLadder('1'), [...DEFAULT_LADDER], '至少 2 档');
  assert.deepStrictEqual(normalizeLadder('0,2,4'), [2, 4], '0 被丢掉，剩下的仍是合法阶梯');
  assert.deepStrictEqual(normalizeLadder('-1,2'), [...DEFAULT_LADDER]);
  assert.deepStrictEqual(normalizeLadder('abc,def'), [...DEFAULT_LADDER]);
  assert.deepStrictEqual(normalizeLadder('1,2,3,4,5,6,7,8,9,10,11,12,13'), [...DEFAULT_LADDER], '最多 12 档');
  assert.deepStrictEqual(normalizeLadder('1.6,4.4'), [2, 4], '四舍五入');
});

test('parseLadder 与 normalizeLadder 等价；结果总是新数组（可安全修改）', () => {
  assert.deepStrictEqual(parseLadder('1,3,7'), [1, 3, 7]);
  const a = normalizeLadder(DEFAULT_LADDER);
  a.push(999);
  assert.deepStrictEqual([...DEFAULT_LADDER], [1, 3, 7, 16, 35], '默认值不被外部改坏');
});

test('clampDailyGoal：默认 3；0→1；99→20；非法→3', () => {
  assert.strictEqual(clampDailyGoal(undefined), 3);
  assert.strictEqual(clampDailyGoal(null), 3);
  assert.strictEqual(clampDailyGoal(''), 3);
  assert.strictEqual(clampDailyGoal('abc'), 3);
  assert.strictEqual(clampDailyGoal(0), 1);
  assert.strictEqual(clampDailyGoal(-5), 1);
  assert.strictEqual(clampDailyGoal(99), 20);
  assert.strictEqual(clampDailyGoal('5'), 5);
  assert.strictEqual(clampDailyGoal(2.6), 3);
});

test('normalizeOutcome：合法值原样；非法 → again', () => {
  for (const o of OUTCOMES) assert.strictEqual(normalizeOutcome(o), o);
  assert.strictEqual(normalizeOutcome('nope'), 'again');
  assert.strictEqual(normalizeOutcome(undefined), 'again');
  assert.ok(isOutcome('transfer') && !isOutcome('easy'));
  assert.strictEqual(OUTCOME_GRADE.again, 0);
  assert.strictEqual(OUTCOME_GRADE.partial, 2);
  assert.strictEqual(OUTCOME_GRADE.good, 4);
  assert.strictEqual(OUTCOME_GRADE.strong, 5);
  assert.strictEqual(OUTCOME_GRADE.transfer, 5);
  assert.ok(OUTCOME_LABELS.again && OUTCOME_LABELS.partial && OUTCOME_LABELS.good && OUTCOME_LABELS.strong);
});

/* ---------- 2. 本地自然日 / 逾期 ---------- */

test('dueAtLocalDay：加日历天，落在本地 00:00；跨月/跨年正确', () => {
  const now = localDay(2026, 12, 26, 23, 50);
  const d1 = new Date(dueAtLocalDay(now, 1));
  assert.strictEqual(d1.getFullYear(), 2026);
  assert.strictEqual(d1.getMonth(), 11);
  assert.strictEqual(d1.getDate(), 27);
  assert.strictEqual(d1.getHours(), 0);
  assert.strictEqual(d1.getMinutes(), 0);

  const d2 = new Date(dueAtLocalDay(localDay(2026, 12, 31, 8), 1));
  assert.strictEqual(d2.getFullYear(), 2027);
  assert.strictEqual(d2.getMonth(), 0);
  assert.strictEqual(d2.getDate(), 1);

  const d3 = new Date(dueAtLocalDay(localDay(2026, 2, 28, 8), 1));
  assert.strictEqual(d3.getMonth(), 2);
  assert.strictEqual(d3.getDate(), 1);

  assert.strictEqual(dueAtLocalDay(now, 0), localDay(2026, 12, 26, 0, 0), '0 天 = 今天 00:00');
  assert.ok(Number.isFinite(dueAtLocalDay(NaN, 1)));
});

test('overdueDaysOf：按自然日算，到期当天不算逾期', () => {
  const now = localDay(2026, 12, 26, 20);
  assert.strictEqual(overdueDaysOf({ due: localDay(2026, 12, 26, 1) }, now), 0, '当天到期不算逾期');
  assert.strictEqual(overdueDaysOf({ due: localDay(2026, 12, 25, 23) }, now), 1);
  assert.strictEqual(overdueDaysOf({ due: localDay(2026, 12, 20, 9) }, now), 6);
  assert.strictEqual(overdueDaysOf({ due: localDay(2026, 12, 27, 9) }, now), 0, '未来不算逾期');
  assert.strictEqual(overdueDaysOf({}, now), 0);
  assert.strictEqual(overdueDaysOf(null, now), 0);
});

/* ---------- 3. 档位与下一档 ---------- */

test('ladderStepOf：新卡 -1；旧卡按 interval 落档；显式 ladderStep 优先', () => {
  assert.strictEqual(ladderStepOf({ interval: 0 }), -1);
  assert.strictEqual(ladderStepOf({ interval: 1 }), 0);
  assert.strictEqual(ladderStepOf({ interval: 2 }), 0);
  assert.strictEqual(ladderStepOf({ interval: 3 }), 1);
  assert.strictEqual(ladderStepOf({ interval: 6 }), 1, '旧 SM-2 的 6 天落到 3 天档');
  assert.strictEqual(ladderStepOf({ interval: 7 }), 2);
  assert.strictEqual(ladderStepOf({ interval: 16 }), 3);
  assert.strictEqual(ladderStepOf({ interval: 35 }), 4);
  assert.strictEqual(ladderStepOf({ interval: 999 }), 4, '超出最大档 → 最后一档');
  assert.strictEqual(ladderStepOf({ interval: 7, ladderStep: 0 }), 0, '显式 ladderStep 优先');
  assert.strictEqual(ladderStepOf({ interval: 0, ladderStep: 4 }), 4);
  assert.strictEqual(ladderStepOf({ interval: 7, ladderStep: 99 }), 2, '越界的 ladderStep 忽略，回退 interval');
  assert.strictEqual(ladderStepOf(null), -1);
});

test('nextStepFor：again→0；partial 退一档；good 进一档；strong/transfer 进两档', () => {
  assert.strictEqual(nextStepFor(3, 'again'), 0);
  assert.strictEqual(nextStepFor(3, 'partial'), 2);
  assert.strictEqual(nextStepFor(3, 'good'), 4);
  assert.strictEqual(nextStepFor(2, 'strong'), 4);
  assert.strictEqual(nextStepFor(2, 'transfer'), 4);
  assert.strictEqual(nextStepFor(0, 'partial'), 0, '最低 0 档');
  assert.strictEqual(nextStepFor(-1, 'partial'), 0, '新卡 partial → 0 档');
  assert.strictEqual(nextStepFor(-1, 'good'), 0, '新卡 good → 第 1 天');
  assert.strictEqual(nextStepFor(-1, 'strong'), 1, '新卡 strong → 3 天');
  assert.strictEqual(nextStepFor(4, 'good'), 4, '封顶');
  assert.strictEqual(nextStepFor(4, 'strong'), 4, '封顶');
  assert.strictEqual(nextStepFor(4, 'transfer'), 4, '封顶');
  assert.strictEqual(nextStepFor(2, 'good', [1, 5, 20]), 2, '自定义阶梯同样封顶');
  assert.strictEqual(nextStepFor(0, 'good', [2, 5, 20]), 1);
});

test('初始成功节奏：新卡 good → 1 天 → 3 → 7 → 16 → 35 → 35', () => {
  let c = newCard({ due: localDay(2026, 1, 1) });
  const now = localDay(2026, 1, 1, 9);
  const expected = [1, 3, 7, 16, 35, 35];
  for (let i = 0; i < expected.length; i++) {
    c = scheduleRecall(c, { outcome: 'good', now: now + i * 1000 });
    assert.strictEqual(c.interval, expected[i], `第 ${i + 1} 次成功后间隔应为 ${expected[i]}`);
    assert.strictEqual(c.ladderStep, Math.min(i, 4));
  }
});

/* ---------- 4. 自评 + AI 合成 ---------- */

test('combineRecallOutcome：无 AI → 自评；AI 更保守 → 取 AI；AI 不确定 → 以自评为主', () => {
  assert.strictEqual(combineRecallOutcome('good', null).outcome, 'good');
  assert.strictEqual(combineRecallOutcome('good', null).basis, 'self');
  assert.strictEqual(combineRecallOutcome('good', { quality: 'partial', uncertain: false }).outcome, 'partial');
  assert.strictEqual(combineRecallOutcome('good', { quality: 'partial', uncertain: false }).aiCapped, true);
  assert.strictEqual(combineRecallOutcome('partial', { quality: 'strong', uncertain: false }).outcome, 'partial', '自评更保守就按自评');
  assert.strictEqual(combineRecallOutcome('good', { quality: 'good', uncertain: false }).outcome, 'good');
  assert.strictEqual(combineRecallOutcome('strong', { quality: 'strong', uncertain: false }).outcome, 'strong');
  assert.strictEqual(combineRecallOutcome('transfer', { quality: 'transfer', uncertain: false }).outcome, 'transfer');
  const unc = combineRecallOutcome('strong', { quality: 'again', uncertain: true });
  assert.strictEqual(unc.outcome, 'strong', 'AI 不确定时不武断判错 → 用自评');
  assert.strictEqual(unc.needsUserConfirm, true);
  assert.strictEqual(combineRecallOutcome(null, { quality: 'good', uncertain: false }).outcome, 'good');
  assert.strictEqual(combineRecallOutcome('nope', null).outcome, 'again');
  assert.strictEqual(combineRecallOutcome('good', { quality: 'bogus', uncertain: false }).needsUserConfirm, true);
});

/* ---------- 5. 调度决定 ---------- */

test('scheduleDecision：again 回 0 档 1 天；partial 退档；good/strong 不同；due 是本地次日 00:00', () => {
  const now = localDay(2026, 6, 10, 21, 30);
  const c = newCard({ interval: 7, ladderStep: 2, reps: 3, due: localDay(2026, 6, 3) });

  const a = scheduleDecision(c, { outcome: 'again', now });
  assert.strictEqual(a.stepAfter, 0);
  assert.strictEqual(a.intervalAfter, 1);
  assert.strictEqual(new Date(a.dueAfter).getDate(), 11);
  assert.strictEqual(new Date(a.dueAfter).getHours(), 0);

  const p = scheduleDecision(c, { outcome: 'partial', now });
  assert.strictEqual(p.stepAfter, 1);
  assert.strictEqual(p.intervalAfter, 3);

  const g = scheduleDecision(c, { outcome: 'good', now });
  assert.strictEqual(g.stepAfter, 3);
  assert.strictEqual(g.intervalAfter, 16);

  const s = scheduleDecision(c, { outcome: 'strong', now });
  assert.strictEqual(s.stepAfter, 4);
  assert.strictEqual(s.intervalAfter, 35);

  assert.strictEqual(a.intervalBefore, 7);
  assert.strictEqual(a.overdueDays, 7, '6-3 到期，6-10 → 逾期 7 天');
  assert.ok(Array.isArray(a.ladder) && a.ladder.length === 5);
  assert.ok(/想不起/.test(explainDecision(a)));
  assert.ok(/7 天 → 1 天/.test(explainDecision(a)));
});

test('scheduleDecision：长期逾期时 strong 最多进一档（逾期补偿）', () => {
  const now = localDay(2026, 9, 1, 10);
  const c = newCard({ interval: 7, ladderStep: 2, due: localDay(2026, 7, 1) }); // 逾期 62 天 > max(7,14)
  const d = scheduleDecision(c, { outcome: 'strong', now });
  assert.strictEqual(d.overdueCap, true);
  assert.strictEqual(d.stepAfter, 3, '最多从 2 档升到 3 档');
  assert.strictEqual(d.intervalAfter, 16);
  assert.ok(/逾期较久/.test(explainDecision(d)));

  const recent = scheduleDecision(newCard({ interval: 7, ladderStep: 2, due: localDay(2026, 8, 31) }), { outcome: 'strong', now });
  assert.strictEqual(recent.overdueCap, false);
  assert.strictEqual(recent.stepAfter, 4);
});

test('scheduleRecall：写回 interval/due/ladderStep/state/reps/lapses/partialCount/lastOutcome', () => {
  const now = localDay(2026, 3, 5, 10);
  const c = newCard({ interval: 3, ladderStep: 1, reps: 2, lapses: 1, partialCount: 2, due: localDay(2026, 3, 4) });

  const good = scheduleRecall(c, { outcome: 'good', now });
  assert.strictEqual(good.interval, 7);
  assert.strictEqual(good.ladderStep, 2);
  assert.strictEqual(good.state, 'review');
  assert.strictEqual(good.reps, 3);
  assert.strictEqual(good.lapses, 1, '成功不增 lapses');
  assert.strictEqual(good.partialCount, 2);
  assert.strictEqual(good.lastOutcome, 'good');
  assert.strictEqual(good.lastGrade, 4);
  assert.strictEqual(good.reviewCount, 1);
  assert.strictEqual(good.lastReviewedAt, now);
  assert.strictEqual(good.due, dueAtLocalDay(now, 7));

  const part = scheduleRecall(c, { outcome: 'partial', now });
  assert.strictEqual(part.interval, 1);
  assert.strictEqual(part.ladderStep, 0);
  assert.strictEqual(part.state, 'learning');
  assert.strictEqual(part.partialCount, 3);
  assert.strictEqual(part.lapses, 1);
  assert.strictEqual(part.reps, 2, 'partial 不增加 reps');

  const again = scheduleRecall(c, { outcome: 'again', now });
  assert.strictEqual(again.interval, 1);
  assert.strictEqual(again.ladderStep, 0);
  assert.strictEqual(again.lapses, 2);
  assert.strictEqual(again.reps, 0);
  assert.strictEqual(again.state, 'learning');
  assert.strictEqual(again.lastGrade, 0);

  assert.strictEqual(c.interval, 3, '不修改入参');
  assert.strictEqual(c.ladderStep, 1);
});

test('scheduleRecall：新卡 good → 1 天；strong → 3 天；reviewCount 递增；清掉 snoozed 标记', () => {
  const now = localDay(2026, 3, 5, 10);
  const nc = newCard({ due: localDay(2026, 3, 4), snoozedAt: now - 100, snoozedFrom: 1 });
  const good = scheduleRecall(nc, { outcome: 'good', now });
  assert.strictEqual(good.interval, 1);
  assert.strictEqual(good.ladderStep, 0);
  assert.strictEqual(good.reviewCount, 1);
  assert.ok(!('snoozedAt' in good) && !('snoozedFrom' in good));
  const strong = scheduleRecall(nc, { outcome: 'strong', now });
  assert.strictEqual(strong.interval, 3);
  assert.strictEqual(strong.ladderStep, 1);
  const twice = scheduleRecall(good, { outcome: 'good', now });
  assert.strictEqual(twice.reviewCount, 2);
});

test('scheduleRecall 用自定义阶梯（设置可改，不是写死）', () => {
  const now = localDay(2026, 3, 5, 10);
  const ladder = [2, 5, 10];
  const c = newCard({ due: localDay(2026, 3, 4) });
  const g = scheduleRecall(c, { outcome: 'good', now, ladder });
  assert.strictEqual(g.interval, 2);
  assert.strictEqual(g.due, dueAtLocalDay(now, 2));
  const g2 = scheduleRecall(g, { outcome: 'good', now, ladder });
  assert.strictEqual(g2.interval, 5);
  const s = scheduleRecall(g2, { outcome: 'strong', now, ladder });
  assert.strictEqual(s.interval, 10);
});

/* ---------- 6. 每日重点队列 ---------- */

test('buildDailyQueue：只取到期（due<=now、非 suspended），默认 focus=3，rest 保留不丢', () => {
  const now = localDay(2026, 5, 20, 9);
  const cards = [];
  for (let i = 0; i < 7; i++) cards.push(newCard({ id: 'd' + i, due: now - (i + 1) * 1000, state: 'review' }));
  cards.push(newCard({ id: 'future', due: now + 1000 }));
  cards.push(newCard({ id: 'susp', due: now - 99999, state: 'suspended' }));
  const q = buildDailyQueue(cards, { now });
  assert.strictEqual(q.totalDue, 7);
  assert.strictEqual(q.focus.length, 3);
  assert.strictEqual(q.rest.length, 4);
  assert.strictEqual(q.goal, 3);
  assert.strictEqual(q.focus.length + q.rest.length, q.totalDue, '没有隐藏到期卡片');
  assert.ok(!q.focus.some(c => c.id === 'future' || c.id === 'susp'));
  assert.strictEqual(cards.length, 9, '不修改入参数组');
});

test('buildDailyQueue 排序：逾期更久 → 重点 → 失败次数多 → 到期更早', () => {
  const now = localDay(2026, 5, 20, 9);
  const cards = [
    newCard({ id: 'overdue1', due: localDay(2026, 5, 15), state: 'review' }),
    newCard({ id: 'today-normal', due: localDay(2026, 5, 20, 1), state: 'review' }),
    newCard({ id: 'today-important', due: localDay(2026, 5, 20, 1), state: 'review', importance: 1 }),
    newCard({ id: 'today-fails', due: localDay(2026, 5, 20, 1), state: 'review', lapses: 2 }),
    newCard({ id: 'today-partial', due: localDay(2026, 5, 20, 1), state: 'review', partialCount: 3 }),
    newCard({ id: 'today-early', due: localDay(2026, 5, 20, 0, 10), state: 'review' })
  ];
  const q = buildDailyQueue(cards, { now, dailyGoal: 6 });
  assert.strictEqual(q.focus[0].id, 'overdue1', '逾期最久排第一');
  const restIds = q.focus.slice(1).map(c => c.id);
  assert.ok(restIds.indexOf('today-important') < restIds.indexOf('today-fails'), '重点优先于普通失败');
  assert.ok(restIds.indexOf('today-partial') < restIds.indexOf('today-normal'), 'partialCount 算失败次数');
  assert.ok(restIds.indexOf('today-partial') < restIds.indexOf('today-fails'), '失败次数多的在前（3 > 2）');
  assert.ok(restIds.indexOf('today-early') < restIds.indexOf('today-normal'), '同条件按 due 更早');
  assert.strictEqual(failureCountOf({ lapses: 2, partialCount: 3 }), 5);
});

test('buildDailyQueue：dailyGoal 可调（1 / 5 / 超过到期数）', () => {
  const now = localDay(2026, 5, 20, 9);
  const cards = [0, 1, 2, 3, 4].map(i => newCard({ id: 'x' + i, due: now - i * 1000, state: 'review' }));
  assert.strictEqual(buildDailyQueue(cards, { now, dailyGoal: 1 }).focus.length, 1);
  assert.strictEqual(buildDailyQueue(cards, { now, dailyGoal: 5 }).focus.length, 5);
  const q = buildDailyQueue(cards, { now, dailyGoal: 99 });
  assert.strictEqual(q.goal, 20, '钳到上限');
  assert.strictEqual(q.focus.length, 5);
  assert.strictEqual(q.rest.length, 0);
  assert.strictEqual(buildDailyQueue([], { now }).totalDue, 0);
  assert.strictEqual(buildDailyQueue(null, { now }).focus.length, 0);
});

test('compareQueueCards 是确定性的（同分按 id），不依赖入参顺序', () => {
  const now = localDay(2026, 5, 20, 9);
  const a = newCard({ id: 'a', due: now - 1, state: 'review' });
  const b = newCard({ id: 'b', due: now - 1, state: 'review' });
  assert.ok(compareQueueCards(a, b, now) < 0);
  assert.ok(compareQueueCards(b, a, now) > 0);
  assert.strictEqual(compareQueueCards(a, a, now), 0);
});

/* ---------- 7. 延期 / 复习记录 ---------- */

test('snoozeCard：due 推到明天 00:00，interval/ladderStep 不动，记录 snoozedFrom', () => {
  const now = localDay(2026, 5, 20, 15);
  const c = newCard({ due: localDay(2026, 5, 19), interval: 7, ladderStep: 2, state: 'review' });
  const s = snoozeCard(c, now);
  assert.strictEqual(s.due, dueAtLocalDay(now, 1));
  assert.strictEqual(new Date(s.due).getDate(), 21);
  assert.strictEqual(s.interval, 7);
  assert.strictEqual(s.ladderStep, 2);
  assert.strictEqual(s.snoozedAt, now);
  assert.strictEqual(s.snoozedFrom, c.due);
  assert.strictEqual(c.due, localDay(2026, 5, 19), '不改入参');
});

test('buildReviewLog：含需求 12.3 的必填字段 + 决策快照', () => {
  const now = localDay(2026, 5, 20, 10);
  const c = newCard({ id: 'card-x', bookId: 'bk-9', interval: 1, ladderStep: 0, due: now - 2 * 86400000 });
  const d = scheduleDecision(c, { outcome: 'good', now });
  const ai = { quality: 'good', covered: ['a'], missed: [], note: '好', uncertain: false, confidence: 'high' };
  const log = buildReviewLog({
    id: 'log-1', card: c, decision: d, outcome: 'good', selfRating: 'good', aiAssessment: ai,
    userAnswer: '我的回答', hintsUsed: 1, peeked: false, latencyMs: 3210, now
  });
  assert.strictEqual(log.id, 'log-1');
  assert.strictEqual(log.cardId, 'card-x');
  assert.strictEqual(log.bookId, 'bk-9');
  assert.strictEqual(log.ts, now);
  assert.strictEqual(log.grade, 4);
  assert.strictEqual(log.mode, 'recall');
  assert.strictEqual(log.outcome, 'good');
  assert.strictEqual(log.selfRating, 'good');
  assert.deepStrictEqual(log.aiAssessment, ai);
  assert.strictEqual(log.userAnswer, '我的回答');
  assert.strictEqual(log.hintsUsed, 1);
  assert.strictEqual(log.peeked, false);
  assert.strictEqual(log.latencyMs, 3210);
  assert.strictEqual(log.intervalBefore, 1);
  assert.strictEqual(log.intervalAfter, 3);
  assert.strictEqual(log.dueAfter, d.dueAfter);
  assert.strictEqual(log.dueBefore, c.due);
  assert.strictEqual(log.stepBefore, 0);
  assert.strictEqual(log.stepAfter, 1);
  assert.strictEqual(log.overdueDays, 2);
  assert.strictEqual(log.overdueCap, false);
  assert.deepStrictEqual(log.ladder, [1, 3, 7, 16, 35]);
  assert.strictEqual(log.elaboration, null);
});

test('buildReviewLog：peek 记为 again + mode=peek；无 id 时自动生成', () => {
  const now = localDay(2026, 5, 20, 10);
  const c = newCard({ id: 'card-y', due: now });
  const d = scheduleDecision(c, { outcome: 'again', now });
  const log = buildReviewLog({ card: c, decision: d, outcome: 'again', peeked: true, userAnswer: '', now });
  assert.strictEqual(log.mode, 'peek');
  assert.strictEqual(log.outcome, 'again');
  assert.strictEqual(log.grade, 0);
  assert.strictEqual(log.selfRating, null);
  assert.ok(typeof log.id === 'string' && log.id.length > 3);
  assert.strictEqual(log.userAnswer, '');
});

test('buildReviewLog：超长用户回答截断到 4000 字', () => {
  const now = Date.now();
  const c = newCard({ id: 'c' });
  const d = scheduleDecision(c, { outcome: 'again', now });
  const log = buildReviewLog({ card: c, decision: d, outcome: 'again', userAnswer: 'x'.repeat(5000), now });
  assert.strictEqual(log.userAnswer.length, 4000);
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
