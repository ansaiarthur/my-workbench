/* 阶段 4 · recallAssess 单元测试（node 直接跑，零依赖）
   覆盖：评估 Prompt 的内容约束（语义不只看关键词 / 不确定要标记 / 五档 quality）+
         normalizeRecallAssessment 的宽容与保守兜底。 */
import assert from 'node:assert';
import {
  RECALL_ASSESS_SCHEMA, RECALL_QUALITY_LEVELS,
  buildRecallAssessMessages, normalizeRecallAssessment
} from './recallAssess.js';

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const card = () => ({
  id: 'c1',
  question: '为什么先尝试回忆再看答案更有效？',
  answer: '因为提取练习会加强记忆提取路径。',
  keyPoints: ['先尝试回忆', '再对照答案', '回忆越费力记得越牢'],
  concepts: ['提取练习'],
  type: 'mechanism'
});

test('五档 quality 常量完整', () => {
  assert.deepStrictEqual([...RECALL_QUALITY_LEVELS], ['again', 'partial', 'good', 'strong', 'transfer']);
});

test('buildRecallAssessMessages：system 明确「语义正确、措辞不同也算对」且「不确定要标」', () => {
  const msgs = buildRecallAssessMessages({ card: card(), answer: '先回忆，再看答案', hintsUsed: 0 });
  assert.strictEqual(msgs.length, 2);
  assert.strictEqual(msgs[0].role, 'system');
  assert.strictEqual(msgs[1].role, 'user');
  const sys = msgs[0].content;
  assert.ok(/语义正确但措辞不同/.test(sys), '必须允许语义正确措辞不同');
  assert.ok(/不要只做关键词匹配/.test(sys));
  assert.ok(/uncertain/.test(sys) && /不要武断判错/.test(sys));
  assert.ok(/again/.test(sys) && /partial/.test(sys) && /good/.test(sys) && /strong/.test(sys) && /transfer/.test(sys));
  assert.ok(/参考/.test(sys) && /不是绝对的能力测量/.test(sys));
});

test('buildRecallAssessMessages：user 包含问题 / 参考答案 / 关键要点 / 用户的回忆 / 提示使用', () => {
  const msgs = buildRecallAssessMessages({ card: card(), answer: '  我的回忆内容  ', hintsUsed: 2 });
  const u = msgs[1].content;
  assert.ok(u.includes('【问题】'));
  assert.ok(u.includes('为什么先尝试回忆再看答案更有效？'));
  assert.ok(u.includes('【参考答案】'));
  assert.ok(u.includes('因为提取练习会加强记忆提取路径。'));
  assert.ok(u.includes('【关键要点】'));
  assert.ok(u.includes('1. 先尝试回忆'));
  assert.ok(u.includes('3. 回忆越费力记得越牢'));
  assert.ok(u.includes('【用户的回忆】'));
  assert.ok(u.includes('我的回忆内容'));
  assert.ok(!u.includes('  我的回忆内容  '), '前后空白被 trim');
  assert.ok(u.includes('已看 2 级提示'));
  assert.ok(buildRecallAssessMessages({ card: card(), answer: 'x', hintsUsed: 0 })[1].content.includes('未看提示'));
});

test('buildRecallAssessMessages：无 keyPoints 也能用；空输入不抛错', () => {
  const msgs = buildRecallAssessMessages({ card: { question: 'Q', answer: 'A' }, answer: '' });
  assert.ok(msgs[1].content.includes('【关键要点】'));
  assert.ok(msgs[1].content.includes('没有单独列出'));
  assert.ok(msgs[1].content.includes('【用户的回忆】'));
  const empty = buildRecallAssessMessages();
  assert.strictEqual(empty.length, 2);
  assert.ok(empty[1].content.includes('【问题】'));
});

test('RECALL_ASSESS_SCHEMA 含 quality/covered/missed/note/uncertain/confidence', () => {
  for (const k of ['quality', 'covered', 'missed', 'note', 'uncertain', 'confidence']) {
    assert.ok(k in RECALL_ASSESS_SCHEMA, k);
  }
  assert.ok(Array.isArray(RECALL_ASSESS_SCHEMA.covered));
  assert.strictEqual(RECALL_ASSESS_SCHEMA.uncertain, false);
});

test('normalizeRecallAssessment：正常返回原样归一（数组截 4 条、note 300 字）', () => {
  const out = normalizeRecallAssessment({
    quality: 'good', covered: [' a ', 'b', '', null], missed: ['c'], note: ' 不错 ', uncertain: false, confidence: 'high'
  });
  assert.strictEqual(out.quality, 'good');
  assert.deepStrictEqual(out.covered, ['a', 'b']);
  assert.deepStrictEqual(out.missed, ['c']);
  assert.strictEqual(out.note, '不错');
  assert.strictEqual(out.uncertain, false);
  assert.strictEqual(out.confidence, 'high');
  const many = normalizeRecallAssessment({ quality: 'good', covered: ['1', '2', '3', '4', '5', '6'], note: 'x'.repeat(500) });
  assert.strictEqual(many.covered.length, 4);
  assert.strictEqual(many.note.length, 300);
});

test('normalizeRecallAssessment：quality 同义写法可接受', () => {
  assert.strictEqual(normalizeRecallAssessment({ quality: 'none' }).quality, 'again');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'wrong' }).quality, 'again');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'basic' }).quality, 'good');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'excellent' }).quality, 'strong');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'GOOD' }).quality, 'good');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'transfer' }).quality, 'transfer');
});

test('normalizeRecallAssessment：非法 quality → partial + uncertain（不武断判错）', () => {
  const a = normalizeRecallAssessment({ quality: '???' });
  assert.strictEqual(a.quality, 'partial');
  assert.strictEqual(a.uncertain, true);
  assert.strictEqual(a.confidence, 'low');
  assert.strictEqual(normalizeRecallAssessment(null).uncertain, true);
  assert.strictEqual(normalizeRecallAssessment('garbage').quality, 'partial');
  assert.strictEqual(normalizeRecallAssessment({}).uncertain, true);
});

test('normalizeRecallAssessment：uncertain=true 或 confidence=low → uncertain；缺省 confidence 有兜底', () => {
  assert.strictEqual(normalizeRecallAssessment({ quality: 'good', uncertain: true }).uncertain, true);
  assert.strictEqual(normalizeRecallAssessment({ quality: 'good', confidence: 'low' }).uncertain, true);
  assert.strictEqual(normalizeRecallAssessment({ quality: 'good', confidence: 'medium' }).uncertain, false);
  assert.strictEqual(normalizeRecallAssessment({ quality: 'good' }).confidence, 'medium');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'good', confidence: 'wat' }).confidence, 'medium');
  assert.strictEqual(normalizeRecallAssessment({ quality: 'good', uncertain: 'yes' }).uncertain, false, '只认 === true');
});

test('normalizeRecallAssessment：不修改入参', () => {
  const raw = { quality: 'good', covered: ['a'], missed: [], note: 'n', uncertain: false, confidence: 'high' };
  const copy = JSON.parse(JSON.stringify(raw));
  normalizeRecallAssessment(raw);
  assert.deepStrictEqual(raw, copy);
});

/* ---------- 执行 ---------- */
for (const [name, fn] of cases) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log(`\n通过 ${passed}/${cases.length} 个用例`);
if (passed !== cases.length) {
  console.error(`失败 ${cases.length - passed} 个`);
  process.exit(1);
}
