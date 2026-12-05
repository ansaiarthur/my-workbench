/* 陪读面板（右侧第三个 Tab）
   为什么 UI 与逻辑分开：会话状态机在 study/companion.js，这里只管渲染与事件，
   这样状态机能用 node 单测，不用起浏览器。 */
import { $, esc, toast } from '../../lib/ui.js';
import { state } from './state.js';
import {
  companionState, startCompanion, assessAnswer, endCompanion, resetCompanion,
  nextQuestion, finishCompanion
} from './study/companion.js';

let host = null;
/* 与 review.js 同款：异步回调只认最新一次挂载，切走 Tab 后旧回调不能回写新界面 */
let seq = 0;
let pendingAnswer = '';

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
  resetCompanion();
  pendingAnswer = '';
  if (host && host.isConnected) { seq++; host.innerHTML = companionHTML(); bind(); }
}

/* 手动开始一次陪读（面板上的「现在问我」按钮，以及将来章节结束自动触发都走这里） */
export async function runCompanion({ bookId, chapterIndex, chapterTitle, bookTitle, count } = {}) {
  const token = seq;
  const onPhase = () => { if (token === seq && host?.isConnected) paint(); };
  try {
    await startCompanion({
      bookId,
      chapterIndex: chapterIndex ?? state.sectionIndex ?? 0,
      chapterTitle: chapterTitle ?? state.chapter ?? '',
      bookTitle: bookTitle ?? state.book?.title ?? '',
      count: count || 3,
      onPhase
    });
    if (token === seq) paint();
  } catch (e) {
    if (token !== seq) return;
    toast('陪读出题失败：' + (e?.message || e), 'warn');
    paint();
  }
}

/* ---------- 渲染 ---------- */
function companionHTML() {
  const p = companionState.phase;
  if (p === 'idle' || p === 'aborted') return idleHTML();
  if (p === 'asking') return loadingHTML('正在准备问题…');
  if (p === 'awaiting') return questionHTML();
  if (p === 'assessing') return loadingHTML('正在评估你的回答…');
  if (p === 'feedback') return feedbackHTML();
  if (p === 'done') return doneHTML();
  return idleHTML();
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
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>第 ${idx} / ${total} 题</span>
      <button class="companion-link" data-act="companion-end">结束陪读</button>
    </div>
    <div class="companion-q">${esc(q.question || '')}</div>
    ${q.focus ? `<div class="companion-focus">考点：${esc(q.focus)}</div>` : ''}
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
      endCompanion('user');
      pendingAnswer = '';
      paint();
    } else if (act === 'companion-submit') {
      const ta = $('#companionAnswer');
      const text = (ta?.value || '').trim();
      if (!text) { toast('先写一句你的理解，再提交', 'warn'); return; }
      pendingAnswer = text;
      await submitAnswer(text);
    } else if (act === 'companion-next') {
      /* 状态转换交给 companion.js：它内部做了「已是最后一题就不动」的守卫，
         在 UI 里手写 current++ 会绕过这层保护 */
      nextQuestion();
      pendingAnswer = '';
      paint();
    } else if (act === 'companion-finish') {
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
