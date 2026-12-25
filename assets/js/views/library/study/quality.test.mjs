/* 阶段 5 · 任务 5.1：study/quality.js 单测（「考具体数字」判定 + 批量分流）
   运行：node assets/js/views/library/study/quality.test.mjs
   覆盖：财务/统计数字词、询问数量疑问词、裸数值、章节引用不误判、空值、splitNumericCards 保序分流。 */
import { looksNumericQuestion, splitNumericCards } from './quality.js';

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

/* [1] 数字词 */
for (const w of ['收益率', '年化', '复合收益', '涨幅', '跌幅', '利率', '市盈率', '净值', '占比', '百分比', '百分点', '比例', '费率', '佣金', '手续费']) {
  const r = looksNumericQuestion(`这只基金的${w}怎么理解？`);
  ok(`数字词「${w}」→ numeric`, r.numeric === true && r.reason === '数字词:' + w, JSON.stringify(r));
}
ok('数字词优先于裸数值（reason 是数字词）', looksNumericQuestion('标普500 的年化收益率是多少？').reason.startsWith('数字词:'));

/* [2] 询问数量 */
for (const w of ['多少', '几成', '几年', '几个', '几只', '几次', '几倍', '几位', '几份', '几周', '几个月', '多高', '多低', '多大比例', '什么比例', '什么数值']) {
  const r = looksNumericQuestion(`这件事需要${w}？`);
  /* 命中顺序：数字词（如「比例」）先于数量疑问词；「几个月」会先命中「几个」——都算 numeric，不锁死 reason 文案 */
  ok(`数量疑问词「${w}」→ numeric`, r.numeric === true && (r.reason.startsWith('询问数量:') || r.reason.startsWith('数字词:')), JSON.stringify(r));
}

/* [3] 裸数值 */
ok('裸数值 7.1%', looksNumericQuestion('年复合增长大约 7.1% 意味着什么？').numeric === true);
ok('裸数值 500 元', looksNumericQuestion('为什么投入 500 元也能看出差别？').numeric === true);
ok('裸数值 1993 年', looksNumericQuestion('这本书 1993 年出版有什么背景？').numeric === true);
ok('裸数值 3 倍', looksNumericQuestion('为什么差距能达到 3 倍？').numeric === true);
ok('裸数值 2/3', looksNumericQuestion('2/3 的人会怎么选？').numeric === true);
ok('裸数值 reason 带命中文本', looksNumericQuestion('它涨了 7.1% 吗').reason.startsWith('裸数值:'));

/* [4] 章节引用不误判 */
for (const ref of ['第 2 章', '第3节', '第 12 段', '第 5 页', '第 8 条', '第 10 课']) {
  const r = looksNumericQuestion(`${ref}讲了什么道理？`);
  ok(`章节引用「${ref}」不误判为考数字`, r.numeric === false, JSON.stringify(r));
}
ok('章节引用剥离后仍检出的裸数值仍会命中', looksNumericQuestion('第 2 章说 3 倍差距是怎么来的？').numeric === true);

/* [5] 普通问题 / 空值 */
ok('普通问题不命中', looksNumericQuestion('为什么间隔重复比集中复习更有效？').numeric === false);
ok('含「几乎」不因单字「几」误判', looksNumericQuestion('为什么几乎所有人都高估了掌握程度？').numeric === false);
ok('空串不命中', looksNumericQuestion('').numeric === false);
ok('纯空白不命中', looksNumericQuestion('   \n ').numeric === false);
eq('null 不抛错、不命中', looksNumericQuestion(null), { numeric: false, reason: '' });
eq('undefined 不抛错、不命中', looksNumericQuestion(undefined), { numeric: false, reason: '' });
eq('数字输入按字符串处理', looksNumericQuestion(500).numeric, true);
ok('非命中时 reason 为空串', looksNumericQuestion('为什么？').reason === '');

/* [6] splitNumericCards */
const cards = [
  { id: 'a', question: '为什么间隔重复更有效？' },
  { id: 'b', question: '年化收益率是多少？' },
  { id: 'c', question: '如何用自己的话解释复利？' },
  { id: 'd', question: '为什么 3 倍差距会出现？' },
  { id: 'e' },
  null
];
const split = splitNumericCards(cards);
eq('splitNumericCards dropped 保序', split.dropped.map(c => c.id), ['b', 'd']);
eq('splitNumericCards kept 保序（无 question 的条目也原样归 kept，不误杀）', split.kept.map(c => c && c.id), ['a', 'c', 'e', undefined]);
ok('splitNumericCards 不丢原对象引用', split.kept[0] === cards[0] && split.dropped[0] === cards[1]);
eq('splitNumericCards 不丢条目（kept + dropped = 原数组长度）', split.kept.length + split.dropped.length, cards.length);
eq('splitNumericCards 非数组返回空', splitNumericCards(null), { kept: [], dropped: [] });
eq('splitNumericCards 空数组', splitNumericCards([]), { kept: [], dropped: [] });

console.log(`\n${pass} 通过，${fail} 失败`);
if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
process.exitCode = fail ? 1 : 0;
