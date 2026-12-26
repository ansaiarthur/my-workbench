/* 跨模块搜索意图（阶段 8 · Ctrl+K 快捷跳转）
   ────────────────────────────────────────────────────────────────
   Ctrl+K 面板底部「在随手记中搜索 "xxx" / 在任务中搜索 "xxx"」点了之后：
   只把「关键词字符串」交给目标模块，由目标模块自己的搜索框消费——
   不 import 任何其它模块的 store，不读它的数据；数据隔离不变。
   用 sessionStorage 而不是 localStorage：只在本标签页生效，刷新后不会粘着。 */

const PREFIX = 'mw.crossSearch.';

export function setCrossSearch(moduleKey, query) {
  const q = String(query == null ? '' : query).trim();
  if (!q) return;
  try { sessionStorage.setItem(PREFIX + moduleKey, q); } catch { /* 隐私模式禁用 storage 时静默失败 */ }
}

/* 取走（一次性消费）：目标模块 mount 时读，读完即删 */
export function takeCrossSearch(moduleKey) {
  try {
    const q = sessionStorage.getItem(PREFIX + moduleKey) || '';
    sessionStorage.removeItem(PREFIX + moduleKey);
    return q;
  } catch { return ''; }
}
