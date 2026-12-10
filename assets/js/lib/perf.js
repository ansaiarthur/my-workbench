/* 性能埋点小工具：统一 guard，避免探针/Node 环境没有 performance 时抛错。
   只在浏览器里产生条目；measure 名称由调用方约定，见 app.js / registry.js / search.js。 */
const perf = typeof performance !== 'undefined' ? performance : null;

export function mark(name) {
  if (!perf) return;
  try { perf.mark(name); } catch { /* 同名 mark 允许重复 */ }
}

export function measure(name, startMark, endMark) {
  if (!perf) return;
  try {
    if (endMark) perf.measure(name, startMark, endMark);
    else perf.measure(name, startMark);
  } catch { /* 标记缺失时静默，不影响业务 */ }
}
