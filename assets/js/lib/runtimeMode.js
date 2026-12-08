/* 运行模式：数据存在哪里、是否探针页
   ────────────────────────────────────────────────────────────────
   为什么单独一个文件：'mw.data.mode' 这个键、以及「探针页要不要参与自动迁移」
   现在 settingsSync 和 taskStore 都要判断。各写一份的话，改一处忘一处就会出现
   「设置已经切到服务端、任务还在写 IndexedDB」这种半迁移状态。

   模式取值：
     · 未设置 —— 还没决定。首次访问时由各模块自己尝试接管（能连上服务端就用服务端）
     · 'server' —— 用服务端 data/
     · 'idb'    —— 强制回滚到浏览器本地库，不连服务端

   探针页（/tools/probes/）一律不参与自动迁移：一个探针写入的数据会污染下一个探针的基线，
   整套回归就不再可重复。需要测服务端路径的探针自己显式调用（见 _probe78 / _probe79）。 */

export const DATA_MODE_KEY = 'mw.data.mode';

export function dataMode() {
  return localStorage.getItem(DATA_MODE_KEY) || '';
}
export function setDataMode(v) {
  localStorage.setItem(DATA_MODE_KEY, v);
}
export function isIdbMode() {
  return dataMode() === 'idb';
}
export function isProbePage() {
  return location.pathname.includes('/tools/probes/');
}
