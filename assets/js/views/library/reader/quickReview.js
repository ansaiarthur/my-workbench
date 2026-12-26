/* 阶段 5 · 阅读器内的轻量复习入口（阅读间隙完成一个到期回忆项）
   ────────────────────────────────────────────────────────────────
   需求 8.2：在阅读器中「查看当前书籍待复习知识点」+「在阅读间隙完成一个到期回忆项」。
   · 工具栏「复习」→ 弹窗：本书到期知识点列表（只给问题，不给答案）+ 「开始回忆 1 张」；
   · 一次只复习 1 张（每日重点最多 dailyGoal 个），完成后可「回到阅读」——不离开阅读位置；
   · 流程与阶段 4 的复习队列同一套规则（答案默认隐藏 → 提示 → AI 评估 → 参考答案 → 5 档自评 → 阶梯调度），
     只是不在这里做 elaboration（保持轻量）；记录同样写入 reviewLogs。
   这个弹窗只在用户点「复习」时打开，不会在阅读过程中自动弹出（不打断阅读）。 */
import { $, esc, toast, modal, closeModal, uid } from '../../../lib/ui.js';
import { state } from '../state.js';
import { storage } from '../../../lib/storage.js';
import { librarySettings } from '../settings.js';
import { dueLabel } from '../study/scheduler.js';
import {
  OUTCOMES, OUTCOME_LABELS, OUTCOME_NOTES,
  clampDailyGoal, buildDailyQueue, scheduleDecision, scheduleRecall,
  combineRecallOutcome, buildReviewLog, overdueDaysOf, explainDecision
} from '../study/recallSchedule.js';
import { assessRecallAnswer } from '../study/recallAssess.js';
import { buildRecallHints, shownHintCount, hintButtonLabel } from '../study/recallHints.js';

let q = null;      // { bookId, bookTitle, total, goal, cards, idx, phase, flow }
let seq = 0;       // 异步回调认最新一次（关掉弹窗 / 换卡后旧响应作废）

function freshFlow() {
  return {
    phase: 'recall', answer: '', hintsUsed: 0, peeked: false, gaveUp: false,
    ai: null, aiError: '', selfRating: null, outcome: null,
    needsConfirm: false, aiCapped: false, decision: null, log: null,
    startedAt: Date.now(), saving: false
  };
}

function fmtDate(ts) {
  const d = new Date(Number(ts));
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export async function openQuickReview() {
  const bookId = state.bookId;
  if (!bookId) { toast('先打开一本书', 'warn'); return; }
  const now = Date.now();
  let rows = [], count = 0;
  try {
    [rows, count] = await Promise.all([
      storage.listDueCardsByBook(bookId, now, 100),
      storage.countDueCardsByBook(bookId, now)
    ]);
  } catch (e) {
    toast('读取待复习知识点失败：' + (e && e.message ? e.message : e), 'warn');
    return;
  }
  const goal = clampDailyGoal(librarySettings.get().study?.memory?.dailyGoal);
  const dq = buildDailyQueue(Array.isArray(rows) ? rows : [], { now, dailyGoal: goal });
  q = {
    bookId, bookTitle: state.book?.title || '这本书', total: count, goal,
    cards: dq.focus, idx: 0, phase: 'list', flow: null
  };
  seq++;
  const body = modal(`《${q.bookTitle}》待复习`, '', '<button class="btn sm" data-act="close-modal">回到阅读</button>');
  const mask = body.closest('.modal-mask');
  mask.addEventListener('click', onClick);
  paint();
}

function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !q) return;
  const act = el.dataset.act;
  if (act === 'qrv-start') startCard(0);
  else if (act === 'qrv-submit') void submitFlow();
  else if (act === 'qrv-hint') { if (q.phase === 'recall') { q.flow.hintsUsed++; paint(); } }
  else if (act === 'qrv-cant') { if (q.phase === 'recall') { q.flow.gaveUp = true; q.flow.phase = 'feedback'; q.phase = 'feedback'; paint(); } }
  else if (act === 'qrv-reveal') { if (q.phase === 'recall') { q.flow.peeked = true; q.flow.phase = 'feedback'; q.phase = 'feedback'; paint(); } }
  else if (act === 'qrv-rate') void rateFlow(el.dataset.r);
  else if (act === 'qrv-again') void finishUnsuccessful();
  else if (act === 'qrv-retry') void runAssess();
  else if (act === 'qrv-next') { if (q.idx + 1 < q.cards.length) startCard(q.idx + 1); }
}

function startCard(idx) {
  if (!q) return;
  q.idx = idx;
  q.phase = 'recall';
  q.flow = freshFlow();
  seq++;
  paint();
}

function paint() {
  const body = $('#modalBody');
  if (!body || !q) return;
  body.innerHTML = q.phase === 'list' ? listHTML() : (q.phase === 'recall' ? promptHTML() : (q.phase === 'done' ? doneHTML() : feedbackHTML()));
}

function listHTML() {
  if (!q.cards.length) {
    return `<div class="qrv-empty"><div class="qrv-big">今天没有到期的知识点</div>
      <p class="hint">《${esc(q.bookTitle)}》今天没有到期的卡片。可以继续阅读，或者去复习页看看其它书。</p></div>`;
  }
  return `<div class="qrv-list">
      <div class="qrv-sum">《${esc(q.bookTitle)}》有 <b>${q.total}</b> 个到期知识点 · 每日重点最多 ${q.goal} 个</div>
      <ol class="qrv-items">${q.cards.map(c => `<li class="qrv-item">
          <span class="qrv-q">${esc(c.question || '')}</span>
          <span class="qrv-meta">${esc(c.chapterTitle || '')}${overdueDaysOf(c, Date.now()) > 0 ? ' · 已逾期 ' + overdueDaysOf(c, Date.now()) + ' 天' : ''}${Number(c.importance) === 1 ? ' · ★ 重点' : ''}</span>
        </li>`).join('')}</ol>
      ${q.total > q.cards.length ? `<div class="hint">还有 ${q.total - q.cards.length} 个到期留在后续队列，不会一次全压过来。</div>` : ''}
      <div class="qrv-actions"><button class="btn primary" data-act="qrv-start">开始回忆 1 张</button></div>
      <div class="hint">只复习 1 张，不打断阅读；完成后回到刚才的位置。</div>
    </div>`;
}

function promptHTML() {
  const card = q.cards[q.idx] || {};
  const flow = q.flow;
  const hints = buildRecallHints(card);
  const shown = shownHintCount(flow.hintsUsed, hints.length);
  const hintList = shown > 0
    ? `<ol class="qrv-hints">${hints.slice(0, shown).map(h => `<li>${esc(h)}</li>`).join('')}</ol>` : '';
  const hintBtn = shown < hints.length
    ? `<button class="btn" data-act="qrv-hint">${esc(hintButtonLabel(flow.hintsUsed, hints.length))}</button>`
    : '<span class="hint">没有更多提示了</span>';
  return `<div class="qrv-box">
      <div class="qrv-meta">${esc(card.chapterTitle || '')}${overdueDaysOf(card, Date.now()) > 0 ? ' · 已逾期 ' + overdueDaysOf(card, Date.now()) + ' 天' : ''}</div>
      <div class="qrv-question">${esc(card.question || '')}</div>
      <div class="qrv-tip">先合上书，用自己的话回忆一遍（大约 30 秒，不强制计时）。先作答，再看答案。</div>
      <textarea id="qrvAnswer" class="inp qrv-input" rows="4" placeholder="用自己的话写下你的回忆…">${esc(flow.answer)}</textarea>
      ${hintList}
      <div class="qrv-actions">
        <button class="btn primary" data-act="qrv-submit">提交我的回忆</button>
        <button class="btn" data-act="qrv-cant">我暂时想不起来</button>
        ${hintBtn}
        <button class="btn" data-act="qrv-reveal">显示答案</button>
      </div>
      <div class="hint qrv-boundary">你的回答只保存在本机；点「提交我的回忆」时，问题、参考答案和你的回答会发送到当前配置的模型服务做评估。</div>
    </div>`;
}

function aiHTML() {
  const flow = q.flow;
  if (flow.ai) {
    const ai = flow.ai;
    return `<div class="qrv-ai${ai.uncertain ? ' is-uncertain' : ''}">
        <div class="qrv-ai-head"><span class="qrv-ai-k">AI 参考评估</span>
          <span class="qrv-ai-q" data-q="${esc(ai.quality)}">${esc(OUTCOME_LABELS[ai.quality] || ai.quality)}</span>
          ${ai.uncertain ? '<span class="qrv-uncertain">AI 不确定，请以你的判断为准</span>' : ''}</div>
        ${(ai.covered || []).length ? `<div class="qrv-ai-row"><span class="qrv-ai-l">覆盖到的</span>${ai.covered.map(x => `<span class="pill">${esc(x)}</span>`).join(' ')}</div>` : ''}
        ${(ai.missed || []).length ? `<div class="qrv-ai-row"><span class="qrv-ai-l">可能遗漏</span>${ai.missed.map(x => `<span class="pill">${esc(x)}</span>`).join(' ')}</div>` : ''}
        ${ai.note ? `<div class="qrv-ai-note">${esc(ai.note)}</div>` : ''}
        <div class="hint">AI 的评估只是参考，不是绝对的能力测量。</div>
      </div>`;
  }
  if (flow.aiError) {
    return `<div class="qrv-ai qrv-ai-error"><div class="qrv-ai-k">AI 评估暂时不可用</div>
        <div class="qrv-ai-note">${esc(flow.aiError)}</div>
        <div class="hint">你的回答没有丢。可以对照参考答案自评，也可以重试 AI 评估。</div>
        <button class="btn sm" data-act="qrv-retry">重试 AI 评估</button></div>`;
  }
  return '';
}

function answerHTML(card) {
  const points = Array.isArray(card.keyPoints) ? card.keyPoints.filter(p => p != null && String(p).trim()) : [];
  return `<div class="qrv-answer"><div class="qrv-a">${esc(card.answer || '这张卡片没有写参考答案')}</div>
      ${points.length ? `<ol class="qrv-points">${points.map(p => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}</div>`;
}

function feedbackHTML() {
  const card = q.cards[q.idx] || {};
  const flow = q.flow;
  if (flow.phase === 'assessing') {
    return `<div class="qrv-box"><div class="qrv-your-answer"><span class="qrv-k">你的回忆</span><div class="qrv-a-text">${esc(flow.answer)}</div></div>
      <div class="qrv-loading"><span class="spin"></span> 正在对照参考答案，看你的回忆覆盖了什么…</div></div>`;
  }
  if (flow.peeked || flow.gaveUp) {
    const note = flow.peeked
      ? '你还没有尝试回忆就看了答案——这次不会记为成功回忆。下次先试着自己想一想。'
      : '没关系，想不起来很正常。先看看答案，明天会再安排一次。';
    return `<div class="qrv-box"><div class="qrv-peek-note">${esc(note)}</div>${answerHTML(card)}
      <div class="qrv-actions"><button class="btn primary" data-act="qrv-again">按未记住安排（1 天后再来）</button></div></div>`;
  }
  return `<div class="qrv-box">
      ${flow.answer ? `<div class="qrv-your-answer"><span class="qrv-k">你的回忆</span><div class="qrv-a-text">${esc(flow.answer)}</div></div>` : ''}
      ${aiHTML()}
      ${answerHTML(card)}
      <div class="qrv-selfrate">
        <div class="qrv-rate-title">这次回忆有多难？选最接近的一项</div>
        <div class="qrv-grades">${OUTCOMES.map(o => `<button class="btn sm qrv-rate" data-act="qrv-rate" data-r="${o}" title="${esc(OUTCOME_NOTES[o])}">${esc(OUTCOME_LABELS[o])}</button>`).join('')}</div>
        <div class="hint">${flow.ai && !flow.ai.uncertain ? '最终结果会同时参考 AI 评估与你的自评，取更保守的一档。' : '以你的判断为准。'}</div>
      </div>
    </div>`;
}

function doneHTML() {
  const flow = q.flow;
  const d = flow.decision || {};
  return `<div class="qrv-box qrv-done">
      <div class="qrv-done-title">已记录这次回忆</div>
      <div class="qrv-next-due">下次复习：<b>${esc(dueLabel(d.dueAfter))}</b> · ${esc(fmtDate(d.dueAfter))}</div>
      <div class="qrv-decision">本次评价：<b>${esc(flow.peeked ? '看过答案（未记成功）' : (OUTCOME_LABELS[flow.outcome] || ''))}</b> · ${esc(explainDecision(d))}</div>
      ${flow.needsConfirm ? '<div class="hint">AI 不确定，已按你的自评记录。</div>' : ''}
      <div class="qrv-actions">
        ${q.idx + 1 < q.cards.length ? '<button class="btn" data-act="qrv-next">再复习 1 张</button>' : ''}
        <button class="btn primary" data-act="close-modal">回到阅读</button>
      </div>
    </div>`;
}

function readAnswer() {
  const ta = $('#qrvAnswer');
  return ta ? ta.value : '';
}

async function submitFlow() {
  if (!q || q.phase !== 'recall' || q.flow.saving) return;
  const text = readAnswer().trim();
  if (!text) { toast('先写下你的回忆，或者点「我暂时想不起来」', 'warn'); return; }
  q.flow.answer = text;
  await runAssess();
}

async function runAssess() {
  if (!q) return;
  const card = q.cards[q.idx];
  const my = ++seq;
  q.flow.phase = 'assessing';
  q.phase = 'assessing';
  q.flow.ai = null;
  q.flow.aiError = '';
  paint();
  try {
    const ai = await assessRecallAnswer({ card, answer: q.flow.answer, hintsUsed: q.flow.hintsUsed });
    if (my !== seq || !q) return;
    q.flow.ai = ai;
  } catch (e) {
    if (my !== seq || !q) return;
    q.flow.ai = null;
    q.flow.aiError = (e && e.message) ? String(e.message) : String(e);
  }
  if (my !== seq || !q) return;
  q.flow.phase = 'feedback';
  q.phase = 'feedback';
  paint();
}

async function rateFlow(rating) {
  if (!q || q.flow.phase !== 'feedback' || q.flow.peeked || q.flow.gaveUp || q.flow.saving) return;
  if (!OUTCOMES.includes(rating)) return;
  const card = q.cards[q.idx];
  q.flow.saving = true;
  const now = Date.now();
  const comb = combineRecallOutcome(rating, q.flow.ai);
  const outcome = comb.outcome;
  const ladder = librarySettings.get().study?.memory?.ladder;
  const decision = scheduleDecision(card, { outcome, now, ladder });
  const next = scheduleRecall(card, { outcome, now, ladder });
  const log = buildReviewLog({
    id: uid(), card, decision, outcome, selfRating: rating, aiAssessment: q.flow.ai || null,
    userAnswer: q.flow.answer, hintsUsed: q.flow.hintsUsed, peeked: false,
    latencyMs: now - q.flow.startedAt, now
  });
  try {
    await storage.putCard(next);
    await storage.putReviewLog(log);
  } catch (e) {
    q.flow.saving = false;
    toast('记录没有存下来：' + (e && e.message ? e.message : e), 'warn');
    return;
  }
  q.cards[q.idx] = next;
  q.flow.selfRating = rating;
  q.flow.outcome = outcome;
  q.flow.needsConfirm = comb.needsUserConfirm;
  q.flow.aiCapped = comb.aiCapped;
  q.flow.decision = decision;
  q.flow.log = log;
  q.flow.phase = 'done';
  q.phase = 'done';
  q.flow.saving = false;
  window.dispatchEvent(new CustomEvent('wb:cards-changed'));
  paint();
}

async function finishUnsuccessful() {
  if (!q || q.flow.phase !== 'feedback' || !(q.flow.peeked || q.flow.gaveUp) || q.flow.saving) return;
  const card = q.cards[q.idx];
  q.flow.saving = true;
  const now = Date.now();
  const ladder = librarySettings.get().study?.memory?.ladder;
  const outcome = 'again';
  const decision = scheduleDecision(card, { outcome, now, ladder });
  const next = scheduleRecall(card, { outcome, now, ladder });
  const log = buildReviewLog({
    id: uid(), card, decision, outcome, selfRating: null, aiAssessment: null,
    userAnswer: q.flow.answer, hintsUsed: q.flow.hintsUsed, peeked: q.flow.peeked,
    latencyMs: now - q.flow.startedAt, now
  });
  try {
    await storage.putCard(next);
    await storage.putReviewLog(log);
  } catch (e) {
    q.flow.saving = false;
    toast('记录没有存下来：' + (e && e.message ? e.message : e), 'warn');
    return;
  }
  q.cards[q.idx] = next;
  q.flow.outcome = outcome;
  q.flow.decision = decision;
  q.flow.log = log;
  q.flow.phase = 'done';
  q.phase = 'done';
  q.flow.saving = false;
  window.dispatchEvent(new CustomEvent('wb:cards-changed'));
  paint();
}

/* 弹窗里 textarea 的输入要实时记住（重绘不能丢字） */
document.addEventListener('input', e => {
  if (e.target?.id === 'qrvAnswer' && q?.flow && q.flow.phase === 'recall') q.flow.answer = e.target.value;
});
