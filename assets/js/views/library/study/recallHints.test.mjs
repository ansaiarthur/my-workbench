/* 阶段 4 · recallHints 单元测试（node 直接跑，零依赖）
   逐级提示：方向 → 结构 → 关键词；低级别提示不能把完整答案直接给出来。 */
import assert from 'node:assert';
import { buildRecallHints, shownHintCount, hintButtonLabel } from './recallHints.js';

let passed = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const card = () => ({
  id: 'h1', type: 'mechanism',
  question: '为什么按周分配开支能避免月初花光？',
  answer: '因为按周分配会强迫支出节奏跟收入节奏对齐，不会一开始就把整月的钱用完。',
  keyPoints: ['分批管理', '支出节奏对齐收入节奏'],
  concepts: ['支出节奏', '收入节奏'],
  excerpt: '每周分配一份，强迫自己的支出节奏跟收入节奏对齐。',
  example: '把时间预算也分批安排',
  counterfactual: '如果一次性把整月的钱都留在手里，会怎样？'
});

test('buildRecallHints：返回 1–3 条字符串，非空；不会抛出', () => {
  const hints = buildRecallHints(card());
  assert.ok(Array.isArray(hints));
  assert.ok(hints.length >= 1 && hints.length <= 3);
  for (const h of hints) assert.ok(typeof h === 'string' && h.trim().length > 0);
  assert.deepStrictEqual(buildRecallHints(null), ['这是一张「概念理解卡」——用自己的语言解释一个概念，区分相近概念。']);
});

test('第 1 级提示给方向（关联概念），不包含完整答案', () => {
  const hints = buildRecallHints(card());
  assert.ok(hints[0].includes('支出节奏'));
  assert.ok(!hints[0].includes('因为按周分配会强迫支出节奏跟收入节奏对齐，不会一开始就把整月的钱用完。'));
  assert.ok(hints[0].length < card().answer.length);
});

test('第 2 级给结构：要点条数 + 第一条开头（不是完整要点）', () => {
  const hints = buildRecallHints(card());
  assert.ok(hints[1].includes('共 2 条'));
  assert.ok(hints[1].includes('分批'));
  assert.ok(!hints[1].includes('支出节奏对齐收入节奏'), '第二条完整要点不应直接出现在结构提示里');
});

test('第 3 级给关键词骨架，仍不含完整答案', () => {
  const hints = buildRecallHints(card());
  assert.ok(hints[2].includes('关键词'));
  assert.ok(hints[2].includes('分批管理'));
  assert.ok(!hints.some(h => h.includes(card().answer)), '任何一级提示都不应直接给完整答案');
});

test('没有 concepts 时用 excerpt 语境 / 类型方向兜底', () => {
  const c = { ...card(), concepts: [] };
  assert.ok(buildRecallHints(c)[0].includes('原文的语境'));
  const c2 = { ...c, excerpt: '' };
  assert.ok(buildRecallHints(c2)[0].includes('原理机制卡'));
});

test('没有 keyPoints 时用答案开头做提示；不会出现 undefined / 空提示', () => {
  const c = { question: 'Q', answer: '这是一个很长的参考答案，用来检查提示的开头是不是截断了。', type: 'concept' };
  const hints = buildRecallHints(c);
  assert.ok(hints.length >= 2);
  assert.ok(hints[1].includes('参考答案的开头'));
  assert.ok(!hints.join(' ').includes('undefined'));
  assert.ok(!hints.join(' ').includes('…undefined'));
});

test('shownHintCount / hintButtonLabel：钳制与文案', () => {
  assert.strictEqual(shownHintCount(0, 3), 0);
  assert.strictEqual(shownHintCount(2, 3), 2);
  assert.strictEqual(shownHintCount(99, 3), 3);
  assert.strictEqual(shownHintCount(-1, 3), 0);
  assert.strictEqual(shownHintCount(1, 0), 0);
  assert.strictEqual(hintButtonLabel(0, 3), '看一点提示（1/3）');
  assert.strictEqual(hintButtonLabel(1, 3), '看一点提示（2/3）');
  assert.strictEqual(hintButtonLabel(3, 3), '没有更多提示了');
  assert.strictEqual(hintButtonLabel(5, 3), '没有更多提示了');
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
