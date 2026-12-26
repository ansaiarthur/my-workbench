/* 阶段 5 · 任务 5.1：study/companion.js 单测（AI 陪读状态机 + 出题/评估归一化）
   运行：node assets/js/views/library/study/companion.test.mjs
   用 node:module registerHooks 替换叶子依赖（llmClient / state），companion.js 与 quality.js 真跑：
     · startCompanion：phase asking → awaiting；count 夹到 2–3；数字题后置（非数字题优先）；
       题目归一化（trim / 300 字 / focus 120 / excerpt 空白折叠且 >200 丢弃 / keyPoints ≤8）；
       失败退回 idle；空题/空正文/未打开书/缺 bookId → LLMError
     · assessAnswer：awaiting → assessing → feedback；反馈归一化（missed 优先、hit 去重、feedback ≤120、grade 夹到 0–5 或 null）；
       失败退回 awaiting；空答案/无题 → LLMError；要点清单优先级（调用方 > 题目 > focus）
     · nextQuestion / finishCompanion / endCompanion / resetCompanion 状态流转与非法转移
     · 中断后迟到的出题/评估结果作废（phase 不被推回去）
     · 历史题（同章最近 3 轮）进入 Prompt、换章不带；anchor 段落窗口标记；onPhase 回调抛错不影响状态机 */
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
const MOCK_STATE = `export const state = { view: null, sectionIndex: 0, chapter: '', book: null, pending: null };`;
const MOCKS = new Map([[LLM_PATH.toLowerCase(), MOCK_LLM], [STATE_PATH.toLowerCase(), MOCK_STATE]]);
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
globalThis.__llm = { calls: [], responses: [] };
const { LLMError } = await import(pathToFileURL(LLM_PATH).href);
const { state } = await import(pathToFileURL(STATE_PATH).href);
const cp = await import(pathToFileURL(path.join(HERE, 'companion.js')).href);

function resetLlm() { globalThis.__llm = { calls: [], responses: [] }; return globalThis.__llm; }
function fresh({ texts = ['第一章正文。\n\n第二段内容。'], live = null, sectionIndex = 0, chapter = '', bookTitle = '' } = {}) {
  resetLlm();
  cp.resetCompanion();
  state.sectionIndex = sectionIndex;
  state.chapter = chapter;
  state.book = { title: bookTitle };
  state.pending = null;
  state.view = {
    book: { sections: texts.map(t => ({ createDocument: async () => ({ body: { textContent: t } }) })) },
    renderer: { getContents: () => live || [] }
  };
  return globalThis.__llm;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function waitFor(fn, tries = 200) {
  for (let i = 0; i < tries; i++) { if (fn()) return true; await new Promise(r => setTimeout(r, 5)); }
  return false;
}
const qResp = (questions, raw = 'RAW_Q') => ({ data: { questions }, raw });
const fbResp = (fb, raw = 'RAW_FB') => ({ data: fb, raw });

/* ══════════ [1] startCompanion 成功路径 ══════════ */
{
  const llm = fresh();
  llm.responses.push(qResp([
    { question: '  问题一  ', focus: ' 考点一 ', excerpt: '第一段内容', keyPoints: [' a ', '', 'b'] },
    { question: '问题二', focus: '考点二', excerpt: '' },
    { question: '问题三', focus: '考点三', excerpt: '第二段内容' }
  ]));
  const phases = [];
  const r = await cp.startCompanion({
    bookId: 'b1', chapterIndex: 1, chapterTitle: '第一章', bookTitle: '测试书', count: 2,
    onPhase: (p) => phases.push(p)
  });
  eq('start：count=2 → 返回 2 题', r.questions.length, 2);
  eq('start：题目归一化（trim / id / focus / excerpt / keyPoints）', r.questions.map(q => [q.id, q.question, q.focus, q.excerpt, q.keyPoints]),
    [['q1', '问题一', '考点一', '第一段内容', ['a', 'b']], ['q2', '问题二', '考点二', '', []]]);
  eq('start：phase 回调顺序 asking → awaiting', phases, ['asking', 'awaiting']);
  eq('start：companionState 字段', [cp.companionState.phase, cp.companionState.chapterIndex, cp.companionState.current, cp.companionState.questions.length, cp.companionState.answers.length, cp.companionState.feedback, cp.companionState.reason],
    ['awaiting', 1, 0, 2, 0, null, null]);
  const call = llm.calls[0];
  ok('start：chatJSON 收到 messages（system + user）与 schemaHint', call.messages.length === 2 && call.messages[0].role === 'system' && call.messages[1].role === 'user' && Array.isArray(call.schemaHint.questions));
  const user = call.messages[1].content;
  ok('start：Prompt 含书名/章节/正文', user.includes('《测试书》') && user.includes('第一章') && user.includes('第一章正文') && user.includes('第二段内容'));
}

/* ══════════ [2] count 夹到 2–3 ══════════ */
for (const [count, expected] of [[1, 2], [0, 3], [2, 2], [3, 3], [9, 3], [NaN, 3], ['2', 2], ['abc', 3], [undefined, 3]]) {
  const llm = fresh();
  llm.responses.push(qResp(Array.from({ length: 5 }, (_, i) => ({ question: `题${i + 1}` }))));
  const r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count });
  eq(`count=${String(count)} → 出 ${expected} 题`, r.questions.length, expected);
}

/* ══════════ [3] 数字题后置（非数字题优先，不够再补位） ══════════ */
{
  const llm = fresh();
  llm.responses.push(qResp([
    { question: '年化收益率是多少？' },        // 数字题
    { question: '为什么间隔重复有效？' },      // 非数字
    { question: '这本书一共几个要点？' },      // 数字题
    { question: '如何用自己的话解释复利？' }  // 非数字
  ]));
  const r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 3 });
  eq('数字题后置：前两道为非数字题，第 3 题由数字题补位', r.questions.map(q => q.question), ['为什么间隔重复有效？', '如何用自己的话解释复利？', '年化收益率是多少？']);
}
{
  const llm = fresh();
  llm.responses.push(qResp([
    { question: '7.1% 的收益率怎么理解？' },
    { question: '为什么间隔重复有效？' }
  ]));
  const r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 2 });
  eq('只有 1 道非数字题时：第 2 题由数字题补位（不硬丢）', r.questions.map(q => q.question), ['为什么间隔重复有效？', '7.1% 的收益率怎么理解？']);
}
{
  const llm = fresh();
  llm.responses.push(qResp([
    { question: '为什么间隔重复有效？' }, { question: '为什么主动回忆更好？' }, { question: '为什么间隔要拉长？' }
  ]));
  const r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 2 });
  eq('非数字题足够时只取前 want 道', r.questions.map(q => q.question), ['为什么间隔重复有效？', '为什么主动回忆更好？']);
}

/* ══════════ [4] 题目归一化边界 ══════════ */
{
  const llm = fresh();
  llm.responses.push(qResp([
    { question: '问'.repeat(400), focus: '焦'.repeat(200), excerpt: '  a \n b  ', keyPoints: Array.from({ length: 10 }, (_, i) => '要'.repeat(150)) },
    { q: '来自 q 字段的问题' },
    { question: '   ' },
    { question: '没有 keyPoints', keyPoints: '不是数组' }
  ]));
  const r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 3 });
  eq('空问题被丢弃、q 字段可兜底、数量凑满 3', r.questions.length, 3);
  const q1 = r.questions[0];
  eq('question 截到 300（末尾省略号）、focus 120、excerpt 空白折叠', [q1.question.length, q1.question.endsWith('…'), q1.focus.length, q1.focus.endsWith('…'), q1.excerpt], [300, true, 120, true, 'a b']);
  eq('keyPoints 最多 8 条、每条 120', [q1.keyPoints.length, q1.keyPoints[0].length], [8, 120]);
  eq('q 字段兜底', r.questions[1].question, '来自 q 字段的问题');
  eq('keyPoints 非数组 → []', r.questions[2].keyPoints, []);
}
{
  const llm = fresh();
  llm.responses.push(qResp([
    { question: '超长摘录', excerpt: '摘'.repeat(201) },
    { question: '边界摘录', excerpt: '摘'.repeat(200) }
  ]));
  const r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 2 });
  eq('excerpt >200 字整段丢弃（不截断），=200 保留', [r.questions[0].excerpt, r.questions[1].excerpt.length], ['', 200]);
}

/* ══════════ [5] startCompanion 错误分支 ══════════ */
{
  fresh();
  await rejects('缺 bookId → LLMError config', () => cp.startCompanion({ chapterIndex: 0 }), e => e instanceof LLMError && e.kind === 'config' && e.message.includes('缺少书籍信息'));
  eq('缺 bookId 后 phase 仍为 idle', cp.companionState.phase, 'idle');
}
{
  const llm = fresh();
  state.view = { book: { sections: [] }, renderer: { getContents: () => [] } };
  await rejects('无 sections → LLMError config', () => cp.startCompanion({ bookId: 'b1', chapterIndex: 0 }), e => e instanceof LLMError && e.kind === 'config' && e.message.includes('书籍尚未打开'));
  eq('未打开书：不调用模型、phase 回到 idle', [llm.calls.length, cp.companionState.phase], [0, 'idle']);
}
{
  const llm = fresh({ texts: ['   \n\t '] });
  await rejects('空正文 → LLMError', () => cp.startCompanion({ bookId: 'b1', chapterIndex: 0 }), e => e instanceof LLMError && e.message.includes('这一章没有可读的正文'));
  eq('空正文：不调用模型、phase 回到 idle', [llm.calls.length, cp.companionState.phase], [0, 'idle']);
}
{
  const llm = fresh();
  llm.responses.push(new Error('模型挂了'));
  await rejects('出题时模型抛错 → 原样抛出', () => cp.startCompanion({ bookId: 'b1', chapterIndex: 0 }), e => e.message === '模型挂了');
  eq('出题失败：phase 退回 idle（不卡在 asking）、questions 清空', [cp.companionState.phase, cp.companionState.questions.length], ['idle', 0]);
}
{
  const llm = fresh();
  llm.responses.push({ data: { questions: [] }, raw: '' });
  await rejects('模型没返回题目 → LLMError json', () => cp.startCompanion({ bookId: 'b1', chapterIndex: 0 }), e => e instanceof LLMError && e.kind === 'json' && e.message.includes('模型没有返回可用的题目'));
  eq('无题：phase 退回 idle', cp.companionState.phase, 'idle');
}
{
  const llm = fresh();
  llm.responses.push({ data: { questions: [{ question: '   ' }, null, 'str'] }, raw: '' });
  await rejects('题目全无效 → 同样抛「没有返回可用的题目」', () => cp.startCompanion({ bookId: 'b1', chapterIndex: 0 }), e => e instanceof LLMError && e.message.includes('模型没有返回可用的题目'));
}
{
  fresh();
  state.view = { book: { sections: [{ createDocument: async () => { throw new Error('boom'); } }] }, renderer: { getContents: () => [] } };
  await rejects('createDocument 抛错 → LLMError「读取章节正文失败」', () => cp.startCompanion({ bookId: 'b1', chapterIndex: 0 }), e => e instanceof LLMError && e.message.includes('读取章节正文失败：boom'));
}
{
  const llm = fresh({ texts: ['解析内容'], live: [{ index: 0, doc: { body: { textContent: '实时文档内容' } } }] });
  llm.responses.push(qResp([{ question: '实时问题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  ok('start 也优先用渲染器实时文档', llm.calls[0].messages[1].content.includes('实时文档内容') && !llm.calls[0].messages[1].content.includes('解析内容'));
}

/* ══════════ [6] assessAnswer：成功 / 归一化 / 要点优先级 / 失败回退 ══════════ */
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: '问题一', focus: '考点一', excerpt: '第一段内容', keyPoints: ['题内要点1', '题内要点2'] }, { question: '问题二' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 2 });
  llm.responses.push(fbResp({
    hitPoints: [' 要点一 ', '要点二', '要点一'],
    missedPoints: [' 要点二 ', ' 要点三 '],
    feedback: '反'.repeat(150),
    gradeSuggestion: 4.6
  }));
  const phases = [];
  const r = await cp.assessAnswer({ answer: ' 我的理解 ', onPhase: p => phases.push(p) });
  eq('assess：phase 回调 assessing → feedback', phases, ['assessing', 'feedback']);
  eq('assess：missed 优先（同时出现在两边的「要点二」从 hit 去掉）', r.missedPoints, ['要点二', '要点三']);
  ok('assess：hitPoints 不含 missed 的要点', r.hitPoints.every(p => p !== '要点二') && r.hitPoints.length >= 1, JSON.stringify(r.hitPoints));
  eq('assess：feedback 截到 120 字并以省略号结尾', [r.feedback.length, r.feedback.endsWith('…')], [120, true]);
  eq('assess：gradeSuggestion 4.6 → 5', r.gradeSuggestion, 5);
  eq('assess：结果写入 companionState.feedback、phase=feedback', [cp.companionState.feedback === r, cp.companionState.phase], [true, 'feedback']);
  const user = llm.calls[1].messages[1].content;
  ok('assess Prompt 含问题/考点/摘录/要点清单/用户解释', user.includes('【问题】问题一') && user.includes('【考点】考点一') && user.includes('【原文摘录】第一段内容') && user.includes('题内要点1') && user.includes('【用户的解释】\n我的理解'));
  eq('assess：要点清单优先用题目自带的 keyPoints', user.includes('1. 题内要点1') && user.includes('2. 题内要点2'), true);
}
{
  /* gradeSuggestion 夹取 / 非法 → null；grade 字段兜底 */
  const llm = fresh();
  llm.responses.push(qResp([{ question: 'Q', focus: 'F' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  for (const [fb, expected] of [[{ gradeSuggestion: 9 }, 5], [{ gradeSuggestion: -2 }, 0], [{ gradeSuggestion: 'abc' }, null], [{}, null], [{ grade: 3 }, 3], [{ gradeSuggestion: 2.5 }, 3]]) {
    llm.responses.push(fbResp({ feedback: 'ok', ...fb }));
    const r = await cp.assessAnswer({ answer: '我的理解' });
    eq(`gradeSuggestion 归一化 ${JSON.stringify(fb)} → ${expected}`, r.gradeSuggestion, expected);
  }
  ok('未给 keyPoints 时回退到 focus 当要点清单', llm.calls[1].messages[1].content.includes('1. F'));
}
{
  /* 调用方 keyPoints 优先于题目自带 */
  const llm = fresh();
  llm.responses.push(qResp([{ question: 'Q', focus: 'F', keyPoints: ['题内要点'] }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  llm.responses.push(fbResp({ feedback: 'ok' }));
  await cp.assessAnswer({ answer: '我的理解', keyPoints: ['调用方要点'] });
  const user = llm.calls[1].messages[1].content;
  ok('调用方 keyPoints 优先', user.includes('1. 调用方要点') && !user.includes('题内要点'));
}
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: 'Q', focus: 'F' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  await rejects('空回答 → LLMError「先写一句你的理解」', () => cp.assessAnswer({ answer: '   ' }), e => e instanceof LLMError && e.kind === 'config' && e.message.includes('先写一句你的理解'));
  eq('空回答不调用模型', llm.calls.length, 1);
}
{
  fresh();
  await rejects('没有题目时评估 → LLMError「没有正在作答的问题」', () => cp.assessAnswer({ answer: '我的理解' }), e => e instanceof LLMError && e.kind === 'config' && e.message.includes('没有正在作答的问题'));
}
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: 'Q', focus: 'F' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  llm.responses.push(new Error('评估挂了'));
  await rejects('评估失败 → 原样抛出', () => cp.assessAnswer({ answer: '我的理解' }), e => e.message === '评估挂了');
  eq('评估失败：phase 退回 awaiting（不卡在 assessing）', cp.companionState.phase, 'awaiting');
}

/* ══════════ [7] 状态流转：nextQuestion / finishCompanion / endCompanion / resetCompanion ══════════ */
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: '题一' }, { question: '题二' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, count: 2 });
  cp.nextQuestion();
  eq('nextQuestion 在 awaiting 阶段不生效', [cp.companionState.current, cp.companionState.phase], [0, 'awaiting']);

  llm.responses.push(fbResp({ feedback: '第一次反馈', gradeSuggestion: 4 }));
  await cp.assessAnswer({ answer: '答一' });
  eq('第一题评估后 phase=feedback', cp.companionState.phase, 'feedback');
  cp.nextQuestion();
  eq('nextQuestion：feedback → awaiting，current=1，feedback 清空', [cp.companionState.current, cp.companionState.phase, cp.companionState.feedback], [1, 'awaiting', null]);

  llm.responses.push(fbResp({ feedback: '第二次反馈', gradeSuggestion: 5 }));
  await cp.assessAnswer({ answer: '答二' });
  cp.nextQuestion();
  eq('已是最后一题：nextQuestion 不生效（仍停在 feedback）', [cp.companionState.current, cp.companionState.phase], [1, 'feedback']);

  cp.finishCompanion();
  eq('finishCompanion：feedback → done', cp.companionState.phase, 'done');
  eq('finish 后题目/作答保留', cp.companionState.questions.length, 2);
}
{
  fresh();
  cp.finishCompanion();
  eq('finishCompanion 在 idle 不生效', cp.companionState.phase, 'idle');
  cp.endCompanion();
  eq('endCompanion 默认 reason=user，phase=aborted', [cp.companionState.phase, cp.companionState.reason], ['aborted', 'user']);
  cp.finishCompanion();
  eq('finishCompanion 在 aborted 不生效', cp.companionState.phase, 'aborted');
  cp.endCompanion('switch-chapter');
  eq('endCompanion 可记录自定义 reason', cp.companionState.reason, 'switch-chapter');
  cp.resetCompanion();
  eq('resetCompanion 清空所有字段回 idle', [cp.companionState.phase, cp.companionState.chapterIndex, cp.companionState.questions.length, cp.companionState.current, cp.companionState.answers.length, cp.companionState.feedback, cp.companionState.reason], ['idle', null, 0, 0, 0, null, null]);
}
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: '题一' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  cp.endCompanion('user');
  eq('endCompanion 保留 questions（供上层落库），phase=aborted', [cp.companionState.questions.length, cp.companionState.phase], [1, 'aborted']);
}

/* ══════════ [8] 迟到结果作废 ══════════ */
{
  const llm = fresh();
  const d = deferred();
  llm.responses.push(() => d.promise);
  const p = cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  await waitFor(() => llm.calls.length === 1);
  eq('迟到测试：出题请求进行中 phase=asking', cp.companionState.phase, 'asking');
  cp.endCompanion('user');
  d.resolve(qResp([{ question: '迟到题' }]));
  const r = await p;
  eq('出题期间被中断：返回空题数组、phase 保持 aborted、不写入题目', [r.questions.length, cp.companionState.phase, cp.companionState.questions.length], [0, 'aborted', 0]);
}
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: '题一', focus: 'F' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  const d = deferred();
  llm.responses.push(() => d.promise);
  const p = cp.assessAnswer({ answer: '我的理解' });
  await waitFor(() => llm.calls.length === 2);
  eq('迟到测试：评估请求进行中 phase=assessing', cp.companionState.phase, 'assessing');
  cp.endCompanion('user');
  d.resolve(fbResp({ feedback: '迟到反馈', gradeSuggestion: 4 }));
  const fb = await p;
  eq('评估期间被中断：结果仍返回但 phase 保持 aborted、不写入 feedback', [fb.feedback, cp.companionState.phase, cp.companionState.feedback], ['迟到反馈', 'aborted', null]);
}

/* ══════════ [9] 历史题（同章最近 3 轮）与换章 ══════════ */
{
  const llm = fresh();
  cp.companionState.chapterIndex = 0;
  cp.companionState.answers = [
    { question: '上一题', answer: '上一答', feedback: { missedPoints: ['漏掉的点'] } }
  ];
  llm.responses.push(qResp([{ question: '新题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  const user = llm.calls[0].messages[1].content;
  ok('同章再问：Prompt 带上上一轮的问题/回答/漏点', user.includes('本轮已经问过的问题') && user.includes('上一题') && user.includes('上一答') && user.includes('漏掉的点'));
}
{
  const llm = fresh();
  cp.companionState.chapterIndex = 0;
  cp.companionState.answers = [{ question: '上一题', answer: '上一答' }];
  llm.responses.push(qResp([{ question: '新题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 1 });
  ok('换章再问：不带上一章的历史题', !llm.calls[0].messages[1].content.includes('本轮已经问过的问题') && !llm.calls[0].messages[1].content.includes('上一题'));
}

/* ══════════ [10] anchor 段落窗口 ══════════ */
{
  const long = '开头内容。'.repeat(700) + '\n\n当前段落锚点在这里。\n\n后续段落。';
  const llm = fresh({ texts: [long] });
  llm.responses.push(qResp([{ question: '锚点题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, anchor: '当前段落锚点在这里' });
  const user = llm.calls[0].messages[1].content;
  ok('anchor 在 3000 字之后：Prompt 带「你正读到的地方」窗口', user.includes('【你正读到的地方】') && user.includes('当前段落锚点在这里') && user.includes('后续段落') && user.includes('开头内容'));
}
{
  const llm = fresh({ texts: ['开头内容。'.repeat(100)] });
  llm.responses.push(qResp([{ question: '锚点题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, anchor: '开头内容' });
  const user = llm.calls[0].messages[1].content;
  ok('anchor 已在前 3000 字内：不重复拼接窗口', !user.includes('【你正读到的地方】') && user.includes('开头内容'));
}
{
  const llm = fresh({ texts: ['开头内容。'.repeat(100)] });
  llm.responses.push(qResp([{ question: '锚点题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, anchor: '正文里没有这句' });
  ok('anchor 找不到：只给前 3000 字，不加窗口', !llm.calls[0].messages[1].content.includes('【你正读到的地方】'));
}
{
  const long = '开头内容。'.repeat(700) + '\n\n当前段落锚点在这里。\n\n后续段落。';
  const llm = fresh({ texts: [long] });
  state.pending = { text: '当前段落锚点在这里' };
  llm.responses.push(qResp([{ question: '锚点题' }]));
  await cp.startCompanion({ bookId: 'b1', chapterIndex: 0 });
  ok('未传 anchor 时回退 state.pending.text', llm.calls[0].messages[1].content.includes('【你正读到的地方】'));
}

/* ══════════ [11] onPhase 回调抛错不影响状态机 ══════════ */
{
  const llm = fresh();
  llm.responses.push(qResp([{ question: '题一' }]));
  const origWarn = console.warn;
  console.warn = () => {};
  let r;
  try {
    r = await cp.startCompanion({ bookId: 'b1', chapterIndex: 0, onPhase: () => { throw new Error('cb boom'); } });
  } finally {
    console.warn = origWarn;
  }
  eq('onPhase 回调抛错被吞掉：仍正常出题并进入 awaiting', [r.questions.length, cp.companionState.phase], [1, 'awaiting']);
}

console.log(`\n${pass} 通过，${fail} 失败`);
if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
process.exitCode = fail ? 1 : 0;
