/* 阶段 1：study/chapterGuide.js 单测（章节理解引导：动态一个问题 / 可跳过 / 读者关注信号）
   运行：node assets/js/views/library/study/chapterGuide.test.mjs
   node:module registerHooks 只替换叶子依赖（llmClient / state），chapterGuide.js 与 companion.js 真跑。 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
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
    const st = globalThis.__guide;
    st.calls.push(args);
    const next = st.responses.shift();
    if (typeof next === 'function') return next(args);
    if (next instanceof Error) throw next;
    return next;
  }
};
`;
const MOCK_STATE = `export const state = globalThis.__guideState;`;

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) {
      let p;
      try { p = fileURLToPath(url).toLowerCase(); } catch { /* ignore */ }
      if (p === LLM_PATH.toLowerCase()) return { format: 'module', source: MOCK_LLM, shortCircuit: true };
      if (p === STATE_PATH.toLowerCase()) return { format: 'module', source: MOCK_STATE, shortCircuit: true };
    }
    return nextLoad(url, context);
  }
});

globalThis.__guide = { calls: [], responses: [] };
globalThis.__guideState = {
  view: {
    book: {
      sections: [{
        createDocument: async () => ({
          body: { textContent: '第一章 主动回忆。先尝试回忆，再看答案，比直接重读更有效。'.repeat(6) },
          querySelectorAll: () => [{ textContent: '主动回忆' }]
        })
      }]
    },
    renderer: { getContents: () => [] }
  },
  sectionIndex: 0, chapter: '第一章 主动回忆', book: { title: '测试书' }, pending: null
};

const G = await import(pathToFileURL(path.join(HERE, 'chapterGuide.js')).href);
const {
  guideState, buildGuideSignals, guideSignalCounts, buildGuideMessages, normalizeGuide,
  startChapterGuide, assessGuideAnswer, seedPracticeFromAnswer, retryGuide, finishGuide, skipGuide, resetGuide
} = G;

const OK_FB = { hitPoints: ['先尝试回忆'], missedPoints: ['回忆越费力记得越牢'], feedback: '抓住了主线。', gradeSuggestion: 3 };
const GUIDE_OK = { question: '为什么先回忆再看答案更有效？', focus: '主动回忆', excerpt: '先尝试回忆，再看答案', keyPoints: ['先尝试回忆', '再对照答案'], summary: '' };

/* ══════════ 1. buildGuideSignals：只取真实可用的读者关注 ══════════ */
{
  const anns = [
    { kind: 'highlight', chapter: '第一章 主动回忆', text: '先尝试回忆，再看答案' },
    { kind: 'underline', chapter: '第一章 主动回忆', text: '间隔复习' },
    { kind: 'highlight', chapter: '第二章 无关', text: '别的章节的高亮' },
    { kind: 'note', chapter: '第一章 主动回忆', text: '原文', note: '我的笔记' },
    { kind: 'excerpt', chapter: '第一章 主动回忆', text: '摘录一句话' },
    { kind: 'material', chapter: '第一章 主动回忆', text: 'AI 延伸讨论的一段', sourceKind: 'ai' },
    { kind: 'bookmark', chapter: '第一章 主动回忆', text: '' }
  ];
  const chat = [
    { role: 'user', content: '为什么先回忆更有效？' },
    { role: 'ai', content: '因为……' },
    { role: 'user', content: '那间隔多久复习？' }
  ];
  const s = buildGuideSignals({ annotations: anns, chat, chapterTitle: '第一章 主动回忆' });
  eq('signals: 本章 highlight/underline 两条', s.highlights, ['先尝试回忆，再看答案', '间隔复习']);
  eq('signals: 别的章节的高亮不进来', s.highlights.includes('别的章节的高亮'), false);
  eq('signals: 笔记优先用 note 字段', s.notes, ['我的笔记', '摘录一句话']);
  eq('signals: 学习素材', s.materials, ['AI 延伸讨论的一段']);
  eq('signals: 只取 user 的提问（不含 AI 回答）', s.questions, ['为什么先回忆更有效？', '那间隔多久复习？']);
  eq('signals: counts', guideSignalCounts(s), { highlights: 2, notes: 2, materials: 1, questions: 2 });

  const empty = buildGuideSignals({ annotations: [], chat: [], chapterTitle: '第一章' });
  eq('signals: 空输入 → 四个空数组', empty, { highlights: [], notes: [], materials: [], questions: [] });
  eq('signals: 空 counts 全 0', guideSignalCounts(empty), { highlights: 0, notes: 0, materials: 0, questions: 0 });
  eq('signals: 无 chapterTitle 时不过滤', buildGuideSignals({ annotations: [{ kind: 'highlight', text: 'x' }] }).highlights, ['x']);

  const many = Array.from({ length: 9 }, (_, i) => ({ kind: 'highlight', chapter: 'C', text: 'h' + i }));
  eq('signals: highlights 最多 6 条（取最近）', buildGuideSignals({ annotations: many, chapterTitle: 'C' }).highlights.length, 6);
}

/* ══════════ 2. normalizeGuide ══════════ */
{
  const g = normalizeGuide({
    question: '问'.repeat(400), focus: 'f'.repeat(200), excerpt: 'e'.repeat(201),
    keyPoints: Array.from({ length: 8 }, (_, i) => 'k' + i), summary: 's'.repeat(400)
  });
  eq('normalize: question 截到 300（补 …）', g.question.length, 300);
  eq('normalize: focus 截到 120', g.focus.length, 120);
  eq('normalize: excerpt > 200 丢弃（不能带省略号去定位）', g.excerpt, '');
  eq('normalize: keyPoints 最多 6 条', g.keyPoints.length, 6);
  eq('normalize: summary 截到 240', g.summary.length, 240);
  const g2 = normalizeGuide({ question: '  ', summary: '只有小结' });
  eq('normalize: 空 question 保留空串（→ summary 模式）', g2.question, '');
  eq('normalize: summary 保留', g2.summary, '只有小结');
  eq('normalize: 非对象 → 空结构', normalizeGuide(null), { question: '', focus: '', excerpt: '', keyPoints: [], summary: '' });
}

/* ══════════ 3. buildGuideMessages ══════════ */
{
  const msgs = buildGuideMessages({
    bookTitle: '测试书', chapterTitle: '第一章', headings: ['小节甲'],
    text: '正文内容 ABC', truncated: false,
    signals: { highlights: ['高亮一'], notes: ['笔记一'], materials: ['素材一'], questions: ['问题一'] }
  });
  eq('prompt: 两条消息（system + user）', msgs.length, 2);
  const sys = msgs[0].content, user = msgs[1].content;
  ok('prompt: 只提 1 个问题', /只提 1 个问题/.test(sys));
  ok('prompt: 没有值得验证的点可留空 summary', /question 留空/.test(sys) && /summary/.test(sys));
  ok('prompt: 正文与书名/章节进入 user', user.includes('正文内容 ABC') && user.includes('测试书') && user.includes('第一章'));
  ok('prompt: 四类读者关注都进入 user', user.includes('高亮一') && user.includes('笔记一') && user.includes('素材一') && user.includes('问题一'));
  ok('prompt: 含「读者关注」小节', user.includes('【读者关注（本轮实际可用的上下文）】'));
  const none = buildGuideMessages({ bookTitle: 'b', chapterTitle: 'c', headings: [], text: 't', truncated: true, signals: {} });
  ok('prompt: 无信号时写「暂无」占位', none[1].content.includes('暂无'));
  ok('prompt: 截断时标「节选」', none[1].content.includes('原文过长'));
}

/* ══════════ 4. startChapterGuide ══════════ */
{
  resetGuide();
  globalThis.__guide.calls.length = 0;
  globalThis.__guide.responses = [{ data: GUIDE_OK }];
  const phases = [];
  const r = await startChapterGuide({
    bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章 主动回忆', bookTitle: '测试书',
    annotations: [{ kind: 'highlight', chapter: '第一章 主动回忆', text: '高亮关键句' }],
    chat: [{ role: 'user', content: '我问过的问题' }],
    onPhase: p => phases.push(p)
  });
  eq('start: phase 顺序 asking → awaiting', phases, ['asking', 'awaiting']);
  eq('start: guide 归一化后的题', r.guide.question, GUIDE_OK.question);
  eq('start: guideState.phase=awaiting', guideState.phase, 'awaiting');
  eq('start: signals 记录本轮真实上下文', guideState.signals.highlights, ['高亮关键句']);
  ok('start: prompt 带上读者关注', globalThis.__guide.calls[0].messages[1].content.includes('高亮关键句') &&
    globalThis.__guide.calls[0].messages[1].content.includes('我问过的问题'));
  ok('start: 使用 schemaHint', !!globalThis.__guide.calls[0].schemaHint?.question);

  /* 没有值得问的点 → summary（不硬出题） */
  globalThis.__guide.responses = [{ data: { question: '', summary: '这一章只讲了一个背景故事。' } }];
  const r2 = await startChapterGuide({ bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章', bookTitle: '测试书' });
  eq('start: question 空 → phase summary', guideState.phase, 'summary');
  eq('start: summary 保留', r2.guide.summary, '这一章只讲了一个背景故事。');

  /* 失败 → 回到 idle 并抛错 */
  globalThis.__guide.responses = [new Error('boom')];
  await rejects('start: LLM 失败 → 抛错', () => startChapterGuide({ bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章', bookTitle: '测试书' }), e => /boom/.test(e.message));
  eq('start: 失败后 phase 回 idle', guideState.phase, 'idle');

  await rejects('start: 缺 bookId → LLMError', () => startChapterGuide({ chapterIndex: 0 }), e => e.name === 'LLMError');
}

/* ══════════ 5. assessGuideAnswer ══════════ */
{
  resetGuide();
  await rejects('assess: 没有问题时抛错', () => assessGuideAnswer({ answer: 'x' }), e => e.name === 'LLMError');
  globalThis.__guide.responses = [{ data: GUIDE_OK }];
  await startChapterGuide({ bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章', bookTitle: '测试书' });
  await rejects('assess: 空回答抛错', () => assessGuideAnswer({ answer: '  ' }), e => e.name === 'LLMError');

  globalThis.__guide.responses = [{ data: OK_FB }];
  const phases = [];
  const fb = await assessGuideAnswer({ answer: '因为回忆会让记忆更牢。', onPhase: p => phases.push(p) });
  eq('assess: phase assessing → feedback', phases, ['assessing', 'feedback']);
  eq('assess: feedback 归一化', fb, { hitPoints: ['先尝试回忆'], missedPoints: ['回忆越费力记得越牢'], feedback: '抓住了主线。', gradeSuggestion: 3 });
  eq('assess: 保存回答', guideState.answer, '因为回忆会让记忆更牢。');
  ok('assess: prompt 带【用户的解释】', globalThis.__guide.calls.at(-1).messages.some(m => m.content.includes('【用户的解释】')));

  /* 失败退回 awaiting */
  globalThis.__guide.responses = [new Error('net')];
  await rejects('assess: LLM 失败 → 抛错', () => assessGuideAnswer({ answer: '再试一次' }), e => /net/.test(e.message));
  eq('assess: 失败后退回 awaiting', guideState.phase, 'awaiting');

  /* retryGuide: feedback → awaiting */
  globalThis.__guide.responses = [{ data: OK_FB }];
  await assessGuideAnswer({ answer: '再来' });
  eq('assess: 又到 feedback', guideState.phase, 'feedback');
  retryGuide();
  eq('retryGuide: feedback → awaiting', guideState.phase, 'awaiting');
  eq('retryGuide: 清 feedback', guideState.feedback, null);
}

/* ══════════ 6. seedPracticeFromAnswer（AI 回答后「转为理解练习」） ══════════ */
{
  resetGuide();
  const q = '为什么先回忆更有效？';
  seedPracticeFromAnswer({ question: q, answer: '先回忆能让记忆痕迹更强。'.repeat(200) });
  eq('seed: phase awaiting', guideState.phase, 'awaiting');
  ok('seed: 问题把原问题带上', guideState.guide.question.includes(q));
  eq('seed: reference 保留回答（截 1500）', guideState.guide.reference.length, 1500);
  eq('seed: 无 keyPoints（由参考解释对照评估）', guideState.guide.keyPoints, []);
  globalThis.__guide.responses = [{ data: OK_FB }];
  await assessGuideAnswer({ answer: '我的解释' });
  const prompt = globalThis.__guide.calls.at(-1).messages.map(m => m.content).join('\n');
  ok('seed: 评估 prompt 带【参考解释】', prompt.includes('【参考解释'));
  ok('seed: 评估 prompt 仍带【用户的解释】', prompt.includes('【用户的解释】'));
  const s2 = seedPracticeFromAnswer({ answer: 'x' });
  eq('seed: 没有原问题时用通用问法', s2.guide.question, '请用自己的话解释刚才讨论的内容');
}

/* ══════════ 7. skip / finish / reset / 迟到结果作废 ══════════ */
{
  resetGuide();
  globalThis.__guide.responses = [{ data: GUIDE_OK }];
  await startChapterGuide({ bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章', bookTitle: '测试书' });
  skipGuide('skip');
  eq('skip: phase=skipped + reason', [guideState.phase, guideState.reason], ['skipped', 'skip']);
  finishGuide();
  eq('skip 后 finish 不改成 done', guideState.phase, 'skipped');
  resetGuide();
  eq('reset: phase=idle 且清空', [guideState.phase, guideState.guide, guideState.signals], ['idle', null, null]);

  /* 在途请求被 skip 作废：迟到结果不能把 skipped 推回 awaiting */
  let release;
  globalThis.__guide.responses = [() => new Promise(r => { release = r; })];
  const p = startChapterGuide({ bookId: 'b1', chapterIndex: 0, chapterTitle: '第一章', bookTitle: '测试书' });
  await new Promise(r => setTimeout(r, 5));
  skipGuide('skip');
  release({ data: GUIDE_OK });
  const late = await p;
  eq('迟到结果: 返回 guide=null', late.guide, null);
  eq('迟到结果: phase 仍 skipped', guideState.phase, 'skipped');
}

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
