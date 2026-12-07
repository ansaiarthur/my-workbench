/* 图书馆模块 manifest */
export default {
  key: 'library',
  title: '图书馆',
  sub: '本地书库 · AI 可对话',
  icon: 'library',
  version: '1.0.0',
  schemaVersion: 2,   // 图书馆 DB v2（10 个 store）
  group: '工作区',
  order: 20,
  status: 'ready',
  hideTopbarTitle: false,
  /* 全局搜索只服务图书馆：它搜的是书籍正文索引 */
  globalSearch: true
};
