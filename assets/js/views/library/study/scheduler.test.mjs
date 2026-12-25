/*
 * scheduler 单元测试：node 直接跑，不引入测试框架。
 * 为什么自带断言而不接框架：项目零依赖，多引一个包只为跑 20 行断言不划算。
 * 运行：node assets/js/views/library/study/scheduler.test.mjs
 */
import assert from 'node:assert';
import { schedule, GRADE, dueLabel } from './scheduler.js';

const DAY_MS = 86400000;
let passed = 0;
const cases = [];

function test(name, fn) {
  cases.push([name, fn]);
}

const baseCard = () => ({
  id: 'c1',
  ease: 2.5,
  interval: 0,
  reps: 0,
  lapses: 0,
  state: 'new',
  lastGrade: null,
  due: 0,
});

// ---------- 1. EASY 首次调度 ----------
test('grade=5 首次：interval=1、reps=1、ease 上升', () => {
  const now = 1700000000000;
  const out = schedule(baseCard(), GRADE.EASY, now);
  assert.strictEqual(out.interval, 1, '首次调度间隔必须是 1');
  assert.strictEqual(out.reps, 1);
  assert.ok(out.ease > 2.5, `EASY 应提升 ease，实际 ${out.ease}`);
  assert.strictEqual(out.ease, 2.6);
  assert.strictEqual(out.state, 'review');
  assert.strictEqual(out.lastGrade, 5);
  assert.strictEqual(out.due, now + DAY_MS, 'due 必须是 now + 1 天');
});

// ---------- 2. GOOD 连续三次：1 → 6 → round(6*ease) ----------
test('grade=4 连续三次：interval 依次 1 → 6 → round(6*ease)', () => {
  const now = 1700000000000;
  const c1 = schedule(baseCard(), GRADE.GOOD, now);
  assert.strictEqual(c1.interval, 1);
  assert.strictEqual(c1.reps, 1);

  const c2 = schedule(c1, GRADE.GOOD, now);
  assert.strictEqual(c2.interval, 6, '第二次答对固定 6 天');
  assert.strictEqual(c2.reps, 2);

  const c3 = schedule(c2, GRADE.GOOD, now);
  const expected = Math.round(6 * c3.ease);
  assert.strictEqual(c3.interval, expected, `第三次应为 round(6*ease)=${expected}`);
  assert.strictEqual(c3.interval, 15, 'GOOD 不改变 ease，6*2.5=15');
  assert.strictEqual(c3.reps, 3);
  assert.strictEqual(c3.state, 'review');
});

// ---------- 3. AGAIN 重置 ----------
test('grade=0：reps 归零、lapses+1、interval=1、state=learning', () => {
  const now = 1700000000000;
  const mature = {
    ...baseCard(),
    ease: 2.5,
    interval: 30,
    reps: 5,
    lapses: 2,
    state: 'review',
  };
  const out = schedule(mature, GRADE.AGAIN, now);
  assert.strictEqual(out.reps, 0, '答错后连续答对次数必须归零');
  assert.strictEqual(out.interval, 1, '答错后间隔重置为 1 天');
  assert.strictEqual(out.lapses, 3, '遗忘次数必须 +1');
  assert.strictEqual(out.state, 'learning');
  assert.strictEqual(out.lastGrade, 0);
  assert.strictEqual(out.due, now + DAY_MS);
});

// ---------- 4. ease 下限 1.3 ----------
test('ease 连续被扣分后不低于 1.3', () => {
  let card = baseCard();
  const seen = [];
  for (let i = 0; i < 10; i++) {
    card = schedule(card, GRADE.AGAIN, 1700000000000);
    seen.push(card.ease);
    assert.ok(card.ease >= 1.3, `第 ${i + 1} 次后 ease=${card.ease} 跌破 1.3`);
  }
  assert.strictEqual(card.ease, 1.3, `反复答错应收敛到 1.3，实际 ${card.ease}`);
  // 前两次应仍在下行区间，说明确实是钳制而不是一直停在初始值
  assert.ok(seen[0] < 2.5, '第一次答错应扣 ease');
});

// ---------- 5. grade 越界与非整数钳制 ----------
test('grade 越界/非整数被钳到 [0,5] 整数', () => {
  const now = 1700000000000;
  const c = baseCard();

  const high = schedule(c, 7, now);
  assert.strictEqual(high.lastGrade, 5, '7 应钳到 5');

  const low = schedule(c, -1, now);
  assert.strictEqual(low.lastGrade, 0, '-1 应钳到 0');
  assert.strictEqual(low.state, 'learning', '钳到 0 后应走答错分支');

  const frac = schedule(c, 2.5, now);
  assert.strictEqual(frac.lastGrade, 3, '2.5 应四舍五入为 3');
  assert.strictEqual(frac.state, 'review', '钳到 3 后应走答对分支');

  const nan = schedule(c, NaN, now);
  assert.strictEqual(nan.lastGrade, 0, 'NaN 应按 0 处理');

  const undef = schedule(c, undefined, now);
  assert.strictEqual(undef.lastGrade, 0, 'undefined 应按 0 处理');

  const str = schedule(c, '5', now);
  assert.strictEqual(str.lastGrade, 5, '数字字符串也应被接受');
});

// ---------- 6. 不修改入参 ----------
test('schedule 不修改入参对象', () => {
  const now = 1700000000000;
  const card = baseCard();
  const snapshot = { ...card };

  schedule(card, GRADE.EASY, now);
  schedule(card, GRADE.AGAIN, now);

  assert.deepStrictEqual(card, snapshot, '入参对象字段被修改了');
  assert.strictEqual(card.ease, 2.5);
  assert.strictEqual(card.interval, 0);
  assert.strictEqual(card.reps, 0);
  assert.strictEqual(card.lapses, 0);
  assert.strictEqual(card.state, 'new');
  assert.strictEqual(card.lastGrade, null);
  assert.strictEqual(card.due, 0);

  // 返回的必须是新对象，而不是同一个引用
  const out = schedule(card, GRADE.GOOD, now);
  assert.notStrictEqual(out, card, '返回值不能是入参本身');
  assert.strictEqual(out.id, 'c1', '原有字段应被保留');
});

// ---------- 7. dueLabel 三种输出 ----------
test('dueLabel 返回 今天 / 明天 / N 天后', () => {
  // 用本地时间构造基准，避免跨时区把自然日算歪
  const now = new Date(2026, 11, 4, 10, 0, 0).getTime();

  assert.strictEqual(dueLabel(now, now), '今天', '同一时刻应为今天');
  assert.strictEqual(dueLabel(now + 3 * 3600 * 1000, now), '今天', '同日晚些时候仍是今天');
  assert.strictEqual(dueLabel(now - 5 * DAY_MS, now), '今天', '已过期的卡片归入今天');

  assert.strictEqual(dueLabel(now + DAY_MS, now), '明天');
  assert.strictEqual(dueLabel(now + 2 * DAY_MS, now), '2 天后');
  assert.strictEqual(dueLabel(now + 15 * DAY_MS, now), '15 天后');

  // 跨自然日：今晚 23 点 vs 明早 1 点，虽然只差 2 小时，但应显示明天
  const lateNight = new Date(2026, 11, 4, 23, 0, 0).getTime();
  const nextMorning = new Date(2026, 11, 5, 1, 0, 0).getTime();
  assert.strictEqual(dueLabel(nextMorning, lateNight), '明天', '应按自然日而非毫秒差判断');

  // schedule 产出的 due 喂给 dueLabel 应能对上
  const card = schedule(baseCard(), GRADE.GOOD, now);
  assert.strictEqual(dueLabel(card.due, now), '明天');
});

// ---------- 附加：缺字段默认值 ----------
test('card 缺字段时使用默认值', () => {
  const now = 1700000000000;
  const out = schedule({}, GRADE.GOOD, now);
  assert.strictEqual(out.ease, 2.5);
  assert.strictEqual(out.interval, 1);
  assert.strictEqual(out.reps, 1);
  assert.strictEqual(out.lapses, 0);
  assert.strictEqual(out.state, 'review');

  // null / 空串不能把 ease 打成 0（Number(null) === 0 是常见坑）
  const nullish = schedule({ ease: null, interval: null, reps: null, lapses: null }, GRADE.GOOD, now);
  assert.strictEqual(nullish.ease, 2.5, 'ease 为 null 时应回退到 2.5');
  assert.strictEqual(nullish.interval, 1);
  assert.strictEqual(nullish.reps, 1);
  assert.strictEqual(nullish.lapses, 0);

  // 完全无参也要能跑通，不抛异常
  const noArg = schedule(undefined, undefined, now);
  assert.strictEqual(noArg.interval, 1);
  assert.strictEqual(noArg.state, 'learning');
});

// ---------- 附加：interval 永不为 0 ----------
test('任何分支下 interval 都是 >=1 的整数，due 一定晚于 now', () => {
  const now = 1700000000000;
  const inputs = [
    baseCard(),
    { ...baseCard(), interval: 0, reps: 0 },
    { ...baseCard(), interval: 0, reps: 1 },
    { ...baseCard(), interval: 0.4, reps: 3, ease: 1.3 },
    { ...baseCard(), interval: -5, reps: 9 },
    { ...baseCard(), interval: 'abc', reps: 4 },
    { ...baseCard(), interval: 1, reps: 3, ease: 1.3 },
    {},
  ];
  for (const card of inputs) {
    for (const g of [0, 1, 2, 3, 4, 5]) {
      const out = schedule(card, g, now);
      assert.ok(Number.isInteger(out.interval), `interval 必须是整数，实际 ${out.interval}`);
      assert.ok(out.interval >= 1, `interval 必须 >=1，实际 ${out.interval}（grade=${g}）`);
      assert.ok(out.due > now, `due 必须晚于 now，实际 ${out.due - now}ms（grade=${g}）`);
      assert.strictEqual(out.due, now + out.interval * DAY_MS);
    }
  }
  // 首次调度（reps=0, interval=0）走答对分支，必须落在 interval=1
  const first = schedule({ ease: 2.5, interval: 0, reps: 0, lapses: 0 }, GRADE.GOOD, now);
  assert.strictEqual(first.interval, 1, '首次调度绝不能出现 interval=0');
  assert.strictEqual(first.due, now + DAY_MS);
});

// ---------- 附加：ease 不设上限 ----------
test('ease 无上限，可一直上升', () => {
  let card = baseCard();
  for (let i = 0; i < 5; i++) card = schedule(card, GRADE.EASY, 1700000000000);
  assert.ok(card.ease > 2.5, '连续 EASY 应持续提升 ease');
  // 浮点累加会有 1e-16 级误差，用容差比较而不是严格相等
  assert.ok(Math.abs(card.ease - 3.0) < 1e-9, `5 次 EASY 后应约等于 3.0，实际 ${card.ease}`);
});

// ---------- 附加：GRADE 常量 ----------
test('GRADE 常量映射符合契约', () => {
  assert.deepStrictEqual(GRADE, { AGAIN: 0, HARD: 2, GOOD: 4, EASY: 5 });
});

// ---------- 阶段 5.1 补充：边界条件 ----------
test('HARD(2) 属于答错分支：reps 归零、lapses+1、ease 扣 0.32', () => {
  const now = 1700000000000;
  const out = schedule({ ...baseCard(), reps: 4, interval: 12, lapses: 1, ease: 2.5 }, GRADE.HARD, now);
  assert.strictEqual(out.lastGrade, 2);
  assert.strictEqual(out.reps, 0);
  assert.strictEqual(out.interval, 1);
  assert.strictEqual(out.lapses, 2);
  assert.strictEqual(out.state, 'learning');
  assert.ok(Math.abs(out.ease - 2.18) < 1e-9, `HARD 后 ease 应为 2.18，实际 ${out.ease}`);
  assert.strictEqual(out.due, now + DAY_MS);
});

test('grade=3 属于答对分支：reps+1、state=review、ease 扣 0.14', () => {
  const now = 1700000000000;
  const out = schedule({ ...baseCard(), reps: 0, interval: 0 }, 3, now);
  assert.strictEqual(out.state, 'review');
  assert.strictEqual(out.reps, 1);
  assert.strictEqual(out.interval, 1);
  assert.ok(Math.abs(out.ease - 2.36) < 1e-9, `grade=3 后 ease 应为 2.36，实际 ${out.ease}`);
  const out2 = schedule(out, 3, now);
  assert.strictEqual(out2.interval, 6, '第二次答对固定 6 天');
  assert.strictEqual(out2.reps, 2);
});

test('答错后重新答对：reps 从 0 重新累计，间隔 1 → 6 → round(6*ease)', () => {
  const now = 1700000000000;
  let c = schedule({ ...baseCard(), reps: 5, interval: 30, ease: 2.5 }, GRADE.AGAIN, now);
  assert.strictEqual(c.reps, 0);
  assert.strictEqual(c.state, 'learning');
  c = schedule(c, GRADE.GOOD, now);
  assert.strictEqual(c.reps, 1);
  assert.strictEqual(c.interval, 1);
  assert.strictEqual(c.state, 'review');
  c = schedule(c, GRADE.GOOD, now);
  assert.strictEqual(c.reps, 2);
  assert.strictEqual(c.interval, 6);
  c = schedule(c, GRADE.GOOD, now);
  assert.strictEqual(c.reps, 3);
  assert.strictEqual(c.interval, Math.round(6 * c.ease));
});

test('interval 取整与非有限/负数兜底（始终 >= 1 的整数）', () => {
  const now = 1700000000000;
  assert.strictEqual(schedule({ ...baseCard(), reps: 2, interval: 3, ease: 1.3 }, GRADE.GOOD, now).interval, 4, 'round(3*1.3)=4');
  assert.strictEqual(schedule({ ...baseCard(), reps: 2, interval: 1, ease: 1.3 }, GRADE.GOOD, now).interval, 1);
  assert.strictEqual(schedule({ ...baseCard(), reps: 4, interval: 'abc', ease: 2.5 }, GRADE.GOOD, now).interval, 1, '非数字 interval 按 0 → 钳到 1');
  assert.strictEqual(schedule({ ...baseCard(), reps: 4, interval: Infinity, ease: 2.5 }, GRADE.GOOD, now).interval, 1);
  assert.strictEqual(schedule({ ...baseCard(), reps: 4, interval: -8, ease: 2.5 }, GRADE.GOOD, now).interval, 1);
  const huge = schedule({ ...baseCard(), reps: 5, interval: 1e6, ease: 2.5 }, GRADE.GOOD, now);
  assert.strictEqual(huge.interval, 2500000);
  assert.strictEqual(huge.due, now + 2500000 * DAY_MS);
  assert.ok(Number.isFinite(huge.due));
});

test('ease 非有限回退 2.5；ease=0 被 MIN_EASE 1.3 兜底；负 reps/lapses 压到 0', () => {
  const now = 1700000000000;
  assert.strictEqual(schedule({ ...baseCard(), ease: 'abc' }, GRADE.GOOD, now).ease, 2.5);
  assert.strictEqual(schedule({ ...baseCard(), ease: Infinity }, GRADE.GOOD, now).ease, 2.5);
  assert.strictEqual(schedule({ ...baseCard(), ease: 0 }, GRADE.GOOD, now).ease, 1.3);
  assert.strictEqual(schedule({ ...baseCard(), ease: 0 }, GRADE.EASY, now).ease, 1.3);
  assert.strictEqual(schedule({ ...baseCard(), ease: 0 }, GRADE.AGAIN, now).ease, 1.3);
  const neg = schedule({ ...baseCard(), reps: -4, lapses: -2 }, GRADE.GOOD, now);
  assert.strictEqual(neg.reps, 1);
  assert.strictEqual(neg.lapses, 0);
});

test('now 非法（NaN / 字符串 / undefined / Infinity）回退 Date.now()', () => {
  for (const bad of [NaN, 'abc', undefined, Infinity]) {
    const before = Date.now();
    const out = schedule(baseCard(), GRADE.GOOD, bad);
    const after = Date.now();
    assert.ok(out.due >= before + DAY_MS && out.due <= after + DAY_MS, `due 应基于当前时间，实际 ${out.due}`);
  }
});

test('非对象 card 也能安全调度（默认值）', () => {
  const now = 1700000000000;
  for (const bad of [null, 'card', 42, true]) {
    const out = schedule(bad, GRADE.GOOD, now);
    assert.strictEqual(out.ease, 2.5);
    assert.strictEqual(out.interval, 1);
    assert.strictEqual(out.reps, 1);
    assert.strictEqual(out.state, 'review');
  }
});

test('dueLabel 跨月/跨年/闰年按自然日计算', () => {
  const dec31 = new Date(2026, 11, 31, 23, 0, 0).getTime();
  const jan1 = new Date(2027, 0, 1, 1, 0, 0).getTime();
  assert.strictEqual(dueLabel(jan1, dec31), '明天', '跨年 12/31 23:00 → 1/1 01:00 是明天');
  const feb28 = new Date(2024, 1, 28, 22, 0, 0).getTime();
  const feb29 = new Date(2024, 1, 29, 1, 0, 0).getTime();
  assert.strictEqual(dueLabel(feb29, feb28), '明天', '闰年 2/28 → 2/29 是明天');
  const mar1 = new Date(2024, 2, 1, 1, 0, 0).getTime();
  assert.strictEqual(dueLabel(mar1, feb29), '明天', '闰年 2/29 → 3/1 是明天');
  assert.strictEqual(dueLabel(new Date(2027, 0, 3, 12, 0, 0).getTime(), dec31), '3 天后');
});

test('dueLabel 非法输入兜底：非法 due → 今天；非法 now 回退当前时间；数字字符串可接受', () => {
  const now = new Date(2026, 11, 4, 10, 0, 0).getTime();
  assert.strictEqual(dueLabel(undefined, now), '今天');
  assert.strictEqual(dueLabel('abc', now), '今天');
  assert.strictEqual(dueLabel(NaN, now), '今天');
  assert.strictEqual(dueLabel('abc', 'abc'), '今天');
  assert.strictEqual(dueLabel(Date.now() + 2 * DAY_MS, 'abc'), '2 天后', '非法 now 回退 Date.now()');
  assert.strictEqual(dueLabel(String(now + 2 * DAY_MS), now), '2 天后', '数字字符串 due 也可读');
});

// ---------- 执行 ----------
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
