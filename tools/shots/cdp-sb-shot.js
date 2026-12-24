/* 滚动条外观截图：不依赖浏览器输入栈（headless 下 mouseWheel 会卡住），
   直接用页面内 API 驱动滚动，再分别在「滚动中 / 闲置后」各截一张。
   用法：node tools/shots/cdp-sb-shot.js <url> <outPrefix> */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const url = process.argv[2];
const outPrefix = process.argv[3] || 'preview-sb';
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', '..', `_cdp_${process.pid}`);
const winSize = process.env.CDP_WINDOW || '1500,900';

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
    await sleep(2000);

    /* 把 flow 固定回滚动，并滚到 35% 处让滑块显形 */
    await evaluate(`(async () => {
      const v = document.querySelector('foliate-view');
      const r = v.renderer;
      r.setAttribute('flow', 'scrolled');
      await new Promise(s => setTimeout(s, 1200));
      await v.goToFraction(0.35);
      return r.dataset.sb;
    })()`);
    /* 截图本身要 1s+，比 1.2s 的淡出还慢，拍到的永远是已淡出的状态。
       所以截图期间周期性调 renderer.wakeScrollbar() 把 awake 续上——
       这只是为了让对照图能拍到滑块，不改产品行为 */
    await evaluate(`(() => {
      const r = document.querySelector('foliate-view').renderer;
      window.__sbNudge = setInterval(() => r.wakeScrollbar(), 150);
      r.wakeScrollbar();
      return 'nudging';
    })()`);
    console.log('SB_ROLLING:', await evaluate(`document.querySelector('foliate-view').renderer.dataset.sb`));
    console.log('SHOT_ROLLING:', await shot('rolling'));
    await evaluate(`(() => { clearInterval(window.__sbNudge); return 'stopped'; })()`);

    await sleep(1800);
    console.log('SB_IDLE:', await evaluate(`document.querySelector('foliate-view').renderer.dataset.sb`));
    console.log('SHOT_IDLE:', await shot('idle'));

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
