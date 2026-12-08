/* 跨请求缓存的最小 LRU 容器
   ────────────────────────────────────────────────────────────────
   为什么需要这个文件：性能契约 C3 要求「所有跨请求缓存声明容量上限与淘汰策略」
   （见 docs/PERF-CONTRACT.md 第 2 节）。搜索切片缓存与标注缓存原来都是裸 Map，
   只增不减：用得越久，常驻的整书 chunks / 标注数组越多。这是 C3 最便宜的修复点，
   换掉容器即可，两个调用方的函数签名与失效语义都不用动。

   为什么用 Map 实现而不是手写双向链表：Map 的插入顺序天然就是淘汰队列，
   命中时先 delete 再 set 就完成了「移到队尾」，淘汰时取第一个键即可，全是 O(1)。
   容量只有 20 条，这点常数差距可以忽略，可读性与「语义和 Map 一致」更重要。

   为什么 has() 不刷新最近使用：has 只回答「在不在」，批量探测存在性不该给缓存续命，
   否则调用方遍历一次就会打乱淘汰顺序；真正读到值的 get() 才算一次使用。
   调用点常见的 `has(key)` 后紧跟 `get(key)` 写法仍会因 get 刷新，行为不受影响。 */

/* 创建一个容量固定的 LRU 缓存，接口是 Map 的子集，可直接替换原来的裸 Map：
   has / get / set / delete / clear / size / keys。
   容量是显式的小整数配置，非法值直接抛错——静默纠正会把调用方的配置错误藏起来，
   而「缓存上限」恰恰是性能契约要约束的东西，不能悄悄失效成无界或 0。 */
export function createLruCache(maxEntries) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(`createLruCache: maxEntries 必须是 >= 1 的整数，收到 ${maxEntries}`);
  }
  const map = new Map();
  /* 命中后把键移到队尾（最近使用）：Map 删掉再插会排到最后，值本身不变 */
  const touch = key => { const value = map.get(key); map.delete(key); map.set(key, value); };
  const cache = {
    has: key => map.has(key),
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      touch(key);
      return value;
    },
    set(key, value) {
      /* 覆盖写也算一次使用：先删再插，顺序自然移到队尾 */
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      /* 超过上限就丢队首（最久未用）；Map 的迭代顺序即使用顺序 */
      while (map.size > maxEntries) map.delete(map.keys().next().value);
      return cache;   // 与 Map.set 返回自身一致，保留链式写法
    },
    delete: key => map.delete(key),
    clear: () => map.clear(),
    get size() { return map.size; },
    keys: () => map.keys()
  };
  return cache;
}
