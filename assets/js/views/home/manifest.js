/* 首页模块 manifest
   ────────────────────────────────────────────────────────────────
   为什么 manifest 单独一个文件：注册表与侧栏只需要元信息，不应该
   为了画一个导航项就把整个模块的业务代码（EPUB 解析、IndexedDB 封装）加载进来。 */

export default {
  key: 'home',
  title: '首页',
  sub: '模块总览',
  icon: 'home',
  version: '0.1.0',
  schemaVersion: 1,
  group: '',
  order: 10,
  status: 'ready',
  /* 内容区没有独立大标题，所以顶栏保留标题 */
  hideTopbarTitle: false,
  /* 全局搜索（Ctrl K）属于图书馆，首页不提供 */
  globalSearch: false,
  /* 阶段 9：首页的样式全在公共 shell.css 里，没有模块专属 CSS */
  styles: []
};
