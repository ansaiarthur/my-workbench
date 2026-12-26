/* 阶段 2：study/feynman.js 纯函数单测（费曼诊断归一化 / Prompt / 四档理解状态）
   运行：node assets/js/views/library/study/feynman.test.mjs
   feynman.js 零依赖，直接静态 import。 */
import {
  UNDERSTANDING_LEVELS, UNDERSTANDING_LABELS, UNDERSTANDING_NOTES,
  DIAGNOSIS_SCHEMA, normalizeDiagnosis, buildDiagnosisMessages
} from './feynman.js';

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

/* ── 四档理解状态：4 档 + 中文标签 + 说明 ── */
eq('四档顺序', [...UNDERSTANDING_LEVELS], ['unknown', 'partial', 'basic', 'transfer']);
eq('四档中文标签', UNDERSTANDING_LEVELS.map(k => UNDERSTANDING_LABELS[k]), ['尚未理解', '部分理解', '基本理解', '能够迁移']);
ok('每档都有说明', UNDERSTANDING_LEVELS.every(k => typeof UNDERSTANDING_NOTES[k] === 'string' && UNDERSTANDING_NOTES[k].length > 0));
ok('标签表冻结', Object.isFrozen(UNDERSTANDING_LABELS));
eq('schema 含 7 个字段', Object.keys(DIAGNOSIS_SCHEMA).sort(),
  ['correct', 'followUp', 'gap', 'goalMet', 'nextStep', 'understanding', 'understandingReason'].sort());

/* ── normalizeDiagnosis：模型输出不可信 ── */
{
  const full = normalizeDiagnosis({
    correct: ['a', 'b', 'c', 'd', 'e'], gap: 'g'.repeat(400), nextStep: 'n'.repeat(400),
    followUp: 'f'.repeat(400), understanding: 'transfer', understandingReason: 'r'.repeat(300), goalMet: true
  });
  eq('correct 最多 4 条', full.correct.length, 4);
  eq('gap 截 240', full.gap.length, 240);
  eq('nextStep 截 240', full.nextStep.length, 240);
  eq('followUp 截 240', full.followUp.length, 240);
  eq('understanding 合法保留', full.understanding, 'transfer');
  eq('understandingReason 截 200', full.understandingReason.length, 200);
  eq('goalMet true 保留', full.goalMet, true);

  const strCorrect = normalizeDiagnosis({ correct: '一条正确的部分', understanding: 'partial' });
  eq('correct 是字符串也收（转成 1 条数组）', strCorrect.correct, ['一条正确的部分']);

  const bad = normalizeDiagnosis({ understanding: 'mastered', goalMet: 'yes' });
  eq('非法 understanding → unknown（不瞎猜）', bad.understanding, 'unknown');
  eq('goalMet 非 true → false（不把字符串当 true）', bad.goalMet, false);
  eq('缺字段 → 空串/空数组', normalizeDiagnosis(null), {
    correct: [], gap: '', nextStep: '', followUp: '', understanding: 'unknown', understandingReason: '', goalMet: false
  });
  eq('数组里空值被过滤', normalizeDiagnosis({ correct: ['x', '', '  ', null] }).correct, ['x']);
}

/* ── buildDiagnosisMessages：首轮 / 第二轮 ── */
{
  const m1 = buildDiagnosisMessages({ question: 'Q1', goal: 'G1', answer: '我的解释', round: 0 });
  eq('首轮 2 条消息', m1.length, 2);
  const sys = m1[0].content, u1 = m1[1].content;
  ok('system：三段反馈格式', sys.includes('你理解正确的部分') && sys.includes('最重要的一个') && sys.includes('下一步引导'));
  ok('system：只指出一个盲区 / 不要一次列很多问题', sys.includes('一个') && sys.includes('不要一次列很多问题'));
  ok('system：四档状态说明', ['unknown', 'partial', 'basic', 'transfer', '尚未理解', '部分理解', '基本理解', '能够迁移'].every(x => sys.includes(x)));
  ok('system：不是绝对客观的能力测量', sys.includes('不是绝对客观的能力测量'));
  ok('首轮：含【读者解释】标记（mock 靠它识别）', u1.includes('【读者解释】') && u1.includes('我的解释'));
  ok('首轮：含问题与练习目标', u1.includes('Q1') && u1.includes('G1'));
  ok('首轮：不含【用户的解释】（与陪读评估区分）', !u1.includes('【用户的解释】'));

  const prev = { correct: ['c1'], gap: 'gap1', followUp: '为什么？' };
  const m2 = buildDiagnosisMessages({ question: 'Q1', goal: 'G1', answer: '重新解释', round: 1, previous: prev, followUp: '为什么？' });
  const u2 = m2[1].content;
  ok('第二轮：含【读者的重新解释】', u2.includes('【读者的重新解释】') && u2.includes('重新解释'));
  ok('第二轮：带上一轮 correct / gap / 追问', u2.includes('c1') && u2.includes('gap1') && u2.includes('为什么？'));
  ok('第二轮：要求重新判断是否达到目标', u2.includes('重新判断') && u2.includes('理解目标'));

  const ref = buildDiagnosisMessages({ question: 'Q', goal: 'G', answer: 'A', round: 0, reference: 'AI 的回答原文' });
  ok('带 reference：出现【参考解释】', ref[1].content.includes('【参考解释') && ref[1].content.includes('AI 的回答原文'));
  ok('带 reference：提示只用于对照', ref[1].content.includes('只用于对照'));
  ok('无 reference：没有【参考解释】', !u1.includes('【参考解释'));
}

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
