/* 阅读统计与计时
   计时规则：页面可见且有交互才计；切到后台、或连续 60 秒无任何操作，暂停累计。
   每 10 秒结算一次，避免高频写库。 */
import { storage } from '../../lib/storage.js';
import { $, esc, dateAdd, today, uid, fmtTime } from '../../lib/ui.js';
import { state, data } from './state.js';
import { summarizeReviewLogs, summarizeStudySessions, summarizeReviewsByBook, summarizeCardStates } from './study/reviewStats.js';
import { registerCache, CACHE_EVENTS } from '../../lib/cacheRegistry.js';
import { librarySettings } from './settings.js';
import { buildBookProfiles, buildWeeklySummary, MASTERY_LABELS, MASTERY_NOTES } from './study/learningProfile.js';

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
/* 阶段 4.4：统计缓存失效订阅统一登记到 CacheRegistry（不再自己 addEventListener） */
registerCache('library.stats', {
  events: [CACHE_EVENTS.DATA_RESTORED],
  invalidate: () => resetStatsCache()
});

const fmtMin = sec => sec < 60 ? `${Math.round(sec)} 秒` : sec < 3600 ? `${Math.round(sec / 60)} 分钟` : `${(sec / 3600).toFixed(1)} 小时`;
/* KPI 带需要把数字和单位分开排版，所以单独给一个拆好的版本。 */
function fmtMinParts(sec) {
  sec = Number(sec);
  if (!Number.isFinite(sec) || sec <= 0) return { n: '0', u: '秒' };
  if (sec < 60) return { n: String(Math.round(sec)), u: '秒' };
  if (sec < 3600) return { n: String(Math.round(sec / 60)), u: '分钟' };
  return { n: (sec / 3600).toFixed(1), u: '小时' };
}
function kpiHTML(parts, label) {
  return `<div class="stats-kpi" role="listitem">
    <div class="stats-kpi-v"><span class="stats-kpi-n">${parts.n}</span><span class="stats-kpi-u">${parts.u}</span></div>
    <div class="stats-kpi-l">${label}</div>
  </div>`;
}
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
  return `<svg viewBox="0 0 180 105" width="100%" style="max-width:240px" role="img" aria-label="近 12 周阅读热力图">${cells.join('')}</svg>`;
}
/* 7 天柱状图：viewBox 保持宽幅，宽度交给 CSS 自适应；零值不画柱，避免造假趋势。 */
function barsSVG(daily) {
  const days = Array.from({ length: 7 }, (_, i) => dateAdd(i - 6));
  const vals = days.map(d => daily[d] || 0), max = Math.max(...vals, 1);
  const bars = vals.map((v, i) => {
    const h = v > 0 ? Math.max(3, (v / max) * 118) : 0;
    const x = i * 100 + 22;
    return `<rect x="${x}" y="${142 - h}" width="56" height="${h}" rx="3" fill="${i === 6 ? 'var(--accent)' : 'var(--accent-line)'}"><title>${days[i]} · ${fmtMin(v)}</title></rect>
      <rect x="${i * 100}" y="0" width="100" height="172" fill="transparent"><title>${days[i]} · ${fmtMin(v)}</title></rect>
      <text x="${i * 100 + 50}" y="162" text-anchor="middle" font-size="10" fill="var(--text-3)">${days[i].slice(8)}</text>`;
  }).join('');
  return `<svg viewBox="0 0 720 172" width="100%" role="img" aria-label="近 7 天阅读时长">
    <line x1="0" y1="142" x2="720" y2="142" stroke="var(--border)" stroke-width="1"/>${bars}</svg>`;
}

/* P3 复习统计面板的小图。统一用 14 天窗口，和复习会话/学习会话的明细一起看。 */
function pctText(rate) {
  return rate == null ? '—' : `${Math.round(rate * 100)}%`;
}
function latencyText(ms) {
  if (ms == null) return '—';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} 秒`;
}
function dayBarsSVG(values, color, ariaLabel, titleOf) {
  const days = Array.from({ length: 14 }, (_, i) => dateAdd(i - 13));
  const max = Math.max(...values, 1);
  const bars = values.map((v, i) => {
    const h = v > 0 ? Math.max(3, (v / max) * 118) : 0;
    const x = i * 50 + 10;
    return `<rect x="${x}" y="${142 - h}" width="30" height="${h}" rx="3" style="fill:${color};stroke:none"><title>${days[i]} · ${esc(titleOf(v, i))}</title></rect>
      <rect x="${i * 50}" y="0" width="50" height="172" fill="transparent"><title>${days[i]} · ${esc(titleOf(v, i))}</title></rect>
      <text x="${i * 50 + 25}" y="162" text-anchor="middle" font-size="10" fill="var(--text-3)">${days[i].slice(8)}</text>`;
  }).join('');
  return `<svg viewBox="0 0 720 172" width="100%" role="img" aria-label="${esc(ariaLabel)}">
    <line x1="0" y1="142" x2="720" y2="142" stroke="var(--border)" stroke-width="1"/>${bars}</svg>`;
}
function reviewBarsSVG(review) {
  const days = Array.from({ length: 14 }, (_, i) => dateAdd(i - 13));
  return dayBarsSVG(days.map(d => review.byDay[d]?.total || 0), 'var(--accent)', '近 14 天复习次数',
    v => `${v} 次`);
}
function studyBarsSVG(study) {
  const days = Array.from({ length: 14 }, (_, i) => dateAdd(i - 13));
  return dayBarsSVG(days.map(d => study.byDay[d]?.ms || 0), 'var(--green)', '近 14 天学习时长',
    v => fmtMin(v / 1000));
}
function cardStateHTML(stats) {
  const total = stats.total || 1;
  const items = [
    ['new', '新卡', 'var(--border-2)'],
    ['learning', '学习中', 'var(--amber)'],
    ['review', '复习中', 'var(--accent)'],
    ['suspended', '暂停', 'var(--text-3)']
  ];
  const bar = items.filter(([k]) => stats[k] > 0).map(([k, , color]) =>
    `<i class="rs-seg" style="width:${(stats[k] / total) * 100}%;background:${color}"></i>`).join('');
  const legend = items.map(([k, label, color]) =>
    `<span class="rs-legend-item"><i class="rs-dot" style="background:${color}"></i>${label} ${stats[k]}</span>`).join('');
  return `<div class="rs-statebar" role="img" aria-label="卡片状态分布">${bar || '<i class="rs-seg" style="width:100%;background:var(--border)"></i>'}</div><div class="rs-legend">${legend}</div>`;
}
function metricRowHTML(label, value) {
  return `<div class="stats-metric"><span class="stats-metric-k">${label}</span><span class="stats-metric-v">${value}</span></div>`;
}
function reviewBookRowHTML(r) {
  const reviewText = r.review
    ? `复习 ${r.review.total} 次 · 正确率 ${pctText(r.review.correctRate)} · 最近 ${r.review.lastTs ? fmtTime(r.review.lastTs) : '—'}`
    : '暂无复习';
  return `<div class="stats-book-row">
    <div class="stats-book-title" title="${esc(r.title)}">${esc(r.title)}</div>
    <div class="stats-book-meta">${reviewText} · 卡片 ${r.cards}</div>
  </div>`;
}

/* ---------- 阶段 6 · 学习档案（每本书的知识点状态）+ 每周总结 ---------- */

function fmtDay(ts) {
  const d = new Date(Number(ts));
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
}

function masteryLegendHTML() {
  return `<div class="lp-legend">${['read', 'explained', 'recalled', 'transfer'].map(k =>
    `<span class="lp-legend-item"><span class="lp-level lp-level-${k}">${esc(MASTERY_LABELS[k])}</span>${esc(MASTERY_NOTES[k])}</span>`).join('')}</div>`;
}

function bookProfileHTML(p) {
  const c = p.counts || {};
  return `<div class="lp-book" data-book="${esc(p.bookId)}">
      <div class="lp-book-head">
        <span class="lp-book-t">《${esc(p.title)}》</span>
        <span class="lp-counts">共 ${p.total} 个 · 已解释 ${c.explained || 0} · 延迟回忆成功 ${c.recalled || 0} · 能够迁移 ${c.transfer || 0}</span>
      </div>
      <div class="lp-points">${(p.points || []).slice(0, 30).map(pt => `<div class="lp-point" data-level="${esc(pt.level)}" data-card="${esc(pt.cardId)}">
          <span class="lp-level lp-level-${esc(pt.level)}">${esc(pt.label)}</span>
          <span class="lp-q">${esc(pt.question || '（没有写问题）')}</span>
          <span class="lp-meta">${pt.explained ? '有解释记录' : '无解释记录'}${pt.recalls ? ' · 成功回忆 ' + pt.recalls + ' 次' : ''}${pt.transfers ? ' · 迁移 ' + pt.transfers + ' 次' : ''}${pt.lastTs ? ' · 最近 ' + fmtDay(pt.lastTs) : ''}</span>
        </div>`).join('')}</div>
    </div>`;
}

function weeklyHTML(w) {
  const head = `<div class="card-title">每周总结 · ${fmtDay(w.from)} → ${fmtDay(w.to)}</div>`;
  if (!w.hasAnything) {
    return `${head}<div class="empty">本周还没有学习记录。读一章、做一次理解练习或复习一张卡片后，这里会出现本周总结。</div>
      <div class="hint">这里只汇总本机已有的学习记录，不会编造没有发生过的学习行为。</div>`;
  }
  const readLine = w.reading.sessions
    ? `${w.reading.sessions} 次阅读 · 约 ${Math.max(1, Math.round(w.reading.durationMs / 60000))} 分钟 · ${w.reading.bookTitles.filter(Boolean).map(t => '《' + esc(t) + '》').join('、') || '—'} · 涉及 ${w.reading.chapters} 个章节`
    : '本周没有阅读计时记录。';
  const guideLine = (w.guide.sessions || w.guide.explanations)
    ? `理解练习 ${w.guide.sessions} 次引导作答 · ${w.guide.explanations} 张卡片有解释记录${w.companion.sessions ? ' · 陪读 ' + w.companion.sessions + ' 次' : ''}`
    : '本周没有理解练习记录。';
  const recallList = w.recalls.length
    ? `<ul class="weekly-list">${w.recalls.slice(0, 8).map(r => `<li><span class="weekly-q">${esc(r.question || '（无问题）')}</span><span class="weekly-m">成功回忆 ${r.successes} 次${r.transfers ? ' · 迁移 ' + r.transfers + ' 次' : ''} · 最近 ${fmtDay(r.lastTs)}</span></li>`).join('')}</ul>`
    : '<div class="hint">本周没有延迟回忆成功的记录。</div>';
  const gapList = w.gaps.length
    ? `<ul class="weekly-list">${w.gaps.slice(0, 8).map(g => `<li><span class="weekly-q">${esc(g.question || '（无问题）')}</span><span class="weekly-m">未完整回忆 ${g.failures} 次 · 最近 ${fmtDay(g.lastTs)}</span></li>`).join('')}</ul>`
    : '<div class="hint">本周没有反复出现盲区的知识点。</div>';
  const sugList = w.suggestions.length
    ? `<ol class="weekly-list">${w.suggestions.map(s => `<li><span class="weekly-q">${esc(s.question || '（无问题）')}</span><span class="weekly-m">${esc(s.reason || '')}</span></li>`).join('')}</ol>`
    : '<div class="hint">当前没有到期的复习项。</div>';
  return `${head}
    <div class="weekly-lines">
      <div class="weekly-line"><b>本周阅读</b>：${readLine}</div>
      <div class="weekly-line"><b>理解练习</b>：${guideLine}</div>
    </div>
    <div class="weekly-sec"><div class="weekly-sec-t">延迟回忆成功（${w.recalls.length}）</div>${recallList}</div>
    <div class="weekly-sec"><div class="weekly-sec-t">反复出现盲区（${w.gaps.length}）</div>${gapList}</div>
    <div class="weekly-sec"><div class="weekly-sec-t">下周复习建议（${w.suggestions.length}）</div>${sugList}</div>
    <div class="hint">以上来自本机学习记录（reviewLogs / cards / studySessions），每条都可回溯到具体记录；没有记录的不做推断。</div>`;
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
  const [reviewLogs, sessions, cards] = await Promise.all([
    storage.listReviewLogs(),
    storage.listStudySessions(),
    storage.listCards()
  ]);
  const review = summarizeReviewLogs(reviewLogs);
  const study = summarizeStudySessions(sessions);
  const cardStats = summarizeCardStates(cards);
  const reviewByBook = summarizeReviewsByBook(reviewLogs, cards);
  /* 阶段 6 · 学习档案（每本书知识点状态）+ 每周总结（近 7 天，可回溯） */
  const profiles = buildBookProfiles({ cards, logs: reviewLogs, books });
  const weekly = buildWeeklySummary({
    cards, logs: reviewLogs, sessions, books, now: Date.now(),
    dailyGoal: librarySettings.get().study?.memory?.dailyGoal
  });
  const bookRows = Object.entries(s.perBook).sort((a, b) => b[1].sec - a[1].sec).slice(0, 6);
  const nameOf = id => books.find(b => b.id === id)?.title || '已删除的书';
  const cardCountByBook = {};
  for (const c of cards) if (c.bookId) cardCountByBook[c.bookId] = (cardCountByBook[c.bookId] || 0) + 1;
  const reviewBookRows = Array.from(new Set([...Object.keys(cardCountByBook), ...Object.keys(reviewByBook)]))
    .map(id => ({ id, title: nameOf(id), cards: cardCountByBook[id] || 0, review: reviewByBook[id] || null }))
    .sort((a, b) => (b.review?.total || 0) - (a.review?.total || 0))
    .slice(0, 8);

  root.innerHTML = `
    <div class="stats-kpi-band" role="list" aria-label="阅读概览">
      ${kpiHTML(fmtMinParts(week), '本周阅读')}
      ${kpiHTML(fmtMinParts(month), '本月阅读')}
      ${kpiHTML(fmtMinParts(activeDays ? month / Math.min(activeDays, 30) : 0), '日均（近 30 天）')}
      ${kpiHTML({ n: String(streakDays(daily)), u: '天' }, '连续阅读')}
      ${kpiHTML({ n: String(doneCount), u: '本' }, '已读完')}
    </div>
    ${(!review.total && !study.count) ? `<div class="card stats-empty-note"><b>暂时没有复习记录。</b> 完成第一张复习卡片后，这里就会显示你的学习趋势。</div>` : ''}

    <div class="stats-study">
      <section class="card stats-profile" id="studyProfile">
        <div class="card-title">学习档案</div>
        <p class="hint">掌握状态只看学习证据（解释 / 延迟回忆 / 迁移），不看阅读时长或卡片数量。</p>
        ${masteryLegendHTML()}
        ${profiles.length ? profiles.map(bookProfileHTML).join('') : '<div class="empty">还没有知识点卡片。在阅读器里生成或手动新建卡片后，这里会出现每本书的知识点状态。</div>'}
      </section>
      <section class="card stats-weekly" id="weeklySummary">
        ${weeklyHTML(weekly)}
      </section>
    </div>

    <div class="stats-row stats-row-main">
      <div class="card stats-chart-card">
        <div class="card-title">近 14 天复习次数</div>
        ${review.total ? reviewBarsSVG(review) : '<div class="stats-chart-empty">暂无复习记录</div>'}
      </div>
      <div class="card stats-side-card">
        <div class="card-title">复习统计（近 30 天）</div>
        <div class="stats-metrics">
          ${metricRowHTML('复习次数', review.total)}
          ${metricRowHTML('正确率', pctText(review.correctRate))}
          ${metricRowHTML('平均耗时', latencyText(review.avgLatencyMs))}
          ${metricRowHTML('卡片总数', cardStats.total)}
          ${metricRowHTML('待复习', cardStats.due)}
        </div>
        <div class="stats-state-block">
          <div class="card-title">卡片状态</div>
          ${cardStats.total ? cardStateHTML(cardStats) : '<div class="empty">还没有卡片；在阅读器工具栏点「卡片」可以按章生成</div>'}
        </div>
        <div class="hint stats-note">正确率按 grade ≥ 3 计算；平均耗时只统计带 latencyMs 的复习记录。</div>
      </div>
    </div>

    <div class="stats-row stats-row-study">
      <div class="card stats-chart-card">
        <div class="card-title">学习时长（近 14 天）</div>
        ${study.count ? studyBarsSVG(study) : '<div class="stats-chart-empty">暂无学习记录</div>'}
        <div class="hint mt12">共 ${study.count} 次学习会话，累计 ${fmtMin(study.totalMs / 1000)}；包含阅读计时与 AI 陪读。</div>
      </div>
      <div class="card stats-side-card">
        <div class="card-title">按书复习</div>
        <div class="stats-book-list">
          ${reviewBookRows.length ? reviewBookRows.map(reviewBookRowHTML).join('') : '<div class="empty">还没有复习记录或卡片</div>'}
        </div>
      </div>
    </div>

    <details class="card stats-more">
      <summary>
        <span class="stats-more-title">更多统计</span>
        <span class="stats-more-desc">近 7 天时长 · 阅读日历（近 12 周） · 按书分布${state.bookId ? ' · 单本数据' : ''}</span>
      </summary>
      <div class="stats-more-body">
        <div class="stats-more-grid">
          <section class="stats-subcard">
            <div class="card-title">近 7 天时长</div>
            <div class="stats-chart">${week > 0 ? barsSVG(daily) : '<div class="stats-chart-empty">暂无近 7 天阅读时长</div>'}</div>
          </section>
          <section class="stats-subcard">
            <div class="card-title">阅读日历（近 12 周）</div>
            <div class="stats-heat">${activeDays > 0 ? heatSVG(daily) : '<div class="stats-chart-empty">暂无阅读日历记录</div>'}</div>
          </section>
          <section class="stats-subcard">
            <div class="card-title">按书分布</div>
            ${bookRows.length ? bookRows.map(([id, v]) => `<div class="kv"><span class="k">${esc(nameOf(id))}</span><span>${fmtMin(v.sec)} · ${v.days?.length || 0} 天</span></div>`).join('') : '<div class="empty">还没有阅读记录</div>'}
          </section>
          ${state.bookId ? `<section class="stats-subcard">
            <div class="card-title">《${esc(state.book?.title || '')}》单本数据</div>
            <div class="kv"><span class="k">累计时长</span><span>${fmtMin(per?.sec || 0)}</span></div>
            <div class="kv"><span class="k">已读</span><span>${Math.round((state.book?.progress || 0) * 100)}% · 约 ${Math.round((state.book?.words || 0) * (state.book?.progress || 0))} 字</span></div>
            <div class="kv"><span class="k">阅读天数</span><span>${per?.days?.length || 0} 天</span></div>
            <div class="kv"><span class="k">标注 / 笔记</span><span>${anns.length} 条</span></div>
          </section>` : ''}
        </div>
      </div>
    </details>

    <div class="hint mt12">计时规则：页面可见且有交互才计；切到后台或连续 60 秒无操作即暂停，每 10 秒结算一次。</div>`;
}
