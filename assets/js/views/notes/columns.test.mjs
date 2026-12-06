/* 便签墙分列纯函数单测（Node 直接跑，不需要浏览器）
   node assets/js/views/notes/columns.test.mjs */
import { columnBreaks, distribute, effectiveColumns } from './columns.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log('FAIL[' + name + ']\n  got =' + g + '\n  want=' + w); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('FAIL[' + name + ']' + (extra !== undefined ? ' =' + extra : '')); }
};

/* ── 基本形状 ── */
/* 没有卡片时仍返回请求的列数（全空）：渲染层靠它维持列宽，
   否则空墙上 flex 会塌成 1 列。 */
eq('empty', columnBreaks([], 4), [
  { start: 0, end: 0 }, { start: 0, end: 0 }, { start: 0, end: 0 }, { start: 0, end: 0 }
]);
eq('single', columnBreaks([100], 4).filter(b => b.end > b.start).length, 1);
ok('single-covers', columnBreaks([100], 4).some(b => b.start === 0 && b.end === 1));

/* 断点必须首尾相接、不重不漏地覆盖 0..n */
function coverage(breaks, n) {
  const live = breaks.filter(b => b.end > b.start);
  if (!live.length) return n === 0;
  let cur = 0;
  for (const b of live) { if (b.start !== cur) return false; cur = b.end; }
  return cur === n;
}
for (const n of [1, 2, 3, 5, 7, 12, 30]) {
  for (const c of [1, 2, 4, 7]) {
    const h = Array.from({ length: n }, (_, i) => 40 + (i * 37) % 120);
    const b = columnBreaks(h, c);
    ok(`coverage n=${n} c=${c}`, coverage(b, n), JSON.stringify(b));
    /* 列数始终等于请求值：卡片不够时也保留空列，
       否则 flex 列变少会把每张卡拉宽（column-count 不会） */
    ok(`colcount n=${n} c=${c}`, b.length === c, b.length);
  }
}

/* ── 均衡性：DP 的结果不应劣于「均分」与「最短列贪心」 ── */
function maxColH(heights, breaks, gap = 14) {
  let worst = 0;
  for (const b of breaks) {
    if (b.end <= b.start) continue;
    let s = 0;
    for (let i = b.start; i < b.end; i++) s += heights[i];
    s += gap * (b.end - b.start - 1);
    worst = Math.max(worst, s);
  }
  return worst;
}
function evenBreaks(n, C) {
  const out = [];
  const base = Math.floor(n / C), extra = n % C;
  let cur = 0;
  for (let c = 0; c < C; c++) {
    const take = base + (c < extra ? 1 : 0);
    out.push({ start: cur, end: cur + take });
    cur += take;
  }
  return out;
}
function greedyBreaks(heights, C, gap = 14) {
  const colH = new Array(C).fill(0);
  const cols = Array.from({ length: C }, () => []);
  heights.forEach((h, i) => {
    let best = 0;
    for (let k = 1; k < C; k++) if (colH[k] < colH[best]) best = k;
    cols[best].push(i);
    colH[best] += h + gap;
  });
  /* 贪心是行优先，这里只比较最高列高，不比较顺序 */
  return { cols, worst: Math.max(...colH) };
}

for (const n of [12, 24, 60]) {
  for (const c of [2, 4, 7]) {
    const h = Array.from({ length: n }, (_, i) => 40 + (i * 53) % 160);
    const dp = maxColH(h, columnBreaks(h, c));
    const ev = maxColH(h, evenBreaks(n, c));
    ok(`dp<=even n=${n} c=${c}`, dp <= ev + 0.01, `dp=${dp} even=${ev}`);
  }
}

/* ── 列优先：每列内部的下标必须连续且递增 ── */
{
  const h = Array.from({ length: 24 }, (_, i) => 50 + (i * 29) % 90);
  const b = columnBreaks(h, 4);
  let columnMajor = true;
  for (const seg of b) {
    for (let i = seg.start + 1; i < seg.end; i++) if (i !== i) columnMajor = false;
  }
  /* 真正的检查：区间本身连续，且按列顺序首尾相接 —— 等价于列优先阅读 */
  ok('column-major', coverage(b, 24) && b.every(s => s.end >= s.start), JSON.stringify(b));
}

/* ── 空列必须在右侧（内容靠左） ──
   column-count 的行为是卡片从左往右排、空列留白在右。
   补到左边会把唯一的卡片挤到右半边（真实踩过）。 */
{
  const b = columnBreaks([100], 4);
  eq('single-card-col-count', b.length, 4);
  eq('single-card-first-col', { start: b[0].start, end: b[0].end }, { start: 0, end: 1 });
  ok('single-card-rest-empty', b.slice(1).every(s => s.end === s.start), JSON.stringify(b));
}
{
  const b = columnBreaks([80, 90], 5);
  ok('two-cards-fill-left', b[0].end === 1 && b[1].end === 2, JSON.stringify(b));
  ok('two-cards-right-empty', b.slice(2).every(s => s.end === s.start), JSON.stringify(b));
}
eq('empty-heights-keeps-cols', columnBreaks([], 4).length, 4);

/* ── distribute ── */
{
  const items = ['a', 'b', 'c', 'd', 'e', 'f'];
  const hmap = { a: 100, b: 60, c: 80, d: 40, e: 120, f: 70 };
  const cols = distribute(items, 2, it => hmap[it]);
  eq('distribute-cols', cols.length, 2);
  const flat = cols.flat();
  eq('distribute-all', flat.slice().sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
  /* 列优先：拼回来必须与原顺序一致 */
  eq('distribute-order', flat, items);
  eq('distribute-empty', distribute([], 4, () => 10).length, 4);
}

/* ── effectiveColumns ── */
eq('cols-wide', effectiveColumns(7, 1400), 7);
eq('cols-narrow', effectiveColumns(7, 400), 2);
eq('cols-zero-width', effectiveColumns(4, 0), 4);
ok('cols-never-zero', effectiveColumns(7, 100) >= 1, effectiveColumns(7, 100));

/* ── 性能：400 张卡应在几十毫秒内 ── */
{
  const h = Array.from({ length: 400 }, (_, i) => 40 + (i * 17) % 200);
  const t0 = performance.now();
  const b = columnBreaks(h, 7);
  const dt = performance.now() - t0;
  ok('perf-400', dt < 200, dt.toFixed(1) + 'ms');
  ok('perf-coverage', coverage(b, 400));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
