/* 阅读统计与计时
   计时规则：页面可见且有交互才计；切到后台、或连续 60 秒无任何操作，暂停累计。
   每 10 秒结算一次，避免高频写库。 */
import { storage } from '../../lib/storage.js';
import { $, esc, dateAdd, today, uid } from '../../lib/ui.js';
import { state, data } from './state.js';
import { summarizeReviewLogs, summarizeStudySessions } from './study/reviewStats.js';

let timer = null, lastActive = 0, statsCache = null;
let session = null;
const IDLE_MS = 60000, TICK_MS = 10000;
const MIN_SESSION_MS = 1000;

async function loadStats() {
  if (statsCache) return statsCache;
  const rec = await data.meta('stats');
  statsCache = rec?.value || { daily: {}, perBook: {} };
  statsCache.daily ||= {}; statsCache.perBook ||= {};
  return statsCache;
}
function markActive() { lastActive = Date.now(); }

/* ── 学习会话埋点 ──
   阅读计时每 10 秒结算一次；同一套 tick 顺带累计 activeMs，离开阅读器时写
   studySessions。这样「学习时长曲线」有逐次明细，不再只有一个 meta.stats 汇总。
   只记 activeMs ≥ 1 秒的会话；切后台/空闲期间不计入。 */
function beginStudySession() {
  session = state.bookId ? {
    bookId: String(state.bookId),
    startedAt: Date.now(),
    activeMs: 0,
    chapterIds: new Set(),
    cardsGenerated: 0,
    kind: 'reading'
  } : null;
  if (session && Number.isFinite(Number(state.sectionIndex))) session.chapterIds.add(String(state.sectionIndex));
}
function flushStudySession() {
  const s = session;
  session = null;
  if (!s || !s.bookId) return;
  /* 正常阅读按 activeMs 记；极短会话（还没来得及跑完一个 10s tick）用墙钟
     兜底最多 5 秒，避免「打开书读了两分钟但不足一个 tick」完全不留痕。 */
  const durationMs = s.activeMs > 0 ? Math.round(s.activeMs) : Math.min(Date.now() - s.startedAt, 5000);
  if (durationMs < MIN_SESSION_MS) return;
  const rec = {
    id: uid(),
    bookId: s.bookId,
    chapterIds: Array.from(s.chapterIds),
    startedAt: s.startedAt,
    endedAt: Date.now(),
    durationMs,
    cardsGenerated: s.cardsGenerated,
    kind: 'reading'
  };
  void storage.putStudySession(rec).catch(e => console.warn('[stats] study session write failed', e));
}
export function noteChapterVisit(index) {
  if (!session) return;
  const n = Number(index);
  if (Number.isFinite(n)) session.chapterIds.add(String(n));
}
export function recordCardsGenerated(count) {
  const n = Number(count);
  if (session && Number.isFinite(n) && n > 0) session.cardsGenerated += Math.round(n);
}

export function startTimer() {
  stopTimer();
  beginStudySession();
  lastActive = Date.now();
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => document.addEventListener(ev, markActive, { passive: true }));
  timer = setInterval(async () => {
    if (document.hidden || Date.now() - lastActive > IDLE_MS || state.screen !== 'reader' || !state.bookId) return;
    if (session) {
      session.activeMs += TICK_MS;
      noteChapterVisit(state.sectionIndex);
    }
    const s = await loadStats(), d = today();
    s.daily[d] = (s.daily[d] || 0) + TICK_MS / 1000;
    const b = s.perBook[state.bookId] || (s.perBook[state.bookId] = { sec: 0, days: [] });
    b.sec += TICK_MS / 1000;
    if (!b.days.includes(d)) b.days.push(d);
    await data.meta('stats', s);
  }, TICK_MS);
}
export function stopTimer() {
  if (timer) clearInterval(timer);
  timer = null;
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => document.removeEventListener(ev, markActive));
  flushStudySession();
}
export function resetStatsCache() { statsCache = null; }
window.addEventListener('wb:data-restored', resetStatsCache);

const fmtMin = sec => sec < 60 ? `${Math.round(sec)} 秒` : sec < 3600 ? `${Math.round(sec / 60)} 分钟` : `${(sec / 3600).toFixed(1)} 小时`;
function streakDays(daily) {
  let n = 0;
  for (let i = 0; ; i++) { if ((daily[dateAdd(-i)] || 0) > 0) n++; else break; }
  return n;
}
function heatSVG(daily) {
  const cells = [];
  const start = new Date(); start.setDate(start.getDate() - 83);
  for (let i = 0; i < 84; i++) {
    const d = new Date(start); d.setDate(d.getDate() + i);
    const key = d.toISOString().slice(0, 10);
    const v = daily[key] || 0;
    const op = v === 0 ? 0.08 : Math.min(1, 0.25 + Math.log10(1 + v / 60) * 0.5);
    const col = Math.floor(i / 7), row = i % 7;
    cells.push(`<rect x="${col * 15}" y="${row * 15}" width="12" height="12" rx="2" fill="var(--accent)" opacity="${op.toFixed(2)}"><title>${key} · ${fmtMin(v)}</title></rect>`);
  }
  return `<svg viewBox="0 0 180 105" width="100%" style="max-width:200px" role="img" aria-label="近 12 周阅读热力图">${cells.join('')}</svg>`;
}
function barsSVG(daily) {
  const days = Array.from({ length: 7 }, (_, i) => dateAdd(i - 6));
  const vals = days.map(d => daily[d] || 0), max = Math.max(...vals, 60);
  const bars = vals.map((v, i) => `<rect x="${i * 34 + 6}" y="${90 - (v / max) * 78}" width="22" height="${Math.max(2, (v / max) * 78)}" rx="3" fill="${i === 6 ? 'var(--accent)' : 'var(--accent-line)'}"><title>${days[i]} · ${fmtMin(v)}</title></rect>
    <text x="${i * 34 + 17}" y="103" text-anchor="middle" font-size="9" fill="var(--text-3)">${days[i].slice(8)}</text>`).join('');
  return `<svg viewBox="0 0 240 108" width="100%" role="img" aria-label="近 7 天阅读时长">${bars}</svg>`;
}

export async function mountStats(root) {
  const s = await loadStats();
  const books = await data.books();
  const daily = s.daily;
  const week = Object.entries(daily).filter(([d]) => d >= dateAdd(-6)).reduce((a, [, v]) => a + v, 0);
  const month = Object.entries(daily).filter(([d]) => d >= dateAdd(-29)).reduce((a, [, v]) => a + v, 0);
  const activeDays = Object.keys(daily).filter(d => daily[d] > 0).length;
  const doneCount = books.filter(b => b.status === 'done').length;
  const per = state.bookId ? s.perBook[state.bookId] : null;
  const anns = state.bookId ? await data.annotations(state.bookId) : [];
  const [reviewLogs, sessions] = await Promise.all([
    storage.listReviewLogs(),
    storage.listStudySessions()
  ]);
  const review = summarizeReviewLogs(reviewLogs);
  const study = summarizeStudySessions(sessions);
  const bookRows = Object.entries(s.perBook).sort((a, b) => b[1].sec - a[1].sec).slice(0, 6);
  const nameOf = id => books.find(b => b.id === id)?.title || '已删除的书';

  root.innerHTML = `
    <div class="stat-cards">
      <div class="stat-card"><div class="n">${fmtMin(week)}</div><div class="l">本周阅读</div></div>
      <div class="stat-card"><div class="n">${fmtMin(month)}</div><div class="l">本月阅读</div></div>
      <div class="stat-card"><div class="n">${activeDays ? fmtMin(month / Math.min(activeDays, 30)) : '0 秒'}</div><div class="l">日均（近 30 天）</div></div>
      <div class="stat-card"><div class="n">${streakDays(daily)} 天</div><div class="l">连续阅读</div></div>
      <div class="stat-card"><div class="n">${doneCount} 本</div><div class="l">已读完</div></div>
    </div>
    <div class="card">
      <div class="card-title">学习与复习（近 30 天）</div>
      <div class="stat-cards" style="margin-bottom:0">
        <div class="stat-card"><div class="n">${study.count}</div><div class="l">学习会话</div></div>
        <div class="stat-card"><div class="n">${fmtMin(study.totalMs / 1000)}</div><div class="l">学习时长</div></div>
        <div class="stat-card"><div class="n">${review.total}</div><div class="l">复习次数</div></div>
        <div class="stat-card"><div class="n">${review.correctRate == null ? '—' : Math.round(review.correctRate * 100) + '%'}</div><div class="l">复习正确率</div></div>
      </div>
      <div class="hint mt12">学习会话来自阅读计时与 AI 陪读；复习次数来自 reviewLogs。没有数据时显示 0 或 —。</div>
    </div>
    <div class="grid grid-2">
      <div class="card"><div class="card-title">近 7 天时长</div>${barsSVG(daily)}</div>
      <div class="card"><div class="card-title">阅读日历（近 12 周）</div><div style="margin-top:12px">${heatSVG(daily)}</div></div>
    </div>
    <div class="card">
      <div class="card-title">按书分布</div>
      ${bookRows.length ? bookRows.map(([id, v]) => `<div class="kv"><span class="k">${esc(nameOf(id))}</span><span>${fmtMin(v.sec)} · ${v.days?.length || 0} 天</span></div>`).join('') : '<div class="empty">还没有阅读记录</div>'}
    </div>
    ${state.bookId ? `<div class="card">
      <div class="card-title">《${esc(state.book?.title || '')}》单本数据</div>
      <div class="kv"><span class="k">累计时长</span><span>${fmtMin(per?.sec || 0)}</span></div>
      <div class="kv"><span class="k">已读</span><span>${Math.round((state.book?.progress || 0) * 100)}% · 约 ${Math.round((state.book?.words || 0) * (state.book?.progress || 0))} 字</span></div>
      <div class="kv"><span class="k">阅读天数</span><span>${per?.days?.length || 0} 天</span></div>
      <div class="kv"><span class="k">标注 / 笔记</span><span>${anns.length} 条</span></div>
    </div>` : ''}
    <div class="hint mt12">计时规则：页面可见且有交互才计；切到后台或连续 60 秒无操作即暂停，每 10 秒结算一次。</div>`;
}
