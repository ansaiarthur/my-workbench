/*
 * SM-2 间隔重复调度（纯函数）。
 * 为什么单独成文件：调度只做数学，不碰存储、不碰 DOM、不引入依赖，
 * 才能用 node 直接跑单测；UI 层只负责把结果写库。
 */

const DAY_MS = 86400000;
const MIN_EASE = 1.3;
const DEFAULT_EASE = 2.5;
// 评分档位常量，避免 UI 层散落魔法数字 0/2/4/5
export const GRADE = { AGAIN: 0, HARD: 2, GOOD: 4, EASY: 5 };

/** 把任意输入压成 [0,5] 的整数评分。NaN 按 0 处理：宁可多复习一次，也不能凭空拉长间隔。 */
function toGrade(grade) {
  const n = Number(grade);
  if (Number.isNaN(n)) return 0;
  return Math.min(5, Math.max(0, Math.round(n)));
}

/** 读数值字段并给出兜底；null / undefined / '' 视为缺字段，避免 Number(null) === 0 把 ease 打成 0。 */
function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 间隔的唯一出口：必须是不小于 1 的整数。所有分支的结果都从这里过一遍，杜绝 interval=0 导致 due=now 死循环。 */
function normalizeInterval(value) {
  if (!Number.isFinite(value)) return 1;
  const n = Math.round(value);
  return n < 1 ? 1 : n;
}

function normalizeTimestamp(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : Date.now();
}

/**
 * 计算下一次复习计划。
 * @param {object} card  卡片（不修改入参）
 * @param {number} grade 自评 0-5，非整数/越界会被钳制
 * @param {number} now   基准时间戳，默认当前时间
 * @returns {object} 新对象，含 ease / interval / reps / lapses / due / state / lastGrade
 */
export function schedule(card, grade, now = Date.now()) {
  const source = card && typeof card === 'object' ? card : {};
  const g = toGrade(grade);
  const ts = normalizeTimestamp(now);

  const prevEase = num(source.ease, DEFAULT_EASE);
  const prevInterval = Math.max(0, num(source.interval, 0));
  const prevReps = Math.max(0, Math.floor(num(source.reps, 0)));
  const prevLapses = Math.max(0, Math.floor(num(source.lapses, 0)));

  // SM-2 简化版难度调整：答得越差扣得越多，下限 1.3，不设上限
  const delta = 0.1 - (5 - g) * (0.08 + (5 - g) * 0.02);
  const rawEase = prevEase + delta;
  const ease = Number.isFinite(rawEase) ? Math.max(MIN_EASE, rawEase) : MIN_EASE;

  let reps, interval, lapses, state;
  if (g < 3) {
    // 遗忘：连续答对次数清零，明天再来，并累计遗忘次数供统计与「难卡」筛选
    reps = 0;
    interval = 1;
    lapses = prevLapses + 1;
    state = 'learning';
  } else {
    reps = prevReps + 1;
    if (reps === 1) interval = 1;
    else if (reps === 2) interval = 6;
    else interval = Math.round(prevInterval * ease);
    lapses = prevLapses;
    state = 'review';
  }
  interval = normalizeInterval(interval);

  return {
    ...source,
    ease,
    interval,
    reps,
    lapses,
    due: ts + interval * DAY_MS,
    state,
    lastGrade: g,
  };
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 到期时间的可读文案，用于复习页与列表；按本地自然日比较，跨天不受具体时刻影响。 */
export function dueLabel(due, now = Date.now()) {
  const target = Number(due);
  if (!Number.isFinite(target)) return '今天';
  const base = normalizeTimestamp(now);
  // 用自然日差而不是毫秒差：今晚 23 点与明晚 23 点应显示「明天」，而不是「1 天后」
  const days = Math.round((startOfDay(target) - startOfDay(base)) / DAY_MS);
  if (days <= 0) return '今天';
  if (days === 1) return '明天';
  return `${days} 天后`;
}
