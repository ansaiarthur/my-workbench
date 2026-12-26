/* 按资源键串行化的进程内写入队列（工程优化阶段 1）
   ────────────────────────────────────────────────────────────────
   解决什么：集合 JSON 的「读 → 改 → 写」三步如果并发执行，两个请求各自读到旧数组，
   后写的那个会把前一个的修改整份覆盖掉（lost update）。这里把同一集合的完整
   「读-改-写」包进同一个队列任务，后来的任务必须等前一个结束（成功或失败）才开始。

   设计要点（对应任务书阶段 1 的 10 条要求）：
   1. 同一个集合的所有修改都走 enqueue(同一 key)：PUT / DELETE / 批量 / 迁移导入。
   2. 读-改-写整段在任务内部完成（调用方在 task 里 readCollection → 改 → writeCollection）。
   3. 不同 key 互不等待：不同集合各自一条 Promise 链，可并行（见 dataConcurrency.test）。
   4. 队列是「键 → 尾 Promise」的 Map，没有全局大锁。
   5. 底层仍用 dataStore.atomicWrite（tmp → fsync → rename），不改变原子写机制。
   6. 失败隔离：链上保存的是「已消化错误」的 tail（run.then(noop, noop)），
      前一个任务抛错不会卡死后续任务；调用方拿到的仍是原始 resolve/reject。
   7. 批量/迁移只有一个入口，不能绕过队列直接 writeCollection（本文件只导出 enqueue）。
   8. 防嵌套死锁：用 AsyncLocalStorage 记录当前任务已持有的 key；同一异步调用链里
      再次对同一个 key 入队会立刻 reject 并报「会死锁」，而不是永久挂起。
   9. 适用范围：**仅当前 Node 进程内**。跨进程由 dataDirLock.js 的「同一 dataDir 只允许
      一个 server 实例」兜底；本队列不是跨进程锁，不能单独用来防多进程写。
   10. waitForIdle()：等当前所有队列清空（阶段 2 恢复前「等已有写入完成」要用）。
*/

'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

function createWriteQueue() {
  const tails = new Map();      // key -> 该 key 最后一个任务「已消化错误」的尾 Promise
  const active = new Map();     // key -> 当前正在执行的任务数（正常 0/1，用于观测）
  const held = new AsyncLocalStorage(); // 当前异步调用链已持有的 key 集合
  const stats = { enqueued: 0, completed: 0, failed: 0 };

  /**
   * 把任务排到 key 的队尾。
   * @param {string} key 资源键，例如 `collection:library/cards`
   * @param {() => Promise<any>} task 任务（整段读-改-写都在里面）
   * @returns {Promise<any>} 任务自己的结果 / 异常（不会被前一个任务的失败污染）
   */
  function enqueue(key, task) {
    if (typeof key !== 'string' || !key) throw new TypeError('写队列 key 必须是非空字符串');
    if (typeof task !== 'function') throw new TypeError('写队列 task 必须是函数');

    const holding = held.getStore();
    if (holding && holding.has(key)) {
      /* 同一个异步调用链里已经持有该 key，又同步/异步地等自己入队的新任务 → 必然死锁。
         直接报错（调用方会收到 500），比永久挂起更容易定位。 */
      return Promise.reject(new Error(`写队列检测到同键嵌套入队（会死锁）：${key}`));
    }

    stats.enqueued++;
    const prev = tails.get(key) || Promise.resolve();

    const run = prev.then(() => {
      active.set(key, (active.get(key) || 0) + 1);
      const nextHolding = new Set(holding || []);
      nextHolding.add(key);
      return held.run(nextHolding, async () => {
        try {
          const result = await task();
          stats.completed++;
          return result;
        } catch (err) {
          stats.failed++;
          throw err;
        } finally {
          const n = (active.get(key) || 1) - 1;
          if (n <= 0) active.delete(key); else active.set(key, n);
        }
      });
    });

    /* 尾链必须消化错误：否则前一个任务失败会让 next.then(...) 永远不执行、队列永久卡住。
       调用方拿到的是 run（保留原始异常），tail 只用于排队。 */
    const tail = run.then(() => {}, () => {});
    tails.set(key, tail);
    tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return run;
  }

  /** 等当前所有 key 的队列清空。等待期间新入队的任务也会被等到（循环直到没有尾巴）。 */
  async function waitForIdle() {
    while (tails.size) {
      await Promise.all([...tails.values()]);
    }
  }

  /** 观测/测试用快照：当前排队 key、正在执行 key、累计计数。 */
  function snapshot() {
    return {
      queuedKeys: [...tails.keys()],
      active: Object.fromEntries(active),
      ...stats
    };
  }

  return { enqueue, waitForIdle, snapshot };
}

module.exports = { createWriteQueue };
