/* 探针 68：模块化壳契约（P0-1）
   ────────────────────────────────────────────────────────────────
   被验证的契约：
   ① 侧栏导航由模块注册表渲染（不再写死 HTML），顺序与 manifest.order 一致
   ② 路由按 manifest 懒加载模块并挂载
   ③ 切换路由时先调用上一个模块的 unmount()
   ④ unmount 之后，模块的全局监听必须失效（Ctrl+J / wb:global-search 不再响应）
   ⑤ 反复切换不会叠加 DOM 或监听（每次都只有一个模块实例） */
const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const go = async hash => {
  location.hash = hash;
  await wait(900);
};

try {
  await wait(1500);   // 等 app.js 初始化与首轮路由

  /* ① 导航由注册表渲染 */
  const navs = $$('.nav-item');
  log('NAV=' + navs.map(n => n.dataset.key).join(','));
  check('nav-count', navs.length === 4, navs.length);
  check('nav-order', navs.map(n => n.dataset.key).join(',') === 'home,library,notes,tasks', navs.map(n => n.dataset.key).join(','));
  check('nav-has-icon', navs.every(n => !!n.querySelector('.nav-icon svg')), navs.map(n => !!n.querySelector('.nav-icon svg')).join(','));
  check('nav-label-notes', /随手记/.test(navs.find(n => n.dataset.key === 'notes')?.textContent || ''));

  /* 默认路由：home */
  check('default-home', /我的工作台/.test($('#view')?.textContent || ''), $('#view')?.textContent?.slice(0, 20));
  check('home-title', $('#pageTitle')?.textContent === '首页', $('#pageTitle')?.textContent);

  /* ② 图书馆 */
  await go('#/library');
  check('library-mounted', !!$('#libTabs'));
  check('library-title', $('#pageTitle')?.textContent === '图书馆', $('#pageTitle')?.textContent);
  check('library-search-visible', getComputedStyle($('#searchTrigger')).display !== 'none');
  check('nav-active-library', $$('.nav-item').find(n => n.dataset.key === 'library')?.classList.contains('active'));

  /* ③ 随手记 */
  await go('#/notes');
  check('notes-mounted', !!$('.notes-page'));
  check('library-unmounted-dom', !$('#libTabs'));
  check('notes-title-empty', ($('#pageTitle')?.textContent || '') === '', $('#pageTitle')?.textContent);
  check('notes-search-only', getComputedStyle($('#searchTrigger')).display === 'none');

  /* ④ 离开图书馆后，全局搜索监听必须已解绑 */
  window.dispatchEvent(new CustomEvent('wb:global-search'));
  await wait(400);
  check('global-search-unhooked', !$('#modalWrap .modal-mask'), $('#modalWrap')?.innerHTML?.slice(0, 30));

  /* ⑤ 离开随手记后，Ctrl+J 必须不再弹表单（unmount 解绑） */
  await go('#/library');
  check('back-to-library', !!$('#libTabs'));
  const before = $$('#modalWrap .modal-mask').length;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true }));
  await wait(400);
  check('ctrl-j-unhooked-after-unmount', $$('#modalWrap .modal-mask').length === before, $$('#modalWrap .modal-mask').length);

  /* ⑥ 反复切换不叠加：每次只应有一个模块实例 */
  let okCycles = true;
  for (let i = 0; i < 3; i++) {
    await go('#/notes');
    if ($$('.notes-page').length !== 1 || $('#libTabs')) okCycles = false;
    await go('#/library');
    if ($$('#libTabs').length !== 1 || $('.notes-page')) okCycles = false;
  }
  check('no-dom-duplication', okCycles);

  /* ⑦ 回到随手记，Ctrl+J 应该重新生效（unmount 后 mount 要能重绑） */
  await go('#/notes');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true }));
  await wait(500);
  check('ctrl-j-rebind-after-remount', !!$('#modalWrap .modal-mask'), $('#modalWrap')?.innerHTML?.slice(0, 40));
  if ($('#modalWrap .modal-mask')) {
    $('#modalWrap [data-act="close-modal"]')?.click();
    await wait(300);
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
