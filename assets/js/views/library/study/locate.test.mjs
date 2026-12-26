/* 阶段 5 · 任务 5.1：study/locate.js 单测（摘录 → 正文定位：归一化 / exact → prefix → fuzzy 三级降级）
   运行：node assets/js/views/library/study/locate.test.mjs
   覆盖：
     · normalizeText：空白/直弯引号/书名号/中英文标点剥离、幂等、空值
     · exact：标点/空白/引号不敏感；重复出现取首个；返回归一化坐标（不是原始 offset）
     · prefix：前 12 字命中、后半句被改写 → 只返回前 12 字；短摘录不给前缀机会
     · fuzzy：局部改写（≥0.6）命中、倒序/低相似度拒绝、<8 字不模糊、>10 万字不模糊、>300 字截断、文末窗口补测
     · 空正文/空摘录/null/undefined → null（绝不伪造位置） */
import { normalizeText, locateExcerpt } from './locate.js';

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

/* ══════════ [1] normalizeText ══════════ */
eq('去空白（含全角空格/换行）、引号、标点', normalizeText('「你好，　世界！」\n  A—B'), '你好世界AB');
eq('中英文标点全部剥掉', normalizeText('a，b。c！d？e；f：g、h…i—j－k-l·m'), 'abcdefghijklm');
eq('直引号与弯引号/书名号都剥掉', normalizeText('“a”\'b\'《c》〈d〉「e」『f』'), 'abcdef');
eq('保留英文大小写与数字', normalizeText('Hello 123 World'), 'Hello123World');
eq('null → 空串', normalizeText(null), '');
eq('undefined → 空串', normalizeText(undefined), '');
eq('数字输入转字符串', normalizeText(123), '123');
const idem = '  第一段，「复利效应」很重要！  ';
eq('归一化幂等', normalizeText(normalizeText(idem)), normalizeText(idem));

/* ══════════ [2] exact：精确命中（归一化坐标） ══════════ */
{
  const plain = '第一段，讲的是复利效应。第二段。';
  const r = locateExcerpt(plain, '复利效应');
  eq('exact 命中：start/len/method', r, { start: 6, len: 4, method: 'exact' });
  ok('exact 的 start 是归一化坐标而非原始 offset', r.start !== plain.indexOf('复利效应'));
}
{
  const r = locateExcerpt('复 利 效 应', '复利效应');
  eq('exact：正文有空格仍命中', r, { start: 0, len: 4, method: 'exact' });
}
{
  const r = locateExcerpt('他说：“复利效应很重要。”', '他说：「复利效应很重要」');
  eq('exact：摘录换了引号仍命中', r, { start: 0, len: 9, method: 'exact' });
}
{
  const r = locateExcerpt('甲乙甲乙', '甲乙');
  eq('exact：重复出现取第一个', r, { start: 0, len: 2, method: 'exact' });
}
{
  /* 入参已归一化 / 原始文本 两种都接受 */
  const raw = '  前文，目标句子在这里！后文。 ';
  const norm = normalizeText(raw);
  eq('入参为原始文本与已归一化文本结果一致', locateExcerpt(raw, '目标句子在这里'), locateExcerpt(norm, normalizeText('目标句子在这里')));
}

/* ══════════ [3] prefix：前 12 字命中、后半句被改写 ══════════ */
{
  const passage = '复利效应在长期学习中会不断放大微小差距，最终形成巨大差异。';
  const plain = '前文。' + passage + '后文。';
  const excerpt = passage.slice(0, 12) + '完全不同的后半句内容';
  const r = locateExcerpt(plain, excerpt);
  ok('prefix：命中且 method=prefix', r && r.method === 'prefix', JSON.stringify(r));
  eq('prefix：start 为前 12 字在归一化正文中的位置', r && r.start, normalizeText('前文。').length);
  eq('prefix：len 只算已验证的前 12 字', r && r.len, 12);
  eq('prefix 命中位置对应的正文', normalizeText(plain).slice(r.start, r.start + r.len), normalizeText(excerpt).slice(0, 12));
}
{
  /* 不足 6 字不试前缀；不足 8 字不试模糊 → 5 字且不在正文里只能 null */
  eq('短摘录（5 字，不在正文）→ null', locateExcerpt('一二三四五六七八九十', '子丑寅卯辰'), null);
  /* 8 字且只错 1 字 → 走模糊；7 字同样相似但不给模糊机会 → null */
  eq('7 字相似摘录不给模糊机会 → null', locateExcerpt('abcdefghijklmnopqrstuvwxyz', 'abcdefX'), null);
  const r8 = locateExcerpt('abcdefghijklmnopqrstuvwxyz', 'abcdefgX');
  ok('8 字相似摘录走模糊命中', r8 && r8.method === 'fuzzy:0.88' && r8.start === 0 && r8.len === 8, JSON.stringify(r8));
}
{
  /* 前缀优先于模糊：前 12 字在正文里，但后半句完全不同 */
  const plain = '开头。模型摘录的前半句完全一致但后半句被改写了。结尾。';
  const r = locateExcerpt(plain, '模型摘录的前半句完全一致XXXX');
  ok('prefix 优先于 fuzzy', r && r.method === 'prefix' && r.len === 12, JSON.stringify(r));
}

/* ══════════ [4] fuzzy：局部改写 / 拒绝低相似 ══════════ */
{
  const passage = '目标句子需要被模糊定位出来以便在长正文里找到它并且给出一段可信的高亮位置';
  const plain = '甲'.repeat(1037) + passage;
  const excerpt = passage.slice(0, 8) + '湖' + passage.slice(9); // 第 9 字「糊」→「湖」
  const r = locateExcerpt(plain, excerpt);
  ok('fuzzy：局部改写命中', r && r.method.startsWith('fuzzy:'), JSON.stringify(r));
  eq('fuzzy：start 指向正文位置（文末窗口补测生效）', r && r.start, 1037);
  eq('fuzzy：len 为摘录长度', r && r.len, normalizeText(excerpt).length);
  const score = r && Number(r.method.split(':')[1]);
  ok('fuzzy：score ≥ 0.6', score >= 0.6, String(score));
}
{
  /* 倒序：字符完全相同但顺序相反，连续子串（LCS）要求顺序一致 → 拒绝 */
  eq('倒序摘录不命中（连续子串不是字符计数）', locateExcerpt('夜晚的灯下最适合记事', '事记合适最下灯的晚夜'), null);
}
{
  /* 完全无关 → null */
  eq('完全无关摘录 → null', locateExcerpt('春天来了花开了', '量子力学与广义相对论'), null);
}
{
  /* 正文 > 100000 字：exact 仍可用（O(n) indexOf），fuzzy 放弃 */
  const long = '甲'.repeat(100000) + '目标片段在这里';
  eq('超长正文仍支持 exact', locateExcerpt(long, '目标片段'), { start: 100000, len: 4, method: 'exact' });
  eq('超长正文（>10 万字）跳过 fuzzy → null', locateExcerpt('甲'.repeat(100001), '乙'.repeat(20)), null);
}
{
  /* 摘录 > 300 字：只取前 300 字参与模糊打分，len 也是 300 */
  const base = '甲'.repeat(400);
  const excerpt = '乙'.repeat(10) + base.slice(10);
  const r = locateExcerpt(base, excerpt);
  ok('超长摘录模糊时只取前 300 字', r && r.method.startsWith('fuzzy:') && r.start === 0 && r.len === 300, JSON.stringify(r));
}

/* ══════════ [5] 空值 / 无效输入 → null（不伪造位置） ══════════ */
for (const [name, plain, excerpt] of [
  ['空正文', '', '复利效应'],
  ['空摘录', '有内容的正文', ''],
  ['正文纯空白', '   \n\t  ', '复利效应'],
  ['摘录纯空白/标点', '有内容的正文', ' ，。！？ '],
  ['null 正文', null, '复利效应'],
  ['undefined 摘录', '有内容的正文', undefined]
]) {
  eq(`${name} → null`, locateExcerpt(plain, excerpt), null);
}

console.log(`\n${pass} 通过，${fail} 失败`);
if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
process.exitCode = fail ? 1 : 0;
