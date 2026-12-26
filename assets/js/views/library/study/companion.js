/*
 * AI 陪读会话：状态机 + 出题 + 费曼评估（契约 2.2 / 2.3 / 2.4）。
 * 为什么单独成文件、且不碰 DOM：状态机要能用 node 直接跑（_probe43 / 临时脚本），
 * UI（companionUI.js）只读 companionState 渲染、调这里的函数推进，两边不互相依赖。
 * 模型调用一律走 llmClient.chatJSON()，不在这里另写 fetch。
 */
import { llmClient, LLMError } from '../../../lib/llmClient.js';
import { state } from '../state.js';
import { looksNumericQuestion } from './quality.js';

/* ---------- 会话状态（契约 2.2：UI 只读这里） ---------- */
export const companionState = {
  phase: 'idle',        // idle | asking | awaiting | assessing | feedback | done | aborted
  chapterIndex: null,
  questions: [],
  current: 0,
  answers: [],
  feedback: null,
  /* 契约没列这个字段：endCompanion(reason) 要求「记录 reason」，除这里没有别处可放 */
  reason: null
};

const PHASES = new Set(['idle', 'asking', 'awaiting', 'assessing', 'feedback', 'done', 'aborted']);

/* 每次 phase 变化都回调一次，UI 靠它重绘；回调是单槽的，以最近一次调用传进来的为准 */
let onPhaseCb = null;
/* 在途请求的作废标记：中断/重置后，迟到的模型结果不能再把 phase 推回去，
   否则会出现「已经结束陪读，面板又跳回评估中」这种卡死观感 */
let runId = 0;

/* 契约 2.4：喂给模型的正文上限（汉字数≈字符数） */
const CONTEXT_LIMIT = 3000;
/* 当前段落前后各 1-2 段的额外预算，不挤占上面 3000 字的主干 */
const WINDOW_LIMIT = 1200;

/* 截断时把最后一个字符换成省略号：保证结果长度不超过 max。
   不写成 slice(0,max)+'…'，那样会多出一个字——feedback 的「120 字以内」是契约硬要求。 */
export function clamp(v, max) {
  const s = String(v == null ? '' : v).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

function setPhase(next, extra) {
  if (!PHASES.has(next)) console.warn('[companion] 未知 phase：' + next);
  companionState.phase = next;
  if (extra && typeof extra === 'object') Object.assign(companionState, extra);
  /* UI 回调抛错不能把状态机带崩（它会连带丢掉后面所有 phase 通知），这里只记日志 */
  if (onPhaseCb) {
    try { onPhaseCb(next, companionState); }
    catch (e) { console.warn('[companion] onPhase 回调出错', e); }
  }
}

/* ---------- 章节正文读取 ---------- */
/* 与 cardGen.js 的 readChapterText 实现重复：它没有 export，契约又禁止改它，
   所以按同样方式（优先复用渲染器里已加载的文档，否则 createDocument()）在这里另立一份。
   ⚠ 改读取逻辑要两处同步：assets/js/views/library/study/cardGen.js 与本文件。
   刻意不同的一处：这里保留段落换行。cardGen 把整章折叠成一行更省 token，
   但我们要按「当前段落前后各几段」取窗口，段落边界一折叠就没了。 */
function normalizeBody(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')   // 行内空白折叠：EPUB 里大量缩进会白占字符预算
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* 小节标题：契约 2.3 的提问输入要「小节标题」，正文里只有 h1-h6 能稳定拿到层级 */
function headingsOf(doc) {
  try {
    return Array.from(doc?.querySelectorAll?.('h1,h2,h3,h4,h5,h6') || [])
      .map(h => clamp(h.textContent, 80))
      .filter(Boolean)
      .slice(0, 8);
  } catch { return []; }
}

export async function readChapterBody(index) {
  const secs = state.view?.book?.sections || [];
  if (!secs.length) throw new LLMError('书籍尚未打开，先打开书再开始陪读', 'config');
  let i = Number(index);
  if (!Number.isInteger(i)) i = state.sectionIndex || 0;
  i = Math.max(0, Math.min(secs.length - 1, i));
  let doc = null;
  try {
    doc = (state.view?.renderer?.getContents?.() || []).find(c => c.index === i)?.doc || null;
  } catch { /* 渲染器可能尚未就绪，走下面的按需解析 */ }
  if (!doc?.body) {
    try { doc = await secs[i].createDocument(); }
    catch (e) { throw new LLMError('读取章节正文失败：' + (e?.message || e), 'other'); }
  }
  return { index: i, text: normalizeBody(doc?.body?.textContent), headings: headingsOf(doc) };
}

/**
 * 取喂给模型的正文窗口。
 * 方案 3.3 要求「按段落窗口切分、逐窗口提问，不整章送入模型」；
 * 本阶段按契约 2.4 简化：整章正文前 3000 字 + 当前段落前后各 2 段（≈1200 字）。
 * 为什么还要段落窗口：只给开头 3000 字，问到的是早已翻过去的内容，题目会显得跑题。
 * 「当前段落」用调用方传的锚点（通常是用户刚划选的原文）近似；拿不到锚点就只给前 3000 字。
 */
export function contextWindow(fullText, { anchor } = {}) {
  const full = String(fullText || '');
  const head = full.slice(0, CONTEXT_LIMIT);
  const truncated = full.length > CONTEXT_LIMIT;
  /* 锚点要当搜索键用，不能用 clamp：截断补的省略号会让它永远匹配不上原文 */
  const key = String(anchor || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!key) return { text: head, truncated, chars: head.length };
  const paras = full.split(/\n+/).map(s => s.trim()).filter(Boolean);
  const hit = paras.findIndex(p => p.includes(key));
  if (hit < 0) return { text: head, truncated, chars: head.length };
  /* 单段先各自截断再拼窗口：EPUB 里常有一整节挤在一个 <p> 里，
     不截的话「当前段落」会把 1200 字预算全吃掉，前后段落反而进不来。 */
  const around = paras
    .slice(Math.max(0, hit - 2), hit + 3)
    .map(p => p.slice(0, 400))
    .join('\n')
    .slice(0, WINDOW_LIMIT);
  /* 锚点段落已落在前 3000 字里就不重复拼接：同一段出现两次，模型会当成两处证据。
     判据用锚点段落本身而不是窗口开头——窗口开头是它的「前两段」，
     拿它去比会误判成「已经在主干里」（正文里重复字符很多的段落尤其容易踩到）。 */
  const hitPara = paras[hit].slice(0, 40);
  if (hitPara && head.includes(hitPara)) return { text: head, truncated, chars: head.length };
  const text = `${head}\n……\n【你正读到的地方】\n${around}`;
  return { text, truncated, chars: text.length };
}

/* ---------- Prompt（契约 2.3 / 方案附录 A.1、A.2） ---------- */
/* 方案 A.1 写的是 cfiHint，但契约 0 节明确本阶段不做 CFI、只显示原文摘录，
   所以字段换成 excerpt。
   excerpt 的约束写得很死（逐字复制、15-60 字、拿不准就留空），因为第三阶段B
   要用它在正文里反查位置生成 CFI。实测结论：模型编造的摘录定位率是 0，
   而「宁可没有摘录也不要假摘录」能让 UI 明确显示「这段原文没找到」而不是高亮错位置。 */
function buildQuestionMessages({ bookTitle, chapterTitle, headings, text, truncated, history }) {
  const sys = `你是一位陪读导师，根据给定章节片段提出理解检查问题。
要求：
- 出 2-3 个问题，围绕核心概念、因果逻辑与可迁移的例子，避免直接复述原文
- 每个问题都要能用一两句话答完；不要问「这章讲了什么」这类笼统问题，也不要把原文的句子改几个词当问题
- focus 写这个问题想考什么（一句短语）
- 不要考需要背精确数字或专有名词的题。读者要掌握的是「为什么」和「怎么用」，不是记忆精度：
  * 不要问「年复合收益率是多少」「分几份」「第几章」这类只能靠背诵回答的问题
  * 原文出现具体数字时，问它背后的道理（例如「为什么要把钱分批投入，而不是一次投完」），
    而不是问数字本身
  * 如果某个数字是理解的关键，把它写进 focus 或答案里当背景，不要当成考点
- excerpt 必须从【章节正文】里逐字复制一句完整的话，用来定位原文：
  * 一个字都不要改，不要换同义词，不要加省略号，不要把两句拼在一起
  * 长度控制在 15 到 60 个字之间（太短定位不准，太长容易跨段落）
  * 如果这一章里找不到合适的原句，excerpt 就留空字符串 ""，绝对不要自己编一句
- 只输出 JSON，不要解释，不要 Markdown 代码块`;
  const secLine = headings.length ? `小节：${headings.join(' / ')}` : '';
  const user = `书名：《${bookTitle || '未命名'}》
章节：${chapterTitle || '当前章节'}
${secLine}
${history || ''}
【章节正文${truncated ? '（原文过长，以下是节选）' : ''}】
${text}

请严格按下面的结构输出 JSON：
{"questions":[{"question":"一两句话可答的问题","focus":"这个题想考什么","excerpt":"从正文逐字复制的原句，找不到就留空"}]}`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

/* 契约 2.3：输入「用户解释 + 要点清单」。
   【用户的解释】这个标记是刻意留的：tools/mock-llm.js 靠它把评估请求和提问请求分开
   （提问请求里是【章节正文】）。改这段 Prompt 的措辞要同步改 mock 的 isAssessRequest。 */
export function buildAssessMessages({ question, answer, keyPoints, focus, excerpt, reference }) {
  const sys = `用户正在用自己的话解释刚读的内容。请对照要点清单判断命中情况。
要求：
- hitPoints 只放用户确实讲到的要点，尽量沿用要点清单里的原短语，不要新造
- missedPoints 放用户没讲到或讲错的要点；讲对的不要重复放进来
- feedback 是给用户看的简短讲解，不超过 120 字，指出关键差别即可
- 不要替用户补写完整答案，也不要把要点清单整段复述一遍
- gradeSuggestion 是 0 到 5 的整数，按命中比例给分
- 只输出 JSON，不要解释，不要 Markdown 代码块`;
  const points = (Array.isArray(keyPoints) ? keyPoints : [])
    .map(p => clamp(p, 120)).filter(Boolean).slice(0, 8);
  const refBlock = reference ? `【参考解释（只用于对照，不要把整段复述给用户）】\n${clamp(reference, 1200)}\n` : '';
  const user = `【问题】${question || '（未提供）'}
${focus ? `【考点】${focus}\n` : ''}${excerpt ? `【原文摘录】${excerpt}\n` : ''}${refBlock}【要点清单】
${points.length ? points.map((p, i) => `${i + 1}. ${p}`).join('\n') : '（没有要点清单，按你认为的关键信息判断是否讲到）'}

【用户的解释】
${answer}

请严格按下面的结构输出 JSON：
{"hitPoints":["讲到的要点"],"missedPoints":["漏掉的要点"],"feedback":"不超过 120 字的讲解","gradeSuggestion":3}`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

/* chatJSON 的期望结构：值写成「字段说明字符串」，它会转成带 description 的 JSON Schema */
const QUESTION_SCHEMA = {
  questions: [{ question: '一两句话可答的问题', focus: '这个题想考什么', excerpt: '从正文逐字复制的原句，找不到就留空字符串' }]
};
export const ASSESS_SCHEMA = {
  hitPoints: ['用户讲到的要点'],
  missedPoints: ['用户漏掉的要点'],
  feedback: '不超过 120 字的简短讲解',
  gradeSuggestion: 3
};

/* ---------- 归一化（模型输出不可信） ---------- */
/* 摘录只做「去空白 + 去首尾引号」，绝不截断、绝不补省略号：
   它要被拿去正文里逐字定位（第三阶段B），任何加工都会让匹配失败。
   超过 200 字视为模型把整段抄了回来，也直接丢弃——太长的摘录容易跨段落。 */
export function excerptOf(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s.length > 200) return '';
  return s;
}

function normalizeQuestions(data, want) {
  /* 模型可能把数组直接放顶层，也可能包在 questions 里；两种都收 */
  const list = Array.isArray(data?.questions) ? data.questions : Array.isArray(data) ? data : [];
  const out = [];
  for (const raw of list) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const question = clamp(src.question ?? src.q, 300);
    /* 没问题文本的条目没有价值，直接丢（调用方按数量为 0 报错） */
    if (!question) continue;
    out.push({
      id: 'q' + (out.length + 1),
      question,
      focus: clamp(src.focus, 120),
      /* excerpt 不能走 clamp：它截断时会补省略号，而摘录要靠逐字匹配去正文里定位，
         多一个省略号就永远匹配不上。超长就整段丢弃，比留个匹配不上的假摘录好。 */
      excerpt: excerptOf(src.excerpt),
      /* 契约只要三个字段；模型偶尔多给 keyPoints，留着能让评估的要点清单更准 */
      keyPoints: Array.isArray(src.keyPoints)
        ? src.keyPoints.map(p => clamp(p, 120)).filter(Boolean).slice(0, 8) : []
    });
  }
  /* prompt 已禁止考具体数字，但模型遵循度不稳定。
     陪读和卡片生成不同：直接丢会让题目不够，所以「非数字题优先，不够再拿数字题补位」。
     这里先收齐全部有效题再分流（不能边收边按 want 截断：前 want 条里的数字题会把
     后面的非数字题挤掉，违背「非数字题优先」）；极端情况下也不会一题都没有。 */
  const clean = out.filter(q => !looksNumericQuestion(q.question).numeric);
  const numeric = out.filter(q => looksNumericQuestion(q.question).numeric);
  const picked = clean.length >= want ? clean.slice(0, want) : clean.concat(numeric).slice(0, want);
  /* 过滤后重新编号，保证返回的 id 连续（q1..qN） */
  return picked.map((q, i) => ({ ...q, id: 'q' + (i + 1) }));
}

export function normalizeFeedback(data) {
  const src = data && typeof data === 'object' ? data : {};
  const arr = v => (Array.isArray(v) ? v.map(x => clamp(x, 200)).filter(Boolean).slice(0, 8) : []);
  const missedPoints = arr(src.missedPoints);
  /* 模型常把同一条同时写进两边，那样界面上同一句话一会儿绿一会儿红：以「漏掉」为准 */
  const hitPoints = arr(src.hitPoints).filter(p => !missedPoints.includes(p));
  const g = Number(src.gradeSuggestion ?? src.grade);
  return {
    hitPoints,
    missedPoints,
    /* 契约要求 120 字以内：提示词写了，代码再兜一层，否则长段落会挤爆反馈区 */
    feedback: clamp(src.feedback, 120),
    gradeSuggestion: Number.isFinite(g) ? Math.max(0, Math.min(5, Math.round(g))) : null
  };
}

/* 「最近三轮对话」：用本轮已经答过的题，让模型别把同一件事换个说法再问一遍 */
function historyBlock(answers) {
  const rows = (Array.isArray(answers) ? answers : []).slice(-3);
  if (!rows.length) return '';
  const lines = rows.map((a, i) => {
    const q = clamp(a?.question, 80);
    const ans = clamp(a?.answer, 120);
    const miss = (Array.isArray(a?.feedback?.missedPoints) ? a.feedback.missedPoints : []).slice(0, 3).join('、');
    return `${i + 1}. 问：${q}\n   答：${ans}${miss ? `\n   漏掉：${clamp(miss, 120)}` : ''}`;
  });
  return `\n【本轮已经问过的问题，新题不要重复，也不要换个说法问同一件事】\n${lines.join('\n')}\n`;
}

/* ---------- 对外接口（契约 2.2） ---------- */
/**
 * 开始一次陪读：读章节正文 → AI 出题 → 进入 awaiting。
 * phase：idle → asking → awaiting（失败退回 idle 并抛错，不留在 asking）。
 * @returns {Promise<{questions: object[]}>} 出题期间被中断时返回空数组（结果作废）
 */
export async function startCompanion({ bookId, chapterIndex, chapterTitle, bookTitle, count, anchor, signal, onPhase } = {}) {
  if (!bookId) throw new LLMError('缺少书籍信息，无法开始陪读', 'config');
  const index = Number.isInteger(Number(chapterIndex)) ? Number(chapterIndex) : (state.sectionIndex || 0);
  /* 契约 1.3：一次 2-3 题。多了浪费额度，少了撑不起一轮陪读 */
  const want = Math.min(3, Math.max(2, Math.round(Number(count)) || 3));
  const id = ++runId;
  onPhaseCb = typeof onPhase === 'function' ? onPhase : null;
  /* 同一章再问一次时带上上一轮的题，避免重复出题；换章则不带（上一章的问题对新章没意义） */
  const prevAnswers = companionState.chapterIndex === index ? (companionState.answers || []).slice(-3) : [];
  Object.assign(companionState, {
    chapterIndex: index, questions: [], current: 0, answers: [], feedback: null, reason: null
  });
  setPhase('asking');
  try {
    const { text, headings } = await readChapterBody(index);
    if (!text) throw new LLMError('这一章没有可读的正文，换一章再试', 'other');
    const win = contextWindow(text, { anchor: anchor || state.pending?.text });
    const { data } = await llmClient.chatJSON({
      messages: buildQuestionMessages({
        bookTitle: bookTitle || state.book?.title,
        chapterTitle: chapterTitle || state.chapter,
        headings,
        text: win.text,
        truncated: win.truncated,
        history: historyBlock(prevAnswers)
      }),
      schemaHint: QUESTION_SCHEMA,
      signal
    });
    const questions = normalizeQuestions(data, want);
    if (!questions.length) {
      /* 抛错而不是返回空数组：调用方要提示用户，静默返回会让「出了 0 题」看起来像成功 */
      throw new LLMError('模型没有返回可用的题目', 'json', JSON.stringify(data || '').slice(0, 500));
    }
    /* 出题期间被中断/重置：结果作废，phase 保持调用方设定的 aborted/idle */
    if (id !== runId) return { questions: [] };
    companionState.questions = questions;
    companionState.current = 0;
    setPhase('awaiting');
    return { questions };
  } catch (e) {
    /* 关键：不能卡在 asking。状态退回 idle（此时还没有任何题目可答），错误照抛给调用方 */
    if (id === runId) {
      companionState.questions = [];
      companionState.current = 0;
      setPhase('idle');
    }
    throw e;
  }
}

/**
 * 提交一题的回答，AI 做费曼评估。
 * phase：awaiting → assessing → feedback（失败退回 awaiting 并抛错，不留在 assessing）。
 * @returns {Promise<{hitPoints: string[], missedPoints: string[], feedback: string, gradeSuggestion: number|null}>}
 */
export async function assessAnswer({ question, answer, keyPoints, signal, onPhase } = {}) {
  const text = String(answer == null ? '' : answer).trim();
  if (!text) throw new LLMError('先写一句你的理解，再提交', 'config');
  const cur = companionState.questions[companionState.current] || {};
  const q = clamp(question || cur.question, 300);
  if (!q) throw new LLMError('没有正在作答的问题，先开始一次陪读', 'config');
  /* 要点清单优先用调用方给的；没给就退回题目的 keyPoints / focus，别让模型凭空判分 */
  const points = (Array.isArray(keyPoints) && keyPoints.length ? keyPoints
    : cur.keyPoints?.length ? cur.keyPoints
    : cur.focus ? [cur.focus] : []);
  const id = ++runId;
  onPhaseCb = typeof onPhase === 'function' ? onPhase : null;
  setPhase('assessing');
  try {
    const { data } = await llmClient.chatJSON({
      messages: buildAssessMessages({
        question: q, answer: text, keyPoints: points,
        focus: clamp(cur.focus, 120), excerpt: excerptOf(cur.excerpt)
      }),
      schemaHint: ASSESS_SCHEMA,
      signal
    });
    const fb = normalizeFeedback(data);
    /* 评估期间被中断：结果丢掉，phase 保持 aborted（不能把已结束的会话复活） */
    if (id !== runId) return fb;
    companionState.feedback = fb;
    setPhase('feedback');
    return fb;
  } catch (e) {
    /* 关键：不能卡在 assessing。退回 awaiting，用户可以改一版再提交，或直接结束 */
    if (id === runId) setPhase(companionState.questions.length ? 'awaiting' : 'idle');
    throw e;
  }
}

/**
 * feedback → awaiting（下一题）。
 * 契约 2.2 的状态图写的是 feedback → asking，但题目在 startCompanion 里一次出齐，
 * 下一题不需要再请求模型，所以这里直接进 awaiting。真正的 asking 只出现在「开始一轮」时。
 * 已经是最后一题就不动，交给 finishCompanion。
 */
export function nextQuestion() {
  if (companionState.phase !== 'feedback') return companionState;
  if (companionState.current >= companionState.questions.length - 1) return companionState;
  companionState.current++;
  companionState.feedback = null;
  setPhase('awaiting');
  return companionState;
}

/** feedback → done（本章这轮结束）。题目与作答保留，供上层写 studySessions 或展示完成情况。 */
export function finishCompanion() {
  if (companionState.phase === 'aborted' || companionState.phase === 'idle') return companionState;
  setPhase('done');
  return companionState;
}

/**
 * 结束/中断：任意 phase → aborted。
 * 不在这里清 questions/answers：上层可能要用这一轮的内容落库；清空交给 resetCompanion。
 */
export function endCompanion(reason = 'user') {
  /* 先作废在途请求：迟到的出题/评估结果不能再把 aborted 推回 awaiting/feedback */
  runId++;
  companionState.reason = String(reason || 'user');
  setPhase('aborted');
  return companionState;
}

/** 切章重置：清空所有字段回 idle（契约 2.2 要求切章必须清空，避免上一章问题残留） */
export function resetCompanion() {
  runId++;
  Object.assign(companionState, {
    chapterIndex: null, questions: [], current: 0, answers: [], feedback: null, reason: null
  });
  /* 用 setPhase 走一遍，保证「phase 变化必回调」这条约定在重置时也成立 */
  setPhase('idle');
  onPhaseCb = null;
  return companionState;
}
