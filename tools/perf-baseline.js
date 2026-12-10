/* M1 性能基线采集（零依赖）
   用法：
     node tools/perf-baseline.js [输出JSON路径]
   要求：server.js 已在 8761 运行；会启动 headless Edge 打开真实工作台。
   输出：JSON（stdout）+ 可选写入文件；metrics 字段可直接填 SELF-TEST.md。
   说明：不写业务数据；全库搜索只读索引。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PORT = 9400 + Math.floor(Math.random() * 400);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const APP = 'http://127.0.0.1:8761/';
const profile = path.join(__dirname, '..', `_cdp_perf_${process.pid}`);
const outPath = process.argv[2] || '';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJson = p => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
  }).on('error', no);
});

function connect(wsUrl) {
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
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  return client;
}

(async () => {
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1440,900',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'
  ], { stdio: 'ignore' });

  try {
    let target = null;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(500);
      try { target = (await getJson('/json/list')).find(t => t.type === 'page'); } catch {}
    }
    if (!target) throw new Error('找不到 Edge 页面目标');
    const c = connect(target.webSocketDebuggerUrl);
    await c.ready;
    await c.call('Page.enable');
    await c.call('Runtime.enable');

    /* 在应用脚本之前装 Long Tasks 观察器；buffered 让首屏任务也能被记录 */
    await c.call('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__mwLongTasks = [];
        try {
          new PerformanceObserver(list => {
            for (const e of list.getEntries()) window.__mwLongTasks.push({ start: e.startTime, duration: e.duration });
          }).observe({ type: 'longtask', buffered: true });
        } catch (e) {}`
    });

    const evaluate = async expr => {
      const r = await c.call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'Runtime.evaluate failed');
      return r.result?.value;
    };

    await c.call('Page.navigate', { url: APP });
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      if (await evaluate(`!!document.querySelector('#view') && document.readyState === 'complete'`)) break;
    }
    await sleep(900);

    const readMeasures = () => evaluate(`performance.getEntriesByType('measure').map(e => ({ name: e.name, duration: e.duration, startTime: e.startTime }))`);
    const measureAt = name => `performance.getEntriesByType('measure').filter(e => e.name === '${name}')`;

    const initialMeasures = await readMeasures();
    /* 首屏启动任务单独看；这里开始记录「模块切换 + 搜索」期间的主线程长任务 */
    await evaluate('window.__mwLongTasks = []');

    /* 模块切换：home → library → home → library（最后一次为再次进入） */
    await evaluate(`location.hash = '#/library'`);
    await sleep(1400);
    const firstLibraryMeasures = await readMeasures();
    await evaluate(`location.hash = '#/home'`);
    await sleep(700);
    await evaluate(`location.hash = '#/library'`);
    await sleep(900);
    const afterReentryMeasures = await readMeasures();

    /* 全库搜索：打开全局搜索框输入一个高频字，等待 debounce 220ms + 检索 */
    await evaluate(`document.querySelector('#searchTrigger')?.click()`);
    await sleep(300);
    const hasSearch = await evaluate(`!!document.querySelector('#gSearch')`);
    if (hasSearch) {
      await evaluate(`(() => { const i = document.querySelector('#gSearch'); const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(i, '的'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await sleep(1500);
    }

    const finalMeasures = await readMeasures();
    const perf = await evaluate(`({
      heapUsed: performance.memory ? performance.memory.usedJSHeapSize : null,
      heapTotal: performance.memory ? performance.memory.totalJSHeapSize : null,
      longTasks: window.__mwLongTasks || [],
      readyState: document.readyState,
      title: document.title,
      searchModal: !!document.querySelector('#gSearch')
    })`);

    const measures = finalMeasures;
    const byName = name => measures.filter(m => m.name === name).map(m => m.duration);
    const firstScreen = byName('mw:first-screen').slice(-1)[0] ?? null;
    const firstLoads = byName('mw:module-first-load');
    const mounts = byName('mw:module-mount');
    const searchTimes = byName('mw:search');
    const maxLong = perf.longTasks.length ? Math.max(...perf.longTasks.map(t => t.duration)) : null;
    const sortedLong = perf.longTasks.slice().sort((a, b) => b.duration - a.duration).slice(0, 10);

    const result = {
      generatedAt: new Date().toISOString(),
      app: APP,
      environment: {
        browser: 'Microsoft Edge headless',
        window: '1440x900',
        node: process.version
      },
      metrics: {
        firstScreenMs: firstScreen,
        moduleFirstLoadMs: firstLoads[0] ?? null,
        moduleFirstLoadLibraryMs: firstLoads[1] ?? null,
        moduleReentryMs: mounts.slice(-1)[0] ?? null,
        searchMs: searchTimes.slice(-1)[0] ?? null,
        libraryHeapUsedMB: perf.heapUsed == null ? null : +(perf.heapUsed / 1048576).toFixed(2),
        maxLongTaskMs: maxLong == null ? null : +maxLong.toFixed(1),
        searchModalOpened: perf.searchModal
      },
      counts: {
        measures: measures.length,
        longTasks: perf.longTasks.length
      },
      slowestLongTasks: sortedLong,
      measures
    };

    const text = JSON.stringify(result, null, 2);
    console.log(text);
    if (outPath) {
      const abs = path.resolve(outPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text + '\n', 'utf8');
      console.error(`WROTE: ${abs}`);
    }
    c.close();
  } finally {
    if (process.platform === 'win32') {
      try { spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    } else { try { edge.kill('SIGKILL'); } catch {} }
    await sleep(600);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})();
