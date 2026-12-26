/* 阶段 4 · elaboration 三类引导单元测试（node 直接跑，零依赖）
   验收：三种角度齐全；按卡片类型选优先；只在成功回忆后才给；一次只问一个。 */
import assert from 'node:assert';
import {
  ELABORATION_KINDS, ELABORATION_LABELS, ELABORATION_NOTES,
  elaborationQuestion, elaborationCandidates, pickElaboration, nextElaborationKind
} from './elaboration.js';

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const base = (over = {}) => ({
  id: 'e1', type: 'concept',
  question: 'Q', answer: 'A',
  concepts: ['延迟满足', '即时满足'],
  example: '熬夜刷手机 vs 早睡',
  counterfactual: '如果分糖实验改成当场就能吃，会怎样？',
  ...over
});

test('三类引导齐全（现象 / 已有知识关系 / 反事实推演）', () => {
  assert.deepStrictEqual([...ELABORATION_KINDS], ['phenomenon', 'connection', 'counterfactual']);
  assert.strictEqual(ELABORATION_LABELS.phenomenon, '解释现象');
  assert.strictEqual(ELABORATION_LABELS.connection, '已有知识的关系');
  assert.strictEqual(ELABORATION_LABELS.counterfactual, '反事实推演');
  for (const k of ELABORATION_KINDS) assert.ok(ELABORATION_NOTES[k]);
});

test('elaborationCandidates：三种各一个，问题都非空字符串', () => {
  const list = elaborationCandidates(base());
  assert.strictEqual(list.length, 3);
  assert.deepStrictEqual(list.map(x => x.kind), [...ELABORATION_KINDS]);
  for (const x of list) {
    assert.ok(x.label && typeof x.question === 'string' && x.question.length > 3);
  }
});

test('问题利用卡片已有字段：concepts / counterfactual', () => {
  assert.ok(elaborationQuestion(base(), 'connection').includes('延迟满足'));
  assert.strictEqual(elaborationQuestion(base(), 'counterfactual'), '如果分糖实验改成当场就能吃，会怎样？');
  assert.ok(elaborationQuestion(base(), 'phenomenon').includes('现象'));
  const bare = { type: 'concept', concepts: [], counterfactual: '' };
  assert.ok(elaborationQuestion(bare, 'connection').length > 3);
  assert.ok(elaborationQuestion(bare, 'counterfactual').includes('反过来'));
});

test('pickElaboration：想不起 / 想起一部分 → null（不叠加追问）', () => {
  assert.strictEqual(pickElaboration(base(), { outcome: 'again' }), null);
  assert.strictEqual(pickElaboration(base(), { outcome: 'partial' }), null);
  assert.strictEqual(pickElaboration(base(), {}), null);
});

test('pickElaboration：成功才给一个对象（不是数组），带 kind/label/question', () => {
  for (const o of ['good', 'strong', 'transfer']) {
    const e = pickElaboration(base(), { outcome: o });
    assert.ok(e && typeof e === 'object' && !Array.isArray(e));
    assert.ok(ELABORATION_KINDS.includes(e.kind));
    assert.strictEqual(e.label, ELABORATION_LABELS[e.kind]);
    assert.ok(typeof e.question === 'string' && e.question.length > 3);
  }
});

test('按卡片类型优先：概念 → 现象；机制 → 反事实；应用 → 关系', () => {
  assert.strictEqual(pickElaboration(base({ type: 'concept' }), { outcome: 'good' }).kind, 'phenomenon');
  assert.strictEqual(pickElaboration(base({ type: 'mechanism' }), { outcome: 'good' }).kind, 'counterfactual');
  assert.strictEqual(pickElaboration(base({ type: 'application' }), { outcome: 'good' }).kind, 'connection');
  assert.strictEqual(pickElaboration(base({ type: 'unknown-type' }), { outcome: 'good' }).kind, 'phenomenon', '旧卡缺 type → concept 优先');
});

test('seed 轮换先问哪一种，但一次始终只问一个', () => {
  const a = pickElaboration(base(), { outcome: 'good', seed: 0 });
  const b = pickElaboration(base(), { outcome: 'good', seed: 1 });
  const c = pickElaboration(base(), { outcome: 'good', seed: 2 });
  assert.strictEqual(new Set([a.kind, b.kind, c.kind]).size, 3);
  assert.strictEqual(pickElaboration(base(), { outcome: 'good', seed: 3 }).kind, a.kind, '循环');
  const e = pickElaboration(base(), { outcome: 'good', seed: 0 });
  assert.ok(!Array.isArray(e));
});

test('nextElaborationKind：按卡片类型的优先顺序循环换角度', () => {
  assert.strictEqual(nextElaborationKind(base({ type: 'concept' }), 'phenomenon'), 'connection');
  assert.strictEqual(nextElaborationKind(base({ type: 'concept' }), 'connection'), 'counterfactual');
  assert.strictEqual(nextElaborationKind(base({ type: 'concept' }), 'counterfactual'), 'phenomenon');
  assert.strictEqual(nextElaborationKind(base({ type: 'mechanism' }), 'counterfactual'), 'phenomenon');
  assert.strictEqual(nextElaborationKind(base({ type: 'application' }), 'connection'), 'counterfactual');
});

test('同一次不会同时给出三个问题：pickElaboration 只返回一个 question', () => {
  const e = pickElaboration(base(), { outcome: 'strong' });
  const others = elaborationCandidates(base()).filter(x => x.kind !== e.kind).map(x => x.question);
  assert.ok(!others.includes(e.question));
  assert.strictEqual(typeof e.question, 'string');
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
