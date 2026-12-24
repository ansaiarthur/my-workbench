/* 目录视觉验证截图：一次拍三张，供人工确认
   1) 目录整体（长标题截断 + 三角层级）
   2) 折叠「第一部分」后的样子（验证「读子章节时父章节能收起」）
   3) 字体切成等宽后的正文（验证字体切换真的生效）
   用法：node tools/shots/cdp-width-shot.js [outPrefix] */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PREFIX = process.argv[2] || 'preview-width';
const PORT = 9300 + Math.floor(Math.random() * 500);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(__dirname, '..', '..', `_cdp_shot_${process.pid}`);
const URL = 'http://127.0.0.1:8761/tools/probes/_probe56shot.html';

const getJson = p => new Promise((ok, no) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
    let b = ''; res.on('data', c => b += c); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
  }).on('error', no);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1440,900',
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

    /* 等探针把场景摆好 */
    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      if (await evaluate('!!window.__shotReady')) break;
    }

    const shots = [
      ['1-holds', '展开：当前章高亮'],
      ['2-folded', '收起父章节：竖线标出当前章在哪'],
      ['3-width-full', '页宽占满可用宽度']
    ];
    for (const [name, desc] of shots) {
      await evaluate(`window.__setScene && window.__setScene('${name}')`);
      await sleep(900);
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
