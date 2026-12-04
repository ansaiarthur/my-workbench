/* 用 CDP 在真实时间下跑探针页：不启用 virtual-time（AI 流式来自真实服务，虚拟时间测不了）
   用法：node tools/cdp-run.js <url> [timeoutMs]
   约定：探针脚本结束时设 window.__probeDone = true，结果写在 #out；本脚本轮询后打印并退出 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const url = process.argv[2];
const timeoutMs = +process.argv[3] || 120000;
/* 每次用独立端口与 profile：固定 9333 时，上一轮没退干净的 Edge 会占住端口，
   导致 /json/list 命中旧页面、跑出上一支探针的结果（这个坑真实踩过）。 */
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', `_cdp_${process.pid}`);
const winSize = process.env.CDP_WINDOW || '1440,900';

const getJson = path => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
  }).on('error', no);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox', `--window-size=${winSize}`,
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, url
  ], { stdio: 'ignore' });

  try {
    let target = null;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(500);
      try { target = (await getJson('/json/list')).find(t => t.type === 'page' && /127\.0\.0\.1|localhost/.test(t.url)); } catch {}
    }
    if (!target) throw new Error('找不到页面目标');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let id = 0; const pending = new Map();
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    };
    const evaluate = expr => new Promise(ok => {
      const mid = ++id;
      pending.set(mid, m => ok(m.result?.result?.value));
      ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }));
    });

    const t0 = Date.now();
    let out = '';
    while (Date.now() - t0 < timeoutMs) {
      await sleep(1500);
      out = await evaluate("document.getElementById('out')?.textContent || ''");
      const done = await evaluate('!!window.__probeDone');
      if (done) break;
    }
    console.log('OUT:', out || '(empty)');
    /* 需要截图时设 CDP_SHOT=路径；用 CDP 而不是 --screenshot（本机 headless 的 --dump-dom/--screenshot 有时直接空输出） */
    if (process.env.CDP_SHOT) {
      const call = (method, params = {}) => new Promise(ok => {
        const mid = ++id;
        pending.set(mid, m => ok(m.result || {}));
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
      await call('Page.enable');
      const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      if (shot.data) { fs.writeFileSync(process.env.CDP_SHOT, Buffer.from(shot.data, 'base64')); console.log('SHOT:', process.env.CDP_SHOT); }
    }
    ws.close();
  } catch (e) {
    console.log('ERR:', e.message);
  } finally {
    /* 杀进程树：只 kill 父进程会留下渲染进程占住 profile */
    if (process.platform === 'win32') {
      try { spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    } else {
      try { edge.kill('SIGKILL'); } catch {}
    }
    await sleep(600);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
})();
