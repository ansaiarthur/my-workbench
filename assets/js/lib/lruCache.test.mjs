/* 缓存 LRU 容器单测（Node 直接跑，不需要浏览器）
   node assets/js/lib/lruCache.test.mjs
   为什么这些断言值得写：search.js 与 state.js 的失效语义靠这个容器兜底，
   容量 / 淘汰顺序写错不会立刻报错，只会在跑了一整天后表现为「内存一直涨」
   或「刚保存的标注读不到」。所以这里把「上限、最近使用、显式失效」三件事钉死。 */
import { createLruCache } from './lruCache.js';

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
const throwsRange = (name, fn) => {
  try { fn(); fail++; console.log('FAIL[' + name + '] 没有抛错'); }
  catch (e) {
    if (e instanceof RangeError) pass++;
    else { fail++; console.log('FAIL[' + name + '] 抛错类型不对: ' + e); }
  }
};

/* ── 与 Map 一致的基础语义（能直接替换裸 Map 的前提） ── */
{
  const c = createLruCache(3);
  eq('size-empty', c.size, 0);
  eq('get-missing', c.get('x'), undefined);
  ok('has-missing', c.has('x') === false);
  c.set('a', 1);
  ok('has-hit', c.has('a') === true);
  eq('get-hit', c.get('a'), 1);
  eq('size-one', c.size, 1);
  /* 同一个键覆盖写不能把容量撑大——反复保存标注时会走这条路径 */
  c.set('a', 2);
  eq('overwrite-value', c.get('a'), 2);
  eq('overwrite-size', c.size, 1);
  ok('set-returns-cache', c.set('b', 3) === c);
  eq('delete-hit', c.delete('a'), true);
  eq('delete-miss', c.delete('never'), false);
  eq('size-after-delete', c.size, 1);
  c.clear();
  eq('size-after-clear', c.size, 0);
  ok('clear-has', c.has('b') === false);
  c.set('c', 4);                          // clear 之后还能正常用
  eq('set-after-clear', c.get('c'), 4);
}

/* 键按引用比较，与 Map 相同：虽然当前两个调用方都用字符串 bookId，
   容器本身不该假定键类型（否则回调里传对象就会静默错配） */
{
  const c = createLruCache(2);
  const k1 = { id: 1 }, k2 = { id: 1 };
  c.set(k1, 'one');
  ok('object-key-hit-same-ref', c.get(k1) === 'one');
  ok('object-key-miss-other-ref', c.get(k2) === undefined);
  c.set(k2, 'two');
  eq('object-key-size', c.size, 2);
}

/* 值是空数组或 undefined：chunks 可能是 []，失效靠 delete 而不是「值为假」判断，
   所以 has 与 get 必须分开看，不能写成 if (get(k)) 的捷径 */
{
  const c = createLruCache(2);
  c.set('empty', []);
  eq('empty-array-hit', c.get('empty'), []);
  ok('empty-array-has', c.has('empty'));
  c.set('undef', undefined);
  ok('undefined-value-still-key', c.has('undef') === true);
  eq('undefined-value-size', c.size, 2);
}

/* ── 容量上限 & 淘汰最久未用 ── */
{
  const c = createLruCache(3);
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  eq('cap-size', c.size, 3);
  eq('keys-insert-order', [...c.keys()], ['a', 'b', 'c']);
  c.set('d', 4);
  eq('cap-size-after-overflow', c.size, 3);
  ok('evict-oldest-gone', c.has('a') === false);
  eq('evict-keeps-newest', [...c.keys()], ['b', 'c', 'd']);
}

/* get 命中即刷新顺序：a 被读过就不能再最先淘汰 */
{
  const c = createLruCache(2);
  c.set('a', 1); c.set('b', 2);
  c.get('a');
  eq('get-refresh-keys', [...c.keys()], ['b', 'a']);
  c.set('c', 3);
  ok('get-refresh-keeps-a', c.has('a') === true);
  ok('get-refresh-evicts-b', c.has('b') === false);
}

/* has 只探测不续命：批量判断存在性不该改变淘汰顺序 */
{
  const c = createLruCache(2);
  c.set('a', 1); c.set('b', 2);
  c.has('a');
  c.set('c', 3);
  ok('has-does-not-refresh', c.has('a') === false);
}

/* 覆盖写也刷新使用顺序：刚保存的键是最新的 */
{
  const c = createLruCache(2);
  c.set('a', 1); c.set('b', 2); c.set('a', 11);
  eq('overwrite-refresh-order', [...c.keys()], ['b', 'a']);
  c.set('c', 3);
  ok('overwrite-refresh-keeps-a', c.has('a') === true);
  ok('overwrite-refresh-evicts-b', c.has('b') === false);
}

/* ── 边界容量 maxEntries = 1 ── */
{
  const c = createLruCache(1);
  c.set('a', 1);
  c.set('b', 2);
  eq('cap1-size', c.size, 1);
  eq('cap1-holds-last', [...c.keys()], ['b']);
  eq('cap1-get', c.get('b'), 2);
  c.get('a');                             // 未命中不得复活旧键
  eq('cap1-miss-no-resurrect', [...c.keys()], ['b']);
  c.delete('b');
  eq('cap1-delete-size', c.size, 0);
  c.set('c', 3);
  eq('cap1-reuse', c.get('c'), 3);
  eq('cap1-empty-keys', [...createLruCache(1).keys()], []);
}

/* ── 删除 / 清空与容量计数的互动 ── */
{
  const c = createLruCache(2);
  c.set('a', 1); c.set('b', 2);
  c.delete('a');
  c.set('c', 3);                          // 空出的位置不该提前淘汰 b
  eq('delete-frees-slot', [...c.keys()], ['b', 'c']);
  c.delete('b'); c.delete('c');
  eq('delete-all-size', c.size, 0);
}

/* ── 热点键在大量插入中存活：这就是 LRU 对「反复搜同一本书」的收益 ── */
{
  const c = createLruCache(3);
  c.set('hot', 'H');
  c.set('x', 0);
  c.set('y', 1);
  for (let i = 0; i < 200; i++) {
    c.get('hot');                         // 每次插入前读一次，hot 永远最新
    c.set('t' + i, i);
  }
  ok('hot-survives', c.has('hot') === true);
  eq('hot-size', c.size, 3);
}

/* ── 模拟真实规模：1000 本书只保留最近 20 本（两个缓存的实际配置） ── */
{
  const c = createLruCache(20);
  for (let i = 0; i < 1000; i++) c.set('book' + i, [i]);
  eq('books-cap', c.size, 20);
  eq('books-first-evicted', c.get('book0'), undefined);
  ok('books-last-kept', c.has('book999'));
  eq('books-keys-tail', [...c.keys()].slice(0, 2), ['book980', 'book981']);
}

/* ── 非法容量直接报错：上限是契约，配错了不能静默退化成无界或 0 ── */
throwsRange('cap-zero', () => createLruCache(0));
throwsRange('cap-negative', () => createLruCache(-1));
throwsRange('cap-fraction', () => createLruCache(1.5));
throwsRange('cap-nan', () => createLruCache(NaN));
throwsRange('cap-infinity', () => createLruCache(Infinity));
throwsRange('cap-string', () => createLruCache('20'));
throwsRange('cap-missing', () => createLruCache());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
