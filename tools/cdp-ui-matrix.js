/* 图书馆 UI 优化 · 截图矩阵与溢出回归（零依赖，Node 内置 http + WebSocket）
   用法：node tools/cdp-ui-matrix.js
   矩阵：3 宽度（1280/1440/1920）× 2 主题（chenwu/shentan）× 5 Tab（shelf/review/stats/skills/settings）= 30 屏
   输出：screenshots/ui-optimization/{width}-{theme}-{tab}.png
   检查：每屏 .view 无横向溢出 + documentElement 无横向溢出；汇总 Runtime.exceptionThrown / Log.entryAdded 的 JS 错误
   说明：Edge 用独立随机调试端口（9300-9799）与独立 user-data-dir，结束 taskkill 进程树并删 profile，可重复运行。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = 'http://127.0.0.1:8761/#/library';
const OUT_DIR = path.resolve(__dirname, '..', 'screenshots', 'ui-optimization');
const profile = path.join(__dirname, '..', `_cdp_matrix_${process.pid}`);

const WIDTHS = [1280, 1440, 1920];
const HEIGHT = 900;
const THEMES = [
  { id: 'chenwu', dark: false },
  { id: 'shentan', dark: true }
];
const TABS = [
  ['shelf', '书库'],
  ['review', '复习'],
  ['stats', '统计'],
  ['skills', '技能'],
  ['settings', '设置']
];
const TAB_SETTLE_MS = 1000;   // 每屏等待 800–1200ms（取中值，保证可重复）

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJson = p => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
  }).on('error', no);
});

/* 极简 CDP 客户端：call() 按 id 配对响应；事件走 onEvent 回调 */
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
            console.log(`[LOG-ERROR] ${e.text}${e.url ? ' @ ' + e.url : ''}`);
          }
        }
      });
      await c.ready;
      return c;
    })();

    const evaluate = async expr => {
      const r = await cdp.call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
      return r.result && r.result.value;
    };
    const waitFor = async (expr, timeoutMs, label) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try { if (await evaluate(expr)) return true; } catch {}
        await sleep(250);
      }
      console.log(`[WAIT-TIMEOUT] ${label} (${timeoutMs}ms)`);
      return false;
    };

    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Log.enable');

    console.log('=== UI MATRIX START ===');
    console.log('URL:', URL);
    console.log('EDGE:', EDGE);
    console.log('CDP PORT:', PORT);
    console.log('OUT:', OUT_DIR);

    await cdp.call('Page.navigate', { url: URL });
    await waitFor('document.readyState === "complete"', 30000, 'document readyState');
    const shellOk = await waitFor('document.querySelectorAll("#libTabs .tab").length === 5', 30000, '5 tabs mounted');
    if (!shellOk) throw new Error('图书馆 5 个 Tab 未挂载，无法建立截图矩阵');
    await sleep(1200);

    const reportedTitle = await evaluate('document.querySelector("#pageTitle")?.textContent || ""');
    console.log('PAGE TITLE:', reportedTitle);

    for (const width of WIDTHS) {
      await cdp.call('Emulation.setDeviceMetricsOverride', {
        width, height: HEIGHT, deviceScaleFactor: 1, mobile: false,
        screenWidth: width, screenHeight: HEIGHT
      });
      await sleep(500);

      for (const theme of THEMES) {
        await evaluate(`(() => {
          document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme.id)});
          window.dispatchEvent(new CustomEvent('wb:theme', { detail: { id: ${JSON.stringify(theme.id)}, dark: ${theme.dark} } }));
          return document.documentElement.getAttribute('data-theme');
        })()`);
        await sleep(400);

        for (const [key, label] of TABS) {
          totalRows++;
          const clicked = await evaluate(`(() => {
            const t = document.querySelector('#libTabs .tab[data-tab=${JSON.stringify(key)}]');
            if (!t) return false;
            t.click();
            return true;
          })()`);
          if (!clicked) {
            failRows.push(`${width}-${theme.id}-${key}: 找不到 Tab`);
            console.log(`CHECK [${width}][${theme.id}][${key}] FAIL 找不到 Tab`);
            continue;
          }
          await waitFor(`(() => {
            const on = document.querySelector('#libTabs .tab.on');
            return !!on && on.dataset.tab === ${JSON.stringify(key)} &&
              document.querySelector('#libBody') && document.querySelector('#libBody').childElementCount > 0 &&
              document.querySelectorAll('#libBody .spin').length === 0;
          })()`, 5000, `${width}-${theme.id}-${key} ready`);
          await sleep(TAB_SETTLE_MS);

          const m = await evaluate(`(() => {
            const v = document.querySelector('.view');
            const de = document.documentElement;
            if (!v) return { error: 'no .view' };
            const bg = getComputedStyle(document.body).backgroundColor;
            return {
              vScroll: v.scrollWidth, vClient: v.clientWidth,
              docScroll: de.scrollWidth, winW: window.innerWidth,
              innerH: window.innerHeight, bodyH: document.body.scrollHeight,
              tab: document.querySelector('#libTabs .tab.on')?.dataset.tab || '',
              theme: de.getAttribute('data-theme') || '',
              bg,
              pageH: document.querySelector('.main')?.scrollHeight || 0
            };
          })()`);
          if (!m || m.error) {
            failRows.push(`${width}-${theme.id}-${key}: ${m ? m.error : 'measure failed'}`);
            console.log(`CHECK [${width}][${theme.id}][${key}] FAIL ${m ? m.error : 'measure failed'}`);
            continue;
          }
          const okView = m.vScroll <= m.vClient + 1;
          const okDoc = m.docScroll <= m.winW + 1;
          const okTab = m.tab === key;
          const pass = okView && okDoc && okTab;
          if (!pass) failRows.push(`${width}-${theme.id}-${key}: view ${m.vScroll}/${m.vClient} doc ${m.docScroll}/${m.winW}`);

          let file = null;
          try {
            const shot = await cdp.call('Page.captureScreenshot', { format: 'png', fromSurface: true });
            if (shot.data) {
              file = path.join(OUT_DIR, `${width}-${theme.id}-${key}.png`);
              fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
              shots++;
            }
          } catch (e) {
            callFailures.push(`capture ${width}-${theme.id}-${key}: ${e.message}`);
          }
          const size = file && fs.existsSync(file) ? fs.statSync(file).size : 0;
          console.log(
            `CHECK [${width}][${theme.id}][${key}] ${pass ? 'PASS' : 'FAIL'}` +
            ` · view ${m.vScroll}/${m.vClient} ${okView ? '<=' : '>'} · doc ${m.docScroll}/${m.winW} ${okDoc ? '<=' : '>'} · tab=${m.tab || '-'}` +
            ` · bg=${m.bg} · bodyH=${m.bodyH} · shot=${file ? path.basename(file) + ' (' + (size / 1024).toFixed(0) + 'KB)' : 'MISSING'}`
          );
        }
      }
    }

    console.log('\n=== SUMMARY ===');
    console.log(`SHOTS: ${shots}/${WIDTHS.length * THEMES.length * TABS.length}`);
    console.log(`CHECKS: ${totalRows - failRows.length}/${totalRows} PASS`);
    if (failRows.length) {
      console.log('OVERFLOW/CHECK FAILURES:');
      failRows.forEach(x => console.log('  - ' + x));
    } else {
      console.log('OVERFLOW/CHECK FAILURES: none');
    }
    if (callFailures.length) {
      console.log('CDP CALL FAILURES:');
      callFailures.forEach(x => console.log('  - ' + x));
    }
    console.log(`JS ERRORS: ${jsErrors.length} exception(s), ${logErrors.length} log error(s)`);
    if (jsErrors.length) jsErrors.forEach(e => console.log(`  - [exception] ${e.text} @ ${e.url}:${e.line}`));
    if (logErrors.length) logErrors.forEach(e => console.log(`  - [log:${e.source}] ${e.text} @ ${e.url}:${e.line}`));
    console.log('=== UI MATRIX END ===');

    cdp.close();
    process.exitCode = (failRows.length || shots < WIDTHS.length * THEMES.length * TABS.length) ? 1 : 0;
  } catch (e) {
    console.log('ERR:', e.message);
    process.exitCode = 2;
  } finally {
    if (process.platform === 'win32') {
      try { spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    } else {
      try { edge.kill('SIGKILL'); } catch {}
    }
    await sleep(600);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})();
