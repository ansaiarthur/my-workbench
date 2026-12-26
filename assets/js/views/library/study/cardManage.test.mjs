/* 阶段 5 · 任务 5.1：study/cardManage.js 单测（卡片编辑 / 暂停 / 恢复 / 新建 / 已掌握派生）
   运行：node assets/js/views/library/study/cardManage.test.mjs
   用 node:module registerHooks 只替换叶子依赖 ui.js 的 uid（确定性 id），cardManage.js 真跑：
     · resumeTargetState：pausedFrom 优先、非法 pausedFrom 忽略、reps=0 → new、lastGrade<3 → learning、其余 review
     · applyEdit：白名单字段可改、调度字段一律不动、trim、keyPoints 清洗、updatedAt/editedAt、不改入参
     · pauseCard：记 pausedFrom、幂等（重复暂停不覆盖来源）、不改入参
     · resumeCard：按推断恢复并删除 pausedFrom、旧数据按历史推断
     · newCard：必填校验、默认值对齐 cardGen、chapterTitle 兜底（数字章节 → 第 N 章；否则通用）、manual 来源
     · isMastered：interval >= 21 且非 suspended（派生态，不写 state） */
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
function throwsMsg(name, fn, expectedMsg) {
  try { fn(); ok(name, false, '期望抛错但没有'); }
  catch (e) { ok(name, String(e && e.message).includes(expectedMsg), `实际错误：${e && e.message}`); }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_PATH = path.resolve(HERE, '../../../lib/ui.js');
const MOCK_UI = `
export const uid = () => 'uid-' + (++globalThis.__uidN);
`;
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) {
      let p;
      try { p = fileURLToPath(url).toLowerCase(); } catch { /* ignore */ }
      if (p === UI_PATH.toLowerCase()) return { format: 'module', source: MOCK_UI, shortCircuit: true };
    }
    return nextLoad(url, context);
  }
});
globalThis.__uidN = 0;
const cm = await import(pathToFileURL(path.join(HERE, 'cardManage.js')).href);

const baseCard = () => ({
  id: 'c1', bookId: 'b1', chapterId: '2', chapterTitle: '第 3 章', cfi: '',
  question: '旧问题', answer: '旧答案', keyPoints: ['旧要点'], excerpt: '旧摘录',
  createdAt: 1000, due: 5000, interval: 6, ease: 2.5, reps: 2, lapses: 1,
  state: 'review', lastGrade: 4, generatedBy: 'ai', updatedAt: 2000
});

/* ══════════ [1] resumeTargetState ══════════ */
for (const s of ['new', 'learning', 'review']) {
  eq(`pausedFrom=${s} 优先采信`, cm.resumeTargetState({ pausedFrom: s, reps: 9, lastGrade: 5 }), s);
  eq(`pausedFrom=${s} 优先于 reps=0`, cm.resumeTargetState({ pausedFrom: s, reps: 0, lastGrade: 0 }), s);
}
for (const bad of ['suspended', 'mastered', '', null, 123, 'REVIEW', 'paused']) {
  eq(`非法 pausedFrom=${JSON.stringify(bad)} 被忽略（按历史推断）`, cm.resumeTargetState({ pausedFrom: bad, reps: 2, lastGrade: 4 }), 'review');
}
eq('无 pausedFrom、reps=0 → new（即使 lastGrade=5）', cm.resumeTargetState({ reps: 0, lastGrade: 5 }), 'new');
eq('无 pausedFrom、reps=0、lastGrade=0 → new（reps===0 优先于 lastGrade）', cm.resumeTargetState({ reps: 0, lastGrade: 0 }), 'new');
eq('reps>0、lastGrade=0 → learning', cm.resumeTargetState({ reps: 3, lastGrade: 0 }), 'learning');
eq('reps>0、lastGrade=2 → learning（<3）', cm.resumeTargetState({ reps: 3, lastGrade: 2 }), 'learning');
eq('reps>0、lastGrade=3 → review（>=3）', cm.resumeTargetState({ reps: 3, lastGrade: 3 }), 'review');
eq('reps>0、lastGrade=5 → review', cm.resumeTargetState({ reps: 3, lastGrade: 5 }), 'review');
eq('reps>0、lastGrade 缺失 → review', cm.resumeTargetState({ reps: 3 }), 'review');
eq('reps 负数按 0 → new', cm.resumeTargetState({ reps: -3, lastGrade: 0 }), 'new');
eq('reps 字符串 "2" 可读 → review', cm.resumeTargetState({ reps: '2', lastGrade: '4' }), 'review');
eq('reps 小数向下取整（0.9 → 0 → new）', cm.resumeTargetState({ reps: 0.9, lastGrade: 0 }), 'new');
eq('reps=2、lastGrade="" → 视为缺省 → review', cm.resumeTargetState({ reps: 2, lastGrade: '' }), 'review');
eq('reps=2、lastGrade="0" 字符串 → learning', cm.resumeTargetState({ reps: 2, lastGrade: '0' }), 'learning');
eq('空对象 → new', cm.resumeTargetState({}), 'new');
eq('null → new', cm.resumeTargetState(null), 'new');
eq('undefined → new', cm.resumeTargetState(undefined), 'new');
eq('非对象 42 → new', cm.resumeTargetState(42), 'new');

/* ══════════ [2] applyEdit ══════════ */
{
  const card = baseCard();
  const snapshot = JSON.parse(JSON.stringify(card));
  const t0 = Date.now();
  const next = cm.applyEdit(card, {
    question: '  新问题  ', answer: ' 新答案 ', keyPoints: [' 要点一 ', '', '  ', '要点二', 5],
    excerpt: ' 新摘录 ', chapterId: ' 7 ', chapterTitle: ' 新章节 ', cfi: ' epubcfi(x) ',
    /* 白名单外的字段（调度/身份）一律不得写入 */
    id: 'hack', bookId: 'hack', due: 0, interval: 999, ease: 1, reps: 99, lapses: 99,
    state: 'learning', lastGrade: 0, createdAt: 1, generatedBy: 'manual', pausedFrom: 'x', unknown: 'x'
  });
  const t1 = Date.now();
  eq('applyEdit：白名单内容字段全部更新并 trim', [next.question, next.answer, next.excerpt, next.chapterId, next.chapterTitle, next.cfi],
    ['新问题', '新答案', '新摘录', '7', '新章节', 'epubcfi(x)']);
  eq('applyEdit：keyPoints 清洗（trim / 去空 / 非字符串转字符串）', next.keyPoints, ['要点一', '要点二', '5']);
  eq('applyEdit：调度/身份字段原样保留', [next.id, next.bookId, next.due, next.interval, next.ease, next.reps, next.lapses, next.state, next.lastGrade, next.createdAt, next.generatedBy],
    ['c1', 'b1', 5000, 6, 2.5, 2, 1, 'review', 4, 1000, 'ai']);
  ok('applyEdit：pausedFrom 未被 patch 写入', !('pausedFrom' in next));
  ok('applyEdit：未知字段被忽略', !('unknown' in next));
  ok('applyEdit：updatedAt / editedAt 为同一时刻且落在 [t0,t1]', next.updatedAt === next.editedAt && next.updatedAt >= t0 && next.updatedAt <= t1);
  eq('applyEdit：不修改入参 card', card, snapshot);
  ok('applyEdit：返回新对象', next !== card);
}
{
  const card = baseCard();
  const next = cm.applyEdit(card, { question: '只改问题' });
  eq('applyEdit：未提供的字段保持原值', [next.answer, next.keyPoints, next.excerpt, next.chapterId, next.chapterTitle, next.cfi],
    ['旧答案', ['旧要点'], '旧摘录', '2', '第 3 章', '']);
}
{
  const next = cm.applyEdit(baseCard(), { keyPoints: '不是数组' });
  eq('applyEdit：keyPoints 非数组 → []', next.keyPoints, []);
}
{
  const next = cm.applyEdit(null, null);
  ok('applyEdit(null,null)：不抛错，返回带时间戳的对象', typeof next.updatedAt === 'number' && next.updatedAt === next.editedAt);
}
{
  const next = cm.applyEdit(baseCard(), { question: '' });
  eq('applyEdit：不校验必填（空问题照写，由表单负责提示）', next.question, '');
}

/* ══════════ [3] pauseCard ══════════ */
{
  const card = baseCard();
  const snapshot = JSON.parse(JSON.stringify(card));
  const t0 = Date.now();
  const paused = cm.pauseCard(card);
  const t1 = Date.now();
  eq('pauseCard：state=suspended 且 pausedFrom 记住原状态', [paused.state, paused.pausedFrom], ['suspended', 'review']);
  ok('pauseCard：updatedAt 落在 [t0,t1]', paused.updatedAt >= t0 && paused.updatedAt <= t1);
  eq('pauseCard：其余字段保留', [paused.id, paused.due, paused.interval, paused.ease, paused.reps, paused.lapses, paused.lastGrade, paused.question], ['c1', 5000, 6, 2.5, 2, 1, 4, '旧问题']);
  eq('pauseCard：不修改入参', card, snapshot);
  ok('pauseCard：返回新对象', paused !== card);

  const again = cm.pauseCard(paused);
  eq('pauseCard 幂等：再次暂停不覆盖 pausedFrom（仍为 review）', [again.state, again.pausedFrom], ['suspended', 'review']);

  const fromNew = cm.pauseCard({ ...baseCard(), state: 'new' });
  eq('pauseCard：new → pausedFrom=new', fromNew.pausedFrom, 'new');
  const fromLearning = cm.pauseCard({ ...baseCard(), state: 'learning' });
  eq('pauseCard：learning → pausedFrom=learning', fromLearning.pausedFrom, 'learning');
}

/* ══════════ [4] resumeCard ══════════ */
{
  const paused = cm.pauseCard(baseCard());
  const snapshot = JSON.parse(JSON.stringify(paused));
  const t0 = Date.now();
  const resumed = cm.resumeCard(paused);
  const t1 = Date.now();
  eq('resumeCard：恢复到暂停前状态 review', resumed.state, 'review');
  ok('resumeCard：删除 pausedFrom 键（不是设成 undefined/null）', !('pausedFrom' in resumed));
  ok('resumeCard：updatedAt 落在 [t0,t1]', resumed.updatedAt >= t0 && resumed.updatedAt <= t1);
  eq('resumeCard：不修改入参', paused, snapshot);

  eq('resumeCard：pausedFrom=new → new', cm.resumeCard({ ...baseCard(), state: 'suspended', pausedFrom: 'new' }).state, 'new');
  eq('resumeCard：pausedFrom=learning → learning', cm.resumeCard({ ...baseCard(), state: 'suspended', pausedFrom: 'learning' }).state, 'learning');
  eq('旧数据无 pausedFrom、reps=0 → new', cm.resumeCard({ ...baseCard(), state: 'suspended', reps: 0, lastGrade: 0 }).state, 'new');
  eq('旧数据无 pausedFrom、reps=3、lastGrade=0 → learning', cm.resumeCard({ ...baseCard(), state: 'suspended', reps: 3, lastGrade: 0 }).state, 'learning');
  eq('旧数据无 pausedFrom、reps=3、lastGrade=4 → review', cm.resumeCard({ ...baseCard(), state: 'suspended', reps: 3, lastGrade: 4 }).state, 'review');
  eq('pausedFrom 非法 → 按历史推断', cm.resumeCard({ ...baseCard(), state: 'suspended', pausedFrom: 'suspended', reps: 2, lastGrade: 2 }).state, 'learning');
}

/* ══════════ [5] newCard ══════════ */
{
  globalThis.__uidN = 0;
  const t0 = Date.now();
  const c = cm.newCard({
    bookId: ' b9 ', question: ' 问题一 ', answer: ' 答案一 ', keyPoints: [' 要点 ', '', 7],
    excerpt: ' 摘录 ', cfi: ' cfi ', chapterId: ' 3 ', chapterTitle: ''
  });
  const t1 = Date.now();
  eq('newCard：uid 来自 ui.uid（确定性替身）', c.id, 'uid-1');
  eq('newCard：文本字段 trim', [c.bookId, c.question, c.answer, c.excerpt, c.cfi, c.chapterId], ['b9', '问题一', '答案一', '摘录', 'cfi', '3']);
  eq('newCard：keyPoints 清洗', c.keyPoints, ['要点', '7']);
  eq('newCard：数字 chapterId 无标题 → 第 N 章', c.chapterTitle, '第 4 章');
  eq('newCard：新卡默认值对齐 cardGen', [c.interval, c.ease, c.reps, c.lapses, c.state, c.lastGrade, c.generatedBy], [0, 2.5, 0, 0, 'new', null, 'manual']);
  ok('newCard：due = createdAt = updatedAt，落在 [t0,t1]', c.due === c.createdAt && c.updatedAt === c.createdAt && c.createdAt >= t0 && c.createdAt <= t1);

  const generic = cm.newCard({ bookId: 'b', question: 'Q', answer: 'A', chapterId: '', chapterTitle: '' });
  eq('newCard：空 chapterId → 通用', generic.chapterTitle, '通用');
  eq('newCard：id 递增', generic.id, 'uid-2');
  const nonNumeric = cm.newCard({ bookId: 'b', question: 'Q', answer: 'A', chapterId: 'abc' });
  eq('newCard：非数字 chapterId 无标题 → 通用', nonNumeric.chapterTitle, '通用');
  const titled = cm.newCard({ bookId: 'b', question: 'Q', answer: 'A', chapterId: '3', chapterTitle: ' 自定义标题 ' });
  eq('newCard：显式 chapterTitle 优先并 trim', titled.chapterTitle, '自定义标题');

  throwsMsg('newCard：问题为空 → 抛「问题不能为空」', () => cm.newCard({ question: '  ', answer: 'A' }), '问题不能为空');
  throwsMsg('newCard：答案为空 → 抛「答案不能为空」', () => cm.newCard({ question: 'Q', answer: '   ' }), '答案不能为空');
  throwsMsg('newCard：无参 → 抛「问题不能为空」', () => cm.newCard(), '问题不能为空');
  throwsMsg('newCard：缺问题且缺答案 → 先报问题', () => cm.newCard({}), '问题不能为空');
}

/* ══════════ [6] isMastered ══════════ */
ok('isMastered：interval=21 且 review → true', cm.isMastered({ interval: 21, state: 'review' }) === true);
ok('isMastered：interval=20 → false', cm.isMastered({ interval: 20, state: 'review' }) === false);
ok('isMastered：interval 字符串 "21" → true', cm.isMastered({ interval: '21', state: 'new' }) === true);
ok('isMastered：interval=100 但 suspended → false', cm.isMastered({ interval: 100, state: 'suspended' }) === false);
ok('isMastered：缺 interval → false', cm.isMastered({ state: 'review' }) === false);
ok('isMastered：null → false', cm.isMastered(null) === false);
ok('isMastered：interval=21.9 → true', cm.isMastered({ interval: 21.9, state: 'review' }) === true);
ok('isMastered：interval 非数字 → false', cm.isMastered({ interval: 'abc', state: 'review' }) === false);

console.log(`\n${pass} 通过，${fail} 失败`);
if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
process.exitCode = fail ? 1 : 0;
