/* 阶段 4 · 记忆强化引擎：间隔阶梯调度 + 每日重点队列（纯函数）
   ────────────────────────────────────────────────────────────────
   需求 6.2（间隔）与 6.4（三个变量协同）：
     · 初始成功节奏 1 → 3 → 7 → 16 → 35 天（可配置：librarySettings.study.memory.ladder）；
     · 根据回忆表现动态调整：想不起 → 回第 1 档；想起一部分 → 退一档；
       基本想起 → 进一档；清楚解释 / 能举例迁移 → 进两档；
     · 每日重点队列按 逾期天数 → 重点标记 → 失败次数 → 到期时间 排序，
       默认每日 3 张（可调），超出部分放回后续队列（不能假装「全部完成」）；
     · 长期逾期（超过 max(7, 2×原间隔) 天）时本次最多进一档，避免「很久没看还盲信原计划」。
     · 时间一律按本地自然日算（dueAtLocalDay 用 Date.setDate，跨月/跨年/DST 都按日历走）。

   本文件零依赖、不碰 DOM/storage —— 可以用 node 直接跑单测。
   旧的 study/scheduler.js（SM-2）保留不动：旧卡字段 ease/reps/lapses/interval 继续可读，
   新引擎在它之上只做增量字段（ladderStep / lastOutcome / lastReviewedAt / reviewCount / partialCount）。 */

export const DAY_MS = 86400000;
export const DEFAULT_LADDER = Object.freeze([1, 3, 7, 16, 35]);
export const DEFAULT_DAILY_GOAL = 3;
export const MAX_DAILY_GOAL = 20;
export const MAX_LADDER_STEP = 3650;

/* 五档回忆表现（= 需求 6.2 表格的五行，也是自评按钮的五个选项）。 */
export const OUTCOMES = Object.freeze(['again', 'partial', 'good', 'strong', 'transfer']);
export const OUTCOME_LABELS = Object.freeze({
  again: '想不起',
  partial: '想起一部分',
  good: '基本想起',
  strong: '能够清楚解释',
  transfer: '能举例 / 迁移'
});
export const OUTCOME_NOTES = Object.freeze({
  again: '没想起来，或核心概念错了',
  partial: '想起一些，但有重要遗漏',
  good: '经过思考，基本准确',
  strong: '准确流畅，能用自己的话解释',
  transfer: '还能举例或用到新情境'
});
/* 兼容旧 reviewLogs 的 grade 数值（reviewStats 用 grade >= 3 算正确率）。 */
export const OUTCOME_GRADE = Object.freeze({ again: 0, partial: 2, good: 4, strong: 5, transfer: 5 });
const OUTCOME_RANK = { again: 0, partial: 1, good: 2, strong: 3, transfer: 4 };

export function isOutcome(value) {
  return OUTCOMES.includes(value);
}
export function normalizeOutcome(value) {
  return OUTCOMES.includes(value) ? value : 'again';
}

/* ---------- 配置清洗 ---------- */

/** 间隔阶梯：接受数组或「1,3,7,16,35」「1 3 7」「1、3、7」等文本；非法时回退默认值。 */
export function normalizeLadder(value) {
  let raw;
  if (Array.isArray(value)) raw = value;
  else if (typeof value === 'string') raw = value.split(/[,，、\s]+/);
  else return DEFAULT_LADDER.slice();
  const nums = raw
    .map(v => Number(String(v).trim()))
    .filter(n => Number.isFinite(n) && n >= 1 && n <= MAX_LADDER_STEP)
    .map(n => Math.round(n));
  const uniq = Array.from(new Set(nums)).sort((a, b) => a - b);
  if (uniq.length < 2 || uniq.length > 12) return DEFAULT_LADDER.slice();
  return uniq;
}
export function parseLadder(text) {
  return normalizeLadder(String(text == null ? '' : text));
}

/** 每日重点复习量：默认 3，钳在 1–20。 */
export function clampDailyGoal(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_DAILY_GOAL;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_DAILY_GOAL;
  return Math.min(MAX_DAILY_GOAL, Math.max(1, n));
}

/* ---------- 本地自然日 ---------- */

/* 以「本地日历日」的 UTC 序号做差：跨 DST（23/25 小时的一天）也不会少算/多算一天。 */
function dayNumber(ts) {
  const d = new Date(Number(ts));
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

/** now 之后第 days 个本地自然日的 00:00（用 setDate 走日历，跨月/跨年/DST 安全）。 */
export function dueAtLocalDay(now = Date.now(), days = 1) {
  const base = Number.isFinite(Number(now)) ? new Date(Number(now)) : new Date();
  const add = Math.max(0, Math.round(Number(days) || 0));
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  d.setDate(d.getDate() + add);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 逾期天数（按本地自然日，到期日当天不算逾期）。 */
export function overdueDaysOf(card, now = Date.now()) {
  if (!card || card.due == null) return 0;
  const due = Number(card.due);
  if (!Number.isFinite(due)) return 0;
  return Math.max(0, dayNumber(now) - dayNumber(due));
}

/* ---------- 阶梯档位 ---------- */

/**
 * 卡片当前所在的阶梯档位。
 * 新卡（interval 0 / 从没复习过）返回 -1（还没踏上阶梯）。
 * 旧卡（无 ladderStep）按 interval 落入「不超过它的最大档」——不改旧记录，只做读取推断。
 */
export function ladderStepOf(card, ladder = DEFAULT_LADDER) {
  const l = normalizeLadder(ladder);
  const c = card || {};
  if (Number.isInteger(c.ladderStep) && c.ladderStep >= -1 && c.ladderStep < l.length) return c.ladderStep;
  const interval = Number(c.interval);
  if (!Number.isFinite(interval) || interval <= 0) return -1;
  let step = -1;
  for (let i = 0; i < l.length; i++) if (l[i] <= interval) step = i;
  return step;
}

/**
 * 本次表现 → 下一档：
 *   again → 0（回到第 1 档，1 天后再来）
 *   partial → 退一档（不推进完整阶梯）
 *   good → 进一档
 *   strong / transfer → 进两档（封顶在最后一档）
 * step 允许 -1（新卡）：good 从 -1 → 0（1 天）；strong 从 -1 → 1（3 天）。
 */
export function nextStepFor(step, outcome, ladder = DEFAULT_LADDER) {
  const l = normalizeLadder(ladder);
  const max = l.length - 1;
  const s = Number.isInteger(step) ? Math.max(-1, Math.min(max, step)) : -1;
  switch (normalizeOutcome(outcome)) {
    case 'again': return 0;
    case 'partial': return Math.max(0, s - 1);
    case 'good': return Math.min(max, s + 1);
    case 'strong':
    case 'transfer': return Math.min(max, s + 2);
    default: return 0;
  }
}

/* ---------- 自评 + AI 评估 → 最终结果 ---------- */

/**
 * 把用户自评和 AI 回答质量合成「本次实际结果」：
 *   · 没有 AI 评估（离线/失败/未作答）→ 以自评作为结果；
 *   · AI 不确定 → 以用户自评为准（needsUserConfirm=true），不武断判错；
 *   · 两者都有且确定 → 取更保守的一档（min），不能只靠点「简单」就拉长间隔。
 * @returns {{outcome:string, basis:'self'|'combined'|'ai', needsUserConfirm:boolean, aiCapped:boolean}}
 */
export function combineRecallOutcome(selfRating, aiAssessment) {
  const self = isOutcome(selfRating) ? selfRating : null;
  if (!aiAssessment || typeof aiAssessment !== 'object') {
    return { outcome: self || 'again', basis: 'self', needsUserConfirm: false, aiCapped: false };
  }
  const aiQuality = isOutcome(aiAssessment.quality) ? aiAssessment.quality : null;
  const uncertain = aiAssessment.uncertain === true || !aiQuality;
  if (uncertain) {
    return { outcome: self || aiQuality || 'again', basis: 'self', needsUserConfirm: true, aiCapped: false };
  }
  if (!self) return { outcome: aiQuality, basis: 'ai', needsUserConfirm: false, aiCapped: false };
  const capped = OUTCOME_RANK[aiQuality] < OUTCOME_RANK[self];
  return {
    outcome: capped ? aiQuality : self,
    basis: 'combined',
    needsUserConfirm: false,
    aiCapped: capped
  };
}

/* ---------- 调度决定 ---------- */

/**
 * 只计算「下一次该多久」的决定（不改卡）。返回的字段会原样进 reviewLog，供回溯调度依据。
 */
export function scheduleDecision(card, { outcome, now = Date.now(), ladder = DEFAULT_LADDER } = {}) {
  const l = normalizeLadder(ladder);
  const o = normalizeOutcome(outcome);
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const stepBefore = ladderStepOf(card, l);
  let stepAfter = nextStepFor(stepBefore, o, l);
  const intervalBefore = Math.max(0, Number(card && card.interval) || 0);
  const overdueDays = overdueDaysOf(card, ts);
  /* 长期逾期：本次最多进一档（不再靠 strong 直接跳两档），按「当前这次回忆表现」重新定间隔。 */
  let overdueCap = false;
  if ((o === 'strong' || o === 'transfer') && overdueDays > Math.max(7, intervalBefore * 2)) {
    stepAfter = Math.min(stepAfter, Math.min(l.length - 1, stepBefore + 1));
    overdueCap = true;
  }
  const intervalAfter = l[stepAfter];
  return {
    outcome: o,
    ladder: l.slice(),
    stepBefore,
    stepAfter,
    intervalBefore,
    intervalAfter,
    dueBefore: Number(card && card.due),
    dueAfter: dueAtLocalDay(ts, intervalAfter),
    overdueDays,
    overdueCap
  };
}

/** 用一次回忆结果生成新的卡片对象（不改入参）。 */
export function scheduleRecall(card, opts = {}) {
  const src = card && typeof card === 'object' ? card : {};
  const ts = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const d = scheduleDecision(src, { ...opts, now: ts });
  const success = d.outcome === 'good' || d.outcome === 'strong' || d.outcome === 'transfer';
  const prevReps = Math.max(0, Math.floor(Number(src.reps) || 0));
  const prevLapses = Math.max(0, Math.floor(Number(src.lapses) || 0));
  const prevPartial = Math.max(0, Math.floor(Number(src.partialCount) || 0));
  const next = {
    ...src,
    interval: d.intervalAfter,
    due: d.dueAfter,
    ladderStep: d.stepAfter,
    state: success ? 'review' : 'learning',
    reps: success ? prevReps + 1 : (d.outcome === 'partial' ? prevReps : 0),
    lapses: d.outcome === 'again' ? prevLapses + 1 : prevLapses,
    partialCount: d.outcome === 'partial' ? prevPartial + 1 : prevPartial,
    ease: Number.isFinite(Number(src.ease)) ? Number(src.ease) : 2.5,
    lastGrade: OUTCOME_GRADE[d.outcome],
    lastOutcome: d.outcome,
    lastReviewedAt: ts,
    reviewCount: Math.max(0, Math.floor(Number(src.reviewCount) || 0)) + 1,
    updatedAt: ts
  };
  /* 延期标记只在「延期」时存在；真正复习过一次就清掉（不留半吊子状态）。 */
  if ('snoozedAt' in next) delete next.snoozedAt;
  if ('snoozedFrom' in next) delete next.snoozedFrom;
  return next;
}

/** 给 UI / 日志用的一句话解释（透明、可回溯）。 */
export function explainDecision(d) {
  if (!d || !isOutcome(d.outcome)) return '';
  const label = OUTCOME_LABELS[d.outcome];
  const from = d.intervalBefore > 0 ? `${d.intervalBefore} 天` : '新卡';
  const stepText = Array.isArray(d.ladder) && d.ladder.length
    ? ` · 阶梯第 ${d.stepAfter + 1}/${d.ladder.length} 档`
    : '';
  const cap = d.overdueCap ? '（逾期较久，本次最多升一档）' : '';
  return `${label}：间隔 ${from} → ${d.intervalAfter} 天${stepText}${cap}`;
}

/* ---------- 每日重点队列 ---------- */

export function failureCountOf(card) {
  return Math.max(0, Math.floor(Number(card && card.lapses) || 0))
    + Math.max(0, Math.floor(Number(card && card.partialCount) || 0));
}

/**
 * 排序规则（需求 6.2 复习优先级）：
 *   1. 逾期天数（多的在前）  2. 用户标记重点（importance=1）
 *   3. 过去失败/不完整次数    4. 到期时间（早的在前）  5. id（稳定）
 */
export function compareQueueCards(a, b, now = Date.now()) {
  const oa = overdueDaysOf(a, now), ob = overdueDaysOf(b, now);
  if (oa !== ob) return ob - oa;
  const ia = Number(a && a.importance) === 1 ? 1 : 0;
  const ib = Number(b && b.importance) === 1 ? 1 : 0;
  if (ia !== ib) return ib - ia;
  const fa = failureCountOf(a), fb = failureCountOf(b);
  if (fa !== fb) return fb - fa;
  const da = Number(a && a.due), db = Number(b && b.due);
  if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
  return String(a && a.id).localeCompare(String(b && b.id));
}

/**
 * 从到期卡片里排出「今日重点」与「后续队列」。
 * 只选前 dailyGoal 张进 focus；rest 原样保留（不丢、不隐藏）。
 */
export function buildDailyQueue(cards, { now = Date.now(), dailyGoal = DEFAULT_DAILY_GOAL } = {}) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const goal = clampDailyGoal(dailyGoal);
  const due = (Array.isArray(cards) ? cards : [])
    .filter(c => c && c.state !== 'suspended' && Number.isFinite(Number(c.due)) && Number(c.due) <= ts)
    .slice()
    .sort((a, b) => compareQueueCards(a, b, ts));
  return {
    focus: due.slice(0, goal),
    rest: due.slice(goal),
    totalDue: due.length,
    goal
  };
}

/** 稍后/延期：due 推到明天 00:00，间隔与档位不变（历史也不清）。 */
export function snoozeCard(card, now = Date.now()) {
  const src = card && typeof card === 'object' ? card : {};
  return { ...src, due: dueAtLocalDay(now, 1), snoozedAt: Number(now), snoozedFrom: Number(src.due) };
}

/* ---------- 复习记录 ---------- */

/**
 * 每次复习写一条独立记录（需求 12.3）：至少含卡片 ID、复习时间、用户回答、自评、
 * AI 评估、实际结果、更新后的间隔、下次到期时间；另存决策快照（档位/阶梯/逾期）以便回溯。
 */
export function buildReviewLog({
  id, card, decision, outcome, selfRating = null, aiAssessment = null,
  userAnswer = '', hintsUsed = 0, peeked = false, latencyMs = 0, now = Date.now(), elaboration = null
} = {}) {
  const d = decision || {};
  const o = normalizeOutcome(outcome);
  return {
    id: id || ('rl-' + now + '-' + Math.random().toString(36).slice(2, 8)),
    cardId: card && card.id,
    bookId: (card && card.bookId) || '',
    ts: now,
    /* 旧统计（reviewStats）只看 grade：0 想不起 / 2 部分 / 4 基本 / 5 清楚或迁移 */
    grade: OUTCOME_GRADE[o],
    mode: peeked ? 'peek' : 'recall',
    outcome: o,
    selfRating: isOutcome(selfRating) ? selfRating : null,
    aiAssessment: aiAssessment && typeof aiAssessment === 'object' ? { ...aiAssessment } : null,
    userAnswer: String(userAnswer == null ? '' : userAnswer).slice(0, 4000),
    hintsUsed: Math.max(0, Math.floor(Number(hintsUsed) || 0)),
    peeked: !!peeked,
    latencyMs: Math.max(0, Math.round(Number(latencyMs) || 0)),
    intervalBefore: d.intervalBefore,
    intervalAfter: d.intervalAfter,
    dueBefore: d.dueBefore,
    dueAfter: d.dueAfter,
    stepBefore: d.stepBefore,
    stepAfter: d.stepAfter,
    overdueDays: d.overdueDays || 0,
    overdueCap: !!d.overdueCap,
    ladder: Array.isArray(d.ladder) ? d.ladder.slice() : undefined,
    elaboration: elaboration && typeof elaboration === 'object' ? { ...elaboration } : null
  };
}
