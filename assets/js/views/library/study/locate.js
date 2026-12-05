/*
 * 摘录 → 正文定位（第三阶段B 契约 1）。
 * 为什么单独成文件：定位只做字符串比对，不碰 DOM、不碰 storage、不引入依赖，
 * 才能用 node 直接跑单测（探针 45）；把「归一化偏移 → 原始 DOM offset → CFI」的
 * 脏活留给 anchor.js，两边各自可测。
 *
 * 【重要约定】返回的 start / len 都是「归一化之后」的字符下标，不是原始文本 offset。
 * 原始文本里的空白与标点已被剥掉，所以调用方不能拿它直接去切原文，
 * 必须走 anchor.js 的 rangeFromPlainOffset 换算。
 *
 * 【入参容忍度】plainText 传原始正文或已归一化正文都可以：归一化是幂等的
 * （只做删除，不插入），重复调用不会改变结果。
 */

/* 前缀级：模型常只摘半句、或多写尾巴、或改了后半句，取前 12 字仍能锚住。
   不足 6 字不试前缀——太短的片段在长正文里几乎必然撞上别处，会给出假位置。 */
const PREFIX_TAKE = 12;
const MIN_PREFIX_LEN = 6;

/* 模糊级：短于 8 字不给模糊机会。摘录越短，LCS 占比越容易靠巧合冲高，
   与其给出一个不可信的近似位置，不如老实返回 null 让 UI 显示「没找到」。 */
const MIN_FUZZY_LEN = 8;
const FUZZY_MIN_RATIO = 0.6;

/* 性能上限：正文超过 10 万字直接放弃模糊匹配。
   滑窗次数与正文长度成正比、单次 LCS 是 O(win²)，十万字正文配上几十字的摘录
   已经是百万级比较；再长就会卡住主线程，而定位只是陪读面板的辅助功能，
   不值得为它冻住渲染。精确与前缀两级是 O(n) 的 indexOf，不受此限。 */
const MAX_PLAIN_LEN = 100000;

/* 超长摘录只取前 300 字参与模糊打分：正常摘录是 15-60 字（契约 4），
   真出现几百字的摘录说明模型在整段复制，此时精确级早已命中；
   若精确级没中，窗口再长也只是把 O(win²) 放大到没意义的地步。 */
const MAX_FUZZY_NEEDLE = 300;

/* 三类要剥掉的字符分开写，便于对着契约逐条核对。
   引号类在契约里写作「「」『』""''《》〈〉」，但探针源码里那两个双引号与单引号
   实际是 ASCII 直引号（U+0022 / U+0027）——「换引号」类用例正是把「」换成 ASCII
   直引号，所以直引号必须收。而模型输出中文时用的多是弯引号（U+201C/D、U+2018/9），
   契约的写法本意也是覆盖它们。两种都收，否则真实模型输出会退化成匹配失败。 */
const RE_SPACE = /\s+/g;                                        // 空白（\s 已含全角空格 U+3000、换行）
const RE_QUOTE = /[「」『』"'“”‘’《》〈〉]/g;                      // 引号与书名号（直引号 + 弯引号）
const RE_PUNCT = /[，。！？；：、…—－\-·]/g;                      // 中文标点与破折号（\- 是转义的字面连字符）

/**
 * 归一化：去掉空白、引号类、标点，只留可比对的正文骨架。
 * 为什么去空白：EPUB 正文里中文段落被换行和缩进切碎，模型摘录时又会把空白
 * 抹平，不统一去掉就永远对不上。
 */
export function normalizeText(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(RE_SPACE, '').replace(RE_QUOTE, '').replace(RE_PUNCT, '');
}

/**
 * 最长公共连续子串（LCS）的长度。
 * 为什么必须是「连续」子串而不是字符集合计数：中文里「夜晚的灯下最适合记事」
 * 和它的倒序字符完全相同，纯计数会给出 1.0 的错误高分，把完全不相关的内容
 * 判成命中。连续子串要求顺序也一致，倒序/乱序自然得低分。
 *
 * 为什么用滚动数组：只保留上一行，O(n) 空间。正文上万字、滑窗又要调很多次，
 * 开二维数组会在移动端直接爆内存。
 * 为什么是 Uint16Array：调用方把摘录截到 300 字以内，窗口不长于摘录，
 * 所以公共子串长度不会超过 300，远小于 65535。
 */
function lcsLen(a, b) {
  const n = b.length;
  let prev = new Uint16Array(n + 1);
  let cur = new Uint16Array(n + 1);
  let best = 0;
  for (let i = 1; i <= a.length; i++) {
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      if (ca === b.charCodeAt(j - 1)) {
        const v = prev[j - 1] + 1;
        cur[j] = v;
        if (v > best) best = v;
      } else {
        cur[j] = 0;
      }
    }
    // 换行复用，旧的那行直接当下一轮的草稿并清零，避免每次 new 数组
    const t = prev; prev = cur; cur = t;
    cur.fill(0);
  }
  return best;
}

/* 一级：归一化后精确 indexOf。命中时 len 取摘录长度。 */
function matchExact(h, n) {
  const i = h.indexOf(n);
  return i < 0 ? null : { start: i, len: n.length, method: 'exact' };
}

/* 二级：取摘录前 12 字做前缀查找。命中时 len 只算前缀长度——
   摘录的后半句可能已被模型改写，不能把没验证过的尾巴也画进高亮。 */
function matchPrefix(h, n) {
  if (n.length < MIN_PREFIX_LEN) return null;
  const probe = n.slice(0, PREFIX_TAKE);
  const i = h.indexOf(probe);
  return i < 0 ? null : { start: i, len: probe.length, method: 'prefix' };
}

/* 三级：滑窗 + LCS 占比。窗口长度取摘录长度，逐窗比较最长公共连续片段。 */
function matchFuzzy(h, n) {
  if (n.length < MIN_FUZZY_LEN) return null;
  const needle = n.length > MAX_FUZZY_NEEDLE ? n.slice(0, MAX_FUZZY_NEEDLE) : n;
  const win = Math.min(needle.length, h.length);
  if (win < MIN_FUZZY_LEN) return null;

  /* 步长取 win/8：逐字符滑在长正文里是纯浪费，相邻窗口的内容高度重叠，
     隔八分之一窗长采样足以找到最佳位置。win 很小时兜底为 1。 */
  const step = Math.max(1, Math.ceil(win / 8));
  /* 分母固定用摘录长度：窗口永远不长于摘录（win 取 min），
     所以等价于探针里的 Math.max(seg.length, n.length)。 */
  const denom = needle.length;
  const last = h.length - win;

  let bestStart = -1;
  let bestScore = 0;
  for (let i = 0; i <= last; i += step) {
    const score = lcsLen(needle, h.slice(i, i + win)) / denom;
    if (score > bestScore) { bestScore = score; bestStart = i; }
    // 已经足够高，没必要再扫下去（正文重复度高时能省掉大半工作）
    if (bestScore >= 0.95) break;
  }
  /* 文末那一窗常常落在步长网格外，单独补一次，避免「摘录在最后一段」时漏命中。
     补测后若更好就采用，否则保持网格上的最优解。 */
  if (last > 0 && last % step !== 0) {
    const score = lcsLen(needle, h.slice(last, last + win)) / denom;
    if (score > bestScore) { bestScore = score; bestStart = last; }
  }

  if (bestScore < FUZZY_MIN_RATIO) return null;
  return { start: bestStart, len: win, method: 'fuzzy:' + bestScore.toFixed(2) };
}

/**
 * 在正文里定位摘录，返回归一化字符区间。
 * 三级降级：exact → prefix → fuzzy，顺序是实验验证过的（契约 1）。
 * 失败返回 null——绝不返回一个「差不多」的位置：假位置比没有位置更糟，
 * 用户点过去看到的是无关段落，会直接失去对整个功能的信任。
 *
 * @param {string} plainText 章节正文（原始或已归一化都行）
 * @param {string} excerpt   模型返回的原文摘录
 * @returns {{start:number,len:number,method:string}|null}
 */
export function locateExcerpt(plainText, excerpt) {
  const h = normalizeText(plainText);
  const n = normalizeText(excerpt);
  // 空摘录没有可比对内容；空正文没有可定位的容器
  if (!h || !n) return null;

  const exact = matchExact(h, n);
  if (exact) return exact;

  const prefix = matchPrefix(h, n);
  if (prefix) return prefix;

  // 前两级都是线性 indexOf，代价可以忽略；模糊级的代价才需要设上限
  if (h.length > MAX_PLAIN_LEN) return null;

  return matchFuzzy(h, n);
}
