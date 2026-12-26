/* 阶段 8 · 桌面端 UI 验收矩阵（全工作台，5 宽度 × 2 主题 × 9 屏）
   用法：先起服务（推荐临时数据目录）：MW_DATA_DIR=<tmp>/data node server.js 8761
        node tools/cdp-ui-matrix8.js [--url=http://127.0.0.1:8761] [--no-shots] [--quick]
   覆盖：首页 / 图书馆 5 Tab（书库·复习·统计·技能·设置）/ 随手记 / 任务管理 / 阅读器（含 AI 对话区）
   宽度：1920 / 1440 / 1280 / 1024 / 900（桌面端，不含手机/平板形态）；主题：chenwu（浅）· shentan（深）
   数据：先用 storage / noteStore / taskStore 造一份「有数据 + 长文本」的合成数据（临时 MW_DATA_DIR），
        再逐屏检查 .view 与 documentElement 无横向溢出 + 关键节点存在 + 0 JS 异常/日志错误。
   输出：screenshots/ui-matrix8/{width}-{theme}-{screen}.png（.gitignore 已忽略）与汇总。
   说明：Edge 独立随机调试端口 + 独立 user-data-dir，结束 taskkill 进程树并删 profile，可重复运行。 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const args = process.argv.slice(2);
const argOf = (name, d) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : d;
};
const URL = argOf('url', 'http://127.0.0.1:8761');
const NO_SHOTS = args.includes('--no-shots');
const QUICK = args.includes('--quick');
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT_DIR = path.resolve(__dirname, '..', 'screenshots', 'ui-matrix8');
const profile = path.join(__dirname, '..', `_cdp_matrix8_${process.pid}`);
const WIDTHS_ARG = argOf('widths', '');
const WIDTHS = WIDTHS_ARG ? WIDTHS_ARG.split(',').map(Number).filter(Boolean)
  : QUICK ? [900] : [1920, 1440, 1280, 1024, 900];
const THEMES = [{ id: 'chenwu', dark: false }, { id: 'shentan', dark: true }];
const HEIGHT = 900;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJson = p => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
  }).on('error', no);
});

function connect(wsUrl, onEvent) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const client = {
    ready: new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }),
    call(method, params = {}) {
      return new Promise((ok, no) => {
        const mid = ++id;
        pending.set(mid, msg => msg.error ? no(new Error(`${method}: ${msg.error.message}`)) : ok(msg.result || {}));
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    },
    close() { try { ws.close(); } catch {} }
  };
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method) { try { onEvent && onEvent(msg); } catch {} }
  };
  return client;
}

/* 每屏：ready 表达式（页面内）；scenario 切换的 JS 片段（页面内 async 函数体，可用 await） */
const SCENARIOS = [
  { key: 'home', ready: '!!document.querySelector("#homeCards") && document.querySelectorAll("#homeCards .home-card:not(.is-loading)").length >= 3' },
  { key: 'library-shelf', ready: '!!document.querySelector("#libTabs .tab.on[data-tab=shelf]") && !!document.querySelector("#libBody .shelf-tools")' },
  { key: 'library-review', ready: '!!document.querySelector("#libTabs .tab.on[data-tab=review]") && (!!document.querySelector("#libBody .review-page, #libBody .review-wrap, #libBody .review-empty, #libBody .empty") )' },
  { key: 'library-stats', ready: '!!document.querySelector("#libTabs .tab.on[data-tab=stats]") && !!document.querySelector("#libBody .stats-kpi-band")' },
  { key: 'library-skills', ready: '!!document.querySelector("#libTabs .tab.on[data-tab=skills]") && !!document.querySelector("#libBody .sk-page")' },
  { key: 'library-settings', ready: '!!document.querySelector("#libTabs .tab.on[data-tab=settings]") && !!document.querySelector("#libBody .set-page")' },
  { key: 'notes', ready: '!!document.querySelector(".notes-page") && !!document.querySelector("#notesBody")' },
  { key: 'tasks', ready: '!!document.querySelector(".tasks-page") && !!document.querySelector("#tasksBody")' },
  { key: 'reader', ready: '!!document.querySelector("#readerToolbar") && !document.querySelector("#readerLoading") && !!document.querySelector("#rightPane .ai-ctx-panel, #rightPane .chat-input, #rightPane .guide")' }
];

/* 在页面里执行：切到某个场景。返回 false 表示没找到入口 */
const gotoScenario = async (name) => {
  if (name === 'home') {
    location.hash = '#/home';
    return true;
  }
  if (name.startsWith('library-')) {
    const tab = name.slice('library-'.length);
    if (!location.hash.startsWith('#/library')) location.hash = '#/library';
    return tab;
  }
  if (name === 'notes') { location.hash = '#/notes'; return true; }
  if (name === 'tasks') { location.hash = '#/tasks'; return true; }
  if (name === 'reader') {
    if (!location.hash.startsWith('#/library')) location.hash = '#/library';
    return 'reader';
  }
  return false;
};

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions',
    '--window-size=1440,900',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'
  ], { stdio: 'ignore' });

  const jsErrors = [];
  const logErrors = [];
  let shots = 0, failRows = [], totalRows = 0, callFailures = [];

  try {
    let target = null;
    for (let i = 0; i < 50 && !target; i++) {
      await sleep(300);
      try { target = (await getJson('/json/list')).find(t => t.type === 'page'); } catch {}
    }
    if (!target) throw new Error('找不到 Edge 页面目标');

    const cdp = await (async () => {
      const c = connect(target.webSocketDebuggerUrl, msg => {
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params.exceptionDetails || {};
          const desc = d.exception && (d.exception.description || d.exception.value) || d.text || 'unknown';
          jsErrors.push({ kind: 'exception', text: String(desc).split('\n')[0], url: d.url || '', line: d.lineNumber });
          console.log(`[JS-EXCEPTION] ${String(desc).split('\n')[0]} @ ${d.url || '?'}:${d.lineNumber ?? '?'}`);
        } else if (msg.method === 'Log.entryAdded') {
          const e = msg.params.entry || {};
          if (e.level === 'error') {
            logErrors.push({ kind: 'log', source: e.source || '', text: e.text || '', url: e.url || '', line: e.lineNumber });
            console.log(`[LOG-ERROR@row${totalRows}] ${e.text}${e.url ? ' @ ' + e.url : ''}`);
          }
        }
      });
      await c.ready;
      return c;
    })();

    const evaluate = async expr => {
      const r = await cdp.call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate failed');
      return r.result && r.result.value;
    };
    const waitFor = async (expr, timeoutMs, label) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try { if (await evaluate(expr)) return true; } catch {}
        await sleep(200);
      }
      console.log(`[WAIT-TIMEOUT] ${label} (${timeoutMs}ms)`);
      return false;
    };

    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Log.enable');
    /* 诊断：把 4xx/5xx 的响应体记到 window.__mwFailBodies（只记录，不改变行为） */
    await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__mwFailBodies = (function () { try { return JSON.parse(sessionStorage.getItem('__mwFailBodies') || '[]'); } catch (e) { return []; } })();
      (function () {
        var of = window.fetch;
        window.fetch = async function () {
          var r = await of.apply(this, arguments);
          if (r && r.status >= 400) { try { window.__mwFailBodies.push(r.status + ' ' + (await r.clone().text()).slice(0, 300)); try { sessionStorage.setItem('__mwFailBodies', JSON.stringify(window.__mwFailBodies)); } catch (e) {} } catch (e) {} }
          return r;
        };
      })();
    ` });

    console.log('=== STAGE 8 UI MATRIX START ===');
    console.log('URL:', URL, '| widths:', WIDTHS.join('/'), '| themes:', THEMES.map(t => t.id).join('/'));

    await cdp.call('Page.navigate', { url: URL + '/#/home' });
    await waitFor('document.readyState === "complete"', 30000, 'document readyState');
    await waitFor('document.querySelectorAll("#nav .nav-item").length >= 4', 30000, 'nav mounted');
    await sleep(1000);

    /* ── 1) 空数据状态（还没造数）：只做文本断言，不打乱矩阵 ── */
    await waitFor('!!document.querySelector("#homeCards") && !document.querySelector("#homeCards .is-loading")', 15000, 'empty home ready');
    const emptyHome = await evaluate('document.querySelector(".view").innerText');
    console.log('EMPTY home text:', String(emptyHome || '').replace(/\s+/g, ' ').slice(0, 120));
    await evaluate(`location.hash = '#/notes'`);
    await waitFor('!!document.querySelector(".notes-page") && !!document.querySelector("#notesBody")', 15000, 'empty notes ready');
    await sleep(500);
    const emptyNotes = await evaluate('document.querySelector("#notesBody").innerText');
    console.log('EMPTY notes has empty-state:', /记下第一个灵感|还没有|没有匹配/.test(emptyNotes || ''));
    await evaluate(`location.hash = '#/tasks'`);
    await waitFor('!!document.querySelector(".tasks-page") && !!document.querySelector("#tasksBody")', 15000, 'empty tasks ready');
    await sleep(500);
    const emptyTasks = await evaluate('document.querySelector("#tasksBody").innerText');
    console.log('EMPTY tasks has empty-state:', /还没有|暂无|空/.test(emptyTasks || ''), String(emptyTasks || '').replace(/\s+/g, ' ').slice(0, 80));
    await evaluate(`location.hash = '#/library'`);
    await waitFor('!!document.querySelector("#libTabs")', 15000, 'empty library ready');
    await sleep(500);
    await evaluate(`document.querySelector('#libTabs .tab[data-tab=stats]')?.click()`);
    await waitFor('!!document.querySelector("#libBody .stats-kpi-band")', 10000, 'empty stats ready');
    await sleep(500);
    const emptyStats = await evaluate('document.querySelector("#libBody").innerText');
    console.log('EMPTY stats has 暂无复习记录/暂无学习记录:', /暂无复习记录/.test(emptyStats || '') && /暂无学习记录/.test(emptyStats || ''));

    /* 等首轮迁移（空数据状态触发的 library/notes/tasks begin→complete）落定，再开始造数：
       否则 seeding 的写与 manifest 的 rename 在 Windows 上会撞出 EPERM（既有 dataStore 的并发边界）。 */
    await waitFor(`(async () => { try {
      const t = document.querySelector('meta[name="wb-token"]')?.content || '';
      const j = await (await fetch('/api/data/manifest', { headers: { 'x-wb-token': t } })).json();
      return j.migrationVersion === 1 && j.migration && j.migration.status === 'completed';
    } catch { return false; } })()`, 30000, 'initial migration settled');
    await sleep(300);

    /* ── 2) 造合成数据（临时 MW_DATA_DIR；固定 id 可重复跑） ── */
    const seed = await evaluate(`(async () => {
      const st = (await import('/assets/js/lib/storage.js')).storage;
      const ns = (await import('/assets/js/lib/noteStore.js')).noteStore;
      const ts = (await import('/assets/js/views/tasks/taskStore.js')).taskStore;
      const now = Date.now();
      try { await st.deleteBook('mx8-book'); } catch {}
      const blob = await (await fetch('/demo-book.epub')).blob();
      const file = new File([blob], '演示书.epub', { type: 'application/epub+zip' });
      const base = { addedAt: now, lastOpen: 0, progress: 0, lastLoc: null, fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: true };
      await st.putBook({ ...base, id: 'mx8-book', hash: 'mx8-hash', title: '深读练习册（矩阵）', author: '工作台示例', publisher: '', published: '', language: 'zh-CN', isbn: '', cover: null, file, size: file.size, status: 'reading' });
      await st.putBook({ ...base, id: 'mx8-book-long', hash: 'mx8-hash-long', title: '一本标题特别特别长的书用来验证书架卡片在窄窗口和长文本下不会把布局撑破——副标题也一样长', author: '作者名字也很长很长很长很长很长很长', publisher: '', published: '', language: 'zh-CN', isbn: '', cover: null, file: null, size: 0, status: 'unread', progress: 0.37 });
      await st.putBook({ ...base, id: 'mx8-book-3', hash: 'mx8-hash-3', title: '夜航手记', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '', cover: null, file: null, size: 0, status: 'done' });
      /* 阅读器要能读索引（全文搜索/高亮）；给 mx8-book 建一份真实索引（demo-book.epub 很小） */
      const sm = await import('/assets/js/views/library/search.js');
      await sm.buildIndex('mx8-book', file);
      for (const c of [
        { id: 'mx8-c1', bookId: 'mx8-book', state: 'new', due: now - 1000, interval: 0, createdAt: now, question: '矩阵卡片一：什么是注意力？' },
        { id: 'mx8-c2', bookId: 'mx8-book', state: 'review', due: now + 86400000, interval: 21, createdAt: now, question: '矩阵卡片二：重读为什么变难？' },
        { id: 'mx8-c3', bookId: 'mx8-book', state: 'learning', due: now + 1000, interval: 1, createdAt: now, question: '矩阵卡片三' },
        { id: 'mx8-c4', bookId: 'mx8-book', state: 'suspended', due: now - 1000, interval: 30, createdAt: now, question: '矩阵卡片四' }
      ]) await st.putCard(c);
      for (const l of [
        { id: 'mx8-l1', cardId: 'mx8-c1', ts: now, grade: 4, latencyMs: 1000 },
        { id: 'mx8-l2', cardId: 'mx8-c1', ts: now - 1000, grade: 2, latencyMs: 3000 },
        { id: 'mx8-l3', cardId: 'mx8-c2', ts: now - 2000, grade: 5, latencyMs: 800 }
      ]) await st.putReviewLog(l);
      await st.putStudySession({ id: 'mx8-s1', bookId: 'mx8-book', startedAt: now, durationMs: 60000, cardsGenerated: 2, kind: 'reading' });
      await st.putStudySession({ id: 'mx8-s2', bookId: 'mx8-book', startedAt: now - 86400000, durationMs: 120000, cardsGenerated: 0, kind: 'companion' });
      for (let i = 0; i < 14; i++) {
        await ns.saveNote({
          id: 'mx8-n' + i, title: i === 0 ? '一条标题特别特别长的便签：验证长文本在便签墙和列表里都不会撑破布局' : ('矩阵便签 ' + (i + 1)),
          content: i === 0 ? '长文本内容。'.repeat(80) : ('这是第 ' + (i + 1) + ' 条便签的正文，用来让便签墙有数据。'),
          color: ['moss', 'sand', 'slate', 'plum', 'teal'][i % 5], tags: i % 3 === 0 ? ['矩阵', '测试'] : ['矩阵'],
          pinned: i === 1 || i === 2,
          createdAt: new Date(now - i * 60000).toISOString(), updatedAt: new Date(now - i * 60000).toISOString()
        });
      }
      for (let i = 0; i < 10; i++) {
        await ts.saveTask({
          id: 'mx8-t' + i, title: i === 0 ? '一条标题特别特别长的任务：验证长文本在任务列表里不会被截断成不可读，也不会撑破布局' : ('矩阵任务 ' + (i + 1)),
          note: i === 0 ? '长备注。'.repeat(60) : '', due: i % 2 ? '2026-12-30' : '', priority: ['high', 'normal', 'low'][i % 3],
          done: i % 4 === 0, doneAt: i % 4 === 0 ? new Date(now).toISOString() : '',
          createdAt: new Date(now - i * 60000).toISOString(), updatedAt: new Date(now - i * 60000).toISOString()
        });
      }
      return 'seeded';
    })()`);
    console.log('SEED:', seed);

    /* 真刷新页面（Page.navigate 仅改 hash 不会重载模块状态），让首页汇总等按新数据重读 */
    await cdp.call('Page.reload', { ignoreCache: true });
    await waitFor('document.readyState === "complete"', 30000, 'reload ready');
    await waitFor('document.querySelectorAll("#nav .nav-item").length >= 4', 30000, 'nav mounted after seed');
    await waitFor('!!document.querySelector("#homeCards") && !document.querySelector("#homeCards .is-loading")', 15000, 'seeded home ready');
    await sleep(800);

    /* ── 3) 全矩阵 ── */
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await cdp.call('Emulation.setDeviceMetricsOverride', {
          width, height: HEIGHT, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: HEIGHT
        });
        await sleep(250);

        for (const sc of SCENARIOS) {
          totalRows++;
          const label = `${width}-${theme.id}-${sc.key}`;
          try {
            await evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme.id)}); window.dispatchEvent(new CustomEvent('wb:theme', { detail: { id: ${JSON.stringify(theme.id)}, dark: ${theme.dark} } })); true`);
            await sleep(150);

            const action = await evaluate(`(${gotoScenario.toString()})(${JSON.stringify(sc.key)})`);
            await sleep(250);
            if (sc.key.startsWith('library-')) {
              await waitFor('!!document.querySelector("#libTabs")', 8000, label + ' libTabs');
              const tab = sc.key.slice('library-'.length);
              await evaluate(`document.querySelector('#libTabs .tab[data-tab=${JSON.stringify(tab)}]')?.click()`);
            }
            if (sc.key === 'reader') {
              await waitFor('!!document.querySelector("#libTabs")', 8000, label + ' libTabs(reader)');
              await evaluate(`(async () => { const m = await import('/assets/js/views/library/reader.js'); await m.enterReader(document.querySelector('#view'), 'mx8-book'); return true; })()`);
              await waitFor('!!document.querySelector("#readerToolbar")', 15000, label + ' reader shell');
              /* 窄屏（≤1023）默认收起右栏；点「AI」把 AI 对话区打开，矩阵才能量到它 */
              const rightOpen = await evaluate('(async()=>{const s=(await import("/assets/js/views/library/state.js")).state; return !!s.rightOpen;})()');
              if (!rightOpen) {
                await evaluate('document.querySelector("#readerToolbar [data-act=\\"toggle-right\\"]")?.click()');
                await sleep(300);
              }
            }
            const readyOk = await waitFor(sc.ready, 12000, label + ' ready');
            if (!readyOk && sc.key === 'reader') {
              console.log('READER-DEBUG:', JSON.stringify(await evaluate('(document.querySelector("#view")?.innerText || "").slice(0, 200)')));
              console.log('READER-DEBUG HTML:', (await evaluate('(document.querySelector("#readerHost")?.innerHTML || "").slice(0, 300)')));
              console.log('READER-DEBUG STATE:', await evaluate('(async()=>{const s=(await import("/assets/js/views/library/state.js")).state; return JSON.stringify({rightOpen:s.rightOpen,rightTab:s.rightTab,rightMode:s.ui?.rightOpen,screen:s.screen,rightHTML:(document.querySelector("#rightPane")?.innerHTML||"").length});})()'));
            }
            await sleep(sc.key === 'reader' ? 1800 : 500);

            const m = await evaluate(`(() => {
              const v = document.querySelector('.view');
              const de = document.documentElement;
              if (!v) return { error: 'no .view' };
              const text = (v.innerText || '').replace(/\\s+/g, ' ');
              return {
                vScroll: v.scrollWidth, vClient: v.clientWidth,
                docScroll: de.scrollWidth, winW: window.innerWidth,
                innerH: window.innerHeight,
                theme: de.getAttribute('data-theme') || '',
                hash: location.hash,
                textLen: text.length,
                overflowEls: (() => {
                  const out = [];
                  for (const el of document.querySelectorAll('.view *')) {
                    const r = el.getBoundingClientRect();
                    if (r.width > 0 && r.right > window.innerWidth + 2) out.push((el.className || el.tagName) + ':' + Math.round(r.right));
                    if (out.length >= 5) break;
                  }
                  return out;
                })()
              };
            })()`);
            if (!m || m.error) { failRows.push(`${label}: ${m ? m.error : 'measure failed'}`); continue; }
            const okView = m.vScroll <= m.vClient + 1;
            const okDoc = m.docScroll <= m.winW + 1;
            const okTheme = m.theme === theme.id;
            const okText = m.textLen > 20;
            const pass = okView && okDoc && okTheme && okText;
            if (!pass) failRows.push(`${label}: view ${m.vScroll}/${m.vClient} doc ${m.docScroll}/${m.winW} theme=${m.theme} text=${m.textLen} overflow=${(m.overflowEls || []).join('|')}`);

            let shot = null;
            if (!NO_SHOTS) {
              try {
                const s = await cdp.call('Page.captureScreenshot', { format: 'png', fromSurface: true });
                if (s.data) {
                  shot = path.join(OUT_DIR, `${width}-${theme.id}-${sc.key}.png`);
                  fs.writeFileSync(shot, Buffer.from(s.data, 'base64'));
                  shots++;
                }
              } catch (e) { callFailures.push(`capture ${label}: ${e.message}`); }
            }
            console.log(`CHECK [${label}] ${pass ? 'PASS' : 'FAIL'} · view ${m.vScroll}/${m.vClient} · doc ${m.docScroll}/${m.winW} · theme=${m.theme} · text=${m.textLen}${shot ? ' · shot=' + path.basename(shot) : ''}${pass ? '' : ' · overflow=' + (m.overflowEls || []).join('|')}`);
          } catch (e) {
            failRows.push(`${label}: ${e.message}`);
            console.log(`CHECK [${label}] FAIL ${e.message}`);
          }
        }
      }
    }

    console.log('\n=== SUMMARY ===');
    console.log(`ROWS: ${totalRows} · PASS: ${totalRows - failRows.length}/${totalRows}`);
    if (failRows.length) { console.log('FAILURES:'); failRows.forEach(x => console.log('  - ' + x)); }
    console.log(`SHOTS: ${shots} · JS ERRORS: ${jsErrors.length} exception(s), ${logErrors.length} log error(s)`);
    if (callFailures.length) callFailures.forEach(x => console.log('  - ' + x));

    /* 阶段 8：Ctrl+K 在非图书馆模块里也能用 → 跳到图书馆并打开全库搜索（跨模块只跳转，不共享数据） */
    try {
      await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: HEIGHT, deviceScaleFactor: 1, mobile: false, screenWidth: 1280, screenHeight: HEIGHT });
      await evaluate(`location.hash = '#/notes'`);
      await waitFor('!!document.querySelector(".notes-page")', 12000, 'ctrlK: notes mounted');
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
      const ctrlOk = await waitFor('!!document.querySelector("#gSearch") && location.hash === "#/library"', 12000, 'ctrlK opens global search from notes');
      console.log(`CHECK [ctrlK-from-notes] ${ctrlOk ? 'PASS' : 'FAIL'}`);
      if (!ctrlOk) failRows.push('ctrlK-from-notes: did not open #/library global search');
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await sleep(100);
    } catch (e) {
      failRows.push('ctrlK-from-notes: ' + e.message);
      console.log('CHECK [ctrlK-from-notes] FAIL ' + e.message);
    }
    console.log(`FINAL FAIL COUNT: ${failRows.length}`);
    console.log('FAIL BODIES:', String(await evaluate('sessionStorage.getItem("__mwFailBodies") || "[]"')).slice(0, 1000));
    console.log('=== STAGE 8 UI MATRIX END ===');
    cdp.close();
    process.exitCode = failRows.length ? 1 : 0;
  } catch (e) {
    console.log('ERR:', e && e.stack ? e.stack : e);
    process.exitCode = 2;
  } finally {
    if (process.platform === 'win32') {
      try { spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    } else { try { edge.kill('SIGKILL'); } catch {} }
    await sleep(600);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})();
