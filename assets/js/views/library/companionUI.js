/* 陪读面板（右侧第三个 Tab）
   为什么 UI 与逻辑分开：会话状态机在 study/companion.js，这里只管渲染与事件，
   这样状态机能用 node 单测，不用起浏览器。 */
import { $, esc, toast, uid } from '../../lib/ui.js';
import { storage } from '../../lib/storage.js';
import { state } from './state.js';
import {
  companionState, startCompanion, assessAnswer, endCompanion, resetCompanion,
  nextQuestion, finishCompanion
} from './study/companion.js';
import { cfiFromExcerpt } from './study/anchor.js';
import { librarySettings } from './settings.js';
import { AI_PRIVACY_NOTE, modelInfo } from '../../lib/aiContext.js';

let host = null;
/* 与 review.js 同款：异步回调只认最新一次挂载，切走 Tab 后旧回调不能回写新界面 */
let seq = 0;
let pendingAnswer = '';
/* 一轮陪读的埋点：finishCompanion/endCompanion 之前写入 studySessions。
   陪读是短会话，不需要在每次渲染时保存，只在结束时落一条汇总记录。 */
let companionSession = null;

function beginCompanionSession() {
  if (!state.bookId) return;
  const chapterIndex = companionState.chapterIndex ?? state.sectionIndex ?? 0;
  companionSession = {
    bookId: String(state.bookId),
    chapterIndex: String(chapterIndex),
    startedAt: Date.now()
  };
}
function flushCompanionSession(reason = 'ended') {
  const s = companionSession;
  companionSession = null;
  if (!s) return;
  const endedAt = Date.now();
  const durationMs = endedAt - s.startedAt;
  if (durationMs < 1000) return;
  void storage.putStudySession({
    id: uid(),
    bookId: s.bookId,
    chapterIds: [s.chapterIndex],
    startedAt: s.startedAt,
    endedAt,
    durationMs,
    cardsGenerated: 0,
    kind: 'companion',
    questions: companionState.questions?.length || 0,
    answers: companionState.answers?.length || 0,
    reason: String(reason)
  }).catch(e => console.warn('[companion] study session write failed', e));
}

/* 供 reader.js 调用的入口：渲染整个陪读面板 */
export function mountCompanion(root) {
  host = root || $('#rightBody');
  if (!host) return;
  seq++;
  host.innerHTML = companionHTML();
  bind();
}

/* 章节切换时由 reader.js 调用：清掉上一章的会话，避免问题残留 */
export function resetCompanionPane() {
  flushCompanionSession('reset');
  resetCompanion();
  pendingAnswer = '';
  if (host && host.isConnected) { seq++; host.innerHTML = companionHTML(); bind(); }
}

/* 手动开始一次陪读（面板上的「现在问我」按钮，以及章节结束自动触发都走这里）。
   每个参数都要能从 state 兜底：按钮只调 runCompanion({})，不传任何参数，
   少一个默认值就会在 startCompanion 里抛「缺少书籍信息」。 */
export async function runCompanion({ bookId, chapterIndex, chapterTitle, bookTitle, count } = {}) {
  const token = seq;
  const onPhase = () => { if (token === seq && host?.isConnected) paint(); };
  try {
    flushCompanionSession('restart');
    await startCompanion({
      bookId: bookId ?? state.bookId,
      chapterIndex: chapterIndex ?? state.sectionIndex ?? 0,
      chapterTitle: chapterTitle ?? state.chapter ?? '',
      bookTitle: bookTitle ?? state.book?.title ?? '',
      count: count || 3,
      onPhase
    });
    beginCompanionSession();
    if (token === seq) {
      await attachLocations();
      paint();
    }
  } catch (e) {
    if (token !== seq) return;
    toast('陪读出题失败：' + (e?.message || e), 'warn');
    paint();
  }
}

/* 给每道题的摘录反查 CFI，供「看原文」用。
   定位失败就留空——契约要求宁可没有入口，也不要跳到错误位置。 */
async function attachLocations() {
  const idx = companionState.chapterIndex;
  const c = (state.view?.renderer?.getContents?.() || []).find(x => x.index === idx);
  const doc = c?.doc;
  const plain = doc?.body?.textContent || '';
  if (!doc || !plain) return;
  for (const q of companionState.questions) {
    if (!q.excerpt) { q.cfi = null; continue; }
    try {
      const r = cfiFromExcerpt(state.view, idx, doc, plain, q.excerpt);
      q.cfi = r?.cfi || null;
      q.cfiMethod = r?.method || null;
    } catch {
      q.cfi = null;
    }
  }
}

/* ---------- 渲染 ---------- */
function companionHTML() {
  const p = companionState.phase;
  let html;
  if (p === 'idle' || p === 'aborted') html = idleHTML();
  else if (p === 'asking') html = loadingHTML('正在准备问题…');
  else if (p === 'awaiting') html = questionHTML();
  else if (p === 'assessing') html = loadingHTML('正在评估你的回答…');
  else if (p === 'feedback') html = feedbackHTML();
  else if (p === 'done') html = doneHTML();
  else html = idleHTML();
  return `<div class="companion-page">${html}${companionContextHTML()}</div>`;
}

/* 阶段 7：陪读每轮都会把「当前章节节选」发给模型（前 3000 字 + 当前段附近），
   与对话区的上下文徽标保持同一套口径；陪读不使用联网工具。 */
function companionContextHTML() {
  const mi = modelInfo(librarySettings.get().chat);
  return `<div class="companion-ctx" title="${esc(AI_PRIVACY_NOTE)}">本轮上下文：当前章节节选 · ${esc(mi.label)} · 不联网</div>`;
}

/* 只更新内容不重挂事件，避免输入框里的文字被打断 */
function paint() {
  if (!host || !host.isConnected) return;
  const box = host.querySelector('#companionBox');
  if (!box) { host.innerHTML = companionHTML(); bind(); return; }
  box.innerHTML = companionHTML();
}

function idleHTML() {
  const aborted = companionState.phase === 'aborted';
  return `<div class="companion-wrap">
    <div class="companion-ill">陪</div>
    <div class="companion-big">读完一章，我会问你几个问题</div>
    <div class="companion-hint">${aborted ? '上一轮陪读已结束。' : ''}翻到下一章时会自动开始；也可以现在就让 AI 出题。</div>
    <div class="companion-foot">
      <button class="btn primary sm" data-act="companion-start">现在问我</button>
    </div>
  </div>`;
}

function loadingHTML(text) {
  return `<div class="companion-wrap"><div class="companion-loading"><span class="spin"></span> ${esc(text)}</div></div>`;
}

function questionHTML() {
  const q = companionState.questions[companionState.current];
  if (!q) return idleHTML();
  const total = companionState.questions.length;
  const idx = companionState.current + 1;
  /* 摘录能否定位决定「看原文」按钮出不出现。定位失败时不显示按钮，
     而不是给一个跳到错误位置的假入口（契约 3.2）。 */
  const canLocate = !!q.cfi;
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>第 ${idx} / ${total} 题</span>
      <button class="companion-link" data-act="companion-end">结束陪读</button>
    </div>
    <div class="companion-q">${esc(q.question || '')}</div>
    ${q.focus ? `<div class="companion-focus">考点：${esc(q.focus)}</div>` : ''}
    ${canLocate
      ? `<button class="companion-goto" data-act="companion-goto">看原文</button>`
      : (q.excerpt ? `<div class="companion-noloc">这段原文没找到，无法定位</div>` : '')}
    <textarea id="companionAnswer" class="inp companion-input" rows="4" placeholder="用自己的话回答，不必照抄原文">${esc(pendingAnswer)}</textarea>
    <div class="companion-foot">
      <button class="btn primary sm" data-act="companion-submit">提交</button>
    </div>
  </div>`;
}

function feedbackHTML() {
  const f = companionState.feedback || {};
  const hits = Array.isArray(f.hitPoints) ? f.hitPoints.filter(x => x != null && String(x).trim()) : [];
  const miss = Array.isArray(f.missedPoints) ? f.missedPoints.filter(x => x != null && String(x).trim()) : [];
  const total = companionState.questions.length;
  const isLast = companionState.current >= total - 1;
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>第 ${companionState.current + 1} / ${total} 题</span>
      <button class="companion-link" data-act="companion-end">结束陪读</button>
    </div>
    ${hits.length ? `<div class="companion-block companion-hit">
        <div class="companion-label">答到的</div>
        <ul>${hits.map(h => `<li>${esc(h)}</li>`).join('')}</ul>
      </div>` : ''}
    ${miss.length ? `<div class="companion-block companion-miss">
        <div class="companion-label">漏掉的</div>
        <ul>${miss.map(m => `<li>${esc(m)}</li>`).join('')}</ul>
      </div>` : ''}
    ${f.feedback ? `<div class="companion-block">
        <div class="companion-label">讲解</div>
        <div class="companion-fb">${esc(f.feedback)}</div>
      </div>` : ''}
    <div class="companion-foot">
      <button class="btn primary sm" data-act="${isLast ? 'companion-finish' : 'companion-next'}">${isLast ? '完成' : '下一题'}</button>
    </div>
  </div>`;
}

function doneHTML() {
  const n = companionState.answers?.length || 0;
  return `<div class="companion-wrap">
    <div class="companion-big">这一轮陪读结束了</div>
    <div class="companion-hint">答了 ${n} 题。翻到下一章会再来一轮。</div>
    <div class="companion-foot">
      <button class="btn sm" data-act="companion-start">再问一次</button>
    </div>
  </div>`;
}

/* ---------- 事件 ---------- */
function bind() {
  if (!host) return;
  host.onclick = async e => {
    const el = e.target.closest('[data-act]');
    if (!el || !host.contains(el)) return;
    const act = el.dataset.act;
    if (act === 'companion-start') {
      await runCompanion({});
    } else if (act === 'companion-end') {
      flushCompanionSession('user');
      endCompanion('user');
      pendingAnswer = '';
      paint();
    } else if (act === 'companion-submit') {
      const ta = $('#companionAnswer');
      const text = (ta?.value || '').trim();
      if (!text) { toast('先写一句你的理解，再提交', 'warn'); return; }
      pendingAnswer = text;
      await submitAnswer(text);
    } else if (act === 'companion-goto') {
      const q = companionState.questions[companionState.current];
      if (!q?.cfi) { toast('这段原文没找到，无法定位', 'warn'); return; }
      /* 跳转 + 高亮交给 reader：它管着 foliate 的 view 与 overlayer */
      window.dispatchEvent(new CustomEvent('wb:companion-goto', { detail: { cfi: q.cfi } }));
    } else if (act === 'companion-next') {
      /* 状态转换交给 companion.js：它内部做了「已是最后一题就不动」的守卫，
         在 UI 里手写 current++ 会绕过这层保护 */
      nextQuestion();
      pendingAnswer = '';
      paint();
    } else if (act === 'companion-finish') {
      flushCompanionSession('finished');
      finishCompanion();
      pendingAnswer = '';
      paint();
    }
  };
  /* 输入过程中保住草稿：重渲染会把 textarea 内容清掉 */
  host.oninput = e => {
    if (e.target.id === 'companionAnswer') pendingAnswer = e.target.value;
  };
}

async function submitAnswer(text) {
  const token = seq;
  const q = companionState.questions[companionState.current] || {};
  /* 评估要点：优先用题目自带的 keyPoints，没有就把 focus 当成一个要点。
     注意别写成 q.keyPoints || q.focus ? ... : ...，那样 ?: 会吞掉整个 || 表达式 */
  const points = [];
  if (Array.isArray(q.keyPoints)) points.push(...q.keyPoints);
  if (q.focus) points.push(q.focus);
  const onPhase = () => { if (token === seq && host?.isConnected) paint(); };
  try {
    const fb = await assessAnswer({
      question: q.question,
      answer: text,
      keyPoints: points,
      onPhase
    });
    if (token !== seq) return;
    companionState.feedback = fb;
    companionState.answers.push({ question: q.question, answer: text, feedback: fb });
    companionState.phase = 'feedback';
    paint();
  } catch (e) {
    if (token !== seq) return;
    toast('评估失败：' + (e?.message || e), 'warn');
    /* 退回可作答状态，别把用户卡在 assessing */
    companionState.phase = 'awaiting';
    paint();
  }
}
