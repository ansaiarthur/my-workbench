/* 阶段 5 · 任务 5.1：study/anchor.js 单测（归一化区间 → DOM Range → CFI；不依赖真实浏览器）
   运行：node assets/js/views/library/study/anchor.test.mjs
   用最小假 DOM（Text 节点 / TreeWalker / Range / Document）真跑 anchor.js 的全部坐标换算：
     · 单节点 / 跨节点 / 节点边界 / 末尾收标点 / 跳过纯标点节点 / emoji 代理对（UTF-16 offset）
     · 越界、非有限数、空文档、错章 plainText（最后一道归一化校验）→ null，不抛错
     · cfiFromExcerpt：空摘录 / 非法 chapterIndex / getCFI 抛错或返回空 → null；成功返回 {cfi, method, range} */
import { rangeFromPlainOffset, cfiFromExcerpt } from './anchor.js';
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

/* ---------- 最小假 DOM ---------- */
class FakeText {
  constructor(data) { this.data = data; this.length = data.length; this.textContent = data; }
}
class FakeRange {
  constructor(doc) { this.doc = doc; this.startNode = null; this.startOffset = 0; this.endNode = null; this.endOffset = 0; }
  setStart(node, offset) { this.startNode = node; this.startOffset = offset; }
  setEnd(node, offset) { this.endNode = node; this.endOffset = offset; }
  get collapsed() { return this.startNode === this.endNode && this.startOffset === this.endOffset; }
  toString() {
    const nodes = this.doc._nodes;
    const si = nodes.indexOf(this.startNode);
    const ei = nodes.indexOf(this.endNode);
    if (si < 0 || ei < 0 || ei < si) return '';
    let out = '';
    for (let i = si; i <= ei; i++) {
      const from = i === si ? this.startOffset : 0;
      const to = i === ei ? this.endOffset : nodes[i].data.length;
      out += nodes[i].data.slice(from, to);
    }
    return out;
  }
}
function makeDoc(paragraphs) {
  const nodes = paragraphs.map(p => new FakeText(p));
  const doc = {
    _nodes: nodes,
    body: { textContent: paragraphs.join('') },
    createTreeWalker() {
      let i = 0;
      return { nextNode: () => (i < nodes.length ? nodes[i++] : null) };
    },
    createRange() { return new FakeRange(doc); }
  };
  return doc;
}

/* ══════════ [1] 单节点基础换算 ══════════ */
{
  const raw = '第一段，讲的是复利效应。第二段。';
  const doc = makeDoc([raw]);
  const loc = locateExcerpt(raw, '复利效应');
  const range = rangeFromPlainOffset(doc, raw, loc.start, loc.len);
  ok('单节点：返回 Range', !!range);
  /* 终点落在「应」之后的下一个保留字符「第」的起点 → 中间的句号一并被框住（高亮覆盖句末标点） */
  eq('单节点：框住的文字（含句末标点）', range && range.toString(), '复利效应。');
  eq('单节点：startNode 是唯一文本节点', range && range.startNode, doc._nodes[0]);
  eq('单节点：startOffset 换算到原始 offset', range && range.startOffset, raw.indexOf('复'));
  eq('单节点：endOffset 指向下一个保留字符「第」的起点', range && range.endOffset, raw.indexOf('第', raw.indexOf('复')));
}
{
  /* 起点前有空格/标点：必须按「逐字符跳过被丢弃字符」换算，而不是把归一化坐标直接当 offset */
  const raw = '  你好，世界！  ';
  const doc = makeDoc([raw]);
  const plain = normalizeText(raw);
  const range = rangeFromPlainOffset(doc, raw, plain.indexOf('世界'), 2);
  /* 终点正好在节点末尾 → 连同节点尾部的标点/空白一起收（归一化后仍是「世界」） */
  eq('跳过标点：框住的文字（含尾部标点空白）', range && range.toString(), '世界！  ');
  eq('跳过标点：归一化后等于期望片段', normalizeText(range && range.toString()), '世界');
  eq('跳过标点：startOffset 是原始 offset', range && range.startOffset, raw.indexOf('世'));
}

/* ══════════ [2] 跨节点 / 边界 / 末尾收标点 ══════════ */
{
  const p0 = '第一段讲复利，', p1 = '第二段讲间隔重复。';
  const doc = makeDoc([p0, p1]);
  const raw = p0 + p1;
  const plain = normalizeText(raw);
  eq('准备：归一化全文', plain, '第一段讲复利第二段讲间隔重复');

  const loc = locateExcerpt(raw, '复利第二段');
  const range = rangeFromPlainOffset(doc, raw, loc.start, loc.len);
  eq('跨节点：框住的文字（含中间标点）', range && range.toString(), '复利，第二段');
  ok('跨节点：归一化后等于期望片段', normalizeText(range && range.toString()) === '复利第二段');
  eq('跨节点：startNode', range && range.startNode, doc._nodes[0]);
  eq('跨节点：startOffset', range && range.startOffset, p0.indexOf('复'));
  eq('跨节点：endNode', range && range.endNode, doc._nodes[1]);
  eq('跨节点：endOffset', range && range.endOffset, p1.indexOf('段') + 1);

  /* 终点正好落在节点归一化末尾 → 连同节点尾部标点一起收（高亮覆盖句号） */
  const r2 = rangeFromPlainOffset(doc, raw, plain.indexOf('复利'), 2);
  eq('终点在节点末尾：连同逗号一起收', r2 && r2.toString(), '复利，');
  eq('终点在节点末尾：endNode 仍是本节点', r2 && r2.endNode, doc._nodes[0]);
  eq('终点在节点末尾：endOffset = 原始长度', r2 && r2.endOffset, p0.length);

  /* 起点正好落在节点边界 → 交给下一节点，不框住空内容 */
  const loc3 = locateExcerpt(raw, '第二段');
  eq('准备：第二段起点 = 节点 0 归一化长度', loc3.start, normalizeText(p0).length);
  const r3 = rangeFromPlainOffset(doc, raw, loc3.start, loc3.len);
  eq('起点在节点边界：落到下一节点 offset 0', [r3 && r3.startNode, r3 && r3.startOffset], [doc._nodes[1], 0]);

  /* 终点在全文末尾：包含最后的句号 */
  const loc4 = locateExcerpt(raw, '间隔重复');
  const r4 = rangeFromPlainOffset(doc, raw, loc4.start, loc4.len);
  eq('终点在全文末尾：包含句号', r4 && r4.toString(), '间隔重复。');
  eq('终点在全文末尾：endOffset = 最后节点原始长度', r4 && r4.endOffset, p1.length);
}

/* ══════════ [3] 纯标点/空白节点被跳过 ══════════ */
{
  const doc = makeDoc(['  ', '，。', '有效文本']);
  const raw = '  ，。有效文本';
  const range = rangeFromPlainOffset(doc, raw, 2, 2);
  eq('跳过归一化为空的节点：框住「文本」', range && range.toString(), '文本');
  eq('跳过空节点：startNode 是第三个节点', range && range.startNode, doc._nodes[2]);
  eq('跳过空节点：startOffset=2', range && range.startOffset, 2);
}

/* ══════════ [4] emoji 代理对：Range offset 按 UTF-16 单元 ══════════ */
{
  const raw = '😀你好世界';
  const doc = makeDoc([raw]);
  const plain = normalizeText(raw);
  eq('准备：emoji 保留在归一化文本里（占 2 个 UTF-16 单元）', plain, '😀你好世界');
  const loc = locateExcerpt(raw, '你好');
  eq('准备：归一化坐标 start=2（emoji 占 2 个 UTF-16 单元）', loc.start, 2);
  const range = rangeFromPlainOffset(doc, raw, loc.start, loc.len);
  eq('代理对：框住「你好」', range && range.toString(), '你好');
  eq('代理对：startOffset 按 UTF-16 单元 = 2', range && range.startOffset, 2);
  eq('代理对：endOffset = 4', range && range.endOffset, 4);
  eq('代理对：起点落在代理对中间（k=1）→ null，不给出错位高亮', rangeFromPlainOffset(doc, raw, 1, 2), null);
}

/* ══════════ [5] 参数非法 / 越界 / 错章 → null（不抛错） ══════════ */
{
  const doc = makeDoc(['你好世界']);
  eq('doc=null → null', rangeFromPlainOffset(null, '你好世界', 0, 2), null);
  eq('doc 无 body → null', rangeFromPlainOffset({}, '你好世界', 0, 2), null);
  eq('无文本节点 → null', rangeFromPlainOffset(makeDoc(['   ', '，。']), '  ，。', 0, 2), null);
  eq('start 负数 → null', rangeFromPlainOffset(doc, '你好世界', -1, 2), null);
  eq('len=0 → null', rangeFromPlainOffset(doc, '你好世界', 0, 0), null);
  eq('len 负数 → null', rangeFromPlainOffset(doc, '你好世界', 0, -2), null);
  eq('start=NaN → null', rangeFromPlainOffset(doc, '你好世界', NaN, 2), null);
  eq('len=Infinity → null', rangeFromPlainOffset(doc, '你好世界', 0, Infinity), null);
  eq('start >= 全文长度 → null', rangeFromPlainOffset(doc, '你好世界', 4, 1), null);
  eq('start+len 越界 → null', rangeFromPlainOffset(doc, '你好世界', 3, 2), null);
  eq('plainText 与文档不一致（最后一道校验）→ null', rangeFromPlainOffset(doc, '完全不同', 0, 2), null);
  eq('传错章节（plainText 命中但文档文本不同）→ null', rangeFromPlainOffset(makeDoc(['再见朋友']), '你好世界', 0, 2), null);
  ok('不传 plainText 时跳过最后校验（仍返回 Range）', rangeFromPlainOffset(doc, undefined, 0, 2) !== null);
  eq('不传 plainText 时的范围', rangeFromPlainOffset(doc, undefined, 0, 2).toString(), '你好');
}

/* ══════════ [6] cfiFromExcerpt 完整链路 ══════════ */
function makeView(cfi = 'epubcfi(/6/4!/4/2/2:4)') {
  const calls = [];
  return {
    calls,
    getCFI(chapterIndex, range) {
      calls.push({ chapterIndex, range });
      if (cfi === 'THROW') throw new Error('sections[index] 取不到');
      return cfi;
    }
  };
}
{
  const raw = '第一段，讲的是复利效应。第二段。';
  const doc = makeDoc([raw]);
  const view = makeView('epubcfi(/6/4!/4/2/2:5)');
  const out = cfiFromExcerpt(view, 1, doc, raw, '复利效应');
  ok('cfiFromExcerpt 成功返回', !!out);
  eq('cfiFromExcerpt.cfi', out && out.cfi, 'epubcfi(/6/4!/4/2/2:5)');
  eq('cfiFromExcerpt.method', out && out.method, 'exact');
  ok('cfiFromExcerpt.range 文字归一化后等于摘录', out && out.range && normalizeText(out.range.toString()) === '复利效应');
  eq('view.getCFI 收到 chapterIndex', view.calls[0] && view.calls[0].chapterIndex, 1);
  ok('view.getCFI 收到 range', view.calls[0] && view.calls[0].range === out.range);
}
{
  /* prefix / fuzzy 的 method 原样带出 */
  const passage = '复利效应在长期学习中会不断放大微小差距，最终形成巨大差异。';
  const raw = '前文。' + passage + '后文。';
  const doc = makeDoc([raw]);
  const outPrefix = cfiFromExcerpt(makeView(), 0, doc, raw, passage.slice(0, 12) + '后半句被改写了');
  eq('cfiFromExcerpt 透传 prefix method', outPrefix && outPrefix.method, 'prefix');
  const passage2 = '目标句子需要被模糊定位出来以便在长正文里找到它并且给出一段可信的高亮位置';
  const raw2 = '甲'.repeat(300) + passage2;
  const doc2 = makeDoc([raw2]);
  const outFuzzy = cfiFromExcerpt(makeView(), 0, doc2, raw2, passage2.slice(0, 8) + '湖' + passage2.slice(9));
  ok('cfiFromExcerpt 透传 fuzzy method', outFuzzy && /^fuzzy:/.test(outFuzzy.method), JSON.stringify(outFuzzy && outFuzzy.method));
}
{
  const raw = '你好世界';
  const doc = makeDoc([raw]);
  const view = makeView();
  eq('空摘录 → null', cfiFromExcerpt(view, 0, doc, raw, ''), null);
  eq('空白摘录 → null', cfiFromExcerpt(view, 0, doc, raw, '   '), null);
  eq('摘录不在正文 → null', cfiFromExcerpt(view, 0, doc, raw, '不存在的话'), null);
  eq('chapterIndex 负数 → null', cfiFromExcerpt(view, -1, doc, raw, '你好'), null);
  eq('chapterIndex 非整数 → null', cfiFromExcerpt(view, 1.5, doc, raw, '你好'), null);
  eq('chapterIndex 字符串 → null', cfiFromExcerpt(view, '0', doc, raw, '你好'), null);
  eq('chapterIndex=null → null', cfiFromExcerpt(view, null, doc, raw, '你好'), null);
  eq('view=null → null', cfiFromExcerpt(null, 0, doc, raw, '你好'), null);
  eq('view 无 getCFI → null', cfiFromExcerpt({}, 0, doc, raw, '你好'), null);
  eq('doc=null → null', cfiFromExcerpt(view, 0, null, raw, '你好'), null);
  eq('doc 无 body → null', cfiFromExcerpt(view, 0, {}, raw, '你好'), null);
  eq('getCFI 返回空串 → null', cfiFromExcerpt(makeView(''), 0, doc, raw, '你好'), null);
  eq('getCFI 返回 null → null', cfiFromExcerpt(makeView(null), 0, doc, raw, '你好'), null);
  eq('getCFI 抛错 → 捕获为 null', cfiFromExcerpt(makeView('THROW'), 0, doc, raw, '你好'), null);
  eq('错章 plainText 与文档不一致 → null', cfiFromExcerpt(makeView(), 0, makeDoc(['再见朋友']), '你好世界', '你好'), null);
}

console.log(`\n${pass} 通过，${fail} 失败`);
if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
process.exitCode = fail ? 1 : 0;
