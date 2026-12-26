/*
 * 章节末卡片生成（契约 2.2 / 2.3）。
 * 为什么只返回数据不写库：生成失败时不能留下半批脏卡片，调用方拿到完整数组再一次性落库，
 * 失败就整批不写。这里也不碰 DOM，方便用 node 单测归一化逻辑。
 */
import { llmClient, LLMError } from '../../../lib/llmClient.js';
import { uid } from '../../../lib/ui.js';
import { state } from '../state.js';
import { splitNumericCards } from './quality.js';
import { normalizeCardExtras } from './cardSchema.js';

/* 与 ai.js 的 CHAPTER_LIMIT 保持一致。ai.js 里它是模块内常量、没有导出，
   契约又禁止改 ai.js，只能在这里另立一份；改一处要同步另一处。 */
const CHAPTER_LIMIT = 6000;

/* 为什么不用 ai.js 的 readChapterTool：它没有 export（只在本模块的 execTool 里用），
   契约明确禁止改 ai.js，所以按它的实现方式在本地重做一份只读取文本的最小版本。
   行为对齐：当前章优先用渲染器里已加载的文档（省一次解析），否则 createDocument()。 */
async function readChapterText(index) {
  const secs = state.view?.book?.sections || [];
  if (!secs.length) throw new LLMError('书籍尚未打开，先打开书再生成卡片', 'config');
  let i = Number(index);
  if (!Number.isInteger(i)) i = state.sectionIndex || 0;
  i = Math.max(0, Math.min(secs.length - 1, i));
  let text = '';
  try {
    const live = (state.view?.renderer?.getContents?.() || []).find(c => c.index === i);
    if (live?.doc?.body) text = live.doc.body.textContent || '';
  } catch { /* 渲染器可能尚未就绪，走下面的解析 */ }
  if (!text) {
    try {
      const doc = await secs[i].createDocument();
      text = doc.body?.textContent || '';
    } catch (e) {
      throw new LLMError('读取章节正文失败：' + (e?.message || e), 'other');
    }
  }
  /* 空白折叠：EPUB 正文里大量换行/缩进，原样喂给模型会白占 token */
  return text.replace(/\s+/g, ' ').trim();
}

function buildMessages({ bookTitle, chapterTitle, text, truncated, existingQuestions }) {
  const asked = (existingQuestions || []).map(q => String(q || '').trim()).filter(Boolean).slice(0, 40);
  const avoid = asked.length
    ? `\n【这一章已经出过的题，不要重复出这些题，也不要换个说法问同一件事】\n${asked.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n`
    : '';
  const sys = `你是阅读辅导老师，负责把一章内容做成问答复习卡。
出题要求：
- 问题必须能用一两句话答完，问具体的知识点、因果、定义或作者的结论，不要问「这章讲了什么」这类笼统问题
- 不要出需要背精确数字或专有名词的题。复习卡的价值是帮人记住「道理」和「怎么用」，不是记忆精度：
  * 不要问「年复合收益率是多少」「分几份」「成立于哪一年」这类只能靠背诵回答的问题
  * 原文出现具体数字时，考它背后的道理（例如「为什么分批投入比一次投完好」），而不是数字本身
  * 如果某个数字是理解的关键，把它写进 answer 或 keyPoints 里当背景，不要当成考点
- 答案要能独立看懂，不依赖原文；能用原文的表述就用原文
- keyPoints 是判分要点，2-4 条短语，覆盖答案的关键信息
- excerpt 从原文里摘一句能支撑答案的话，原样摘录，不要改写
- 每张卡必须标明 type，三选一：
  * concept = 概念理解卡（用自己的语言解释一个概念，区分相近概念）
  * mechanism = 原理机制卡（解释某个现象为什么发生、关键因果关系是什么）
  * application = 应用迁移卡（把知识应用到新场景、现实问题或反事实情境）
- 可选结构字段（有就写，没有就留空）：
  * concepts：关联概念，2-4 个短语
  * example：一个现实例子
  * counterfactual：一个反事实或应用问题
- 只输出 JSON，不要解释，不要 Markdown 代码块`;
  const user = `书名：《${bookTitle || '未命名'}》
章节：${chapterTitle || '当前章节'}
${avoid}
【章节正文${truncated ? '（原文过长，以下为节选）' : ''}】
${text}

请输出 3-5 张复习卡片，严格按下面的结构，只输出 JSON：
{"cards":[{"type":"concept|mechanism|application","question":"一两句话可答的问题","answer":"参考答案","keyPoints":["要点1","要点2"],"excerpt":"原文摘录一句","concepts":["关联概念"],"example":"一个现实例子","counterfactual":"一个反事实或应用问题","cfiHint":"可选的原文定位提示"}]}`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

/* 期望结构：给 chatJSON 生成工具参数与回退提示词用。
   值写成「字段说明字符串」而不是真实值，chatJSON 会把它转成带 description 的 JSON Schema。 */
const SCHEMA_HINT = {
  cards: [{
    type: 'concept | mechanism | application',
    question: '一两句话可答的问题',
    answer: '参考答案',
    keyPoints: ['判分要点'],
    excerpt: '原文摘录一句',
    concepts: ['关联概念'],
    example: '一个现实例子',
    counterfactual: '一个反事实或应用问题',
    cfiHint: '可选的原文定位提示'
  }]
};

function asText(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max ? s.slice(0, max) : s;
}

/* 模型输出不可信：字段可能缺、可能是字符串、可能多出别的键。
   这里只保留存储层认识的字段，并把调度相关字段重置为「新卡」初值。 */
function normalizeCard(raw, { bookId, chapterIndex, chapterTitle }) {
  const now = Date.now();
  const src = raw && typeof raw === 'object' ? raw : {};
  const question = asText(src.question, 500);
  const answer = asText(src.answer, 2000);
  /* 缺问题或缺答案的卡没有复习价值，直接丢（调用方会按数量为 0 报错） */
  if (!question || !answer) return null;
  const keyPoints = Array.isArray(src.keyPoints)
    ? src.keyPoints.map(p => asText(p, 200)).filter(Boolean).slice(0, 8)
    : [];
  /* 阶段 3：类型 / 关联结构（可选）；来源 = 书本知识（有章节原文 / excerpt 依据） */
  const extras = normalizeCardExtras(src);
  return {
    id: uid(),
    bookId,
    /* 与 reader.js 的已有卡片判断保持一致：都用 String(chapterIndex) 比较 */
    chapterId: String(chapterIndex),
    chapterTitle: chapterTitle || `第 ${Number(chapterIndex) + 1} 章`,
    cfi: asText(src.cfiHint, 300),
    question,
    answer,
    keyPoints,
    excerpt: asText(src.excerpt, 500),
    type: extras.type,
    sourceKind: 'book',
    concepts: extras.concepts,
    example: extras.example,
    counterfactual: extras.counterfactual,
    importance: 0,
    createdAt: now,
    /* 新卡立即到期，生成完就能在复习页看到，否则用户会以为生成失败 */
    due: now,
    interval: 0,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    state: 'new',
    lastGrade: null,
    generatedBy: 'ai',
    updatedAt: now
  };
}

/**
 * 为某一章生成复习卡片。
 * @param {object} opts
 * @param {string} opts.bookId
 * @param {number} opts.chapterIndex
 * @param {string} [opts.chapterTitle] 章节标题（调用方从 state.chapter 传入）
 * @param {string} [opts.bookTitle]
 * @param {string[]} [opts.existingQuestions] 本章已出过的题，用于避免重复
 * @param {AbortSignal} [opts.signal]
 * @param {(info: object) => void} [opts.onProgress] 阶段回调：reading / requesting / parsing
 * @returns {Promise<{ cards: object[], raw: string }>} cards 已归一化为存储字段，调用方负责写库
 */
export async function generateCardsForChapter({
  bookId, chapterIndex, chapterTitle, bookTitle, existingQuestions, signal, onProgress
} = {}) {
  if (!bookId) throw new LLMError('缺少书籍信息，无法生成卡片', 'config');
  const index = Number.isInteger(Number(chapterIndex)) ? Number(chapterIndex) : 0;

  onProgress?.({ phase: 'reading' });
  const full = await readChapterText(index);
  if (!full) throw new LLMError('这一章没有可读的正文，换一章再试', 'other');
  const truncated = full.length > CHAPTER_LIMIT;
  const text = truncated ? full.slice(0, CHAPTER_LIMIT) : full;

  onProgress?.({ phase: 'requesting', chars: text.length, truncated });
  const { data, raw } = await llmClient.chatJSON({
    messages: buildMessages({ bookTitle, chapterTitle, text, truncated, existingQuestions }),
    schemaHint: SCHEMA_HINT,
    signal
  });

  onProgress?.({ phase: 'parsing' });
  /* 模型可能把数组直接放在顶层，也可能包在 cards 里；两种都收 */
  const list = Array.isArray(data?.cards) ? data.cards : Array.isArray(data) ? data : [];
  const normalized = list
    .map(c => normalizeCard(c, { bookId, chapterIndex: index, chapterTitle }))
    .filter(Boolean);

  /* prompt 里已经禁止出「背数字」的题，但模型遵循度不稳定，这里再做一道程序化过滤。
     过滤结果一起返回，让调用方能提示「有 N 张因涉及具体数字被跳过」，
     静默丢弃会让人以为生成失败。 */
  const { kept: cards, dropped } = splitNumericCards(normalized);

  if (!cards.length) {
    /* 抛错而不是返回空数组：调用方要据此提示用户，静默返回会让「生成了 0 张」看起来像成功 */
    throw new LLMError(
      dropped.length
        ? `模型出的 ${dropped.length} 张卡都在考具体数字，已全部跳过。可以重试一次，或换个模型试试。`
        : '模型没有返回可用的卡片（问题或答案为空）',
      'json', String(raw || '').slice(0, 500));
  }
  return { cards, dropped, raw: String(raw || '') };
}
