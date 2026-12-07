/* 探针 69 的种子：在 app.js 之前写入旧版（单 key）设置。
   这是经典脚本（非 module），会同步执行，保证 localStorage 在 settings.js 求值前就绪。 */
(function () {
  try {
    localStorage.clear();
    localStorage.setItem('mw.settings', JSON.stringify({
      theme: 'yehang',
      linkMode: 'direct',
      chat: { baseUrl: 'http://old.example/v1', model: 'old-model' },
      layout: { fs: 19, width: 800, widthMode: 'px' },
      ui: { leftWidth: 300, left: 'open' },
      webSearch: { enabled: false },
      study: { trigger: { strategy: 'progressDone' } },
      notes: { wallColumns: 6, viewMode: 'list' },
      privacyNoticeShown: true
    }));
    localStorage.removeItem('mw.shell');
    localStorage.removeItem('mw.module.library');
    localStorage.removeItem('mw.module.notes');
    localStorage.removeItem('mw.settings.migrated');
  } catch (e) { /* 探针环境异常时不阻塞页面 */ }
})();
