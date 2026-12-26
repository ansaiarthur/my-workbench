/* 任务管理模块 manifest
   ────────────────────────────────────────────────────────────────
   第一个按模块契约从零新建的模块（P2 试点）。
   只放元信息，不含业务代码；侧栏、路由、首页都只读这份清单。 */
export default {
  key: 'tasks',
  title: '任务管理',
  sub: '待办与计划 · 本地保存',
  icon: 'task',
  version: '0.1.0',
  schemaVersion: 1,   // 任务 DB v1（tasks store）
  group: '工作区',
  order: 40,
  status: 'ready',
  /* 页面内容区已有大标题，顶栏不再重复 */
  hideTopbarTitle: true,
  /* 任务模块没有全局搜索，Ctrl K 仍只服务图书馆 */
  globalSearch: false,
  /* 阶段 9：模块专属 CSS，进入模块时由 shell/styles.js 按需加载（不再写在 index.html） */
  styles: ['tasks.css']
};
