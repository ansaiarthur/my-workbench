/* 复习文件夹截图：文件夹列表 → 书内卡片列表 → 书内复习
   用法：node tools/shots/cdp-folder-shot.js <outPrefix> [theme] */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const outPrefix = process.argv[2] || 'preview-folders';
const theme = process.argv[3] || 'chenwu';
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', '..', `_cdp_${process.pid}`);
const winSize = process.env.CDP_WINDOW || '1400,900';
const url = `http://127.0.0.1:8761/tools/probes/_probe40c.html?_theme=${theme}`;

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
    const click = async re => evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('#libBody button')).find(x => ${re}.test(x.textContent));
      if (b) { b.click(); return b.textContent.trim(); }
      return null;
    })()`);

    await call('Page.enable');
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      if (await evaluate('!!window.__probeDone')) break;
    }
    await sleep(1500);

    console.log('FOLDERS_TEXT:', (await evaluate(`document.querySelector('#libBody')?.textContent?.replace(/\\s+/g,' ').slice(0,220) || ''`)));
    console.log('SHOT_FOLDERS:', await shot('1-folders'));

    /* 进第一本书的全部卡片列表 */
    const c1 = await click('/看全部卡片/');
    console.log('CLICK_ALL_CARDS:', c1);
    await sleep(900);
    console.log('LIST_TEXT:', (await evaluate(`document.querySelector('#libBody')?.textContent?.replace(/\\s+/g,' ').slice(0,220) || ''`)));
    console.log('SHOT_LIST:', await shot('2-cards'));

    /* 回到文件夹再进复习队列 */
    await click('/返回|文件夹/');
    await sleep(600);
    const c2 = await click('/^复习$/');
    console.log('CLICK_REVIEW:', c2);
    await sleep(900);
    console.log('QUEUE_TEXT:', (await evaluate(`document.querySelector('#libBody')?.textContent?.replace(/\\s+/g,' ').slice(0,200) || ''`)));
    console.log('SHOT_QUEUE:', await shot('3-queue'));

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
