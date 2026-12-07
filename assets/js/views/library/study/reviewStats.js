/* 学习与复习统计的纯函数层
   ────────────────────────────────────────────────────────────────
   为什么单独纯函数：统计面板只负责画，时间窗口、正确率、按天聚合这类
   容易算错的逻辑放这里，可用 Node 单测覆盖，不用起浏览器。

   数据源（两个 store 都已在 DB v2 中，但此前 studySessions 零写入、
   reviewLogs 只写不读）：
     reviewLogs   { id, cardId, ts, grade, mode, latencyMs }
     studySessions{ id, bookId, chapterIds, startedAt, endedAt, durationMs,
                    cardsGenerated, kind? }
   ------------------------------------------------
   时间一律按本地自然日切分；`now` 可注入，测试不依赖系统时钟。 */

const DAY_MS = 86400000;

function dateKey(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function inWindow(ts, now, days) {
  return Number.isFinite(ts) && ts >= now - days * DAY_MS && ts <= now + DAY_MS;
}

/**
 * 聚合复习记录。
 * @param {Array} logs reviewLogs 全量（或已筛选）记录
 * @param {{now?: number, days?: number}} opts
 * @returns {{total:number, graded:number, correct:number, correctRate:number|null,
 *            avgLatencyMs:number|null, byDay:Object}}
 */
export function summarizeReviewLogs(logs, { now = Date.now(), days = 30 } = {}) {
  const rows = (Array.isArray(logs) ? logs : [])
    .filter(l => l && inWindow(Number(l.ts), now, days));
  const graded = rows.filter(l => Number.isFinite(Number(l.grade)));
  const correct = graded.filter(l => Number(l.grade) >= 3).length;
  const latency = rows.map(l => Number(l.latencyMs)).filter(v => Number.isFinite(v) && v >= 0);
  const byDay = {};
  for (const l of rows) {
    const k = dateKey(Number(l.ts));
    const b = byDay[k] || (byDay[k] = { total: 0, correct: 0 });
    b.total++;
    if (Number.isFinite(Number(l.grade)) && Number(l.grade) >= 3) b.correct++;
  }
  return {
    total: rows.length,
    graded: graded.length,
    correct,
    correctRate: graded.length ? correct / graded.length : null,
    avgLatencyMs: latency.length ? Math.round(latency.reduce((a, b) => a + b, 0) / latency.length) : null,
    byDay
  };
}

/**
 * 聚合学习会话。
 * @param {Array} sessions studySessions
 * @param {{now?: number, days?: number}} opts
 * @returns {{count:number, totalMs:number, cardsGenerated:number,
 *            byDay:Object, byKind:Object}}
 */
export function summarizeStudySessions(sessions, { now = Date.now(), days = 30 } = {}) {
  const rows = (Array.isArray(sessions) ? sessions : [])
    .filter(s => s && inWindow(Number(s.startedAt), now, days));
  let totalMs = 0, cardsGenerated = 0;
  const byDay = {}, byKind = {};
  for (const s of rows) {
    const ms = Math.max(0, Number(s.durationMs) || 0);
    totalMs += ms;
    cardsGenerated += Math.max(0, Number(s.cardsGenerated) || 0);
    const k = dateKey(Number(s.startedAt));
    const d = byDay[k] || (byDay[k] = { count: 0, ms: 0 });
    d.count++; d.ms += ms;
    const kind = String(s.kind || 'reading');
    byKind[kind] = (byKind[kind] || 0) + 1;
  }
  return { count: rows.length, totalMs, cardsGenerated, byDay, byKind };
}

/** 卡片状态分布（P3 复习统计面板用）。 */
export function summarizeCardStates(cards, { now = Date.now() } = {}) {
  const rows = Array.isArray(cards) ? cards : [];
  const counts = { new: 0, learning: 0, review: 0, suspended: 0 };
  let due = 0, mastered = 0;
  for (const c of rows) {
    const state = ['new', 'learning', 'review', 'suspended'].includes(c?.state) ? c.state : 'new';
    counts[state]++;
    if (state !== 'suspended' && Number(c?.due) <= now) due++;
    if (state !== 'suspended' && Number(c?.interval) >= 21) mastered++;
  }
  return { total: rows.length, ...counts, due, mastered };
}

/* 给 P3 面板预留：按书的复习次数/正确率。
   cards 用于把 reviewLogs 的 cardId 映射到 bookId；没有映射的日志丢弃，
   不造「幽灵书」分组。 */
export function summarizeReviewsByBook(logs, cards, opts = {}) {
  const byCard = new Map((Array.isArray(cards) ? cards : []).map(c => [String(c.id), c]));
  const groups = new Map();
  for (const l of (Array.isArray(logs) ? logs : [])) {
    const card = byCard.get(String(l.cardId));
    if (!card || !card.bookId) continue;
    const bookId = String(card.bookId);
    const rows = groups.get(bookId) || [];
    rows.push(l);
    groups.set(bookId, rows);
  }
  const result = {};
  for (const [bookId, rows] of groups) {
    const summary = summarizeReviewLogs(rows, opts);
    summary.lastTs = rows.reduce((max, l) => Math.max(max, Number(l.ts) || 0), 0) || null;
    result[bookId] = summary;
  }
  return result;
}
