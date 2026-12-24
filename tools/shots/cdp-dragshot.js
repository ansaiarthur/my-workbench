/* 随手记拖拽推开感截图：拍拖拽进行中的一帧
   用法：node tools/shots/cdp-dragshot.js [outPrefix] [theme] */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PREFIX = process.argv[2] || 'preview-drag';
const THEME = process.argv[3] || 'chenwu';
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', '..', `_cdp_drag_${process.pid}`);
const URL = `http://127.0.0.1:8761/tools/probes/_probe63shot.html?theme=${THEME}`;

const getJson = p => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
  }).on('error', no);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1600,1000',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, URL
  ], { stdio: 'ignore' });

  try {
    let target = null;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(500);
      try { target = (await getJson('/json/list')).find(t => t.type === 'page' && /127\.0\.0\.1/.test(t.url)); } catch {}
    }
    if (!target) throw new Error('找不到页面目标');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let id = 0; const pending = new Map();
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    const call = (method, params) => new Promise(ok => {
      const mid = ++id;
      pending.set(mid, m => ok(m.result));
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evaluate = async expr => (await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;

    /* 等探针就绪 */
    for (let i = 0; i < 60; i++) {
      await sleep(400);
      const s = await evaluate('document.getElementById("out")?.textContent || ""');
      if (s && /READY|DONE/.test(s)) break;
    }

    const shots = [
      ['wall', 'README 状态：静态便签墙（分列）'],
      ['dragging', '拖拽进行中：占位块推开周围便签']
    ];
    for (const [name, desc] of shots) {
      await evaluate(`window.__shot('${name}')`);
      await sleep(900);
      const r = await call('Page.captureScreenshot', { format: 'png' });
      if (r?.data) {
        const file = path.join(__dirname, '..', '..', `${PREFIX}-${name}.png`);
        fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
        console.log(`OK ${file}  (${desc})`);
      } else {
        console.log(`FAIL capture ${name}`);
      }
    }
  } catch (e) {
    console.error('ERR ' + (e && e.stack ? e.stack : e));
  } finally {
    try { process.kill(edge.pid); } catch {}
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})();
