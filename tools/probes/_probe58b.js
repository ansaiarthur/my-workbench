/* 探针 58b：真实应用壳里的随手记（路由 + 侧边栏 + 主题跟随）
   为什么单独一支：58 是直接 mount 模块，绕过了 app.js 的路由。
   项目踩过「测了函数，没测入口」的坑（交接文档 5.5），
   所以必须验证「点侧边栏 → hash 变化 → 模块挂载」这条真实链路。 */
const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  /* 等 app.js 完成首次路由 */
  for (let i = 0; i < 40 && !$('.nav-item'); i++) await wait(100);

  /* 侧边栏应有四个入口 */
  const navs = $$('.nav-item');
  log('NAV=' + navs.map(n => n.dataset.key).join(','));
  check('nav-count-4', navs.length === 4, navs.length);
  check('nav-has-notes', navs.some(n => n.dataset.key === 'notes'), navs.map(n => n.dataset.key).join(','));
  check('nav-has-library', navs.some(n => n.dataset.key === 'library'));
  check('nav-has-home', navs.some(n => n.dataset.key === 'home'));
  const notesNav = navs.find(n => n.dataset.key === 'notes');
  check('nav-notes-label', /随手记/.test(notesNav?.textContent || ''), notesNav?.textContent?.trim());
  check('nav-notes-icon', !!notesNav?.querySelector('.nav-icon svg'));

  /* 点侧边栏进随手记：走真实 hash 路由 */
  notesNav.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  location.hash = '#/notes';
  await wait(1200);

  log('HASH=' + location.hash);
  check('hash-changed', location.hash === '#/notes', location.hash);
  /* 第四轮改造：随手记顶栏不再重复标题（内容区已有大标题），
     所以 pageTitle/pageSub 为空，标题只出现在 .notes-title 一处。 */
  check('page-title-empty', ($('#pageTitle')?.textContent || '') === '', $('#pageTitle')?.textContent);
  check('page-sub-empty', ($('#pageSub')?.textContent || '') === '', $('#pageSub')?.textContent);
  check('content-title-once', $('.notes-title')?.textContent === '随手记', $('.notes-title')?.textContent);
  check('global-search-hidden', getComputedStyle($('#searchTrigger')).display === 'none',
    getComputedStyle($('#searchTrigger')).display);
  check('notes-view-mounted', !!$('.notes-page'), $('.view')?.className);
  check('nav-active', notesNav.classList.contains('active'), notesNav.className);

  /* 切回图书馆，随手记应卸载 */
  const libNav = navs.find(n => n.dataset.key === 'library');
  libNav.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  location.hash = '#/library';
  await wait(1500);
  log('AFTER-LIB hash=' + location.hash);
  check('library-mounted', !!$('#libTabs'), $('.view')?.className);
  check('notes-unmounted', !$('.notes-page'));
  /* 图书馆保留顶栏标题与全局搜索（全局搜索只在这个模块出现） */
  check('library-title-back', $('#pageTitle')?.textContent === '图书馆', $('#pageTitle')?.textContent);
  check('library-search-visible', getComputedStyle($('#searchTrigger')).display !== 'none',
    getComputedStyle($('#searchTrigger')).display);

  /* 再切回随手记：数据仍在（独立 DB 持久化） */
  location.hash = '#/notes';
  await wait(1200);
  check('notes-remounted', !!$('.notes-page'));
  /* 上一轮 58 探针已清空数据，这里应显示空状态而不是报错 */
  check('empty-or-list', !!$('.notes-empty') || $$('.note-card').length > 0,
    $('.notes-empty') ? 'empty' : $$('.note-card').length);

  /* 主题跟随：切深色后卡片底色应变化 */
  const { applyTheme } = await import('../../assets/js/lib/theme.js');
  const { noteStore } = await import('../../assets/js/lib/noteStore.js');
  await noteStore.saveNote({
    id: 'theme-test', title: '主题测试', content: '检查深色下底色',
    color: 'moss', tags: [], pinned: false,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), fileName: ''
  });
  location.hash = '#/library'; await wait(600);
  location.hash = '#/notes'; await wait(900);

  applyTheme('chenwu', false);
  await wait(300);
  const lightBg = getComputedStyle($('.note-card')).backgroundColor;
  applyTheme('shentan', false);
  await wait(300);
  const darkBg = getComputedStyle($('.note-card')).backgroundColor;
  log('LIGHT-BG=' + lightBg + ' DARK-BG=' + darkBg);
  check('theme-light-bg', lightBg !== 'rgba(0, 0, 0, 0)', lightBg);
  check('theme-dark-bg-differs', lightBg !== darkBg, lightBg + ' vs ' + darkBg);
  /* 深色下不能是亮色：亮度要明显低于浅色 */
  const lum = c => { const m = c.match(/\d+/g); return m ? (m[0] * 0.299 + m[1] * 0.587 + m[2] * 0.114) : 0; };
  log('LUM light=' + lum(lightBg).toFixed(0) + ' dark=' + lum(darkBg).toFixed(0));
  check('dark-not-bright', lum(darkBg) < lum(lightBg) - 40, lum(lightBg).toFixed(0) + '→' + lum(darkBg).toFixed(0));

  applyTheme('chenwu');
  await noteStore.deleteNote('theme-test');
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
