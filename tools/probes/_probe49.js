/* 探针 49：出题不考具体数字（用户 2026-12-05 反馈）
   验收点：① quality.js 判定准确（该丢的丢、好题不误判）
           ② 陪读出题：非数字题优先，数字题只在不够时补位
           ③ 卡片生成：数字题被剔除，dropped 正确返回
           ④ 全被过滤时给出可读错误
   需要 mock 提供两种场景：正常出题 / 全是数字题 */
import { looksNumericQuestion, splitNumericCards } from '../../assets/js/views/library/study/quality.js';
import { settings } from '../../assets/js/lib/settings.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  /* ① 判定准确 */
  const shouldDrop = [
    '标普500指数基金的年复合收益率为多少？',
    '作者建议把每月开支分成几份？',
    '书中提到的年化收益率是多少？',
    '指数基金的费率通常是多少？',
    '定投需要坚持几年才能看到效果？',
    '股市平均每年涨多少？'
  ];
  const shouldKeep = [
    '为什么说人性是不耐的？作者用什么实验说明？',
    '作者为什么主张分批投入，而不是一次性投完？',
    '「好记性不如烂笔头」在理财上对应哪个习惯？',
    '为什么指数基金适合长期定投？',
    '第 2 章提到的心态问题，作者给的解法是什么？'
  ];
  for (const q of shouldDrop) {
    check('该丢: ' + q.slice(0, 14), looksNumericQuestion(q).numeric === true, JSON.stringify(looksNumericQuestion(q)));
  }
  for (const q of shouldKeep) {
    check('该留: ' + q.slice(0, 14), looksNumericQuestion(q).numeric === false, JSON.stringify(looksNumericQuestion(q)));
  }

  /* ② splitNumericCards 分组正确 */
  const mixed = [
    { question: '为什么分批投入比一次投完好？' },
    { question: '年化收益率是多少？' },
    { question: '指数基金适合什么类型的投资者？' },
    { question: '作者建议分成几份？' }
  ];
  const { kept, dropped } = splitNumericCards(mixed);
  check('分组：保留 2 张', kept.length === 2, kept.length);
  check('分组：剔除 2 张', dropped.length === 2, dropped.length);
  check('保留的都是好题', kept.every(c => !looksNumericQuestion(c.question).numeric));
  check('剔除的都是数字题', dropped.every(c => looksNumericQuestion(c.question).numeric));

  /* ③ 边界：空输入不崩 */
  check('空数组不崩', splitNumericCards([]).kept.length === 0);
  check('null 不崩', splitNumericCards(null).kept.length === 0);
  check('空问题不算数字题', looksNumericQuestion('').numeric === false);
  check('undefined 不算数字题', looksNumericQuestion(undefined).numeric === false);

  /* ④ 陪读的「补位」策略：非数字题不够时用数字题补
     这里直接验证 normalizeQuestions 的行为（通过 startCompanion 不易控制输入，
     所以用真实 mock 场景做端到端，见 probe43/48 的回归） */
  log('注：补位策略在 companion.js 的 normalizeQuestions 内，端到端由 probe48 覆盖');

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
