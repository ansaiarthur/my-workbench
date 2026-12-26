/* 复习页截图：先造几张到期卡，再切到复习 Tab 截图
   用法：node tools/shots/cdp-review-shot.js <outPrefix> [theme] */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const outPrefix = process.argv[2] || 'preview-review';
const theme = process.argv[3] || 'chenwu';
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', '..', `_cdp_${process.pid}`);
const winSize = process.env.CDP_WINDOW || '1400,900';
const url = `http://127.0.0.1:8761/tools/probes/_probe39c.html?_theme=${theme}`;

const getJson = p => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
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
    const call = (method, params = {}) => new Promise(ok => {
      const mid = ++id;
      pending.set(mid, m => ok(m.result || {}));
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evaluate = async expr => {
      const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      return r.result?.value;
    };
    const shot = async name => {
      const s = await call('Page.captureScreenshot', { format: 'png' });
      if (!s.data) return null;
      const p = path.resolve(process.cwd(), `${outPrefix}-${name}.png`);
      fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
      return p;
    };

    await call('Page.enable');
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      if (await evaluate('!!window.__probeDone')) break;
    }
    await sleep(1200);

    console.log('STATE:', await evaluate(`document.querySelector('#libBody')?.textContent?.slice(0,120) || 'empty'`));
    console.log('SHOT_QUESTION:', await shot('1-question'));

    /* 点「显示答案」看答案态 */
    await evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#libBody button')).find(x => /显示答案/.test(x.textContent));
      if (b) b.click();
      return !!b;
    })()`);
    await sleep(600);
    console.log('SHOT_ANSWER:', await shot('2-answer'));

    ws.close();
  } catch (e) {
    console.log('ERR:', e.message);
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
