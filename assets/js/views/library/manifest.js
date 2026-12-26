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
  globalSearch: true,
  /* 阶段 9：CSS 按模块加载。
     styles    = 进入图书馆（外壳 / 阅读器）就要的模块级样式；
     tabStyles = 5 个 Tab 的专属样式，切到该 Tab 时由 index.js 的 redraw 先 await 再渲染。 */
  styles: ['library.css', 'library-ui.css'],
  tabStyles: {
    shelf: ['library-shelf.css'],
    review: ['library-review.css'],
    stats: ['library-stats.css'],
    skills: ['library-skills-settings.css'],
    settings: ['library-skills-settings.css']
  }
};
