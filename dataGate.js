/* 数据恢复期间的读写闸门（工程优化阶段 2）
   ────────────────────────────────────────────────────────────────
   恢复（目录切换）期间，正在进行的写入必须**先完成**，新到的请求必须**被拒绝**：
     · tryEnter()：请求进入数据接口前同步调用；闸门关闭时返回 null（调用方回 503）。
       返回的 release 在响应结束后调用（流式响应要等 finish/close）。
     · runExclusive(fn)：恢复请求独占执行——先把闸门关上（同步，不再放新请求进来），
       等已有 active 归零（= 已在处理的请求都结束了），再执行 fn；finally 重新开门。
   为什么不用「排队等恢复结束再执行」：一个在恢复前发起、恢复后才执行的 PUT 写的是旧数据，
   可能把刚恢复的内容又覆盖掉；明确拒绝（503 + 稍后重试）更安全。
   为什么不是锁文件：这是**进程内**协作，跨进程单写者由 dataDirLock.js 保证。 */

'use strict';

function createDataGate() {
  let paused = false;
  let active = 0;
  const idleWaiters = new Set();

  /** 尝试进入。闸门关闭 → null；否则返回幂等的 release()。 */
  function tryEnter() {
    if (paused) return null;
    active++;
    let released = false;
    return function release() {
      if (released) return;
      released = true;
      active--;
      if (active === 0) {
        for (const w of [...idleWaiters]) { idleWaiters.delete(w); w(); }
      }
    };
  }

  /** 独占执行：关闸 → 等 active 归零 → 执行 → 开闸。已有独占在执行时抛 GATE_BUSY。 */
  async function runExclusive(fn) {
    if (paused) {
      const err = new Error('已有数据恢复操作正在进行，请稍后再试');
      err.code = 'GATE_BUSY';
      throw err;
    }
    paused = true;
    try {
      if (active > 0) await new Promise(resolve => idleWaiters.add(resolve));
      return await fn();
    } finally {
      paused = false;
    }
  }

  function snapshot() {
    return { paused, active };
  }

  return { tryEnter, runExclusive, snapshot };
}

module.exports = { createDataGate };
