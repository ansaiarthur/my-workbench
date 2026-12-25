/*
 * 归一化文本区间 → DOM Range → CFI（契约 3B 第 2 节）。
 *
 * 为什么不能直接拿 Range 的原始 offset 用：
 *   locate.js 定位出的 start/len 是「归一化文本」的坐标——空白、引号、标点都被删掉了；
 *   而 DOM 里的文本节点保留着这些字符，同一个句子在两边长度不同（中文一句话差 5-8 个字符很常见）。
 *   直接把 start 当 offset 塞进 setStart，框出来的是完全另一段文字。
 *   所以必须先把「归一化坐标」换算回「原始坐标」：遍历文本节点累计归一化字数找到落点，
 *   再在节点内逐字符走一遍、跳过会被丢弃的字符，才能得到真实 offset。
 *
 * 为什么逐字符判定要调 normalizeText 本身、而不另抄一份正则：
 *   丢弃规则属于 locate.js，本模块只消费它的结果。若在这里复制一份字符集，
 *   两边一旦有一处改动（多去一个《》、多去一个全角空格）就会静默错位——
 *   错位的高亮比没有高亮更糟，用户会以为模型引错了原文。
 *   直接对单个字符调 normalizeText，规则永远只有一处。
 */
import { normalizeText, locateExcerpt } from './locate.js';

/* SHOW_TEXT 在规范里固定是 4。
   不用 NodeFilter.SHOW_TEXT 是因为 doc 可能是 iframe 里的文档，
   引用宿主 window 的常量虽然值相同，但读代码的人会以为两者有关联。 */
const SHOW_TEXT = 4;

/* 单字符归一化结果缓存：中文正文去重后只有一两千个不同的字，
   缓存后「逐字符走一遍」不会退化成反复跑正则。
   设上限是防止异常输入（随机二进制串）把缓存撑爆。 */
const CHAR_CACHE = new Map();
const CHAR_CACHE_MAX = 4096;

function normChar(ch) {
  let v = CHAR_CACHE.get(ch);
  if (v === undefined) {
    v = normalizeText(ch);
    if (CHAR_CACHE.size >= CHAR_CACHE_MAX) CHAR_CACHE.clear();
    CHAR_CACHE.set(ch, v);
  }
  return v;
}

/*
 * 收集 body 下的文本节点，并给出每个节点在「归一化全文」里的起点。
 * 归一化后为空的节点（纯空白、纯标点）直接不参与累计——
 * 它们贡献 0 个字，留着只会让「落点判断」多一层特判。
 */
function indexTextNodes(doc) {
  const body = doc && doc.body;
  if (!body) return null;
  const walker = doc.createTreeWalker(body, SHOW_TEXT, null);
  const nodes = [];
  let total = 0;
  let n = walker.nextNode();
  while (n) {
    const raw = n.data != null ? String(n.data) : String(n.textContent || '');
    if (raw) {
      const norm = normalizeText(raw);
      if (norm) {
        nodes.push({ node: n, raw, norm, start: total });
        total += norm.length;
      }
    }
    n = walker.nextNode();
  }
  return { nodes, total };
}

/*
 * 节点内「第 k 个保留下来的字符」在原始字符串里的偏移。
 * 用 for...of 按码点走，但偏移按 UTF-16 单元累加——Range 的 offset 就是 UTF-16 单元数，
 * 遇到 emoji 这类代理对时两者不等，混用会差一位。
 */
function charSlots(raw) {
  const slots = [];
  let at = 0;
  for (const ch of raw) {
    const norm = normChar(ch);
    if (norm) slots.push({ at, len: ch.length, norm });
    at += ch.length;
  }
  return slots;
}

/*
 * 把一个归一化偏移换算成 { node, offset }。
 * isEnd 区分「区间终点」和「区间起点」，两者的落点语义不同：
 *   起点：正好落在节点末尾时要挪到下一节点的第一个保留字符，否则 setStart 会框住空内容；
 *   终点：正好落在节点末尾时把节点尾部一起收进来，句号、右引号才会被高亮覆盖。
 */
function boundaryAt(index, target, isEnd) {
  const { nodes } = index;
  for (let i = 0; i < nodes.length; i++) {
    const it = nodes[i];
    const end = it.start + it.norm.length;
    if (target > end) continue;
    if (target === end) {
      if (!isEnd) continue; // 起点：交给下一个节点处理（下一节点的 start 正好是 target）
      /* 终点：连同节点尾部的丢弃字符一起收（句号/引号），观感才对。
         这些字符会被 normalizeText 丢弃，所以后续的文本校验不会因此失败。 */
      return { node: it.node, offset: it.raw.length };
    }
    if (target < it.start) return null; // 落在两节点之间的空洞里，坐标不可信
    const slots = it.slots || (it.slots = charSlots(it.raw));
    /* 逐字符分解出的归一化文本必须和「整节点归一化」完全一致。
       不一致说明 locate.js 的规则不是逐字符可分解的（例如把「……」折叠成「…」），
       那样任何偏移换算都会差位——宁可返回 null，也不给一个错位的高亮。 */
    let joined = '';
    for (const s of slots) joined += s.norm;
    if (joined !== it.norm) return null;
    const k = target - it.start;
    /* k 是节点归一化文本里的 UTF-16 单元偏移；slots 是按码点存的（emoji 这类代理对
       norm.length === 2 但只占一个 slot），不能直接 slots[k]。逐码点累计 norm.length 找到落点；
       目标落在代理对中间（k 不是码点边界）时无法给出可靠 offset，返回 null。 */
    let acc = 0;
    for (const s of slots) {
      if (acc === k) return { node: it.node, offset: s.at };
      acc += s.norm.length;
    }
    return null;
  }
  /* 目标越过全文：终点钳到最后一个节点的末尾，起点没有合法位置 */
  if (isEnd && nodes.length) {
    const last = nodes[nodes.length - 1];
    return { node: last.node, offset: last.raw.length };
  }
  return null;
}

/**
 * 归一化区间 → DOM Range。
 * @param {Document} doc       章节 iframe 内的 document（要有 body）
 * @param {string} plainText   归一化全文，start/len 是它的坐标
 * @param {number} start       归一化起点
 * @param {number} len         归一化长度
 * @returns {Range|null}       任何一步不可靠都返回 null，不抛错、不猜位置
 */
export function rangeFromPlainOffset(doc, plainText, start, len) {
  try {
    if (!doc || !doc.body) return null;
    const s = Number(start);
    const l = Number(len);
    if (!Number.isFinite(s) || !Number.isFinite(l)) return null;
    if (s < 0 || l <= 0) return null;

    const index = indexTextNodes(doc);
    if (!index || !index.nodes.length) return null;
    if (s >= index.total) return null;
    /* 区间越界说明 plainText 与这个文档不是同一份文本（常见于传错章节），
       裁一刀凑一个 Range 等于伪造位置，直接放弃。 */
    if (s + l > index.total) return null;

    /* 起点与终点各自定位：摘录跨段时它们一定不在同一个文本节点上，
       这里绝不能假设同节点（原型代码只处理了同节点，正式版必须分开找）。 */
    const from = boundaryAt(index, s, false);
    if (!from) return null;
    const to = boundaryAt(index, s + l, true);
    if (!to) return null;

    const range = doc.createRange();
    /* offset 一律钳进 [0, node.length]：换算理论上不会越界，
       但 Range 越界会抛 IndexSizeError，把整个链路带崩，不如就地夹紧。 */
    range.setStart(from.node, Math.max(0, Math.min(from.node.length, from.offset)));
    range.setEnd(to.node, Math.max(0, Math.min(to.node.length, to.offset)));
    if (range.collapsed) return null;

    /* 最后一道校验：框住的文字归一化之后必须就是 plainText 里那一段。
       这是唯一能证明「坐标换算没错」的检查——跨节点、跳过标点、节点尾部收边，
       任何一种处理错了都会在这里暴露，而不是等用户看到高亮跑到别处。
       切片前先归一化 plainText：调用方可能传的是原始正文（locate.js 对两种入参都容忍），
       而 s/l 是归一化坐标，直接切原文会错位。归一化是幂等的，已归一化时无副作用。 */
    if (typeof plainText === 'string') {
      const normPlain = normalizeText(plainText);
      const expect = normPlain.slice(s, s + l);
      if (!expect) return null;
      if (normalizeText(range.toString()) !== expect) return null;
    }
    return range;
  } catch {
    /* 契约要求「找不到就 null，不抛错」：上层（陪读面板）拿不到位置只是不显示按钮，
       不该因为一次映射失败把整章渲染带挂。 */
    return null;
  }
}

/**
 * 完整链路：摘录 → 定位 → Range → CFI。
 * @returns {{cfi: string, method: string, range: Range}|null}
 */
export function cfiFromExcerpt(view, chapterIndex, doc, plainText, excerpt) {
  try {
    if (!view || typeof view.getCFI !== 'function') return null;
    if (!doc || !doc.body) return null;
    const text = typeof excerpt === 'string' ? excerpt : '';
    /* 空摘录是「模型不敢确定」的正常结果（契约 4：宁可留空也别编），
       不是错误，但也绝不能拿去定位——空串能匹配到任何地方。 */
    if (!text.trim()) return null;
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) return null;

    const loc = locateExcerpt(plainText, text);
    /* 定位失败就是「原文里没有这句话」。契约第 6 节第 7 条：不许伪造位置。 */
    if (!loc || !(loc.len > 0)) return null;

    const range = rangeFromPlainOffset(doc, plainText, loc.start, loc.len);
    if (!range) return null;

    /* getCFI 在章节 index 与文档对不上时会抛（sections[index] 取不到），
       这正是「传错章节」的场景，捕获后当作失败，不让异常冒到 UI。 */
    const cfi = view.getCFI(chapterIndex, range);
    if (!cfi) return null;
    return { cfi: String(cfi), method: loc.method || '', range };
  } catch {
    return null;
  }
}
