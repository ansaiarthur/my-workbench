/* 章节理解引导（阶段 1：降低学习启动阻力）
   ────────────────────────────────────────────────────────────────
   取代「章节结束默认三个固定问题」：
     · 每章结束最多触发一次（chapterEnd.js 的判据 / 去重不变），只给「一个」动态理解引导；
     · 题目由 AI 依据「章节正文窗口 + 读者实际关注的内容」选出来：
       本章标注（高亮/划线）、笔记/摘录、学习素材、本轮问过的问题；
     · 没有值得验证的知识点时，question 留空 → phase 'summary'（只给一句章节总结，不硬出题）；
     · 可跳过 / 稍后 / 关闭（skipGuide），不惩罚、不重复弹；
     · 「转为理解练习」（AI 回答后入口）复用同一套 awaiting → assessing → feedback 流程，
       guide.reference 带上 AI 回答原文供评估参考。

   状态机 / Prompt / 归一化都在这里（不碰 DOM，node 可直接跑）；UI 在 ../guideUI.js。
   companion.js 仍是「陪读」的手动多题流程（现在只由用户点「现在问我」触发）。 */
import { llmClient, LLMError } from '../../../lib/llmClient.js';
import {
  readChapterBody, contextWindow, clamp, excerptOf,
  buildAssessMessages, normalizeFeedback, ASSESS_SCHEMA
} from './companion.js';

export const guideState = {
  phase: 'idle',        // idle | asking | awaiting | assessing | feedback | summary | done | skipped
  chapterIndex: null,
  guide: null,          // { question, focus, excerpt, keyPoints[], summary, reference? }
  answer: '',
  feedback: null,
  signals: null,        // 本轮真实带上的「读者关注」：{ highlights[], notes[], materials[], questions[] }
  reason: null
};

const PHASES = new Set(['idle', 'asking', 'awaiting', 'assessing', 'feedback', 'summary', 'done', 'skipped']);
let onPhaseCb = null;
let runId = 0;

function setPhase(next, extra) {
  if (!PHASES.has(next)) console.warn('[chapterGuide] 未知 phase：' + next);
  guideState.phase = next;
  if (extra && typeof extra === 'object') Object.assign(guideState, extra);
  if (onPhaseCb) {
    try { onPhaseCb(next, guideState); } catch (e) { console.warn('[chapterGuide] onPhase 回调出错', e); }
  }
}

const txt = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

/* ---------- 上下文信号：只取「真实可用」的读者关注 ---------- */
/* annotations：data.annotations(bookId) 的列表（含 kind='material' 的学习素材）
   chat：state.chat（本轮 AI 对话；用户消息即「问过的问题」）
   chapterTitle：尽量限定在本章；没有 chapter 字段的旧标注不排除。 */
export function buildGuideSignals({ annotations = [], chat = [], chapterTitle = '' } = {}) {
  const arr = Array.isArray(annotations) ? annotations : [];
  const inCh = a => !chapterTitle || !a.chapter || a.chapter === chapterTitle;
  const highlights = arr
    .filter(a => (a.kind === 'highlight' || a.kind === 'underline') && inCh(a) && txt(a.text))
    .slice(-6).map(a => clamp(txt(a.text), 120));
  const notes = arr
    .filter(a => (a.kind === 'note' || a.kind === 'excerpt') && inCh(a) && (txt(a.text) || txt(a.note)))
    .slice(-4).map(a => clamp(txt(a.note) || txt(a.text), 160));
  const materials = arr
    .filter(a => a.kind === 'material' && inCh(a))
    .slice(-4).map(a => clamp(txt(a.text) || txt(a.question) || txt(a.title), 160));
  const questions = (Array.isArray(chat) ? chat : [])
    .filter(m => m && m.role === 'user' && txt(m.content))
    .slice(-5).map(m => clamp(txt(m.content), 160));
  return { highlights, notes, materials, questions };
}

export function guideSignalCounts(signals) {
  const s = signals || {};
  return {
    highlights: (s.highlights || []).length,
    notes: (s.notes || []).length,
    materials: (s.materials || []).length,
    questions: (s.questions || []).length
  };
}

/* ---------- Prompt ---------- */
export function buildGuideMessages({ bookTitle, chapterTitle, headings, text, truncated, signals }) {
  const sys = `你是一位学习教练，帮读者用一个问题检验自己是否真的读懂了刚读完的这一章。
要求：
- 只提 1 个问题（question），不要一次出多题；问题要能用一两句话、用自己的话回答
- 不要考需要背精确数字或专有名词的题，要考「为什么」和「怎么用」
- 优先选与【读者关注】相关的内容（读者问过的问题 / 划选 / 笔记 / 学习素材）
- 没有明显值得验证的知识点时，question 留空字符串，只写一句 summary（简短章节总结），不要硬出题
- focus 写这个问题想考什么（一句短语）
- excerpt 必须从【章节正文】逐字复制一句完整的话（15-60 字），找不到就留空字符串，绝对不要编造
- keyPoints 列 2-4 条回答应覆盖的要点
- 只输出 JSON，不要解释，不要 Markdown 代码块`;
  const secLine = headings?.length ? `小节：${headings.join(' / ')}` : '';
  const s = signals || {};
  const lines = [];
  if (s.highlights?.length) lines.push('- 划选/高亮：' + s.highlights.map((x, i) => `${i + 1}) ${x}`).join(' '));
  if (s.notes?.length) lines.push('- 笔记/摘录：' + s.notes.map((x, i) => `${i + 1}) ${x}`).join(' '));
  if (s.materials?.length) lines.push('- 学习素材：' + s.materials.map((x, i) => `${i + 1}) ${x}`).join(' '));
  if (s.questions?.length) lines.push('- 读者问过：' + s.questions.map((x, i) => `${i + 1}) ${x}`).join(' '));
  const user = `书名：《${bookTitle || '未命名'}》
章节：${chapterTitle || '当前章节'}
${secLine}
【章节正文${truncated ? '（原文过长，以下是节选）' : ''}】
${text}

【读者关注（本轮实际可用的上下文）】
${lines.length ? lines.join('\n') : '（暂无：读者没有划选、笔记、学习素材或提问记录）'}

请严格按下面的结构输出 JSON：
{"question":"一个值得理解的问题；没有就留空字符串","focus":"这个问题想考什么","excerpt":"从正文逐字复制的原句，找不到就留空","keyPoints":["回答应覆盖的要点"],"summary":"没有问题时的一句话章节总结"}`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

/* chatJSON 的期望结构（值写成「字段说明字符串」） */
const GUIDE_SCHEMA = {
  question: '一个值得理解的问题；没有值得提问的点就留空字符串',
  focus: '这个问题想考什么（一句短语）',
  excerpt: '从章节正文逐字复制的原句，找不到就留空字符串',
  keyPoints: ['回答应覆盖的要点'],
  summary: '没有问题时的一句话章节总结；有问题时可为空'
};

export function normalizeGuide(data) {
  const src = data && typeof data === 'object' ? data : {};
  return {
    question: clamp(src.question, 300),
    focus: clamp(src.focus, 120),
    excerpt: excerptOf(src.excerpt),
    keyPoints: Array.isArray(src.keyPoints)
      ? src.keyPoints.map(p => clamp(p, 120)).filter(Boolean).slice(0, 6) : [],
    summary: clamp(src.summary, 240)
  };
}

/* ---------- 对外接口 ---------- */
/**
 * 开始一次章节理解引导：读章节正文 → 带上读者关注 → AI 只出 1 个问题（或 summary）。
 * phase：idle → asking → awaiting（问题为空时 summary）；失败退回 idle 并抛错。
 */
export async function startChapterGuide({ bookId, chapterIndex, chapterTitle, bookTitle, anchor, annotations = [], chat = [], onPhase } = {}) {
  if (!bookId) throw new LLMError('缺少书籍信息，无法开始理解引导', 'config');
  const index = Number.isInteger(Number(chapterIndex)) ? Number(chapterIndex) : 0;
  const id = ++runId;
  onPhaseCb = typeof onPhase === 'function' ? onPhase : null;
  Object.assign(guideState, {
    chapterIndex: index, guide: null, answer: '', feedback: null, reason: null, signals: null
  });
  setPhase('asking');
  try {
    const { text, headings } = await readChapterBody(index);
    if (!text) throw new LLMError('这一章没有可读的正文，换一章再试', 'other');
    const win = contextWindow(text, { anchor });
    const signals = buildGuideSignals({ annotations, chat, chapterTitle });
    guideState.signals = signals;
    const { data } = await llmClient.chatJSON({
      messages: buildGuideMessages({
        bookTitle, chapterTitle, headings, text: win.text, truncated: win.truncated, signals
      }),
      schemaHint: GUIDE_SCHEMA
    });
    if (id !== runId) return { guide: null };
    const guide = normalizeGuide(data);
    guideState.guide = guide;
    setPhase(guide.question ? 'awaiting' : 'summary');
    return { guide };
  } catch (e) {
    if (id === runId) { guideState.guide = null; setPhase('idle'); }
    throw e;
  }
}

/** 提交理解引导的回答：awaiting → assessing → feedback（失败退回 awaiting）。 */
export async function assessGuideAnswer({ answer, onPhase } = {}) {
  const text = String(answer == null ? '' : answer).trim();
  if (!text) throw new LLMError('先写一句你的理解，再提交', 'config');
  const g = guideState.guide;
  if (!g || !g.question) throw new LLMError('当前没有待回答的问题', 'config');
  const id = ++runId;
  onPhaseCb = typeof onPhase === 'function' ? onPhase : null;
  setPhase('assessing');
  try {
    const { data } = await llmClient.chatJSON({
      messages: buildAssessMessages({
        question: g.question, answer: text, keyPoints: g.keyPoints || [],
        focus: g.focus, excerpt: g.excerpt, reference: g.reference || ''
      }),
      schemaHint: ASSESS_SCHEMA
    });
    const fb = normalizeFeedback(data);
    if (id !== runId) return fb;
    guideState.feedback = fb;
    guideState.answer = text;
    setPhase('feedback');
    return fb;
  } catch (e) {
    if (id === runId) setPhase('awaiting');
    throw e;
  }
}

/** AI 回答后的「转为理解练习」：用回答文本当参考，请用户用自己的话再解释一遍。 */
export function seedPracticeFromAnswer({ question = '', answer = '' } = {}) {
  runId++;
  onPhaseCb = null;
  const q = clamp(txt(question), 200);
  Object.assign(guideState, {
    chapterIndex: null,
    guide: {
      question: q ? `请用自己的话解释：${q}` : '请用自己的话解释刚才讨论的内容',
      focus: '用自己的话说明刚才的讨论',
      excerpt: '',
      keyPoints: [],
      summary: '',
      reference: clamp(String(answer || ''), 1500)
    },
    answer: '', feedback: null, signals: null, reason: null, phase: 'awaiting'
  });
  return guideState;
}

export function retryGuide() {
  if (guideState.phase !== 'feedback') return guideState;
  guideState.feedback = null;
  guideState.answer = '';
  setPhase('awaiting');
  return guideState;
}

export function finishGuide() {
  if (guideState.phase === 'idle' || guideState.phase === 'skipped') return guideState;
  setPhase('done');
  return guideState;
}

/** 跳过 / 稍后 / 关闭：都不算失败，不重复弹（chapterEnd 去重仍生效）。 */
export function skipGuide(reason = 'skip') {
  runId++;
  guideState.reason = String(reason || 'skip');
  setPhase('skipped');
  return guideState;
}

export function resetGuide() {
  runId++;
  Object.assign(guideState, {
    chapterIndex: null, guide: null, answer: '', feedback: null, signals: null, reason: null
  });
  setPhase('idle');
  onPhaseCb = null;
  return guideState;
}
