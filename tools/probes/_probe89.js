/* 探针 89：阶段 9 —— CSS 按模块加载
   ────────────────────────────────────────────────────────────────
   在 iframe 里加载真实 index.html（app.js 真跑，同一 http 源），验证：
     A. 首屏 #/home：只有 main.css + shell.css（link / styleSheets / performance 资源三层）
     B. 进图书馆：library.css / library-ui.css / library-shelf.css 在 #libTabs 出现之前已经 load
     C. 5 个 Tab：专属 CSS 只在第一次点开时加载；skills/settings 共用 library-skills-settings.css（1 个 link）；
        每个 Tab 内容出现的那一刻 link.sheet 已非空（= 渲染前样式就位，无「裸 HTML → 样式到位」闪烁）
     D. 随手记 / 任务：各自 CSS 按需加载 + 计算样式生效
     E. 回图书馆 / 再切 Tab：不新建 link、不重复请求 CSS
     F. <link> 顺序 == STYLE_ORDER（与阶段 9 之前 index.html 的加载顺序一致）
     G. 直链冷启动 #/notes（reload）：只加载 main + shell + notes
   依赖：临时 MW_DATA_DIR 的 server + Edge（tools/cdp-run.js）；不需要 mock-llm。 */

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + JSON.stringify(x) : '')); } };
const j = v => JSON.stringify(v);

const frame = document.getElementById('appFrame');
const fwin = () => frame.contentWindow;
const fdoc = () => frame.contentDocument;

const fileOf = href => decodeURIComponent(new URL(href).pathname.split('/').pop() || '');
const cssLinks = doc => [...doc.querySelectorAll('link[rel~="stylesheet"]')];
const cssFiles = doc => cssLinks(doc).map(l => fileOf(l.href));
const linkByFile = (doc, f) => cssLinks(doc).find(l => fileOf(l.href) === f) || null;
const allSheetsLoaded = doc => cssLinks(doc).every(l => !!l.sheet);
const cssRes = win => win.performance.getEntriesByType('resource').map(e => e.name)
  .filter(n => /\.css(?:\?|$)/.test(n)).map(fileOf);
const cs = (doc, sel) => { const el = doc.querySelector(sel); return el ? fwin().getComputedStyle(el) : null; };

const EXPECTED_ORDER = ['main.css', 'library.css', 'library-ui.css', 'library-shelf.css', 'library-review.css',
  'library-stats.css', 'library-skills-settings.css', 'notes.css', 'tasks.css', 'shell.css'];

async function waitFor(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const v = fn(); if (v) return v; } catch {}
    await wait(20);
  }
  log('TIMEOUT[' + label + ']');
  return null;
}

/* 在「selector 第一次出现」的 MutationObserver 回调里记录：那一刻 cssFile 的 link.sheet 是否已就绪。
   redraw 先 await ensureStyles 再写 DOM → 应为 true；若先写 DOM 后加载 CSS → 这里会是 false。 */
function watchAppear(selector, cssFile) {
  return new Promise(resolve => {
    const doc = fdoc(), w = fwin();
    let done = false;
    const finish = v => { if (done) return; done = true; try { mo.disconnect(); } catch {} resolve(v); };
    const mo = new w.MutationObserver(() => {
      if (!doc.querySelector(selector)) return;
      const l = linkByFile(doc, cssFile);
      finish({ sheet: !!(l && l.sheet), css: cssFiles(doc) });
    });
    mo.observe(doc.documentElement, { childList: true, subtree: true });
    setTimeout(() => finish({ timeout: true }), 15000);
  });
}

try {
  /* ══════════ A. 首屏：只有公共 CSS ══════════ */
  await waitFor(() => fdoc() && fdoc().readyState === 'complete', 20000, 'iframe doc complete');
  await waitFor(() => fdoc().querySelector('#homeCards .home-card:not(.is-loading)'), 30000, 'home rendered');
  await wait(400);

  const doc0 = fdoc(), win0 = fwin();
  check('A1 首屏 stylesheet 只有 main.css + shell.css', j(cssFiles(doc0)) === j(['main.css', 'shell.css']), cssFiles(doc0));
  check('A2 首屏没有 data-mw-style 模块 link', doc0.querySelectorAll('link[data-mw-style]').length === 0);
  check('A3 首屏 styleSheets 已加载（2 个 sheet）', doc0.styleSheets.length === 2 && allSheetsLoaded(doc0), doc0.styleSheets.length);
  check('A4 首屏 CSS 资源请求只有 2 个', j(cssRes(win0)) === j(['main.css', 'shell.css']), cssRes(win0));
  check('A5 公共 shell.css 生效（.home-page max-width 1120px）',
    cs(doc0, '.home-page') && cs(doc0, '.home-page').maxWidth === '1120px', cs(doc0, '.home-page')?.maxWidth);
  const indexHtml = await (await fetch('/')).text();
  const idxLinks = [...indexHtml.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(m => m[1]);
  check('A6 真实 index.html 只静态引用 main.css + shell.css',
    idxLinks.length === 2 && idxLinks.every(x => /assets\/css\/(main|shell)\.css$/.test(x)), idxLinks);
  check('A7 index.html 不再有 library / notes / tasks 的 CSS 链接',
    !/<link[^>]*href="[^"]*(?:library|notes|tasks)[^"]*\.css"/.test(indexHtml));

  /* ══════════ B. 进图书馆：模块级 CSS 先到位，再出现 #libTabs ══════════ */
  const wTabs = watchAppear('#libTabs', 'library-shelf.css');
  fwin().location.hash = '#/library';
  const seenTabs = await wTabs;
  check('B0 图书馆首次渲染时 library-shelf.css 已 load（渲染前样式就位）',
    !seenTabs.timeout && seenTabs.sheet === true, seenTabs);
  const doc1 = fdoc();
  check('B1 进图书馆后 stylesheet 顺序',
    j(cssFiles(doc1)) === j(['main.css', 'library.css', 'library-ui.css', 'library-shelf.css', 'shell.css']), cssFiles(doc1));
  check('B2 图书馆的 CSS 全部 load（sheet 非空）', allSheetsLoaded(doc1));
  check('B3 图书馆 CSS 资源请求 5 个（无重复）',
    j(cssRes(fwin()).slice().sort()) === j(['main.css', 'library.css', 'library-ui.css', 'library-shelf.css', 'shell.css'].sort()), cssRes(fwin()));
  check('B4 library.css 生效（--overlayer-highlight-opacity = 1）',
    fwin().getComputedStyle(doc1.documentElement).getPropertyValue('--overlayer-highlight-opacity').trim() === '1');
  check('B5 library-ui.css 生效（.view.lib-view padding-top 24px）',
    cs(doc1, '#view')?.paddingTop === '24px', cs(doc1, '#view')?.paddingTop);
  /* 书库正文是 async 渲染（await data.books()）→ 等 .shelf-tools 真出现再做计算样式断言 */
  await waitFor(() => fdoc().querySelector('#libBody .shelf-tools'), 15000, 'shelf body rendered');
  const doc1b = fdoc();
  check('B6 library-shelf.css 生效（.shelf-tools flex-direction: column）',
    cs(doc1b, '.shelf-tools')?.flexDirection === 'column', cs(doc1b, '.shelf-tools')?.flexDirection);
  check('B7 library-ui.css 生效（.lib-page .card padding-top 20px，main.css 的 .card 是 16px）',
    cs(doc1b, '#libBody .card')?.paddingTop === '20px', cs(doc1b, '#libBody .card')?.paddingTop);
  check('B8 其余 Tab 的 CSS 此时还没加载', !linkByFile(doc1b, 'library-review.css') && !linkByFile(doc1b, 'library-stats.css') &&
    !linkByFile(doc1b, 'library-skills-settings.css') && !linkByFile(doc1b, 'notes.css') && !linkByFile(doc1b, 'tasks.css'));

  /* ══════════ C. 5 个 Tab：专属 CSS 按 Tab 首次加载，渲染时已就位 ══════════ */
  const wReview = watchAppear('.review-shelf-top', 'library-review.css');
  doc1.querySelector('#libTabs .tab[data-tab=review]').click();
  const seenReview = await wReview;
  check('C1 复习页出现时 library-review.css 已 load', !seenReview.timeout && seenReview.sheet === true, seenReview);
  const doc2 = fdoc();
  check('C1 review：library-review.css 已加入且排在 library.css 之后',
    cssFiles(doc2).indexOf('library-review.css') > cssFiles(doc2).indexOf('library.css') && cssFiles(doc2).includes('library-review.css'), cssFiles(doc2));
  check('C1 library-review.css 生效（.review-shelf-top gap 16px，旧 library.css 是 14px）',
    cs(doc2, '.review-shelf-top')?.gap === '16px', cs(doc2, '.review-shelf-top')?.gap);

  const wStats = watchAppear('.stats-kpi-band', 'library-stats.css');
  doc2.querySelector('#libTabs .tab[data-tab=stats]').click();
  const seenStats = await wStats;
  check('C2 统计页出现时 library-stats.css 已 load', !seenStats.timeout && seenStats.sheet === true, seenStats);
  const doc3 = fdoc();
  check('C2 library-stats.css 生效（.stats-kpi-band display grid）',
    cs(doc3, '.stats-kpi-band')?.display === 'grid', cs(doc3, '.stats-kpi-band')?.display);
  check('C2 统计页有 .lib-page-stats', !!doc3.querySelector('.lib-page-stats'));

  const wSkills = watchAppear('.sk-page', 'library-skills-settings.css');
  doc3.querySelector('#libTabs .tab[data-tab=skills]').click();
  const seenSkills = await wSkills;
  check('C3 技能页出现时 library-skills-settings.css 已 load', !seenSkills.timeout && seenSkills.sheet === true, seenSkills);
  const doc4 = fdoc();
  check('C3 library-skills-settings.css 生效（.sk-title 20px）',
    cs(doc4, '.sk-title')?.fontSize === '20px', cs(doc4, '.sk-title')?.fontSize);

  const wSettings = watchAppear('.set-page', 'library-skills-settings.css');
  doc4.querySelector('#libTabs .tab[data-tab=settings]').click();
  const seenSettings = await wSettings;
  check('C4 设置页出现时 CSS 已 load（共用 library-skills-settings.css）',
    !seenSettings.timeout && seenSettings.sheet === true, seenSettings);
  const doc5 = fdoc();
  check('C4 skills / settings 共用同一个 link（library-skills-settings.css 只出现 1 次）',
    cssFiles(doc5).filter(f => f === 'library-skills-settings.css').length === 1, cssFiles(doc5));
  check('C4 设置页 .set-title 20px（CSS 生效）', cs(doc5, '.set-title')?.fontSize === '20px', cs(doc5, '.set-title')?.fontSize);

  const expAfterTabs = ['main.css', 'library.css', 'library-ui.css', 'library-shelf.css', 'library-review.css',
    'library-stats.css', 'library-skills-settings.css', 'shell.css'];
  check('C5 5 个 Tab 都点过后的 stylesheet 顺序 == 预期（shell.css 最后）', j(cssFiles(doc5)) === j(expAfterTabs), cssFiles(doc5));
  check('C5 无重复 link', new Set(cssFiles(doc5)).size === cssFiles(doc5).length, cssFiles(doc5));
  check('C5 CSS 资源请求 8 个（每个文件只请求一次）', cssRes(fwin()).length === 8, cssRes(fwin()));

  /* ══════════ D. 随手记 / 任务：按模块加载 ══════════ */
  fwin().location.hash = '#/notes';
  await waitFor(() => fdoc().querySelector('.notes-page'), 15000, 'notes rendered');
  const doc6 = fdoc();
  check('D1 notes.css 按需加载（sheet 非空）', !!linkByFile(doc6, 'notes.css') && !!linkByFile(doc6, 'notes.css').sheet);
  check('D1 notes.css 生效（.notes-page padding-top 18px）',
    cs(doc6, '.notes-page')?.paddingTop === '18px', cs(doc6, '.notes-page')?.paddingTop);
  check('D1 notes.css 排在 library 的 CSS 之后、shell.css 之前',
    cssFiles(doc6).indexOf('notes.css') > cssFiles(doc6).indexOf('library-skills-settings.css') &&
    cssFiles(doc6).indexOf('notes.css') < cssFiles(doc6).indexOf('shell.css'), cssFiles(doc6));
  check('D1 CSS 资源请求 9 个', cssRes(fwin()).length === 9, cssRes(fwin()).length);

  fwin().location.hash = '#/tasks';
  await waitFor(() => fdoc().querySelector('.tasks-page'), 15000, 'tasks rendered');
  const doc7 = fdoc();
  check('D2 tasks.css 按需加载（sheet 非空）', !!linkByFile(doc7, 'tasks.css') && !!linkByFile(doc7, 'tasks.css').sheet);
  check('D2 tasks.css 生效（.tasks-page padding-top 18px）',
    cs(doc7, '.tasks-page')?.paddingTop === '18px', cs(doc7, '.tasks-page')?.paddingTop);
  check('D2 全部模块都访问后 stylesheet 顺序 == STYLE_ORDER', j(cssFiles(doc7)) === j(EXPECTED_ORDER), cssFiles(doc7));
  check('D2 CSS 资源请求 10 个（每个文件恰好一次）', cssRes(fwin()).length === 10, cssRes(fwin()));
  check('D2 没有加载失败标记（data-mw-style-error）', doc7.querySelectorAll('link[data-mw-style-error]').length === 0);

  /* ══════════ E. 回图书馆：不重复加载 ══════════ */
  const nLinksBefore = cssLinks(doc7).length;
  fwin().location.hash = '#/library';
  await waitFor(() => fdoc().querySelector('#libTabs'), 15000, 'library again');
  const doc8 = fdoc();
  check('E1 回图书馆不新建 link', cssLinks(doc8).length === nLinksBefore, cssLinks(doc8).length + ' vs ' + nLinksBefore);
  check('E1 回图书馆不重复请求 CSS（仍 10 个）', cssRes(fwin()).length === 10, cssRes(fwin()).length);
  doc8.querySelector('#libTabs .tab[data-tab=review]').click();
  await waitFor(() => fdoc().querySelector('.review-shelf-top'), 10000, 'review again');
  check('E2 再切复习 Tab：仍不新建 link / 不重复请求', cssLinks(fdoc()).length === nLinksBefore && cssRes(fwin()).length === 10,
    cssLinks(fdoc()).length + '/' + cssRes(fwin()).length);
  check('E2 重访后 stylesheet 顺序仍 == STYLE_ORDER', j(cssFiles(fdoc())) === j(EXPECTED_ORDER), cssFiles(fdoc()));

  /* ══════════ G. 直链冷启动 #/notes：只加载 main + shell + notes ══════════ */
  fwin().location.hash = '#/notes';
  await waitFor(() => fdoc().querySelector('.notes-page'), 15000, 'notes before reload');
  const oldDoc = fdoc();
  fwin().location.reload();
  await waitFor(() => fdoc() !== oldDoc && fdoc().readyState === 'complete' && fdoc().querySelector('.notes-page'), 30000, 'cold-start notes ready');
  await wait(300);
  const doc9 = fdoc();
  check('G1 冷启动 #/notes 只加载 main.css + notes.css + shell.css',
    j(cssFiles(doc9)) === j(['main.css', 'notes.css', 'shell.css']), cssFiles(doc9));
  check('G1 冷启动不加载 library / tasks CSS',
    !linkByFile(doc9, 'library.css') && !linkByFile(doc9, 'tasks.css') && !linkByFile(doc9, 'library-ui.css'));
  check('G1 冷启动 CSS 资源请求 3 个', cssRes(fwin()).length === 3, cssRes(fwin()));
  check('G1 冷启动 notes.css 生效（.notes-page padding-top 18px）',
    cs(doc9, '.notes-page')?.paddingTop === '18px', cs(doc9, '.notes-page')?.paddingTop);
  check('G1 冷启动 link 全部已加载、无失败标记',
    allSheetsLoaded(doc9) && doc9.querySelectorAll('link[data-mw-style-error]').length === 0);

  /* ══════════ H. 路径无关：本探针页在 /tools/probes/ 下，styleHref 仍解析到 /assets/css/ ══════════ */
  const stylesMod = await import('/assets/js/shell/styles.js');
  check('H1 styleHref 在 /tools/probes/ 页面里仍解析到 origin/assets/css/notes.css',
    stylesMod.styleHref('notes.css') === location.origin + '/assets/css/notes.css', stylesMod.styleHref('notes.css'));
  check('H1 探针页 document.baseURI 确实在 /tools/probes/ 下（相对路径会解析错）',
    /\/tools\/probes\/_probe89\.html/.test(document.baseURI), document.baseURI);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
