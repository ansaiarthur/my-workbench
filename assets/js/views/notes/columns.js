/* 便签墙分列布局 · 纯函数层
   ────────────────────────────────────────────────────────────────
   为什么需要这一层：便签墙原来用 CSS column-count，但它的列高平衡算法
   在插入元素时会重排整面墙（实测跨列位移达 269px），导致「拖着便签移动时
   周围便签平滑让位」的推开动画无法成立。改由 JS 分列后，每列是独立容器，
   插入只影响本列，动画才成立。

   本文件只做「给定各卡高度与列数，算出每列装哪几张」，不碰 DOM，
   方便用 Node 直接跑单测（同 study/ 下的纯函数层做法）。

   断点算法用动态规划而非「最短列贪心」：
   贪心会把卡片打乱成行优先（第 1 张进第 1 列、第 2 张进第 2 列…），
   阅读顺序与 column-count 的列优先不一致。DP 在「列优先」约束下
   最小化最高列高，实测参差与 column-count 完全相同（见探针 62）。 */

/* 给定每张卡高度，求 C 列的断点，使「最高的那一列」尽量矮。
   返回 [{ start, end }, ...]，按列顺序；卡片是列优先分配的，
   即第 k 列装 [start, end) 区间，因此阅读顺序天然保持。 */
export function columnBreaks(heights, columns, gap = 14) {
  const n = heights.length;
  const C = Math.max(1, Math.round(columns) || 1);
  if (!n) return Array.from({ length: C }, () => ({ start: 0, end: 0 }));

  /* 前缀和：区间 [j,i) 的列高 = 高度和 + 间隔和，O(1) 求得 */
  const pre = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + heights[i];
  const spanH = (j, i) => (pre[i] - pre[j]) + gap * Math.max(0, i - j - 1);

  /* f[i] = 用当前列数装下前 i 张时，最高的那列的最小高度
     逐列推进，同时记下每列从哪开始（back[c][i]），最后回溯出断点。

     层数取 min(C, n)：列比卡片多时，多出来的层永远只能装 0 张，
     推进它们不会改善任何东西，反而会让回溯从空层开始、直接 break
     导致一张卡都分配不出去（真实踩过）。空列在最后补。 */
  const L = Math.max(1, Math.min(C, n));
  let f = new Array(n + 1).fill(Infinity);
  f[0] = 0;
  const back = [];
  for (let c = 1; c <= L; c++) {
    const nf = new Array(n + 1).fill(Infinity);
    const bk = new Array(n + 1).fill(-1);
    for (let i = 1; i <= n; i++) {
      /* 从后往前扫，先命中的往往是更均衡的切法，但不依赖顺序正确性 */
      for (let j = i - 1; j >= 0; j--) {
        if (f[j] === Infinity) continue;
        const v = Math.max(f[j], spanH(j, i));
        if (v < nf[i]) { nf[i] = v; bk[i] = j; }
      }
    }
    f = nf;
    back.push(bk);
  }

  /* 回溯：从最后一层（装完全部卡片）往回走 */
  const out = [];
  let i = n;
  for (let c = L; c >= 1; c--) {
    const j = back[c - 1][i];
    if (j < 0) break;
    out.push({ start: j, end: i });
    i = j;
  }
  out.reverse();

  /* 补齐到 C 列，且空列补在**右侧**（push 不是 unshift）：
     column-count 的行为是内容靠左、空列留白在右。补到左边会把卡片挤到右半边。 */
  while (out.length < C) out.push({ start: n, end: n });
  return out;
}

/* 把 items 按断点分到各列，返回 [[item...], ...]。
   渲染层只需要这个结果，不必自己处理下标边界。 */
export function distribute(items, columns, heightOf, gap = 14) {
  const list = Array.from(items || []);
  if (!list.length) return Array.from({ length: Math.max(1, columns || 1) }, () => []);
  const heights = list.map(it => Math.max(0, Number(heightOf(it)) || 0));
  const breaks = columnBreaks(heights, columns, gap);
  return breaks.map(b => list.slice(b.start, b.end));
}

/* 列数上限按可用宽度收敛：窗口太窄时 7 列会把卡片压成一条。
   这替代了原来的媒体查询（媒体查询会覆盖用户手选的列数，用户明确要求可手设）。 */
export function effectiveColumns(want, width) {
  const w = Math.max(0, Number(width) || 0);
  const c = Math.max(1, Math.round(Number(want) || 1));
  if (!w) return c;
  /* 便签墙要读得下正文，单列至少 150px；间隔 14px */
  const fit = Math.floor((w + 14) / (150 + 14));
  return Math.max(1, Math.min(c, fit));
}
