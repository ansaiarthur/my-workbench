/* 右栏「引导」Tab 的 UI（阶段 1：动态、可跳过的章节理解引导）
   ────────────────────────────────────────────────────────────────
   · 每章结束由 reader/companionBridge.js 的 triggerChapterGuide() 打开本 Tab 并调 runChapterGuide()；
   · 只显示一个问题（或一句章节总结）——不要求每章做练习：可跳过 / 稍后 / 关闭；
   · 「转为理解练习」（AI 回答后的入口）把 guideState 种子设为 awaiting 后同样在这里作答；
   · 状态机 / Prompt 在 study/chapterGuide.js，本文件只管渲染与事件。 */
import { $, esc, toast } from '../../lib/ui.js';
import { state, data } from './state.js';
import {
  guideState, startChapterGuide, assessGuideAnswer, seedPracticeFromAnswer,
  skipGuide, finishGuide, retryGuide, resetGuide, guideSignalCounts
} from './study/chapterGuide.js';
import { librarySettings } from './settings.js';
import { AI_PRIVACY_NOTE, modelInfo } from '../../lib/aiContext.js';

let host = null;
let seq = 0;
let pendingAnswer = '';

export function mountGuide(root) {
  host = root || $('#rightBody');
  if (!host) return;
  seq++;
  host.innerHTML = guideHTML();
  bind();
}

/* 换章 / 离开阅读器：清掉上一章的引导（与 resetCompanionPane 同节奏） */
export function resetGuidePane() {
  resetGuide();
  pendingAnswer = '';
  if (host && host.isConnected) { seq++; host.innerHTML = guideHTML(); bind(); }
}

function paint() {
  if (!host || !host.isConnected) return;
  const box = host.querySelector('#guideBox');
  if (!box) { host.innerHTML = guideHTML(); bind(); return; }
  box.innerHTML = guideInnerHTML();
}

/* 开始一次章节理解引导。chapterIndex / chapterTitle 指向「刚读完的那一章」（不是刚翻到的新章）。 */
export async function runChapterGuide({ chapterIndex, chapterTitle, bookTitle } = {}) {
  const token = seq;
  const onPhase = () => { if (token === seq && host?.isConnected) paint(); };
  try {
    const idx = chapterIndex ?? state.sectionIndex ?? 0;
    let annotations = [];
    try { annotations = await data.annotations(state.bookId); } catch { /* 读不到标注不阻断引导 */ }
    await startChapterGuide({
      bookId: state.bookId,
      chapterIndex: idx,
      chapterTitle: chapterTitle ?? state.chapter ?? '',
      bookTitle: bookTitle ?? state.book?.title ?? '',
      anchor: state.pending?.text,
      annotations,
      chat: state.chat || [],
      onPhase
    });
    if (token === seq) paint();
  } catch (e) {
    if (token !== seq) return;
    toast('理解引导生成失败：' + (e?.message || e), 'warn');
    paint();
  }
}

/* AI 回答后「转为理解练习」：用回答原文当参考，切到「引导」Tab 让用户用自己的话解释。 */
export function openPracticeFromAnswer({ question = '', answer = '' } = {}) {
  seedPracticeFromAnswer({ question, answer });
  pendingAnswer = '';
  if (host && host.isConnected) { seq++; host.innerHTML = guideHTML(); bind(); }
}

/* ---------- 渲染 ---------- */
function guideHTML() {
  /* 复用 companion 的布局类（companion-page 提供 flex 列 + 高度 + 滚动） */
  return `<div class="companion-page guide-page" id="guideBox">${guideInnerHTML()}</div>`;
}

function guideInnerHTML() {
  const p = guideState.phase;
  let html;
  if (p === 'asking') html = loadingHTML('正在想一个值得理解的问题…');
  else if (p === 'awaiting') html = questionHTML();
  else if (p === 'assessing') html = loadingHTML('正在看你的解释…');
  else if (p === 'feedback') html = feedbackHTML();
  else if (p === 'summary') html = summaryHTML();
  else if (p === 'done') html = doneHTML();
  else if (p === 'skipped') html = skippedHTML();
  else html = idleHTML();
  return html + guideContextHTML();
}

/* 上下文透明：写清本轮实际发给模型的内容（与 buildGuideMessages 同一份 signals）。 */
function guideContextHTML() {
  const c = guideSignalCounts(guideState.signals);
  const sig = guideState.signals
    ? ` + 本章标注 ${c.highlights} · 笔记 ${c.notes} · 素材 ${c.materials} · 你的提问 ${c.questions}`
    : '';
  const mi = modelInfo(librarySettings.get().chat);
  return `<div class="companion-ctx guide-ctx" title="${esc(AI_PRIVACY_NOTE)}">本轮上下文：本章正文节选${sig} · ${esc(mi.label)} · 不联网</div>`;
}

function idleHTML() {
  return `<div class="companion-wrap">
    <div class="companion-ill">引</div>
    <div class="companion-big">本章理解引导</div>
    <div class="companion-hint">读完一章后，这里会出现一个与本章内容相关的理解问题。一次只问一个，可以跳过。</div>
    <div class="companion-foot"><button class="btn primary sm" data-act="guide-start">开始本章引导</button></div>
  </div>`;
}

function loadingHTML(text) {
  return `<div class="companion-wrap"><div class="companion-loading"><span class="spin"></span> ${esc(text)}</div></div>`;
}

function questionHTML() {
  const g = guideState.guide || {};
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>本章理解引导</span>
      <button class="companion-link" data-act="guide-skip">跳过</button>
    </div>
    <div class="companion-q">${esc(g.question || '')}</div>
    ${g.focus ? `<div class="companion-focus">考点：${esc(g.focus)}</div>` : ''}
    <div class="companion-hint">可以花 30–60 秒想一想，用自己的话回答，不必照抄原文；不想答可以跳过。</div>
    <textarea id="guideAnswer" class="inp companion-input" rows="4" placeholder="用自己的话回答，不必照抄原文">${esc(pendingAnswer)}</textarea>
    <div class="companion-foot">
      <button class="btn primary sm" data-act="guide-submit">提交</button>
      <button class="btn sm" data-act="guide-later">稍后再想</button>
    </div>
  </div>`;
}

function feedbackHTML() {
  const f = guideState.feedback || {};
  const hits = Array.isArray(f.hitPoints) ? f.hitPoints.filter(x => x != null && String(x).trim()) : [];
  const miss = Array.isArray(f.missedPoints) ? f.missedPoints.filter(x => x != null && String(x).trim()) : [];
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>理解反馈</span>
      <button class="companion-link" data-act="guide-finish">结束</button>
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
      <button class="btn sm" data-act="guide-retry">再解释一次</button>
      <button class="btn primary sm" data-act="guide-finish">完成</button>
    </div>
  </div>`;
}

function summaryHTML() {
  const g = guideState.guide || {};
  return `<div class="companion-wrap">
    <div class="companion-top"><span>本章小结</span></div>
    <div class="companion-fb">${esc(g.summary || '这一章没有需要专门验证的知识点。')}</div>
    <div class="companion-hint">这一章没有值得单独提问的知识点，只给你一句小结。</div>
    <div class="companion-foot"><button class="btn primary sm" data-act="guide-finish">知道了</button></div>
  </div>`;
}

function doneHTML() {
  return `<div class="companion-wrap">
    <div class="companion-big">这一章的引导结束了</div>
    <div class="companion-hint">继续读下一章吧。翻到下一章时会再来一个引导。</div>
    <div class="companion-foot"><button class="btn sm" data-act="guide-start">再来一次</button></div>
  </div>`;
}

function skippedHTML() {
  return `<div class="companion-wrap">
    <div class="companion-big">已跳过本章引导</div>
    <div class="companion-hint">不影响继续阅读。想做的时候可以点下面的按钮。</div>
    <div class="companion-foot"><button class="btn sm" data-act="guide-start">重新开始</button></div>
  </div>`;
}

/* ---------- 事件 ---------- */
function bind() {
  if (!host) return;
  host.onclick = async e => {
    const el = e.target.closest('[data-act]');
    if (!el || !host.contains(el)) return;
    const act = el.dataset.act;
    if (act === 'guide-start') {
      await runChapterGuide({});
    } else if (act === 'guide-submit') {
      const ta = $('#guideAnswer');
      const text = (ta?.value || '').trim();
      if (!text) { toast('先写一句你的理解，再提交', 'warn'); return; }
      pendingAnswer = text;
      await submitGuideAnswer(text);
    } else if (act === 'guide-skip') {
      pendingAnswer = ''; skipGuide('skip'); paint();
    } else if (act === 'guide-later') {
      pendingAnswer = ''; skipGuide('later'); paint();
    } else if (act === 'guide-finish') {
      pendingAnswer = ''; finishGuide(); paint();
    } else if (act === 'guide-retry') {
      pendingAnswer = ''; retryGuide(); paint();
    }
  };
  host.oninput = e => {
    if (e.target.id === 'guideAnswer') pendingAnswer = e.target.value;
  };
}

async function submitGuideAnswer(text) {
  const token = seq;
  const onPhase = () => { if (token === seq && host?.isConnected) paint(); };
  try {
    await assessGuideAnswer({ answer: text, onPhase });
    if (token === seq) paint();
  } catch (e) {
    if (token !== seq) return;
    toast('评估失败：' + (e?.message || e), 'warn');
    paint();
  }
}
