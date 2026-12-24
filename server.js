/* 我的工作台 · 零依赖本地服务
   静态资源 + 本机令牌 + 唯一的联网出口（AI 转发）。
   业务代码只调相对路径 /api/ai/*，页面不直接持有上游地址以外的能力；
   API Key 由页面随请求带来，只存在浏览器本机，不写进服务端日志。 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const dataStore = require('./dataStore.js');
const dataApi = require('./dataApi.js');
const { acquireDataDirLock, lockPathFor } = require('./dataDirLock.js');
const { recoverInterruptedRestore } = require('./restoreEngine.js');

const ROOT = __dirname;
/* 以下四项由 startServer() 赋值，不再在模块顶层直接定死：
   桌面壳要先决定端口与数据目录再启动，顶层就 listen 会让「require 本文件」自带副作用。
   默认端口 8761 避开原工作台常用的 8733，两个工作台可以同时开着。 */
let PORT = 8761;
/* 每次启动随机生成：页面从服务端注入的 <meta name="wb-token"> 拿到它，接口靠它挡住其它本机进程 */
let TOKEN = '';
/* 数据目录：开发期是 <项目>/data/，打包期由桌面壳传入用户数据目录（代码目录在 asar 内只读）。
   startServer 会在启动时建好目录与 manifest；具体读写接口在数据迁移 Stage 1 接上。 */
let DATA_DIR = '';
/* http.Server 实例；boundPort() 要靠它拿到真实绑定端口（端口传 0 时由系统分配） */
let server = null;
/* 数据目录初始化完成的栅栏。ensureDataDir 是异步的，而 listen 是同步的：
   不做这个栅栏，紧接着发来的 /api/data/* 请求可能在 manifest.json 还没落盘时到达，
   GET manifest 会返回 404/缺字段——测试里真的踩到过（偶发）。 */
let dataReady = null;
/* 数据目录单写者锁（阶段 1）：同一 dataDir 只允许一个 server 实例。
   进程内队列 dataWriteQueue 只防同进程并发；跨进程（两个 node server.js、或浏览器服务 + 桌面壳
   开发模式）同时写同一 dataDir 由这把锁拦住——第二个实例启动即失败，不会静默并行写。 */
let dataDirLock = null;
let exitHookInstalled = false;
function releaseDataDirLock() {
  if (dataDirLock) {
    try { dataDirLock.release(); } catch { /* 释放失败不抛 */ }
    dataDirLock = null;
  }
}
const MAX_BODY = 8 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.epub': 'application/epub+zip', '.woff2': 'font/woff2', '.ico': 'image/x-icon'
};

/* connect-src 允许 https 与本机任意端口：直连模式下可连 Ollama / LM Studio；
   默认链路走 /api/ai/* 转发，页面只与同源通信，不受 CORS 与混合内容影响。

   style-src 与 font-src 必须放行 blob:，否则书的排版整体失效。
   foliate 不是直接把 <link href="stylesheet.css"> 留给浏览器，而是把书的 CSS 读出来、
   重写里面的 url() 为 blob:，再用 createURL() 挂回 <link>（见 epub.js 的 loadReplaced/replaceCSS）。
   书页本身也是 blob: 文档，相对路径在里面解析不了，所以这一步无法省略。
   实测（探针 _probe53c/53e）：缺 blob: 时 .calibre2 的 text-indent:2em 算出 0px、
   h2 的 color:#03C 变成主题色、text-align:center 变 start —— 书里所有排版声明全部丢弃，
   只剩本项目的主题 CSS 生效。font-src 同理：书用 @font-face 内嵌的字体也是 blob: URL。 */
const CSP = [
  "default-src 'self' blob:",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "frame-src 'self' blob:",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');
const STATIC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': CSP
};
const ALLOW_FILES = new Set(['index.html', 'demo-book.epub']);
/* 放行的子目录：assets 是生产资源，tools/probes 是开发期验证探针。
   探针从 assets 移出是为了让「生产资源」与「开发工具」在仓库里分得开，
   但它们仍要靠同一个 http 服务跑（ESM 与 fetch 都不能走 file://）。 */
const ALLOW_DIRS = new Set(['assets', 'tools']);

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { no(new Error('请求体过大')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      try { ok(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); }
      catch (e) { no(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', no);
  });
}
function boundPort() {
  try { const a = server && server.address(); return a ? String(a.port) : String(PORT); } catch { return String(PORT); }
}
function isLocalHost(req) {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(String(req.headers.host || ''));
  if (!m) return false;
  const name = m[1].toLowerCase(), port = m[2] || '80';
  return (name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1') && port === boundPort();
}
function isSameOrigin(req) {
  const src = req.headers.origin || req.headers.referer;
  if (!src) return true;
  try { return new URL(src).host === (req.headers.host || ''); } catch { return false; }
}

/* ---------- AI 上游：错误三分类 ---------- */
/* 只认「明确不支持工具」的措辞；不能用 /tool|function/ 粗匹配——
   有些 400 的枚举列表里就含 `tool` 这个词，会被误判成不支持工具调用 */
const TOOL_UNSUPPORTED_RE = /(?:does not|doesn't|not)\s+support[^\n]{0,30}(?:tool|function)|(?:tool|function)[^\n]{0,30}(?:not supported|unsupported|not available|not enabled)|不支持(?:工具|函数|function)/i;

const ERR_TEXT = {
  network: '网络不可达：请确认模型服务已启动、地址与端口正确',
  auth: '鉴权失败：API Key 无效或没有权限（401 / 403）',
  model: '模型不存在：请检查模型名，或确认 Base URL 是否应以 /v1 结尾（404）',
  tools_unsupported: '当前模型不支持工具调用（function calling）',
  other: '请求被拒绝：请查看模型服务返回的信息'
};
function kindOf(status) {
  if (!status) return 'network';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'model';
  return 'other';
}
function joinUrl(base, suffix) { return String(base || '').replace(/\/+$/, '') + suffix; }
function headersFor(apiKey) {
  const h = { 'Content-Type': 'application/json' };
  if (apiKey) h.Authorization = 'Bearer ' + apiKey;
  return h;
}
async function upstream(url, payload, apiKey, signal) {
  return fetch(url, { method: 'POST', headers: headersFor(apiKey), body: JSON.stringify(payload), signal });
}
function aiError(res, kind, detail) {
  send(res, 502, { error: ERR_TEXT[kind], kind, detail: String(detail || '').slice(0, 300) });
}

/* 对话：SSE 原样透传，客户端中断时同步中止上游 */
async function handleChat(req, res, body) {
  const { baseUrl, apiKey, model, messages, temperature = 0.3, maxTokens = 2048, stream = true, tools, toolChoice } = body;
  if (!baseUrl || !model || !Array.isArray(messages)) return send(res, 400, { error: '缺少模型配置或消息' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  let closed = false;
  res.on('close', () => { if (!closed) ctrl.abort(); });
  let r;
  try {
    /* tools 只透传不解释：工具由页面侧执行（书本正文在浏览器 IndexedDB 里，服务端读不到） */
    const payload = { model, messages, temperature, max_tokens: Number(maxTokens) || 2048, stream: !!stream };
    if (Array.isArray(tools) && tools.length) {
      payload.tools = tools;
      payload.tool_choice = toolChoice || 'auto';
    }
    r = await upstream(joinUrl(baseUrl, '/chat/completions'), payload, apiKey, ctrl.signal);
  } catch (e) {
    clearTimeout(timer); return aiError(res, 'network', e.message);
  }
  if (!r.ok) {
    clearTimeout(timer);
    const t = await r.text().catch(() => '');
    /* 有些服务商对不支持 tools 的模型只回 400 + 一句英文；单独归类，前端好退回普通对话 */
    const kind = (r.status === 400 || r.status === 422) && TOOL_UNSUPPORTED_RE.test(t) ? 'tools_unsupported' : kindOf(r.status);
    return aiError(res, kind, t);
  }
  if (!stream) {
    clearTimeout(timer);
    const j = await r.json().catch(() => ({}));
    closed = true;
    const message = j?.choices?.[0]?.message || {};
    /* 保留 content 字段兼容旧调用；message 里带 tool_calls 供 Agent 循环使用 */
    return send(res, 200, { content: message.content || '', message });
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff'
  });
  try {
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) break;
    }
  } catch (e) {
    if (!res.headersSent) aiError(res, 'network', e.message);
  } finally {
    clearTimeout(timer); closed = true;
    try { res.end(); } catch {}
  }
}


/* 联网搜索：给 AI 提问用。默认 Bing RSS（无需 Key），配了 Tavily Key 则走 Tavily（质量更好）。 */
const stripTags = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<!\[CDATA\[(.*?)\]\]>/g, '$1').trim();

async function doWebSearch(query, count, tavilyKey) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: '缺少搜索关键词' };
  const n = Math.max(1, Math.min(8, +count || 5));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    if (tavilyKey) {
      const r = await fetch('https://api.tavily.com/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: tavilyKey, query: q, max_results: n, include_answer: false }),
        signal: ctrl.signal
      });
      if (!r.ok) return { ok: false, error: 'Tavily 返回 ' + r.status + '：' + (await r.text()).slice(0, 160) };
      const j = await r.json();
      const items = (j.results || []).slice(0, n).map(x => ({ title: x.title || '', url: x.url || '', snippet: String(x.content || '').slice(0, 300) }));
      return { ok: true, provider: 'Tavily', items };
    }
    const url = 'https://cn.bing.com/search?format=rss&setlang=zh-CN&q=' + encodeURIComponent(q);
    const ua = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' };
    /* Bing 偶发返回空 RSS（限流/抖动），重试一次比直接把「0 条」丢给模型更好 */
    const parseRss = xml => {
      const items = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const seg = m[1];
        const title = stripTags((seg.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
        const link = stripTags((seg.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
        const desc = stripTags((seg.match(/<description>([\s\S]*?)<\/description>/) || [])[1]);
        if (link && title) items.push({ title, url: link, snippet: desc.slice(0, 300) });
        if (items.length >= n) break;
      }
      return items;
    };
    let r = await fetch(url, { headers: ua, signal: ctrl.signal });
    if (!r.ok) return { ok: false, error: 'Bing 返回 ' + r.status };
    let items = parseRss(await r.text());
    if (!items.length) {
      await new Promise(ok => setTimeout(ok, 300));
      r = await fetch(url, { headers: ua, signal: ctrl.signal });
      if (r.ok) items = parseRss(await r.text());
    }
    if (!items.length) return { ok: false, error: 'Bing 未返回结果（可能被限流，稍后再试或填 Tavily Key）' };
    return { ok: true, provider: 'Bing', items };
  } catch (e) { return { ok: false, error: '联网搜索失败：' + e.message }; }
  finally { clearTimeout(timer); }
}

/* 网页正文抓取：给 AI 的 web_fetch 工具用。
   安全约束：只允许 http/https，拒绝本机/内网地址（含重定向后的目标），限 2MB、12000 字。 */
function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '0.0.0.0' || h === '::1' || h === '::' ) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^(fc|fd|fe80)/.test(h)) return true;
  return false;
}

function htmlToText(html) {
  let s = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|td|th|blockquote|section|article|pre)>/gi, '\n')
       .replace(/<br\s*\/?>/gi, '\n')
       .replace(/<[^>]+>/g, ' ');
  s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
       .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
       .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n));
  return s.replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function doWebFetch(rawUrl, limit = 12000) {
  let target;
  try { target = new URL(String(rawUrl || '').trim()); }
  catch { return { ok: false, error: 'URL 格式不正确' }; }
  if (!/^https?:$/.test(target.protocol)) return { ok: false, error: '只支持 http/https 链接' };
  if (isPrivateHost(target.hostname)) return { ok: false, error: '出于安全考虑，不抓取本机或内网地址' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const ua = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' };
    let r;
    /* 手动跟重定向，逐跳复查目标，避免 302 到内网 */
    for (let hop = 0; hop < 3; hop++) {
      r = await fetch(target, { headers: ua, signal: ctrl.signal, redirect: 'manual' });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location');
        if (!loc) break;
        const next = new URL(loc, target);
        if (!/^https?:$/.test(next.protocol) || isPrivateHost(next.hostname))
          return { ok: false, error: '网页重定向到不安全的地址，已停止' };
        target = next;
        continue;
      }
      break;
    }
    if (!r.ok) return { ok: false, error: '网页返回 ' + r.status };
    const ct = r.headers.get('content-type') || '';
    if (ct && !/text\/html|text\/plain|application\/xhtml|application\/xml|text\/xml/i.test(ct))
      return { ok: false, error: '不是网页正文（' + ct.split(';')[0] + '）' };
    const buf = await r.arrayBuffer();
    if (buf.byteLength > 2 * 1024 * 1024) return { ok: false, error: '网页太大（超过 2MB）' };
    let charset = (ct.match(/charset=([\w-]+)/i) || [])[1] || '';
    if (!charset) {
      const head = new TextDecoder('utf-8').decode(buf.slice(0, 2048));
      charset = (head.match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
    }
    let html;
    try { html = new TextDecoder(charset).decode(buf); }
    catch { html = new TextDecoder('utf-8').decode(buf); }
    const title = htmlToText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const text = htmlToText(html);
    return { ok: true, url: r.url || target.href, title, chars: text.length, truncated: text.length > limit, text: text.slice(0, limit) };
  } catch (e) {
    return { ok: false, error: '抓取失败：' + (e.name === 'AbortError' ? '超时（20 秒）' : e.message) };
  } finally { clearTimeout(timer); }
}

async function handleWebFetch(req, res, body) {
  const r = await doWebFetch(body.url, Math.max(2000, Math.min(20000, +body.limit || 12000)));
  send(res, 200, r);
}

async function handleWebSearch(req, res, body) {
  const { q, count = 5, tavilyKey = '' } = body;
  const r = await doWebSearch(q, count, tavilyKey);
  send(res, 200, r);
}

async function handleTest(req, res, body) {
  const { baseUrl, apiKey, model, target = 'chat', apiStyle = 'openai' } = body;
  if (!baseUrl || !model) return send(res, 200, { ok: false, kind: 'other', message: '请先填写 Base URL 与模型名' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const url = target === 'embed'
      ? (apiStyle === 'ollama' ? joinUrl(baseUrl, '/api/embeddings') : joinUrl(baseUrl, '/embeddings'))
      : joinUrl(baseUrl, '/chat/completions');
    const payload = target === 'embed'
      ? (apiStyle === 'ollama' ? { model, prompt: '测试' } : { model, input: ['测试'], encoding_format: 'float' })
      : { model, messages: [{ role: 'user', content: '回复「连接成功」四个字即可' }], max_tokens: 16, stream: false };
    const r = await upstream(url, payload, apiKey, ctrl.signal);
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      /* 上游错误体多半是 JSON：抽出人能看懂的那条消息，别把整段 JSON 甩到界面上 */
      let detail = t.slice(0, 200);
      try {
        const j = JSON.parse(t);
        detail = j.error?.message || j.error || j.message || detail;
      } catch { /* 非 JSON 就保留原文 */ }
      return send(res, 200, { ok: false, kind: kindOf(r.status), message: ERR_TEXT[kindOf(r.status)], detail: String(detail).slice(0, 200) });
    }
    const j = await r.json().catch(() => ({}));
    const dimension = target === 'embed'
      ? (apiStyle === 'ollama' ? (j.embedding || []).length : (j.data?.[0]?.embedding || []).length)
      : 0;
    send(res, 200, { ok: true, kind: 'ok', message: target === 'embed' ? `连接成功 · 维度 ${dimension}` : '连接成功', dimension });
  } catch (e) { send(res, 200, { ok: false, kind: 'network', message: ERR_TEXT.network, detail: e.message }); }
  finally { clearTimeout(timer); }
}

/* ---------- 静态资源 ---------- */

/* 首屏主题：从 data/settings/shell.json 读出来，注入到 <html data-theme="...">。
   为什么必须在服务端注入：主题若等前端 JS 加载后再切换，页面会先按模板里的默认主题
   渲染一帧再跳变（深色用户看到明显闪白）。设置本身仍由前端 localStorage 同步读写，
   这里只取一个主题字符串，不碰其它字段——别把 API Key 之类注入进 HTML。 */
async function readBootTheme() {
  try {
    const txt = await fsp.readFile(path.join(DATA_DIR, 'settings', 'shell.json'), 'utf8');
    const obj = JSON.parse(txt.charCodeAt(0) === 0xFEFF ? txt.slice(1) : txt);
    const t = obj && obj.theme;
    return typeof t === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/i.test(t) ? t : '';
  } catch {
    /* 文件不存在 / JSON 损坏 / 字段缺失都走这里：保持模板里的默认主题即可 */
    return '';
  }
}

async function serveStatic(res, rel) {
  const file = path.join(ROOT, rel);
  const r = path.relative(ROOT, file);
  if (r.startsWith('..') || path.isAbsolute(r)) return res.writeHead(403).end('forbidden');
  const segs = r.split(/[\\/]/);
  if (segs.some(s => s.startsWith('.'))) return res.writeHead(404).end('404');
  const ok = segs.length === 1 ? ALLOW_FILES.has(segs[0]) : ALLOW_DIRS.has(segs[0]);
  if (!ok) return res.writeHead(404).end('404');
  let buf;
  try {
    buf = await fsp.readFile(file);
  } catch {
    return res.writeHead(404).end('404');
  }
  if (rel === 'index.html') {
    let html = buf.toString('utf8').replace('</head>',
      `<meta name="wb-token" content="${TOKEN}">\n</head>`);
    const theme = await readBootTheme();
    if (theme) html = html.replace(/data-theme="[^"]*"/, `data-theme="${theme}"`);
    res.writeHead(200, { ...STATIC_HEADERS, 'Content-Type': MIME['.html'], 'Content-Length': Buffer.byteLength(html) });
    return res.end(html);
  }
  res.writeHead(200, { ...STATIC_HEADERS, 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': buf.length });
  res.end(buf);
}

/* 请求分发：抽成函数是为了让 startServer 能反复构造（测试里可能起多个实例），
   且 handler 本身不再依赖「模块顶层已经 listen 过」这个前提。 */
function createRequestHandler() {
  return async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const u = url.pathname;
    if (!isLocalHost(req)) return send(res, 403, { error: '只接受本机访问' });
    /* 同源校验覆盖所有「非读取」方法：原来只挡 POST，但 PUT/DELETE 同样能改数据。
       跨站页面虽然发不出带自定义头的请求（会被预检拦），但 Content-Type: text/plain 的
       简单请求能绕过预检；令牌是主要防线，这一层是同源侧的纵深防御。 */
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isSameOrigin(req)) return send(res, 403, { error: '拒绝跨站调用' });
    if (u.startsWith('/api/') && u !== '/api/ping') {
      let got = String(req.headers['x-wb-token'] || '');
      /* GET/HEAD 允许把令牌放查询参数：封面是 <img src> 直接加载的，浏览器不会给它带自定义头。
         只对读方法开放；PUT/DELETE 必须用请求头——令牌出现在 URL 里更容易被日志/历史带走。 */
      if (!got && (req.method === 'GET' || req.method === 'HEAD')) got = String(url.searchParams.get('t') || '');
      const valid = got.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(TOKEN));
      if (!valid) return send(res, 401, { error: '本机令牌无效，请刷新页面' });
    }
    /* 数据接口（数据迁移 Stage 1）。放在业务路由最前面：它的路径前缀唯一，
       处理完直接 return，不会和 /api/ai/* 混在一起。 */
    if (u.startsWith('/api/data/')) {
      try {
        /* 等数据目录就绪再进数据接口，见 dataReady 的说明 */
        await dataReady;
        /* 恢复期间读写闸门（阶段 2）：/api/data/restore 自己不进闸门（它独占执行）；
           其它数据请求在闸门关闭时直接 503，不排队——排队到恢复后执行的旧请求可能覆盖恢复结果。
           计数覆盖整个响应周期：流式响应（二进制下载）要等 finish/close 才释放。 */
        const isRestore = u === '/api/data/restore';
        let gateRelease = null;
        if (!isRestore) {
          gateRelease = dataApi.gate.tryEnter();
          if (!gateRelease) {
            return send(res, 503, { error: '数据恢复进行中，读写已暂时锁定，请稍后重试', code: 'RESTORE_IN_PROGRESS' });
          }
        }
        try {
          const handled = await dataApi.handle(req, res, u, {
            dataDir: DATA_DIR, send, readBody, query: url.searchParams
          });
          if (handled) return;
        } finally {
          if (gateRelease) {
            if (res.writableEnded) gateRelease();
            else {
              const done = () => gateRelease();
              res.once('finish', done);
              res.once('close', done);
            }
          }
        }
      } catch (e) {
        /* 流式响应可能已经写出头部：这时只能断开，不能再写 JSON 错误体 */
        if (res.headersSent) { try { res.end(); } catch {} return; }
        if (e instanceof dataApi.HttpError) return send(res, e.status, { error: e.message });
        return send(res, 500, { error: '数据接口内部错误：' + (e && e.message ? e.message : String(e)) });
      }
    }
    if (req.method === 'POST' && u === '/api/ai/chat') {
      try { return await handleChat(req, res, await readBody(req)); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (req.method === 'POST' && u === '/api/ai/test') {
      try { return await handleTest(req, res, await readBody(req)); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (req.method === 'POST' && u === '/api/web/search') {
      try { return await handleWebSearch(req, res, await readBody(req)); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (req.method === 'POST' && u === '/api/web/fetch') {
      try { return await handleWebFetch(req, res, await readBody(req)); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u === '/api/ping') return send(res, 200, { app: 'my-workbench', version: 1 });
    if (u === '/api/' || u.startsWith('/api/')) return send(res, 404, { error: '接口不存在' });
    const rel = decodeURIComponent(u === '/' ? '/index.html' : u).replace(/^\/+/, '');
    /* serveStatic 现在是异步的（要为首页读一次主题）；兜住异常，避免未处理的 rejection 把进程带崩 */
    await serveStatic(res, rel);
  };
}

/* 启动服务。返回 http.Server；端口传 0 时由系统分配，调用方读 server.address().port。
   只允许启动一次：重复调用会抛错而不是静默返回旧实例——
   静默返回会掩盖「以为换了端口/数据目录其实没生效」这类问题。 */
function startServer({ port, dataDir } = {}) {
  if (server) throw new Error('服务已启动：startServer() 只应调用一次');
  /* 端口允许显式传 0（交给系统分配，测试与多实例用得上）。
     这里不能用 `Number(port) || 8761`：0 是合法端口但 falsy，会被静默改成 8761。 */
  const asked = port === undefined || port === null || port === '' ? NaN : Number(port);
  PORT = Number.isInteger(asked) && asked >= 0 && asked < 65536 ? asked : 8761;
  TOKEN = crypto.randomBytes(18).toString('hex');
  /* dataDir 优先级：显式参数 > 环境变量 > 项目内 data/（开发期默认）。
     桌面打包后代码目录在 asar 内只读，必须由壳传入 userData 下的可写目录。 */
  DATA_DIR = path.resolve(dataDir || process.env.MW_DATA_DIR || path.join(ROOT, 'data'));
  /* 先拿单写者锁，再建 server / 监听端口：拿不到锁说明另一个实例正在写这个数据目录，
     直接抛错（Electron 会弹「桌面版启动失败」并退出；CLI 会打印中文错误并退出）。 */
  releaseDataDirLock();
  dataDirLock = acquireDataDirLock(DATA_DIR);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', releaseDataDirLock);
  }
  /* 数据目录与 manifest 在启动时建好，不等第一个数据请求。
     失败只记日志、不阻止服务启动：静态页与 AI 转发仍可用，只有数据功能不可用；
     反过来「数据目录建不出来就整个打不开」会让排查变得困难。 */
  /* 崩溃恢复（阶段 2）：上次恢复若在切换中途中断，先在这里回滚/清理，再初始化数据目录。
     必须在 ensureDataDir 之前：若 dataDir 正缺失（rename 后崩溃），不能让 ensureDataDir 先建空目录。 */
  dataReady = recoverInterruptedRestore(DATA_DIR)
    .then(rec => {
      if (rec && rec.recovered) console.log(`检测到未完成的恢复操作，已处理：${rec.action}`);
      /* 启动恢复若用旧目录替换了 dataDir（回滚），旧目录里没有当前进程的锁文件（它在崩溃现场的新目录里，
         刚被删掉）。锁是单写者保证，丢了必须立刻补上；正常情况锁已存在，不重复获取。 */
      if (!fs.existsSync(lockPathFor(DATA_DIR))) dataDirLock = acquireDataDirLock(DATA_DIR);
      return dataStore.ensureDataDir(DATA_DIR);
    })
    .then(m => { console.log(`数据目录：${DATA_DIR}（dataVersion ${m.dataVersion}）`); return m; })
    .catch(e => { console.error(`数据目录初始化失败：${DATA_DIR}\n  ${e.message}`); return null; });
  server = http.createServer(createRequestHandler());
  /* 数据目录初始化完成的 Promise（ensureDataDir 是异步的；测试 / 壳可 await 它）。
     HTTP 数据接口内部已有 dataReady 栅栏，不依赖调用方 await。 */
  server.dataReady = dataReady;
  /* 关闭后释放单写者锁并把实例引用清空：同一进程随后可再次 startServer（测试 / 重启用），
     再次启动会重新获取锁；close 事件只对应这一次创建的实例。 */
  const thisServer = server;
  server.on('close', () => {
    if (server === thisServer) server = null;
    releaseDataDirLock();
  });
  server.listen(PORT, '127.0.0.1', () => {
    /* 打真实绑定端口而不是入参：传 0 时两者不同，日志必须能告诉用户该开哪个地址 */
    const actual = boundPort();
    console.log(`我的工作台已启动：http://127.0.0.1:${actual}/`);
    console.log('联网出口：/api/ai/chat（SSE / 工具透传） · /api/ai/test · /api/web/search · /api/web/fetch');
  });
  return server;
}

/* 两种启动方式共存：
     node server.js [端口]   → 直接跑（保持原有命令行习惯）
     require('./server').startServer({ port, dataDir }) → 桌面壳复用（见 docs/PERF-CONTRACT.md 第 7 节） */
if (require.main === module) {
  startServer({ port: process.argv[2] });
}

module.exports = { startServer };
