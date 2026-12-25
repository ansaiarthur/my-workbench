/* 阶段 5 · 任务 5.1：study/cardGen.js 单测（章节卡片生成：读正文 → 拼 Prompt → 归一化 → 过滤数字题）
   运行：node assets/js/views/library/study/cardGen.test.mjs
   用 node:module registerHooks 替换叶子依赖（llmClient / ui / state），cardGen.js 与 quality.js 真跑：
     · 归一化：trim / 截断上限 / keyPoints 清洗 / 新卡默认调度字段 / 丢弃模型多余字段
     · 缺问题或缺答案的卡丢弃；顶层数组与 {cards} 两种结构都收
     · 数字题过滤：混排时保留非数字题、dropped 带出；全被过滤 / 全无效 → 抛 LLMError（不静默返回空）
     · Prompt：书名/章节/已出题（trim、去空、最多 40 条）/正文空白折叠/6000 字截断/原文过长标记
     · 正文读取：优先渲染器实时文档，否则 createDocument；空章节 / 读取失败 / 未打开书 → 对应 LLMError
     · 章节索引：数字字符串可接受、非数字回退 0、越界夹到最后一章 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}
async function rejects(name, fn, check) {
  try { await fn(); ok(name, false, '期望抛错但没有'); }
  catch (e) { ok(name, check(e), `实际错误：${e && e.name}: ${e && e.message}`); }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LLM_PATH = path.resolve(HERE, '../../../lib/llmClient.js');
const UI_PATH = path.resolve(HERE, '../../../lib/ui.js');
const STATE_PATH = path.resolve(HERE, '../state.js');

const MOCK_LLM = `
export class LLMError extends Error {
  constructor(message, kind = 'other', raw = '') { super(message); this.name = 'LLMError'; this.kind = kind; this.raw = raw; }
}
export const llmClient = {
  async chatJSON(args) {
    const st = globalThis.__llm;
    st.calls.push(args);
    const next = st.responses.shift();
    if (typeof next === 'function') return next(args);
    if (next instanceof Error) throw next;
    return next;
  }
};
`;
const MOCK_UI = `export const uid = () => 'uid-' + (++globalThis.__uidN);`;
const MOCK_STATE = `export const state = { view: null, sectionIndex: 0, chapter: '', book: null, pending: null };`;

const MOCKS = new Map([
  [LLM_PATH.toLowerCase(), MOCK_LLM],
  [UI_PATH.toLowerCase(), MOCK_UI],
  [STATE_PATH.toLowerCase(), MOCK_STATE]
]);
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) {
      let p;
      try { p = fileURLToPath(url).toLowerCase(); } catch { /* ignore */ }
      if (p && MOCKS.has(p)) return { format: 'module', source: MOCKS.get(p), shortCircuit: true };
    }
    return nextLoad(url, context);
  }
});
globalThis.__uidN = 0;
globalThis.__llm = { calls: [], responses: [] };

const { LLMError } = await import(pathToFileURL(LLM_PATH).href);
const { state } = await import(pathToFileURL(STATE_PATH).href);
const { generateCardsForChapter } = await import(pathToFileURL(path.join(HERE, 'cardGen.js')).href);

function resetLlm() { globalThis.__llm = { calls: [], responses: [] }; return globalThis.__llm; }
let docCalls = [];
function setChapter({ texts = [], live = null, sectionIndex = 0 } = {}) {
  docCalls = [];
  state.sectionIndex = sectionIndex;
  state.view = {
    book: {
      sections: texts.map((t, i) => ({
        createDocument: async () => { docCalls.push(i); return { body: { textContent: t } }; }
      }))
    },
    renderer: { getContents: () => live || [] }
  };
}
const goodResp = (cards = [{ question: '有效问题', answer: '有效答案' }], raw = 'RAW') => ({ data: { cards }, raw });

/* ══════════ [1] 成功生成：归一化 + 新卡默认值 + Prompt 结构 ══════════ */
{
  resetLlm(); globalThis.__uidN = 0;
  setChapter({ texts: ['第一章正文内容。'] });
  const signal = { aborted: false };
  globalThis.__llm.responses.push({
    data: {
      cards: [
        {
          question: '  为什么间隔重复有效？  ', answer: '  因为主动提取会巩固记忆。  ',
          keyPoints: [' 要点一 ', '', '  ', '要点二'], excerpt: ' 第一章正文内容 ', cfiHint: ' cfi-1 ', extra: '模型多给的字段'
        },
        { question: '第二个问题', answer: '第二个答案' }
      ]
    },
    raw: 'RAW_JSON'
  });
  const phases = [];
  const before = Date.now();
  const out = await generateCardsForChapter({
    bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章', bookTitle: '测试书',
    existingQuestions: ['旧题一', ' 旧题二 ', '', null], signal, onProgress: p => phases.push(p)
  });
  const after = Date.now();
  eq('成功：cards 2 张、dropped 0、raw 透传', [out.cards.length, out.dropped.length, out.raw], [2, 0, 'RAW_JSON']);
  const c0 = out.cards[0];
  eq('归一化：id/bookId/chapterId/chapterTitle/cfi', [c0.id, c0.bookId, c0.chapterId, c0.chapterTitle, c0.cfi], ['uid-1', 'b1', '0', '第一章', 'cfi-1']);
  eq('归一化：question/answer/excerpt trim', [c0.question, c0.answer, c0.excerpt], ['为什么间隔重复有效？', '因为主动提取会巩固记忆。', '第一章正文内容']);
  eq('归一化：keyPoints 清洗去空', c0.keyPoints, ['要点一', '要点二']);
  eq('新卡默认调度字段', [c0.interval, c0.ease, c0.reps, c0.lapses, c0.state, c0.lastGrade, c0.generatedBy], [0, 2.5, 0, 0, 'new', null, 'ai']);
  ok('createdAt = due = updatedAt 且落在 [before, after]', c0.createdAt === c0.due && c0.updatedAt === c0.createdAt && c0.createdAt >= before && c0.createdAt <= after);
  ok('模型多余字段被丢弃', !('extra' in c0));
  eq('第二张：缺省字段为空 / id 递增', [out.cards[1].id, out.cards[1].cfi, out.cards[1].keyPoints, out.cards[1].excerpt], ['uid-2', '', [], '']);

  eq('onProgress 阶段顺序', phases.map(p => p.phase), ['reading', 'requesting', 'parsing']);
  eq('requesting 阶段字数/截断标记（短文本）', [phases[1].chars, phases[1].truncated], [8, false]);

  const call = globalThis.__llm.calls[0];
  eq('chatJSON 调用 1 次、signal 透传、messages 两条', [globalThis.__llm.calls.length, call.signal === signal, call.messages.length, call.messages[0].role, call.messages[1].role], [1, true, 2, 'system', 'user']);
  const user = call.messages[1].content;
  ok('Prompt 含书名/章节/正文', user.includes('《测试书》') && user.includes('第一章') && user.includes('第一章正文内容'));
  ok('Prompt 含已出题（trim、去空）', user.includes('1. 旧题一') && user.includes('2. 旧题二') && user.includes('不要重复'));
  ok('Prompt 短文本不带「原文过长」', !user.includes('原文过长'));
  ok('schemaHint 带 cards 结构', Array.isArray(call.schemaHint && call.schemaHint.cards));
}

/* ══════════ [2] 正文空白折叠 + 6000 字截断 ══════════ */
{
  resetLlm();
  setChapter({ texts: ['  第一段\n\n  第二段\t 内容  ' + '甲'.repeat(6500) + 'TAIL_MARK'] });
  globalThis.__llm.responses.push(goodResp());
  const phases = [];
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 1, onProgress: p => phases.push(p) });
  const requesting = phases.find(p => p.phase === 'requesting');
  eq('长文本：requesting.chars=6000、truncated=true', [requesting.chars, requesting.truncated], [6000, true]);
  const user = globalThis.__llm.calls[0].messages[1].content;
  ok('空白折叠为单个空格', user.includes('第一段 第二段 内容 甲甲甲'));
  ok('超过 6000 字的尾巴不进入 Prompt', !user.includes('TAIL_MARK'));
  ok('截断时 Prompt 标注「原文过长」', user.includes('原文过长'));
  eq('未传 chapterTitle → 第 N 章兜底（chapterIndex=1 → 第 2 章）', out.cards[0].chapterTitle, '第 2 章');
  eq('chapterId 为字符串', out.cards[0].chapterId, '1');
}

/* ══════════ [3] 缺字段 / 无效条目的处理 ══════════ */
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(goodResp([
    { question: '有效', answer: '有效答案' },
    { question: '缺答案' },
    { question: '   ', answer: '缺问题' },
    null,
    '字符串条目'
  ]));
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  eq('缺问题/缺答案/非对象的条目被丢弃，只留有效卡', [out.cards.length, out.cards[0].question, out.dropped.length], [1, '有效', 0]);
}
{
  /* 字段长度上限 */
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(goodResp([{
    question: '问'.repeat(600), answer: '答'.repeat(2100),
    keyPoints: Array.from({ length: 10 }, (_, i) => String(i).repeat(250)),
    excerpt: '摘'.repeat(600), cfiHint: 'c'.repeat(400)
  }]));
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  const c = out.cards[0];
  eq('question 截到 500、answer 2000、excerpt 500、cfi 300', [c.question.length, c.answer.length, c.excerpt.length, c.cfi.length], [500, 2000, 500, 300]);
  eq('keyPoints 最多 8 条、每条 200 字', [c.keyPoints.length, c.keyPoints[0].length], [8, 200]);
  eq('keyPoints 非数组 → []', (await (async () => { resetLlm(); globalThis.__llm.responses.push(goodResp([{ question: 'Q', answer: 'A', keyPoints: '不是数组' }])); return (await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 })).cards[0].keyPoints; })()), []);
}

/* ══════════ [4] 数字题过滤（quality.js 真跑） ══════════ */
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(goodResp([
    { question: '为什么间隔重复比集中复习更有效？', answer: 'A' },
    { question: '这只基金的年化收益率是多少？', answer: 'B' }
  ]));
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  eq('数字题被剔除、非数字题保留', [out.cards.length, out.dropped.length, out.cards[0].question, out.dropped[0].question], [1, 1, '为什么间隔重复比集中复习更有效？', '这只基金的年化收益率是多少？']);
}
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push({ data: { cards: [{ question: '7.1% 的年化收益是多少？', answer: 'A' }, { question: '一共几个要点？', answer: 'B' }] }, raw: 'RAW_DIGITS' });
  await rejects('全部是数字题 → 抛 LLMError（不静默返回空）', () => generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 }),
    e => e instanceof LLMError && e.kind === 'json' && e.message.includes('2 张卡都在考具体数字') && e.raw === 'RAW_DIGITS');
}
{
  /* 全部无效 / 空数据 → 抛「模型没有返回可用的卡片」 */
  for (const [label, data] of [
    ['空数组', []],
    ['cards 空数组', { cards: [] }],
    ['null', null],
    ['字符串', 'not-json'],
    ['cards 非数组', { cards: 'x' }],
    ['全是无效卡', { cards: [{ question: '只有问题' }] }]
  ]) {
    resetLlm();
    setChapter({ texts: ['正文。'] });
    globalThis.__llm.responses.push({ data, raw: '' });
    await rejects(`无可用卡片（${label}）→ 抛 LLMError`, () => generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 }),
      e => e instanceof LLMError && e.kind === 'json' && e.message.includes('模型没有返回可用的卡片'));
  }
}

/* ══════════ [5] 顶层数组 / existingQuestions 上限 40 ══════════ */
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push({ data: [{ question: '顶层数组问题', answer: '顶层数组答案' }], raw: '[]' });
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  eq('data 为顶层数组也接受', [out.cards.length, out.cards[0].question], [1, '顶层数组问题']);
}
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(goodResp());
  const existingQuestions = Array.from({ length: 45 }, (_, i) => `历史题${i + 1}`);
  await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0, existingQuestions });
  const user = globalThis.__llm.calls[0].messages[1].content;
  ok('existingQuestions 最多带 40 条', user.includes('40. 历史题40') && !user.includes('历史题41'));
  eq('Prompt 中已出题行数 = 40', (user.match(/^\d+\. 历史题\d+$/gm) || []).length, 40);
}
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(goodResp());
  await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  ok('未传 existingQuestions 时不带「已经出过的题」段', !globalThis.__llm.calls[0].messages[1].content.includes('已经出过的题'));
}

/* ══════════ [6] 正文读取：实时文档优先 / createDocument 回退 / 错误分支 ══════════ */
{
  resetLlm();
  setChapter({ texts: ['不该用到的解析内容'], live: [{ index: 0, doc: { body: { textContent: '实时渲染内容' } } }] });
  globalThis.__llm.responses.push(goodResp());
  await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  const user = globalThis.__llm.calls[0].messages[1].content;
  ok('优先用渲染器实时文档', user.includes('实时渲染内容') && !user.includes('不该用到的解析内容'));
  eq('实时文档可用时不调用 createDocument', docCalls.length, 0);
}
{
  resetLlm();
  setChapter({ texts: ['回退解析内容'], live: [] });
  globalThis.__llm.responses.push(goodResp());
  await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  ok('渲染器无内容时回退 createDocument', globalThis.__llm.calls[0].messages[1].content.includes('回退解析内容') && docCalls[0] === 0);
}
{
  resetLlm();
  state.view = { book: { sections: [] }, renderer: { getContents: () => [] } };
  await rejects('书籍未打开（无 sections）→ LLMError config', () => generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 }),
    e => e instanceof LLMError && e.kind === 'config' && e.message.includes('书籍尚未打开'));
  eq('未打开书时不调用模型', globalThis.__llm.calls.length, 0);
}
{
  resetLlm();
  setChapter({ texts: ['   \n\t  '] });
  await rejects('章节正文为空 → LLMError「没有可读的正文」', () => generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 }),
    e => e instanceof LLMError && e.message.includes('这一章没有可读的正文'));
  eq('正文为空时不调用模型', globalThis.__llm.calls.length, 0);
}
{
  resetLlm();
  state.view = { book: { sections: [{ createDocument: async () => { throw new Error('boom'); } }] }, renderer: { getContents: () => [] } };
  await rejects('createDocument 抛错 → 包装成 LLMError「读取章节正文失败」', () => generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 }),
    e => e instanceof LLMError && e.kind === 'other' && e.message.includes('读取章节正文失败：boom'));
}
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  await rejects('缺 bookId → LLMError config', () => generateCardsForChapter({ chapterIndex: 0 }),
    e => e instanceof LLMError && e.kind === 'config' && e.message.includes('缺少书籍信息'));
}
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(new Error('模型服务 500'));
  await rejects('chatJSON 抛错原样向上抛', () => generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 }), e => e.message === '模型服务 500');
}

/* ══════════ [7] chapterIndex 容错 & 不传 onProgress ══════════ */
{
  resetLlm();
  setChapter({ texts: ['第0章正文', '第1章正文', '第2章正文'] });
  globalThis.__llm.responses.push(goodResp());
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: '2' });
  ok('chapterIndex 数字字符串 "2" 可用', globalThis.__llm.calls[0].messages[1].content.includes('第2章正文') && out.cards[0].chapterId === '2' && out.cards[0].chapterTitle === '第 3 章');
}
{
  resetLlm();
  setChapter({ texts: ['第0章正文', '第1章正文'] });
  globalThis.__llm.responses.push(goodResp());
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 'abc' });
  ok('chapterIndex 非数字回退 0', globalThis.__llm.calls[0].messages[1].content.includes('第0章正文') && out.cards[0].chapterId === '0' && out.cards[0].chapterTitle === '第 1 章');
}
{
  resetLlm();
  setChapter({ texts: ['第0章正文', '第1章正文'] });
  globalThis.__llm.responses.push(goodResp());
  await generateCardsForChapter({ bookId: 'b1', chapterIndex: 99 });
  ok('chapterIndex 越界时读取夹到最后一章', globalThis.__llm.calls[0].messages[1].content.includes('第1章正文') && !globalThis.__llm.calls[0].messages[1].content.includes('第0章正文'));
}
{
  resetLlm();
  setChapter({ texts: ['正文。'] });
  globalThis.__llm.responses.push(goodResp());
  const out = await generateCardsForChapter({ bookId: 'b1', chapterIndex: 0 });
  eq('不传 onProgress 也能跑通', out.cards.length, 1);
}

console.log(`\n${pass} 通过，${fail} 失败`);
if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
process.exitCode = fail ? 1 : 0;
