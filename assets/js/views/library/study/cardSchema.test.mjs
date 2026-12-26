/* 阶段 3：study/cardSchema.js 纯函数单测 + cardManage 新字段（类型 / 来源 / 关联结构 / 重要程度）
   运行：node assets/js/views/library/study/cardSchema.test.mjs
   cardSchema.js 零依赖；cardManage 用 registerHooks 只替换 ui.js 的 uid。 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL[${name}]\n  got =${g}\n  want=${w}`); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log(`FAIL[${name}]` + (extra !== undefined ? `\n  ${extra}` : '')); }
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_PATH = path.resolve(HERE, '../../../lib/ui.js');
const MOCK_UI = `export const uid = () => 'uid-' + (++globalThis.__uidN);`;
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

const CS = await import(pathToFileURL(path.join(HERE, 'cardSchema.js')).href);
const CM = await import(pathToFileURL(path.join(HERE, 'cardManage.js')).href);
const {
  CARD_TYPES, CARD_TYPE_LABELS, CARD_TYPE_NOTES,
  SOURCE_KINDS, SOURCE_KIND_LABELS,
  normalizeCardType, normalizeSourceKind, cardTypeOf, sourceKindOf, conceptsOf, cardMetaOf, normalizeCardExtras
} = CS;

/* ══════════ 1. 类型 / 来源常量 ══════════ */
eq('三种卡片类型', [...CARD_TYPES], ['concept', 'mechanism', 'application']);
eq('类型中文名', CARD_TYPES.map(t => CARD_TYPE_LABELS[t]), ['概念理解卡', '原理机制卡', '应用迁移卡']);
ok('每类有说明', CARD_TYPES.every(t => typeof CARD_TYPE_NOTES[t] === 'string' && CARD_TYPE_NOTES[t].length > 0));
eq('来源类别四档（含来源未验证）', [...SOURCE_KINDS], ['book', 'ai', 'user', 'unknown']);
eq('来源中文名', SOURCE_KINDS.map(k => SOURCE_KIND_LABELS[k]), ['书本知识', 'AI 延伸讨论', '用户个人理解', '来源未验证']);
ok('常量冻结', Object.isFrozen(CARD_TYPES) && Object.isFrozen(SOURCE_KINDS));

/* ══════════ 2. 读取默认值（旧卡兼容，不改旧记录） ══════════ */
eq('normalizeCardType 合法保留', normalizeCardType('mechanism'), 'mechanism');
eq('normalizeCardType 非法 → concept', normalizeCardType('weird'), 'concept');
eq('normalizeCardType 缺省 → concept', normalizeCardType(undefined), 'concept');
eq('normalizeSourceKind 合法保留', normalizeSourceKind('user'), 'user');
eq('normalizeSourceKind 非法 → fallback（默认 unknown）', normalizeSourceKind('weird'), 'unknown');
eq('normalizeSourceKind 非法 → 给定 fallback', normalizeSourceKind('weird', 'book'), 'book');

eq('旧卡无 type → concept', cardTypeOf({ question: 'q' }), 'concept');
eq('旧卡有 type → 用它', cardTypeOf({ type: 'application' }), 'application');
eq('旧卡无 sourceKind 但有 excerpt → book', sourceKindOf({ excerpt: '原文一句' }), 'book');
eq('旧卡无 sourceKind 无 excerpt → unknown（不冒充书籍原文）', sourceKindOf({ question: 'q' }), 'unknown');
eq('旧卡 sourceKind 合法 → 保留', sourceKindOf({ sourceKind: 'ai', excerpt: 'x' }), 'ai');
eq('旧卡 sourceKind 非法 → 按 excerpt 推断', sourceKindOf({ sourceKind: 'x', excerpt: 'x' }), 'book');

eq('conceptsOf 清洗 trim/空值', conceptsOf({ concepts: [' 概念甲 ', '', null, '概念乙'] }), ['概念甲', '概念乙']);
eq('conceptsOf 非数组 → []', conceptsOf({ concepts: '概念甲' }), []);

{
  const m = cardMetaOf({ type: 'mechanism', sourceKind: 'ai', concepts: ['甲'], example: '例', counterfactual: '反' });
  eq('cardMetaOf 标签与结构', m, {
    type: 'mechanism', typeLabel: '原理机制卡', sourceKind: 'ai', sourceLabel: 'AI 延伸讨论',
    concepts: ['甲'], example: '例', counterfactual: '反'
  });
  const old = cardMetaOf({ question: '旧卡', excerpt: '原文' });
  eq('cardMetaOf 旧卡默认', [old.type, old.typeLabel, old.sourceKind, old.sourceLabel, old.concepts, old.example, old.counterfactual],
    ['concept', '概念理解卡', 'book', '书本知识', [], '', '']);
  ok('cardMetaOf(null) 不抛错', cardMetaOf(null).type === 'concept');
}

/* ══════════ 3. normalizeCardExtras（生成新卡时的模型输出归一化） ══════════ */
{
  const x = normalizeCardExtras({
    type: 'application', concepts: [' a ', '', 'b'], example: ' e ', counterfactual: 'c'.repeat(500)
  });
  eq('extras: type 保留', x.type, 'application');
  eq('extras: concepts 清洗', x.concepts, ['a', 'b']);
  eq('extras: example trim', x.example, 'e');
  eq('extras: counterfactual 截 300', x.counterfactual.length, 300);
  eq('extras: 空输入默认', normalizeCardExtras(null), { type: 'concept', concepts: [], example: '', counterfactual: '' });
  const many = normalizeCardExtras({ concepts: Array.from({ length: 9 }, (_, i) => 'c' + i) });
  eq('extras: concepts 最多 6', many.concepts.length, 6);
  eq('extras: 非法 type → concept', normalizeCardExtras({ type: 'nope' }).type, 'concept');
}

/* ══════════ 4. cardManage.newCard / applyEdit 新字段（调度字段不动） ══════════ */
{
  const c = CM.newCard({
    bookId: 'b1', question: 'Q', answer: 'A', type: 'application', sourceKind: 'ai',
    concepts: ['甲', '乙'], example: '例子', counterfactual: '反过来？', importance: true
  });
  eq('newCard: 类型/来源/结构/重点写入', [c.type, c.sourceKind, c.concepts, c.example, c.counterfactual, c.importance],
    ['application', 'ai', ['甲', '乙'], '例子', '反过来？', 1]);
  eq('newCard: 默认值（concept / user / 空结构 / importance 0）',
    (() => { const d = CM.newCard({ bookId: 'b', question: 'Q', answer: 'A' });
      return [d.type, d.sourceKind, d.concepts, d.example, d.counterfactual, d.importance]; })(),
    ['concept', 'user', [], '', '', 0]);
  eq('newCard: 调度字段默认不变', [c.state, c.interval, c.reps, c.lapses, c.ease, c.due === c.createdAt], ['new', 0, 0, 0, 2.5, true]);

  const old = { id: 'c1', bookId: 'b1', question: '旧Q', answer: '旧A', keyPoints: [], excerpt: '原文',
    createdAt: 1, due: 5000, interval: 6, ease: 2.4, reps: 2, lapses: 1, state: 'review', lastGrade: 4, generatedBy: 'ai' };
  const next = CM.applyEdit(old, {
    question: '新Q', type: 'mechanism', sourceKind: 'book', concepts: ['甲'], example: '例', counterfactual: '反', importance: 1
  });
  eq('applyEdit: 新字段写入', [next.type, next.sourceKind, next.concepts, next.example, next.counterfactual, next.importance],
    ['mechanism', 'book', ['甲'], '例', '反', 1]);
  eq('applyEdit: 调度字段不变', [next.id, next.due, next.interval, next.ease, next.reps, next.lapses, next.state, next.lastGrade, next.createdAt],
    ['c1', 5000, 6, 2.4, 2, 1, 'review', 4, 1]);
  ok('applyEdit: 不改入参', old.type === undefined && old.question === '旧Q');

  const invalid = CM.applyEdit(old, { type: 'bogus', sourceKind: 'bogus' });
  eq('applyEdit: 非法 type → concept / 非法 sourceKind → unknown', [invalid.type, invalid.sourceKind], ['concept', 'unknown']);
  const untouched = CM.applyEdit(old, { question: '只改问题' });
  ok('applyEdit: 旧卡没传新字段 → 不凭空写入（旧数据不动）',
    untouched.type === undefined && untouched.sourceKind === undefined && untouched.concepts === undefined);
  eq('旧卡读取默认（cardTypeOf/sourceKindOf）', [cardTypeOf(untouched), sourceKindOf(untouched)], ['concept', 'book']);
}

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
