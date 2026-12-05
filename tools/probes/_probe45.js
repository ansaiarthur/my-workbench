/* 探针 45：归一化偏移 → DOM Range → CFI 映射验证（第三阶段B 任务B / anchor.js）
   为什么必须用真实浏览器跑：anchor.js 的全部难度都在「归一化坐标 ↔ DOM 文本节点坐标」，
   纯 node 没有 TreeWalker、没有 Range、没有 iframe 文档，测不了这段换算。
   验证内容：
     ① 8 个真实句子 × 8 种模型常见改写 → locateExcerpt → rangeFromPlainOffset → getCFI
     ② 生成的 CFI 能否被 view.resolveCFI 回解，回解出的 Range 文本是否与原摘录重叠
     ③ 完全编造 / 倒序 → 必须返回 null（不许伪造位置）
     ④ 跨 <p> 边界摘录 → Range 的 start/end 必须落在不同文本节点
     ⑤ 6 条边界（无 body / 越界 / 空摘录 / getCFI 抛错 等）
   不写库、不改任何业务文件。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { normalizeText, locateExcerpt } from '../../assets/js/views/library/study/locate.js';
import { rangeFromPlainOffset, cfiFromExcerpt } from '../../assets/js/views/library/study/anchor.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  paint();
});
const paint = () => { document.getElementById('out').textContent = out.join('\n'); };
const log = s => { out.push(s); paint(); };
const wait = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 断言工具 ---------- */
let PASS = 0, FAIL = 0;
const fails = [];
function chk(name, ok, detail) {
  if (ok) PASS++;
  else { FAIL++; fails.push(name + (detail ? ' ⟵ ' + detail : '')); }
  return ok;
}
/* 最长公共连续子串占比：判「回解出的文本与原摘录是否有实质重叠」。
   不能用字符集合计数——倒序字符集完全相同，会误判成满分（契约 0 节第 3 条）。 */
function lcsLen(a, b) {
  const n = b.length;
  if (!a.length || !n) return 0;
  let prev = new Uint16Array(n + 1), cur = new Uint16Array(n + 1), best = 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
      else cur[j] = 0;
    }
    const t = prev; prev = cur; cur = t; cur.fill(0);
  }
  return best;
}
const overlap = (x, y) => {
  const a = normalizeText(x), b = normalizeText(y);
  if (!a || !b) return 0;
  return lcsLen(a, b) / Math.min(a.length, b.length);
};

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu', layout: { columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' } });
  applyTheme('chenwu');
  mount(document.getElementById('app'));
  await wait(2200);

  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '锚定实验.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe45-anchor', title: '锚定实验书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  const view = state.view;
  const c = view?.renderer?.getContents?.()[0];
  const doc = c?.doc;
  if (!doc || !doc.body) { log('ERR=no-doc'); throw new Error('没有文档'); }

  const bodyText = doc.body.textContent || '';
  /* plainText 走 locate.js 的归一化：anchor.js 与 locate.js 必须对同一份文本，
     否则 start/len 是另一套坐标，换算必然错位。 */
  const plainText = normalizeText(bodyText);
  log('章=' + c.index + ' 原始正文=' + bodyText.length + '字 归一化=' + plainText.length + '字');
  log('getCFI=' + (typeof view.getCFI) + ' resolveCFI=' + (typeof view.resolveCFI));

  /* ---------- 取 8 个真实句子 ---------- */
  const sentences = [];
  {
    const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const t = (n.data || '').trim();
      if (normalizeText(t).length >= 14) sentences.push(t);
      if (sentences.length >= 8) break;
    }
  }
  log('可测句子=' + sentences.length);
  if (sentences.length < 8) throw new Error('句子不足');

  /* ---------- 8 种改写 × 8 句 ---------- */
  const cases = [];
  for (const s of sentences) {
    cases.push({ name: '原样', text: s });
    cases.push({ name: '加省略号', text: s.slice(0, Math.min(20, s.length)) + '…' });
    cases.push({ name: '去尾标点', text: s.replace(/[。！？；，]$/, '') });
    cases.push({ name: '换引号', text: s.replace(/「/g, '“').replace(/」/g, '”') });
    cases.push({ name: '半句前缀', text: s.slice(0, Math.max(10, Math.floor(s.length * 0.6))) });
    cases.push({ name: '截断尾部', text: s.slice(0, Math.max(8, s.length - 6)) });
    cases.push({ name: '改同义词', text: s.replace(/的/g, '之').replace(/是/g, '为') });
    cases.push({ name: '掺入改写', text: s.slice(0, Math.floor(s.length * 0.5)) + '（大意如此）' + s.slice(Math.floor(s.length * 0.5)) });
  }

  /* 每个正例要过三道关：
     ① locate 定位成功（这属于任务A，记下来但不作为本模块的失败）
     ② 定位成功时 anchor 必须给出非空 CFI（本模块的硬断言）
     ③ CFI 能被 resolveCFI 回解，且回解 Range 文本与原摘录重叠 ≥0.6（本模块的硬断言） */
  const byName = {};
  let located = 0, mapped = 0, resolvedOk = 0, overlapOk = 0;
  for (const cs of cases) {
    byName[cs.name] = byName[cs.name] || { total: 0, located: 0, mapped: 0, resolved: 0, overlap: 0 };
    const st = byName[cs.name];
    st.total++;

    const loc = locateExcerpt(plainText, cs.text);
    if (loc) { located++; st.located++; }

    const r = cfiFromExcerpt(view, c.index, doc, plainText, cs.text);
    if (loc && !r) { chk('映射失败:' + cs.name, false, 'loc=' + JSON.stringify(loc) + ' text=' + cs.text.slice(0, 18)); continue; }
    if (!r) continue; // locate 失败 → 本模块返回 null 是正确行为
    mapped++; st.mapped++;

    chk('CFI非空:' + cs.name, typeof r.cfi === 'string' && r.cfi.length > 8, String(r.cfi));
    chk('method有值:' + cs.name, typeof r.method === 'string' && r.method.length > 0, r.method);
    chk('range是Range:' + cs.name, r.range instanceof doc.defaultView.Range);

    /* 回解：resolveCFI → { index, anchor }，anchor(doc) 拿回 Range */
    let rr = null;
    try {
      const res = view.resolveCFI(r.cfi);
      if (!res || res.index !== c.index) chk('回解章节:' + cs.name, false, 'index=' + (res && res.index));
      else rr = res.anchor(doc);
    } catch (e) {
      chk('回解抛错:' + cs.name, false, e.message);
    }
    if (rr) {
      resolvedOk++; st.resolved++;
      chk('回解非空:' + cs.name, rr.toString().length > 0, JSON.stringify(rr.toString().slice(0, 20)));
      const ov = overlap(rr.toString(), cs.text);
      if (ov >= 0.6) { overlapOk++; st.overlap++; }
      else chk('重叠不足:' + cs.name, false, 'ov=' + ov.toFixed(2) + ' got=' + JSON.stringify(normalizeText(rr.toString()).slice(0, 24)));
    }
  }
  log(`正例 ${cases.length} 条：locate=${located} mapped=${mapped} 回解=${resolvedOk} 重叠达标=${overlapOk}`);
  log('分项=' + Object.entries(byName).map(([k, v]) => `${k}:loc${v.located}/${v.total},cfi${v.mapped},ov${v.overlap}`).join(' '));

  /* ---------- 负例：完全编造 / 倒序 ---------- */
  let negOk = 0, negTotal = 0;
  for (const s of sentences) {
    for (const [name, text] of [
      ['完全编造', '这段话在原文里根本不存在，是模型自己编出来的一句。'],
      ['倒序', s.split('').reverse().join('')]
    ]) {
      negTotal++;
      const r = cfiFromExcerpt(view, c.index, doc, plainText, text);
      if (r === null) negOk++;
      else chk('负例未拒绝:' + name, false, 'cfi=' + r.cfi);
    }
  }
  log(`负例 ${negTotal} 条：正确返回 null=${negOk}`);

  /* ---------- 跨节点：找相邻两个不同父元素的文本节点 ---------- */
  {
    const nodes = [];
    const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const norm = normalizeText(n.data || '');
      if (norm.length >= 8) nodes.push({ node: n, parent: n.parentElement, norm });
    }
    let pair = null;
    for (let i = 0; i + 1 < nodes.length; i++) {
      if (nodes[i].parent !== nodes[i + 1].parent) { pair = [nodes[i], nodes[i + 1]]; break; }
    }
    log('跨节点候选=' + (pair ? ('<' + pair[0].parent?.tagName + '>+<' + pair[1].parent?.tagName + '>') : '无'));
    if (pair) {
      const excerpt = pair[0].norm.slice(-8) + pair[1].norm.slice(0, 8);
      const loc = locateExcerpt(plainText, excerpt);
      log('跨节点摘录=' + JSON.stringify(excerpt) + ' loc=' + JSON.stringify(loc));
      chk('跨节点可定位', !!loc);
      if (loc) {
        const range = rangeFromPlainOffset(doc, plainText, loc.start, loc.len);
        chk('跨节点出Range', !!range);
        if (range) {
          const cross = range.startContainer !== range.endContainer;
          log('跨节点 start/end同节点=' + (!cross) + ' 文本=' + JSON.stringify(range.toString().slice(0, 30)));
          chk('跨节点start/end分离', cross, 'start==end node');
          chk('跨节点文本覆盖两段', overlap(range.toString(), excerpt) >= 0.9,
            'ov=' + overlap(range.toString(), excerpt).toFixed(2));
          const cfi = view.getCFI(c.index, range);
          chk('跨节点出CFI', typeof cfi === 'string' && cfi.length > 8, String(cfi));
          try {
            const res = view.resolveCFI(cfi);
            const rr = res.anchor(doc);
            chk('跨节点可回解', !!rr && overlap(rr.toString(), excerpt) >= 0.9,
              'ov=' + overlap(rr && rr.toString(), excerpt).toFixed(2));
          } catch (e) { chk('跨节点回解抛错', false, e.message); }
        }
      }
    }
  }

  /* ---------- 边界 6 条 ---------- */
  /* ① 跨节点已在上面单独测；② offset 不越界；③ 空节点跳过；④ 找不到返回 null；
     ⑤ doc.body 不存在；⑥ getCFI 抛错。 */
  chk('B5 无body返回null', rangeFromPlainOffset({ body: null }, plainText, 0, 10) === null);
  chk('B5 null doc返回null', rangeFromPlainOffset(null, plainText, 0, 10) === null);
  chk('B5 undefined doc返回null', rangeFromPlainOffset(undefined, plainText, 0, 10) === null);

  chk('B2 起点越界返回null', rangeFromPlainOffset(doc, plainText, plainText.length + 50, 10) === null);
  chk('B2 区间越界返回null', rangeFromPlainOffset(doc, plainText, plainText.length - 3, 100) === null);
  chk('B2 负起点返回null', rangeFromPlainOffset(doc, plainText, -5, 10) === null);
  chk('B2 零长度返回null', rangeFromPlainOffset(doc, plainText, 10, 0) === null);
  chk('B2 非数字返回null', rangeFromPlainOffset(doc, plainText, NaN, 10) === null);

  /* 末尾区间：终点落在全文末尾时必须钳住而不是抛错 */
  const tailRange = rangeFromPlainOffset(doc, plainText, plainText.length - 10, 10);
  chk('B2 末尾区间可用', !!tailRange && !tailRange.collapsed,
    tailRange ? JSON.stringify(tailRange.toString().slice(0, 16)) : 'null');

  /* ③ 空文本节点：在正文里插一个纯空白文本节点，映射结果不应改变 */
  {
    const before = rangeFromPlainOffset(doc, plainText, 100, 20);
    const beforeText = before ? before.toString() : null;
    const pad = doc.createTextNode(' \n\t　');
    const anchorP = doc.body.querySelector('p') || doc.body;
    anchorP.insertBefore(pad, anchorP.firstChild);
    const after = rangeFromPlainOffset(doc, plainText, 100, 20);
    chk('B3 空节点不影响映射', !!after && after.toString() === beforeText,
      'before=' + JSON.stringify(beforeText) + ' after=' + JSON.stringify(after && after.toString()));
    pad.remove();
  }

  /* 自校验反向验证：plainText 与 doc 不是同一份文本时必须返回 null。
     做法是把 plainText 整体旋转一位——长度不变，所以「越界」检查抓不到它，
     只有末尾那道「框住的文字归一化后必须等于 plainText 切片」的校验能识破。
     这条用例证明自校验不是摆设。 */
  {
    const shifted = plainText.slice(1) + plainText.slice(0, 1);
    const r = rangeFromPlainOffset(doc, shifted, 100, 20);
    chk('自校验识破错位文本', r === null, r && JSON.stringify(r.toString().slice(0, 20)));
  }

  /* ④ 空摘录 / 无意义摘录 */
  chk('B4 空摘录返回null', cfiFromExcerpt(view, c.index, doc, plainText, '') === null);
  chk('B4 纯空白摘录返回null', cfiFromExcerpt(view, c.index, doc, plainText, '   \n ') === null);
  chk('B4 null摘录返回null', cfiFromExcerpt(view, c.index, doc, plainText, null) === null);

  /* ⑤ 文档未就绪 */
  chk('B5 无doc返回null', cfiFromExcerpt(view, c.index, null, plainText, sentences[0]) === null);
  chk('B5 无view返回null', cfiFromExcerpt(null, c.index, doc, plainText, sentences[0]) === null);

  /* ⑥ getCFI 抛错：传一个不存在的章节 index，view.book.sections[index] 取不到 → 抛 */
  {
    const bad = cfiFromExcerpt(view, 9999, doc, plainText, sentences[0]);
    chk('B6 坏章节index返回null', bad === null, bad && bad.cfi);
  }
  /* ⑥b 更直接：让 getCFI 本身抛异常，确认被捕获 */
  {
    const fakeView = { getCFI() { throw new Error('boom'); } };
    const r = cfiFromExcerpt(fakeView, c.index, doc, plainText, sentences[0]);
    chk('B6 getCFI抛错被捕获', r === null, r && r.cfi);
  }

  log(`—— 断言：PASS=${PASS} FAIL=${FAIL} ——`);
  if (fails.length) log('失败明细: ' + fails.slice(0, 12).join(' ;; '));
  log(FAIL === 0 ? 'RESULT=ALL_PASS' : 'RESULT=HAS_FAIL');

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
  window.__probeDone = true;
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
  window.__probeDone = true;
}
