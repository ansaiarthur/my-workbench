/* 随手记截图：一次拍四张（便签墙 / 列表 / 表单 / 设置）
   用法：node tools/shots/cdp-notes2-shot.js [outPrefix] [theme]
   theme 传 shentan 可拍深色主题下的效果。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PREFIX = process.argv[2] || 'preview-notes2';
const THEME = process.argv[3] || 'chenwu';
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', '..', `_cdp_notes2_${process.pid}`);
const URL = `http://127.0.0.1:8761/tools/probes/_probe59shot.html?theme=${THEME}`;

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

    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      if (await evaluate('!!window.__shotReady')) break;
    }

    const shots = [
      ['1-wall', '便签墙 + 底部回收站投放区'],
      ['2-colpanel', '列数设置面板（6 列）'],
      ['3-drag', '拖拽落点提示'],
      ['4-trash', '回收站视图']
    ];
    for (const [name, desc] of shots) {
      await evaluate(`window.__setScene && window.__setScene('${name}')`);
      await sleep(1000);
      const s = await call('Page.captureScreenshot', { format: 'png' });
      const p = path.join(__dirname, '..', '..', `${PREFIX}-${name}.png`);
      fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
      console.log('SHOT:', p, '·', desc);
    }
  } catch (e) {
    console.error('ERR', e.message);
  } finally {
    try { edge.kill(); } catch {}
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    process.exit(0);
  }
})();
