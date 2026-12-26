/* 阶段 6 · 个人学习档案与每周总结（纯函数）
   ────────────────────────────────────────────────────────────────
   需求 9.1–9.3：
     · 掌握状态四档（只由学习证据推导，**不以阅读时长或卡片数量冒充掌握程度**）：
         read 已阅读 → explained 已解释 → recalled 延迟回忆成功 → transfer 能够迁移
     · 每本书的知识点状态（cardMastery / buildBookProfiles）
     · 每周总结 + 下周复习建议（buildWeeklySummary）—— 每一条都带 cardId / logId / ts 依据，
       不编造用户未提供的学习行为；没有记录就明说没有。
   数据来源（都是既有 store）：
     cards        → 解释证据：firstExplanation / finalExplanation / generatedBy 'feynman' / understanding
     reviewLogs   → 延迟回忆 / 迁移证据：outcome（good·strong·transfer 算成功；transfer 或写了 elaboration 算迁移）
     studySessions→ 阅读 / 理解练习：kind 'reading' / 'guide' / 'companion'
     books        → 书名 / 进度
   纯函数、零依赖、不碰 DOM / storage，可用 node 直接跑单测。 */

import { clampDailyGoal, buildDailyQueue, overdueDaysOf } from './recallSchedule.js';

const DAY_MS = 86400000;

export const MASTERY_LEVELS = Object.freeze(['read', 'explained', 'recalled', 'transfer']);
export const MASTERY_LABELS = Object.freeze({
  read: '已阅读',
  explained: '已解释',
  recalled: '延迟回忆成功',
  transfer: '能够迁移'
});
export const MASTERY_NOTES = Object.freeze({
  read: '接触过这个知识点，不代表已经理解',
  explained: '曾经用自己的语言解释过',
  recalled: '隔了一段时间后仍能在不看答案时回忆成功',
  transfer: '能举例、解释新情境或应用知识'
});

const SUCCESS_OUTCOMES = ['good', 'strong', 'transfer'];
const FAIL_OUTCOMES = ['again', 'partial'];

function tsOf(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/* 旧 reviewLogs 没有 outcome → 用 grade 口径（>=3 成功 / <3 失败）；两者都没有 → 不算。 */
export function logOutcome(log) {
  if (!log || typeof log !== 'object') return '';
  if (log.outcome) return String(log.outcome);
  const g = Number(log.grade);
  if (!Number.isFinite(g)) return '';
  return g >= 4 ? 'good' : g >= 3 ? 'good' : g >= 2 ? 'partial' : 'again';
}

export function isRecallSuccess(log) {
  const o = logOutcome(log);
  return SUCCESS_OUTCOMES.includes(o);
}
export function isRecallFailure(log) {
  return FAIL_OUTCOMES.includes(logOutcome(log));
}

/**
 * 一张卡片的掌握状态（四档中取最高，依据都来自卡片/复习记录）。
 * @returns {{level:string,label:string,evidence:{logIds:string[],recalls:number,transfers:number,explained:boolean,lastTs:number}}}
 */
export function cardMastery(card, logs = []) {
  const c = card && typeof card === 'object' ? card : {};
  const rows = (Array.isArray(logs) ? logs : []).filter(l => l && String(l.cardId) === String(c.id));
  const successes = rows.filter(isRecallSuccess);
  const transfers = rows.filter(l => logOutcome(l) === 'transfer'
    || (l.elaboration && typeof l.elaboration === 'object' && String(l.elaboration.answer || '').trim()));
  const explained = !!(String(c.firstExplanation || '').trim() || String(c.finalExplanation || '').trim()
    || c.generatedBy === 'feynman' || (c.understanding && c.understanding !== 'unknown'));

  let level = 'read';
  if (explained) level = 'explained';
  if (successes.length) level = 'recalled';
  if (transfers.length) level = 'transfer';

  const lastTs = rows.reduce((m, l) => Math.max(m, tsOf(l.ts)), 0);
  return {
    level,
    label: MASTERY_LABELS[level],
    evidence: {
      logIds: rows.map(l => l.id).filter(Boolean).slice(0, 20),
      recalls: successes.length,
      transfers: transfers.length,
      explained,
      lastTs
    }
  };
}

/**
 * 每本书的知识点状态：按书分组 + 四档计数 + 每个知识点的状态与依据。
 * @returns {Array<{bookId,title,total,counts:{read,explained,recalled,transfer},points:Array}>}
 */
export function buildBookProfiles({ cards = [], logs = [], books = [] } = {}) {
  const bookById = new Map((Array.isArray(books) ? books : []).map(b => [String(b.id), b]));
  const groups = new Map();
  for (const c of (Array.isArray(cards) ? cards : [])) {
    if (!c) continue;
    const bid = String(c.bookId || '');
    if (!groups.has(bid)) groups.set(bid, []);
    groups.get(bid).push(c);
  }
  const out = [];
  for (const [bookId, list] of groups) {
    const counts = { read: 0, explained: 0, recalled: 0, transfer: 0 };
    const points = list.map(c => {
      const m = cardMastery(c, logs);
      counts[m.level]++;
      return {
        cardId: c.id,
        question: String(c.question || '').trim(),
        chapterTitle: String(c.chapterTitle || '').trim(),
        level: m.level,
        label: m.label,
        lastTs: m.evidence.lastTs,
        recalls: m.evidence.recalls,
        transfers: m.evidence.transfers,
        explained: m.evidence.explained,
        logIds: m.evidence.logIds
      };
    }).sort((a, b) => {
      const rank = { transfer: 0, recalled: 1, explained: 2, read: 3 };
      return (rank[a.level] - rank[b.level]) || (b.lastTs - a.lastTs) || String(a.cardId).localeCompare(String(b.cardId));
    });
    out.push({
      bookId,
      title: String(bookById.get(bookId)?.title || '已删除的书'),
      total: list.length,
      counts,
      points
    });
  }
  out.sort((a, b) => (b.total - a.total) || a.title.localeCompare(b.title));
  return out;
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 每周总结（近 7 个自然日，含今天）+ 下周复习建议。
 * 每条结论都带 cardId / 数量 / 最近时间等依据；没有记录就说没有（不编造）。
 */
export function buildWeeklySummary({ cards = [], logs = [], sessions = [], books = [], now = Date.now(), dailyGoal = 3 } = {}) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const from = startOfDay(ts - 6 * DAY_MS);
  const to = ts;
  const inWin = v => { const n = Number(v); return Number.isFinite(n) && n >= from && n <= to; };
  const cardById = new Map((Array.isArray(cards) ? cards : []).map(c => [String(c.id), c]));
  const bookTitle = id => String((Array.isArray(books) ? books : []).find(b => String(b.id) === String(id))?.title || '');
  const questionOf = id => String(cardById.get(String(id))?.question || '').trim();

  const winLogs = (Array.isArray(logs) ? logs : []).filter(l => l && inWin(l.ts));
  const winSessions = (Array.isArray(sessions) ? sessions : []).filter(s => s && inWin(s.startedAt));
  const reading = winSessions.filter(s => s.kind === 'reading');
  const guideSessions = winSessions.filter(s => s.kind === 'guide');
  const companion = winSessions.filter(s => s.kind === 'companion');

  const readingMs = reading.reduce((n, s) => n + Math.max(0, Number(s.durationMs) || 0), 0);
  const readBookIds = Array.from(new Set(reading.map(s => String(s.bookId || '')).filter(Boolean)));
  const chaptersRead = new Set();
  for (const s of reading) for (const ch of (Array.isArray(s.chapterIds) ? s.chapterIds : [])) chaptersRead.add(String(ch));

  /* 理解练习：本周的 guide 学习会话 + 本周生成/更新的 feynman 卡（带解释） */
  const explanations = (Array.isArray(cards) ? cards : []).filter(c => c
    && (c.generatedBy === 'feynman' || String(c.firstExplanation || '').trim())
    && inWin(c.updatedAt || c.createdAt));
  const explanationItems = explanations.slice(0, 20).map(c => ({
    cardId: c.id, question: String(c.question || '').trim(), ts: Number(c.updatedAt || c.createdAt) || 0
  }));

  /* 延迟回忆成功：本周 outcome good/strong/transfer 的复习记录（按卡片汇总） */
  const byCard = new Map();
  for (const l of winLogs) {
    const id = String(l.cardId || '');
    if (!id) continue;
    const e = byCard.get(id) || { cardId: id, question: questionOf(id), successes: 0, failures: 0, transfers: 0, lastTs: 0, logIds: [] };
    if (isRecallSuccess(l)) e.successes++;
    if (isRecallFailure(l)) e.failures++;
    if (logOutcome(l) === 'transfer') e.transfers++;
    e.lastTs = Math.max(e.lastTs, tsOf(l.ts));
    if (l.id) e.logIds.push(l.id);
    byCard.set(id, e);
  }
  const recalls = Array.from(byCard.values()).filter(e => e.successes > 0)
    .sort((a, b) => (b.successes - a.successes) || (b.lastTs - a.lastTs));
  const gaps = Array.from(byCard.values()).filter(e => e.failures >= 2)
    .sort((a, b) => (b.failures - a.failures) || (b.lastTs - a.lastTs));

  /* 下周复习建议：按阶段 4 的每日重点优先级，从当前到期卡里取前 dailyGoal 个 */
  const goal = clampDailyGoal(dailyGoal);
  const dq = buildDailyQueue(Array.isArray(cards) ? cards : [], { now: ts, dailyGoal: goal });
  const suggestions = dq.focus.map(c => {
    const od = overdueDaysOf(c, ts);
    return {
      cardId: c.id, question: String(c.question || '').trim(),
      overdueDays: od, importance: Number(c.importance) === 1,
      reason: od > 0 ? `已逾期 ${od} 天` : (Number(c.importance) === 1 ? '你标记了重点' : '今天到期')
    };
  });

  return {
    from, to,
    reading: { sessions: reading.length, durationMs: readingMs, bookIds: readBookIds, bookTitles: readBookIds.map(bookTitle), chapters: chaptersRead.size },
    guide: { sessions: guideSessions.length, explanations: explanationItems.length, items: explanationItems },
    companion: { sessions: companion.length },
    recalls: recalls.slice(0, 20),
    gaps: gaps.slice(0, 20),
    suggestions,
    counts: {
      reviewed: winLogs.length,
      success: winLogs.filter(isRecallSuccess).length,
      failed: winLogs.filter(isRecallFailure).length,
      guideSessions: guideSessions.length,
      readingSessions: reading.length
    },
    hasAnything: winLogs.length > 0 || winSessions.length > 0 || explanationItems.length > 0
  };
}
