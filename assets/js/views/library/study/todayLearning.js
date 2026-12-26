/* 阶段 5 · 首页「今天的学习」只读投影（纯函数）
   ────────────────────────────────────────────────────────────────
   需求 8.1：首页优先展示 今日到期重点回忆项数量 / 今日建议完成的 1–3 个知识点 /
   上次继续阅读入口 / 上次留下的待理解问题 / 近期理解或复习的简短进展。
   首页不 import 图书馆的 store：views/library/data.js 负责读数据，这个纯函数只做
   「从数据算出首页要看的那几项」——可单测、不碰 DOM / storage。
   · 到期列表/排序沿用阶段 4 的 buildDailyQueue（逾期→重点→失败次数→due）；
   · 「今日建议」= 前 dailyGoal 个（默认 3）；
   · 「待理解问题」= 最近一次章节引导留下的问题（guideUI 写 meta；可能为 null）；
   · 「近期进展」= 近 7 天复习次数 / 成功次数（grade>=3 口径，与 reviewStats 一致）；
   · 「今天真正理解了」= 今天最近一次成功（grade>=4）的卡片问题（可能为 ''）。 */

import { buildDailyQueue, clampDailyGoal, overdueDaysOf } from './recallSchedule.js';

const DAY_MS = 86400000;

function startOfDay(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * @param {object} input
 * @param {Array} input.dueCards   到期卡片（已按 due 取好；排序在内部做）
 * @param {number} input.dueCount  到期总数（countDueCards；可 > dueCards.length）
 * @param {Array} input.books      书籍元数据
 * @param {Array} input.logs       reviewLogs 全量
 * @param {object|null} input.pendingQuestion  meta 'study.lastGuideQuestion' 的 value
 * @param {string} input.understoodToday  今天最近一次成功回忆的卡片问题（可为 ''）
 * @param {number} input.dailyGoal
 * @param {number} input.now
 */
export function buildTodayLearning({
  dueCards = [], dueCount = null, books = [], logs = [],
  pendingQuestion = null, understoodToday = '', dailyGoal = 3, now = Date.now()
} = {}) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const goal = clampDailyGoal(dailyGoal);
  const dueList = (Array.isArray(dueCards) ? dueCards : [])
    .filter(c => c && c.state !== 'suspended' && Number(c.due) <= ts);
  const q = buildDailyQueue(dueList, { now: ts, dailyGoal: goal });
  const bookById = new Map((Array.isArray(books) ? books : []).map(b => [b.id, b]));

  const suggestions = q.focus.map(c => ({
    id: c.id,
    question: String(c.question || '').trim(),
    chapterTitle: String(c.chapterTitle || '').trim(),
    bookTitle: String(bookById.get(c.bookId)?.title || '').trim(),
    overdueDays: overdueDaysOf(c, ts),
    importance: Number(c.importance) === 1
  }));

  const lastReadBook = (Array.isArray(books) ? books : [])
    .filter(b => b && Number(b.lastOpen) > 0)
    .sort((a, b) => Number(b.lastOpen) - Number(a.lastOpen))[0] || null;
  const lastRead = lastReadBook ? {
    id: lastReadBook.id,
    title: String(lastReadBook.title || ''),
    progress: Number(lastReadBook.progress) || 0,
    lastOpen: Number(lastReadBook.lastOpen) || 0
  } : null;

  const weekStart = ts - 7 * DAY_MS;
  const week = (Array.isArray(logs) ? logs : []).filter(l => l && Number(l.ts) >= weekStart);
  const success7d = week.filter(l => Number(l.grade) >= 3).length;
  const lastReviewedAt = week.reduce((m, l) => Math.max(m, Number(l.ts) || 0), 0) || null;

  const pq = pendingQuestion && pendingQuestion.question
    ? {
        question: String(pendingQuestion.question).slice(0, 300),
        chapterTitle: String(pendingQuestion.chapterTitle || '').slice(0, 120),
        bookTitle: String(pendingQuestion.bookTitle || '').slice(0, 120),
        createdAt: Number(pendingQuestion.createdAt) || 0
      }
    : null;

  const todayStart = startOfDay(ts);
  const understood = String(understoodToday || '').trim();

  return {
    dueCount: Number.isFinite(Number(dueCount)) ? Math.max(0, Number(dueCount)) : q.totalDue,
    dailyGoal: goal,
    focusCount: q.focus.length,
    suggestions,
    lastRead,
    pendingQuestion: pq,
    recent: {
      reviewed7d: week.length,
      success7d,
      lastReviewedAt,
      understoodToday: understood.slice(0, 200),
      todayReviewed: (Array.isArray(logs) ? logs : []).filter(l => l && Number(l.ts) >= todayStart).length
    }
  };
}

/** 从 reviewLogs 里找「今天最近一次成功回忆」的 cardId（没有就 null）。 */
export function latestSuccessCardId(logs = [], now = Date.now()) {
  const todayStart = startOfDay(Number.isFinite(Number(now)) ? Number(now) : Date.now());
  const hits = (Array.isArray(logs) ? logs : [])
    .filter(l => l && Number(l.ts) >= todayStart && Number(l.grade) >= 4)
    .sort((a, b) => Number(b.ts) - Number(a.ts));
  return hits.length ? hits[0].cardId : null;
}
