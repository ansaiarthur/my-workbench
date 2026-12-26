/* 右栏「引导」Tab 的 UI（阶段 1：动态、可跳过的章节理解引导）
   ────────────────────────────────────────────────────────────────
   · 每章结束由 reader/companionBridge.js 的 triggerChapterGuide() 打开本 Tab 并调 runChapterGuide()；
   · 只显示一个问题（或一句章节总结）——不要求每章做练习：可跳过 / 稍后 / 关闭；
   · 「转为理解练习」（AI 回答后的入口）把 guideState 种子设为 awaiting 后同样在这里作答；
   · 状态机 / Prompt 在 study/chapterGuide.js，本文件只管渲染与事件。 */
import { $, esc, toast, uid } from '../../lib/ui.js';
import { state, data } from './state.js';
import { storage } from '../../lib/storage.js';
import {
  guideState, startChapterGuide, assessGuideAnswer, seedPracticeFromAnswer,
  skipGuide, finishGuide, retryGuide, resetGuide, guideSignalCounts, buildWeakPointSignals,
  startFollowUp, correctUnderstanding, decideCard, effectiveUnderstanding
} from './study/chapterGuide.js';
import { UNDERSTANDING_LEVELS, UNDERSTANDING_LABELS, UNDERSTANDING_NOTES } from './study/feynman.js';
import { librarySettings } from './settings.js';
import { AI_PRIVACY_NOTE, modelInfo } from '../../lib/aiContext.js';

let host = null;
let seq = 0;
let pendingAnswer = '';
let guideStartedAt = 0;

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
    guideStartedAt = Date.now();
    const idx = chapterIndex ?? state.sectionIndex ?? 0;
    let annotations = [];
    try { annotations = await data.annotations(state.bookId); } catch { /* 读不到标注不阻断引导 */ }
    /* 阶段 7 补丁：薄弱点信号（阶段 4 起有数据：卡片 lapses/partialCount/lastOutcome） */
    let weakPoints = [];
    try {
      const cards = await storage.listCards(state.bookId);
      weakPoints = buildWeakPointSignals(cards, { chapterTitle: chapterTitle ?? state.chapter ?? '' });
    } catch { /* 读不到卡片不阻断引导 */ }
    await startChapterGuide({
      bookId: state.bookId,
      chapterIndex: idx,
      chapterTitle: chapterTitle ?? state.chapter ?? '',
      bookTitle: bookTitle ?? state.book?.title ?? '',
      anchor: state.pending?.text,
      annotations,
      chat: state.chat || [],
      weakPoints,
      onPhase
    });
    /* 阶段 5：把最近的「待理解问题」记到 meta，首页「今天的学习」可以显示（只读投影） */
    const gq = guideState.guide;
    if (guideState.phase === 'awaiting' && gq?.question) {
      try {
        await storage.putMeta('study.lastGuideQuestion', {
          question: gq.question,
          chapterTitle: chapterTitle ?? state.chapter ?? '',
          bookTitle: bookTitle ?? state.book?.title ?? '',
          createdAt: Date.now()
        });
      } catch { /* meta 只是首页的锦上添花，失败不影响引导 */ }
    }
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
    ? ` + 本章标注 ${c.highlights} · 笔记 ${c.notes} · 素材 ${c.materials} · 你的提问 ${c.questions} · 薄弱点 ${c.weakPoints}`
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
  const round = guideState.round || 0;
  const d = guideState.diagnosis || {};
  if (round > 0) {
    return `<div class="companion-wrap">
      <div class="companion-top">
        <span>追问 · 重新解释</span>
        <button class="companion-link" data-act="guide-skip">跳过</button>
      </div>
      ${guideState.goal ? `<div class="guide-goal">练习目标：${esc(guideState.goal)}</div>` : ''}
      ${d.gap ? `<div class="companion-block companion-miss"><div class="companion-label">刚才的盲区</div><div class="companion-fb">${esc(d.gap)}</div></div>` : ''}
      <div class="companion-q">${esc(d.followUp || g.question || '')}</div>
      <textarea id="guideAnswer" class="inp companion-input" rows="4" placeholder="看过反馈后，再用自己的话解释一次">${esc(pendingAnswer)}</textarea>
      <div class="companion-foot">
        <button class="btn primary sm" data-act="guide-submit">提交重新解释</button>
        <button class="btn sm" data-act="guide-later">稍后再想</button>
      </div>
    </div>`;
  }
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>本章理解引导</span>
      <button class="companion-link" data-act="guide-skip">跳过</button>
    </div>
    ${guideState.goal ? `<div class="guide-goal">练习目标：${esc(guideState.goal)}</div>` : ''}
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

/* 理解状态四档（AI 参考判断 + 用户可修正） */
function levelsHTML() {
  const cur = effectiveUnderstanding() || 'unknown';
  return `<div class="guide-levels" role="group" aria-label="修正理解状态">${UNDERSTANDING_LEVELS.map(lv =>
    `<button class="btn sm guide-level${lv === cur ? ' on' : ''}" data-act="guide-level" data-level="${lv}" title="${esc(UNDERSTANDING_NOTES[lv])}">${esc(UNDERSTANDING_LABELS[lv])}</button>`
  ).join('')}</div>`;
}

function feedbackHTML() {
  const d = guideState.diagnosis || {};
  const round = guideState.round || 0;
  const correct = Array.isArray(d.correct) ? d.correct.filter(x => x != null && String(x).trim()) : [];
  const cur = effectiveUnderstanding() || 'unknown';
  const corrected = !!guideState.userUnderstanding;
  const canFollow = round === 0 && !!d.followUp;
  return `<div class="companion-wrap">
    <div class="companion-top">
      <span>理解反馈</span>
      <button class="companion-link" data-act="guide-finish">结束</button>
    </div>
    ${guideState.goal ? `<div class="guide-goal">练习目标：${esc(guideState.goal)}</div>` : ''}
    <div class="companion-block companion-hit">
      <div class="companion-label">你理解正确的部分</div>
      ${correct.length ? `<ul>${correct.map(h => `<li>${esc(h)}</li>`).join('')}</ul>` : '<div class="companion-fb">（这次没有可以确认的正确部分）</div>'}
    </div>
    <div class="companion-block companion-miss">
      <div class="companion-label">最重要的盲区</div>
      <div class="companion-fb">${d.gap ? esc(d.gap) : '这次没有发现明显盲区。'}</div>
    </div>
    ${d.nextStep ? `<div class="companion-block">
      <div class="companion-label">下一步引导</div>
      <div class="companion-fb">${esc(d.nextStep)}</div>
    </div>` : ''}
    <div class="companion-block guide-understanding-block">
      <div class="companion-label">理解状态（AI 参考判断）</div>
      <div class="guide-understanding"><b>${esc(UNDERSTANDING_LABELS[cur] || cur)}</b>${d.understandingReason ? ` · ${esc(d.understandingReason)}` : ''}</div>
      <div class="hint">AI 的判断只是一次参考，不是绝对的能力测量。你可以修正：</div>
      ${levelsHTML()}
      ${corrected ? `<div class="hint">已按你的修正记为：${esc(UNDERSTANDING_LABELS[guideState.userUnderstanding] || '')}</div>` : ''}
      ${round >= 1 || !canFollow ? `<div class="hint">是否达到本次理解目标：${d.goalMet ? '是' : '还没有'}</div>` : ''}
    </div>
    ${canFollow
      ? `<div class="companion-foot">
          <button class="btn primary sm" data-act="guide-followup">回答追问</button>
          <button class="btn sm" data-act="guide-retry">重新解释</button>
        </div>`
      : `<div class="guide-card-confirm">
          <div class="companion-label">要把这个问题沉淀为知识卡片吗？</div>
          <div class="hint">确认后才会进入复习队列。</div>
          <div class="companion-foot">
            <button class="btn primary sm" data-act="guide-card-yes">生成知识卡片</button>
            <button class="btn sm" data-act="guide-card-no">暂不生成</button>
          </div>
        </div>`}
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
  const decision = guideState.cardDecision;
  return `<div class="companion-wrap">
    <div class="companion-big">这一章的引导结束了</div>
    <div class="companion-hint">${decision === 'created' ? '已生成知识卡片，进入复习队列。' : decision === 'declined' ? '这次没有生成卡片。' : ''}继续读下一章吧。翻到下一章时会再来一个引导。</div>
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
      pendingAnswer = ''; finishGuide();
      try { await storage.putMeta('study.lastGuideQuestion', null); } catch {}
      paint();
    } else if (act === 'guide-retry') {
      pendingAnswer = ''; retryGuide(); paint();
    } else if (act === 'guide-followup') {
      pendingAnswer = ''; startFollowUp(); paint();
    } else if (act === 'guide-level') {
      correctUnderstanding(el.dataset.level); paint();
    } else if (act === 'guide-card-yes') {
      await createCardFromGuide();
    } else if (act === 'guide-card-no') {
      decideCard('declined');
      try { await storage.putMeta('study.lastGuideQuestion', null); } catch {}
      paint();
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
    await recordGuideEvidence(text);
    if (token === seq) paint();
  } catch (e) {
    if (token !== seq) return;
    toast('评估失败：' + (e?.message || e), 'warn');
    paint();
  }
}

/* 阶段 6：把每次「用自己的话解释」记成学习证据（studySessions kind:'guide'）。
   记录问题 / 回答 / 理解状态 / 是否达标 / 耗时 —— 学习档案与每周总结据此回溯。 */
async function recordGuideEvidence(text) {
  try {
    const d = guideState.diagnosis || {};
    const now = Date.now();
    const started = guideStartedAt || now - 1000;
    await storage.putStudySession({
      id: uid(), bookId: state.bookId || '',
      chapterIds: [String(guideState.chapterIndex ?? state.sectionIndex ?? '')],
      startedAt: started, endedAt: now, durationMs: Math.max(0, now - started),
      cardsGenerated: 0, kind: 'guide',
      question: guideState.guide?.question || '',
      answer: String(text || '').slice(0, 1000),
      understanding: d.understanding || '',
      goalMet: !!d.goalMet,
      round: guideState.round || 0
    });
  } catch { /* 学习证据是增强，写失败不影响练习本身 */ }
}

/* 用户确认后，把这次理解练习的问题沉淀为知识卡片（阶段 2：确认前不建卡）。
   字段沿用现有 cards 结构；generatedBy='feynman'；understanding 记下当前生效的理解状态。 */
async function createCardFromGuide() {
  const g = guideState.guide || {};
  if (!g.question) { toast('没有问题可生成卡片', 'warn'); return; }
  const now = Date.now();
  const card = {
    id: uid(), bookId: state.bookId,
    chapterId: String(guideState.chapterIndex ?? state.sectionIndex ?? ''),
    chapterTitle: state.chapter || '',
    cfi: '',
    question: g.question,
    answer: (g.keyPoints || []).join('\n') || g.summary || '',
    keyPoints: Array.isArray(g.keyPoints) ? g.keyPoints : [],
    excerpt: g.excerpt || '',
    createdAt: now, due: now, interval: 0, ease: 2.5, reps: 0, lapses: 0,
    state: 'new', lastGrade: null, generatedBy: 'feynman', updatedAt: now,
    sourceKind: g.reference ? 'ai' : 'book',
    type: 'concept',
    concepts: [], example: '', counterfactual: '', importance: 0,
    firstExplanation: guideState.history[0]?.answer || '',
    finalExplanation: guideState.history[guideState.history.length - 1]?.answer || '',
    understanding: effectiveUnderstanding() || ''
  };
  try {
    await storage.putCard(card);
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    toast('已生成知识卡片', 'ok');
    decideCard('created');
    try { await storage.putMeta('study.lastGuideQuestion', null); } catch {}
    paint();
  } catch (e) {
    toast('生成卡片失败：' + (e?.message || e), 'warn');
  }
}
