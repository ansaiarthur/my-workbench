/* 网页抓取 SSRF 防护（工程优化阶段 3）
   ────────────────────────────────────────────────────────────────
   解决什么：旧实现只用 `isPrivateHost(hostname)` 做字符串判断，再交给全局 fetch。
     · 域名解析到内网 IP（如 public.example → 10.0.0.5）能绕过；
     · DNS rebinding（校验时解析到公网、连接时重新解析到内网）能绕过；
     · `::ffff:127.0.0.1`、`0.0.0.0`、`100.64/10`、`198.18/15` 等特殊形式漏判；
     · fetch 的重定向、代理环境变量等行为不完全可控。

   本模块的做法（对应任务书阶段 3 的 12 条）：
   1. 对目标主机名做 DNS 解析（`dns.promises.lookup(..., {all:true, verbatim:true})`）；
      IP 字面量直接用该 IP（WHATWG URL 已把 2130706433 / 0x7f000001 / 127.1 归一成 127.0.0.1）。
   2. 同时处理 IPv4 与 IPv6（含 `::ffff:x.x.x.x` 映射、`::` 兼容、NAT64 `64:ff9b::/96`、6to4、Teredo…）。
   3. 拒绝回环 / 私有 / 链路本地 / CGNAT / 文档 / 基准 / 组播 / 保留等**全部非公网**范围。
   4. DNS 返回的**所有**地址都必须是公网；只要有一个不安全 → 整个请求拒绝（不只查第一个）。
   5. **固定连接地址**：用 Node `http.request / https.request` 的 `lookup` 选项传入
      `createPinnedLookup(已验证地址)` —— 连接时不再调用系统 DNS，直接连已验证的 IP；
      同时 `Host` 头保持原始主机名、`servername` 保持原始主机名（SNI），
      `rejectUnauthorized: true`（默认）按主机名校验证书 → HTTPS 主机名验证与 SNI 都正确。
      用 `agent:false` 避免连接池把别的请求的 socket 复用到本次（每次新建连接）。
   6. 每一次 HTTP 重定向都回到循环开头：重新解析主机名、重新检查全部 IP、重新固定地址（最多 3 跳）。
   7. DNS 解析失败 / 无地址 / 未知地址格式 / 非 http(s) 协议 / 带凭据 URL → 一律拒绝（默认拒绝）。
   8. 保留 20 秒总超时、2MB 响应体上限（流式计数，超限立即销毁）、12000 字正文截断。
   9. 代理边界：本模块**不读取** HTTP_PROXY / HTTPS_PROXY / ALL_PROXY 等环境变量，
      直接向「已验证 IP」建连，因此环境变量代理不能绕过 IP 校验。**不支持代理**；
      若将来要支持，必须先校验代理自身地址并明确「目标校验由谁做」的边界（见 README）。

   测试可注入：`fetchWithGuard(url, { lookup, requestImpl, timeoutMs, maxBytes, maxRedirects })`
   生产代码不传（用 dns.lookup 与真实 http/https.request）。 */

'use strict';

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const FETCH_LIMITS = {
  timeoutMs: 20000,
  maxBytes: 2 * 1024 * 1024,
  maxRedirects: 3,
  defaultLimit: 12000
};

class WebFetchError extends Error {
  constructor(message) { super(message); this.name = 'WebFetchError'; }
}

/* ---------- IPv4 分类 ---------- */

/* 非公网 IPv4 段（CIDR）。全部拒绝：未指定/本网络、私有、CGNAT、回环、链路本地、
   IETF 协议保留、文档、6to4 中继、基准测试、组播、保留/广播。 */
const BLOCKED_V4 = [
  [[0, 0, 0, 0], 8, '未指定/本网络 0.0.0.0/8'],
  [[10, 0, 0, 0], 8, '私有地址 10.0.0.0/8'],
  [[100, 64, 0, 0], 10, '运营商级 NAT 100.64.0.0/10'],
  [[127, 0, 0, 0], 8, '回环 127.0.0.0/8'],
  [[169, 254, 0, 0], 16, '链路本地 169.254.0.0/16'],
  [[172, 16, 0, 0], 12, '私有地址 172.16.0.0/12'],
  [[192, 0, 0, 0], 24, 'IETF 协议保留 192.0.0.0/24'],
  [[192, 0, 2, 0], 24, '文档 192.0.2.0/24'],
  [[192, 88, 99, 0], 24, '6to4 中继任播 192.88.99.0/24'],
  [[192, 168, 0, 0], 16, '私有地址 192.168.0.0/16'],
  [[198, 18, 0, 0], 15, '基准测试 198.18.0.0/15'],
  [[198, 51, 100, 0], 24, '文档 198.51.100.0/24'],
  [[203, 0, 113, 0], 24, '文档 203.0.113.0/24'],
  [[224, 0, 0, 0], 4, '组播 224.0.0.0/4'],
  [[240, 0, 0, 0], 4, '保留/广播 240.0.0.0/4']
];

function v4ToU32(o) {
  return (((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0);
}
function matchV4(octets, base, prefix) {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((v4ToU32(octets) & mask) >>> 0) === ((v4ToU32(base) & mask) >>> 0);
}
function classifyIPv4Octets(o) {
  for (const [base, prefix, reason] of BLOCKED_V4) {
    if (matchV4(o, base, prefix)) return { public: false, reason };
  }
  return { public: true };
}
function classifyIPv4Text(s) {
  if (!net.isIPv4(s)) return null;
  return classifyIPv4Octets(s.split('.').map(Number));
}

/* ---------- IPv6 解析与分类 ---------- */

function groupsToBytes(groups) {
  const b = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    b[i * 2] = (groups[i] >> 8) & 0xff;
    b[i * 2 + 1] = groups[i] & 0xff;
  }
  return b;
}

/* 解析 IPv6 文本为 16 字节（支持 :: 压缩与末尾内嵌 IPv4；忽略 %zone）。
   解析失败返回 null（调用方按「无法识别 → 拒绝」处理）。 */
function parseIPv6(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s.includes(':')) return null;
  const pct = s.indexOf('%');
  if (pct >= 0) s = s.slice(0, pct);

  const parseGroups = (str) => {
    if (!str) return [];
    const out = [];
    const segs = str.split(':');
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (i === segs.length - 1 && seg.includes('.')) {
        if (!net.isIPv4(seg)) return null;
        const o = seg.split('.').map(Number);
        out.push((o[0] << 8) | o[1], (o[2] << 8) | o[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
        out.push(parseInt(seg, 16));
      }
    }
    return out;
  };

  const parts = s.split('::');
  if (parts.length > 2) return null;
  if (parts.length === 2) {
    const head = parseGroups(parts[0]);
    const tail = parseGroups(parts[1]);
    if (head === null || tail === null) return null;
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    const groups = [...head, ...new Array(fill).fill(0), ...tail];
    if (groups.length !== 8) return null;
    return groupsToBytes(groups);
  }
  const groups = parseGroups(s);
  if (groups === null || groups.length !== 8) return null;
  return groupsToBytes(groups);
}

function isZeroRange(b, from, to) {
  for (let i = from; i < to; i++) if (b[i] !== 0) return false;
  return true;
}

/* IPv6 分类：非公网 → {public:false, reason}；公网 → {public:true}。
   特殊形式（IPv4-mapped ::ffff:0:0/96、IPv4-compatible ::/96、NAT64 64:ff9b::/96）
   取出内嵌 IPv4 后按 IPv4 规则判定（所以 ::ffff:127.0.0.1 / 64:ff9b::7f00:1 会被拒，
   ::ffff:8.8.8.8 是公网地址则允许）。 */
function classifyIPv6Bytes(b) {
  if (isZeroRange(b, 0, 16)) return { public: false, reason: '未指定地址 ::' };
  if (isZeroRange(b, 0, 15) && b[15] === 1) return { public: false, reason: 'IPv6 回环 ::1' };

  if (isZeroRange(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) {
    const r = classifyIPv4Octets([b[12], b[13], b[14], b[15]]);
    return r.public ? r : { public: false, reason: `IPv4-mapped ${r.reason}` };
  }
  /* IPv4-compatible ::/96（已废弃，但仍是绕过形式） */
  if (isZeroRange(b, 0, 12)) {
    const r = classifyIPv4Octets([b[12], b[13], b[14], b[15]]);
    return r.public ? r : { public: false, reason: `IPv4-compatible ${r.reason}` };
  }
  /* NAT64 64:ff9b::/96 */
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && isZeroRange(b, 4, 12)) {
    const r = classifyIPv4Octets([b[12], b[13], b[14], b[15]]);
    return r.public ? r : { public: false, reason: `NAT64 ${r.reason}` };
  }
  if (b[0] === 0x20 && b[1] === 0x02) return { public: false, reason: '6to4 特殊地址 2002::/16' };
  /* IETF 特殊用途 2001:0000::/23（Teredo 2001::/32、基准 2001:2::/48、ORCHID 2001:10::/28 等） */
  if (b[0] === 0x20 && b[1] === 0x01 && (b[2] & 0xfe) === 0x00) {
    return { public: false, reason: 'IETF 特殊用途 2001:0000::/23' };
  }
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return { public: false, reason: '文档地址 2001:db8::/32' };
  if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0x00) return { public: false, reason: '文档地址 3fff::/20' };
  if (b[0] === 0x01 && b[1] === 0x00 && isZeroRange(b, 2, 8)) return { public: false, reason: '丢弃前缀 100::/64' };
  if ((b[0] & 0xfe) === 0xfc) return { public: false, reason: '唯一本地地址 fc00::/7' };
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return { public: false, reason: '链路本地 fe80::/10' };
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return { public: false, reason: '站点本地 fec0::/10' };
  if (b[0] === 0xff) return { public: false, reason: '组播 ff00::/8' };
  /* 全球单播 2000::/3 */
  if ((b[0] & 0xe0) === 0x20) return { public: true };
  return { public: false, reason: '非公网 IPv6 地址（保留/特殊范围）' };
}

/* 统一入口：分类任意 IP 字面量。无法识别 → 按非公网处理（默认拒绝）。 */
function classifyIp(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { public: false, reason: '空地址' };
  if (net.isIPv4(s)) return classifyIPv4Text(s);
  if (s.includes(':')) {
    const bytes = parseIPv6(s);
    if (bytes) return classifyIPv6Bytes(bytes);
    return { public: false, reason: '无法解析的 IPv6 地址' };
  }
  return { public: false, reason: '无法识别的 IP 地址' };
}

function isPublicIp(ip) {
  return classifyIp(ip).public === true;
}

/* 主机名层面的快速预检（只作早期拒绝与清晰提示；安全判定仍以 DNS + IP 分类为准）。 */
function isPrivateHostname(hostname) {
  const h = String(hostname == null ? '' : hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
  if (h === 'metadata' || h === 'metadata.google.internal' || h === 'instance-data') return true;
  return false;
}

/* ---------- DNS 解析 + 全量 IP 校验 ---------- */

/**
 * 解析 hostname 并校验「所有」地址都是公网。任何失败 / 不确定 → 抛 WebFetchError（默认拒绝）。
 * @param {string} hostname 已去掉方括号的 hostname（IPv6 字面量也可以）
 * @param {{lookup?: Function}} opts
 * @returns {Promise<Array<{address:string, family:number}>>}
 */
async function resolvePublicAddresses(hostname, { lookup = dns.promises.lookup } = {}) {
  const rawHost = String(hostname == null ? '' : hostname).trim().toLowerCase();
  const host = rawHost.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw new WebFetchError('缺少主机名');
  if (isPrivateHostname(host)) throw new WebFetchError('出于安全考虑，不抓取本机或内网地址');

  let list;
  const literalFamily = net.isIPv4(host) ? 4 : (net.isIPv6(host) ? 6 : 0);
  if (literalFamily) {
    list = [{ address: host, family: literalFamily }];
  } else {
    try {
      list = await lookup(host, { all: true, verbatim: true });
    } catch (e) {
      throw new WebFetchError(`DNS 解析失败：${host}（${e && (e.code || e.message) || '未知错误'}）`);
    }
  }
  if (!Array.isArray(list)) list = list ? [list] : [];
  if (list.length === 0) throw new WebFetchError(`DNS 解析失败：${host} 没有可用地址`);

  const out = [];
  for (const item of list) {
    const addr = String(item && item.address != null ? item.address : '');
    const verdict = classifyIp(addr);
    if (!verdict.public) {
      throw new WebFetchError(`出于安全考虑，不抓取本机或内网地址（${host} → ${addr || '?'}：${verdict.reason}）`);
    }
    const family = item && item.family ? item.family : (net.isIPv6(addr) ? 6 : 4);
    out.push({ address: addr, family });
  }
  return out;
}

/* 固定连接地址的 lookup：Node http/https 建连时调用它，而不是再查系统 DNS。
   支持 Node 两种调用形态：
     · lookup(hostname, options, cb) → cb(err, address, family)
     · options.all === true        → cb(err, [{address, family}]) */
function createPinnedLookup(addresses) {
  if (!Array.isArray(addresses) || addresses.length === 0) throw new Error('createPinnedLookup 需要已验证的地址列表');
  const list = addresses.map(a => ({ address: String(a.address), family: a.family || (net.isIPv6(a.address) ? 6 : 4) }));
  return function pinnedLookup(hostname, options, callback) {
    let opts = options;
    let cb = callback;
    if (typeof options === 'function') { cb = options; opts = {}; }
    opts = opts || {};
    const wantFamily = typeof opts === 'number' ? opts : Number(opts.family || 0);
    let candidates = list;
    if (wantFamily === 4 || wantFamily === 6) {
      const filtered = list.filter(a => a.family === wantFamily);
      if (filtered.length) candidates = filtered;
    }
    if (opts.all) return cb(null, candidates.map(a => ({ address: a.address, family: a.family })));
    const first = candidates[0];
    cb(null, first.address, first.family);
  };
}

/* ---------- HTML → 文本 ---------- */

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

/* ---------- 单次请求（固定地址 + Host/SNI 保持主机名） ---------- */

function requestOnce(u, addresses, { requestImpl, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const isHttps = u.protocol === 'https:';
    const bareHost = u.hostname.replace(/^\[|\]$/g, '');
    const options = {
      protocol: u.protocol,
      hostname: bareHost,
      port: u.port ? Number(u.port) : (isHttps ? 443 : 80),
      path: (u.pathname || '/') + (u.search || ''),
      method: 'GET',
      headers: {
        'Host': u.host,                       // 保持原始 Host（含非默认端口）
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Connection': 'close'
      },
      lookup: createPinnedLookup(addresses),  // ★ 已验证的 IP 就是实际连接的 IP
      agent: false,                           // 不复用连接池（避免别的 host 的 socket 被复用）
      rejectUnauthorized: true                // 显式保留 TLS 证书校验（默认值，不关闭）
    };
    /* HTTPS：SNI 用原始主机名（IP 字面量不发 SNI）。证书校验仍按主机名（checkServerIdentity）。 */
    if (isHttps && !net.isIP(bareHost)) options.servername = bareHost;

    let settled = false;
    let timer = null;
    let req = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (err) {
        try { req && req.destroy(); } catch { /* ignore */ }
        reject(err);
      } else {
        resolve(value);
      }
    };

    const onResponse = res => finish(null, { statusCode: res.statusCode, headers: res.headers || {}, stream: res });
    try {
      req = requestImpl ? requestImpl(options, onResponse) : (isHttps ? https.request(options, onResponse) : http.request(options, onResponse));
    } catch (e) {
      return finish(e);
    }
    req.on('error', err => finish(err));
    timer = setTimeout(() => {
      const e = new Error('timeout');
      e.code = 'ETIMEDOUT';
      try { req.destroy(e); } catch { /* ignore */ }
      finish(e);
    }, Math.max(1, timeoutMs));
    req.end();
  });
}

function readBodyLimited(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const fail = err => {
      if (done) return;
      done = true;
      try { stream.destroy && stream.destroy(); } catch { /* ignore */ }
      reject(err);
    };
    stream.on('data', chunk => {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += b.length;
      if (total > maxBytes) {
        const e = new Error('响应体超过上限');
        e.code = 'TOO_LARGE';
        return fail(e);
      }
      chunks.push(b);
    });
    stream.on('end', () => { if (done) return; done = true; resolve(Buffer.concat(chunks)); });
    stream.on('error', err => fail(err));
  });
}

/* ---------- 主入口 ---------- */

/**
 * 抓取网页正文（SSRF 防护版）。
 * @param {string} rawUrl
 * @param {{limit?:number, timeoutMs?:number, maxBytes?:number, maxRedirects?:number,
 *          lookup?:Function, requestImpl?:Function}} opts
 * @returns {Promise<{ok:true,url:string,title:string,chars:number,truncated:boolean,text:string}|{ok:false,error:string}>}
 */
async function fetchWithGuard(rawUrl, opts = {}) {
  const limit = Math.max(1, Math.min(20000, Number(opts.limit) || FETCH_LIMITS.defaultLimit));
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : FETCH_LIMITS.timeoutMs;
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : FETCH_LIMITS.maxBytes;
  const maxRedirects = Number.isFinite(opts.maxRedirects) ? opts.maxRedirects : FETCH_LIMITS.maxRedirects;
  const lookup = opts.lookup || dns.promises.lookup;
  const requestImpl = opts.requestImpl || null;
  const deadline = Date.now() + timeoutMs;
  const timeoutText = `抓取失败：超时（${Math.round(timeoutMs / 1000)} 秒）`;

  let current;
  try { current = new URL(String(rawUrl == null ? '' : rawUrl).trim()); }
  catch { return { ok: false, error: 'URL 格式不正确' }; }

  for (let hop = 0; ; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') return { ok: false, error: '只支持 http/https 链接' };
    if (current.username || current.password) return { ok: false, error: '出于安全考虑，不支持带用户名或密码的 URL' };
    const hostname = current.hostname.replace(/^\[|\]$/g, '');
    if (isPrivateHostname(hostname)) return { ok: false, error: '出于安全考虑，不抓取本机或内网地址' };

    let addresses;
    try { addresses = await resolvePublicAddresses(hostname, { lookup }); }
    catch (e) { return { ok: false, error: e instanceof WebFetchError ? e.message : `DNS 解析失败：${e && e.message ? e.message : e}` }; }

    const remaining = deadline - Date.now();
    if (remaining <= 0) return { ok: false, error: timeoutText };

    let res;
    try { res = await requestOnce(current, addresses, { requestImpl, timeoutMs: remaining }); }
    catch (e) {
      if (e && e.code === 'ETIMEDOUT') return { ok: false, error: timeoutText };
      return { ok: false, error: '抓取失败：' + (e && e.message ? e.message : String(e)) };
    }

    const status = res.statusCode;

    /* 重定向：每一跳都回到循环开头重新做 DNS + 全量 IP 校验 + 固定地址（最多 3 跳） */
    if (status >= 300 && status < 400) {
      const loc = res.headers.location || res.headers.Location;
      try { res.stream.resume && res.stream.resume(); } catch { /* ignore */ }
      if (!loc) return { ok: false, error: '网页返回 ' + status };
      let next;
      try { next = new URL(String(loc), current); } catch { return { ok: false, error: '网页重定向地址无效' }; }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') return { ok: false, error: '网页重定向到不支持的协议，已停止' };
      if (isPrivateHostname(next.hostname.replace(/^\[|\]$/g, ''))) return { ok: false, error: '网页重定向到不安全的地址，已停止' };
      if (hop >= maxRedirects) return { ok: false, error: '重定向次数过多，已停止' };
      current = next;
      continue;
    }
    if (status < 200 || status >= 300) {
      try { res.stream.resume && res.stream.resume(); } catch { /* ignore */ }
      return { ok: false, error: '网页返回 ' + status };
    }

    const ct = String(res.headers['content-type'] || '');
    if (ct && !/text\/html|text\/plain|application\/xhtml|application\/xml|text\/xml/i.test(ct)) {
      try { res.stream.resume && res.stream.resume(); } catch { /* ignore */ }
      return { ok: false, error: '不是网页正文（' + ct.split(';')[0] + '）' };
    }

    let buf;
    try { buf = await readBodyLimited(res.stream, maxBytes); }
    catch (e) {
      if (e && e.code === 'TOO_LARGE') return { ok: false, error: '网页太大（超过 2MB）' };
      return { ok: false, error: '抓取失败：' + (e && e.message ? e.message : String(e)) };
    }

    let charset = (ct.match(/charset=["']?([\w-]+)/i) || [])[1] || '';
    if (!charset) {
      const head = new TextDecoder('utf-8').decode(buf.subarray(0, 2048));
      charset = (head.match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
    }
    let html;
    try { html = new TextDecoder(charset).decode(buf); }
    catch { html = new TextDecoder('utf-8').decode(buf); }
    const title = htmlToText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const text = htmlToText(html);
    return {
      ok: true,
      url: current.href,
      title,
      chars: text.length,
      truncated: text.length > limit,
      text: text.slice(0, limit)
    };
  }
}

module.exports = {
  fetchWithGuard,
  resolvePublicAddresses,
  createPinnedLookup,
  classifyIp,
  isPublicIp,
  isPrivateHostname,
  parseIPv6,
  htmlToText,
  FETCH_LIMITS,
  WebFetchError
};
