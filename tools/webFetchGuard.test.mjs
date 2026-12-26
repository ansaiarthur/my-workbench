/* 阶段 3 网页抓取 SSRF 防护测试
   ────────────────────────────────────────────────────────────────
   分三层：
     A. 纯函数：IPv4 / IPv6 地址分类（回环、私有、链路本地、CGNAT、文档、组播、保留、
        IPv4-mapped / NAT64 / 6to4 / Teredo 等）
     B. 解析 + 抓取逻辑（注入 lookup 与 requestImpl，不依赖外网）：
        全地址校验、公网域名→内网 IP、混合地址、DNS 失败、DNS rebinding（验证只解析一次 +
        连接用固定 lookup）、重定向逐跳重校验、超时/大小/类型限制、Host/SNI 保持
     C. 真实 socket：本地 HTTP server 验证 Host 头保持、pinned lookup 真的用于连接、
        环境变量代理不能把请求带走；以及 /api/web/fetch 路由拒绝本机地址

   运行：node tools/webFetchGuard.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = require(path.join(WORK, 'webFetchGuard.js'));
const { startServer } = require(path.join(WORK, 'server.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* 测试用「连接地址改写」lookup：把任意主机名解析到本地 127.0.0.1（模拟公网 IP 实际路由到本机 server）。
   必须同时兼容 Node 的两种 lookup 调用形态（普通 / all:true）。 */
function localRewriteLookup(host, options, callback) {
  let opts = options;
  let cb = callback;
  if (typeof options === 'function') { cb = options; opts = {}; }
  if (opts && opts.all) return cb(null, [{ address: '127.0.0.1', family: 4 }]);
  cb(null, '127.0.0.1', 4);
}

/* ---------- 测试替身 ---------- */

/* 假 transport：按调用次序返回脚本中的响应。
   step: { statusCode, headers, body } | { error } | 'hang' | (options)=>step */
function fakeTransport(steps) {
  const calls = [];
  const requestImpl = (options, cb) => {
    const idx = calls.length;
    calls.push({ options });
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      setImmediate(() => {
        const step = steps[Math.min(idx, steps.length - 1)];
        if (step === 'hang') return;
        const r = typeof step === 'function' ? step(options) : step;
        if (r && r.error) { req.emit('error', r.error); return; }
        const stream = Readable.from([Buffer.from(r.body == null ? '' : r.body)]);
        stream.statusCode = r.statusCode || 200;
        stream.headers = r.headers || { 'content-type': 'text/html; charset=utf-8' };
        cb(stream);
      });
    };
    return req;
  };
  return { requestImpl, calls };
}

const htmlPage = '<html><head><title>示例 标题</title><style>.x{color:red}</style><script>alert(1)</script></head><body><h1>你好</h1><p>第一段 &amp; 内容</p><p>第二段</p></body></html>';

try {
  /* ══════════ A1. IPv4 分类 ══════════ */
  console.log('\n[A1] IPv4 非公网地址全部拒绝');
  const badV4 = [
    '127.0.0.1', '127.1.2.3', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '192.168.255.254', '169.254.169.254', '0.0.0.0', '0.1.2.3',
    '100.64.0.1', '100.127.255.255', '192.0.0.1', '192.0.2.1', '192.88.99.1',
    '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1',
    '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255'
  ];
  for (const ip of badV4) ok(`IPv4 拒绝：${ip}`, guard.isPublicIp(ip) === false);
  const goodV4 = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '100.128.0.1', '172.15.255.255', '172.32.0.1', '192.0.1.1', '198.20.0.1', '203.0.114.1', '223.255.255.255'];
  for (const ip of goodV4) ok(`IPv4 允许：${ip}`, guard.isPublicIp(ip) === true, JSON.stringify(guard.classifyIp(ip)));

  /* ══════════ A2. IPv6 分类 ══════════ */
  console.log('\n[A2] IPv6 / 特殊形式全部拒绝');
  const badV6 = [
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'fec0::1', 'ff02::1',
    '2001:db8::1', '2001::1', '2002::1', '2001:2::1', '2001:10::1', '100::1', '3fff::1',
    '64:ff9b::7f00:1', '64:ff9b::a00:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1',
    '::ffff:192.168.1.1', '::ffff:169.254.169.254', '::ffff:0.0.0.0', '::127.0.0.1', '::10.0.0.1',
    '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', 'fe80::1%eth0'
  ];
  for (const ip of badV6) ok(`IPv6 拒绝：${ip}`, guard.isPublicIp(ip) === false, JSON.stringify(guard.classifyIp(ip)));
  const goodV6 = ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::808:808'];
  for (const ip of goodV6) ok(`IPv6 允许：${ip}`, guard.isPublicIp(ip) === true, JSON.stringify(guard.classifyIp(ip)));
  ok('无法解析的 IPv6 按非公网拒绝', guard.isPublicIp('gggg::1') === false && guard.isPublicIp('not-an-ip') === false);

  /* ══════════ A3. 主机名预检 ══════════ */
  console.log('\n[A3] 主机名预检');
  for (const h of ['localhost', 'foo.localhost', 'printer.local', 'db.internal', '', 'metadata.google.internal']) ok(`主机名预检拒绝：${JSON.stringify(h)}`, guard.isPrivateHostname(h) === true);
  ok('主机名预检放行公网域名', guard.isPrivateHostname('example.com') === false && guard.isPrivateHostname('93.184.216.34') === false);

  /* ══════════ B1. DNS 解析 + 全量 IP 校验 ══════════ */
  console.log('\n[B1] resolvePublicAddresses：解析全部地址并全部校验');
  {
    let calledWith = null;
    const lookup = async (host, opts) => { calledWith = { host, opts }; return [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]; };
    const addrs = await guard.resolvePublicAddresses('example.com', { lookup });
    eq('多个公网地址全部返回', addrs, [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]);
    eq('lookup 使用 all:true + verbatim:true', calledWith.opts, { all: true, verbatim: true });
    eq('lookup 收到小写 hostname', calledWith.host, 'example.com');
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }];
    let err = null;
    try { await guard.resolvePublicAddresses('mixed.example', { lookup }); } catch (e) { err = e; }
    ok('多个地址中有一个内网 → 整个拒绝', !!err && /不抓取本机或内网地址/.test(err.message) && /10\.0\.0\.5/.test(err.message), err && err.message);
  }
  {
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    let err = null;
    try { await guard.resolvePublicAddresses('public-looking.example', { lookup }); } catch (e) { err = e; }
    ok('公网域名解析到内网 IP → 拒绝', !!err && /内网/.test(err.message), err && err.message);
  }
  {
    const lookup = async () => [{ address: '::ffff:10.0.0.1', family: 6 }];
    let err = null;
    try { await guard.resolvePublicAddresses('mapped.example', { lookup }); } catch (e) { err = e; }
    ok('DNS 返回 IPv4-mapped 内网 → 拒绝', !!err && /IPv4-mapped/.test(err.message), err && err.message);
  }
  {
    const lookup = async () => { const e = new Error('getaddrinfo ENOTFOUND'); e.code = 'ENOTFOUND'; throw e; };
    let err = null;
    try { await guard.resolvePublicAddresses('nx.example', { lookup }); } catch (e) { err = e; }
    ok('DNS 解析失败 → 拒绝', !!err && /DNS 解析失败/.test(err.message) && /ENOTFOUND/.test(err.message), err && err.message);
  }
  {
    const lookup = async () => [];
    let err = null;
    try { await guard.resolvePublicAddresses('empty.example', { lookup }); } catch (e) { err = e; }
    ok('DNS 返回空列表 → 拒绝', !!err && /没有可用地址/.test(err.message), err && err.message);
  }
  {
    let lookupCalled = 0;
    const lookup = async () => { lookupCalled++; return [{ address: '8.8.8.8', family: 4 }]; };
    let e1 = null, e2 = null, e3 = null;
    try { await guard.resolvePublicAddresses('::1', { lookup }); } catch (e) { e1 = e; }
    try { await guard.resolvePublicAddresses('10.1.2.3', { lookup }); } catch (e) { e2 = e; }
    try { await guard.resolvePublicAddresses('localhost', { lookup }); } catch (e) { e3 = e; }
    ok('IPv6 回环字面量拒绝（不查 DNS）', !!e1 && /内网|安全/.test(e1.message) && lookupCalled === 0);
    ok('私有 IPv4 字面量拒绝（不查 DNS）', !!e2 && /内网|安全/.test(e2.message) && lookupCalled === 0);
    ok('localhost 主机名拒绝（不查 DNS）', !!e3 && lookupCalled === 0);
  }

  /* ══════════ B2. createPinnedLookup ══════════ */
  console.log('\n[B2] createPinnedLookup：固定地址（兼容两种 callback 形态）');
  {
    const pin = guard.createPinnedLookup([{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]);
    const single = await new Promise((res, rej) => pin('example.com', {}, (e, a, f) => e ? rej(e) : res([a, f])));
    eq('普通形态返回第一个已验证地址', single, ['93.184.216.34', 4]);
    const all = await new Promise((res, rej) => pin('example.com', { all: true }, (e, a) => e ? rej(e) : res(a)));
    eq('all:true 返回全部已验证地址', all, [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]);
    const v6 = await new Promise((res, rej) => pin('example.com', { family: 6 }, (e, a, f) => e ? rej(e) : res([a, f])));
    eq('family=6 只返回 IPv6 已验证地址', v6, ['2606:4700:4700::1111', 6]);
    const legacy = await new Promise((res, rej) => pin('example.com', (e, a, f) => e ? rej(e) : res([a, f])));
    eq('lookup(host, callback) 旧签名也支持', legacy, ['93.184.216.34', 4]);
  }

  /* ══════════ B3. fetchWithGuard：正常公网 / HTTPS / Host / SNI ══════════ */
  console.log('\n[B3] 正常公网抓取 + Host / SNI 保持');
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: htmlPage }]);
    let lookupCalls = [];
    const lookup = async (host, opts) => { lookupCalls.push(host); return [{ address: '93.184.216.34', family: 4 }]; };
    const r = await guard.fetchWithGuard('http://example.test/a/b?x=1&y=2', { lookup, requestImpl });
    ok('正常公网 HTTP → ok:true', r.ok === true, JSON.stringify(r));
    eq('标题提取', r.title, '示例 标题');
    ok('正文去 script/style/标签 + 解实体', r.text.includes('你好') && r.text.includes('第一段 & 内容') && r.text.includes('第二段') && !r.text.includes('alert') && !r.text.includes('color:red'), r.text);
    ok('chars / truncated 字段', typeof r.chars === 'number' && r.truncated === false && r.url === 'http://example.test/a/b?x=1&y=2');
    eq('lookup 只被调用一次（按主机名）', lookupCalls, ['example.test']);
    const o = calls[0].options;
    eq('hostname 保持原主机名', o.hostname, 'example.test');
    eq('Host 头保持原主机名', o.headers.Host, 'example.test');
    eq('path 含查询串', o.path, '/a/b?x=1&y=2');
    eq('默认端口 80', o.port, 80);
    ok('agent:false（不复用连接池）', o.agent === false);
    ok('lookup 被替换为 pinned 函数', typeof o.lookup === 'function' && o.lookup !== lookup);
    const pinned = await new Promise(res => o.lookup('example.test', { all: true }, (e, a) => res(a)));
    eq('pinned lookup 返回已校验地址（不再查 DNS）', pinned, [{ address: '93.184.216.34', family: 4 }]);
  }
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<title>t</title>hi' }]);
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const r = await guard.fetchWithGuard('https://example.test/secret?x=1', { lookup, requestImpl });
    ok('HTTPS 抓取 → ok:true', r.ok === true, JSON.stringify(r));
    const o = calls[0].options;
    eq('HTTPS protocol/port/path', [o.protocol, o.port, o.path], ['https:', 443, '/secret?x=1']);
    eq('HTTPS SNI（servername）= 原始主机名', o.servername, 'example.test');
    eq('HTTPS 证书校验未被关闭（rejectUnauthorized:true）', o.rejectUnauthorized, true);
    eq('HTTPS Host 头保持原主机名', o.headers.Host, 'example.test');
  }
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html' }, body: 'ok' }]);
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    await guard.fetchWithGuard('https://example.test:8443/x', { lookup, requestImpl });
    const o = calls[0].options;
    eq('非默认端口：port 与 Host 带端口', [o.port, o.headers.Host, o.servername], [8443, 'example.test:8443', 'example.test']);
  }
  {
    let lookupCalled = 0;
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'plain' }]);
    const lookup = async () => { lookupCalled++; return [{ address: '8.8.8.8', family: 4 }]; };
    const r = await guard.fetchWithGuard('http://93.184.216.34/x', { lookup, requestImpl });
    ok('公网 IPv4 字面量直接允许（不查 DNS）', r.ok === true && lookupCalled === 0, JSON.stringify(r));
    eq('IPv4 字面量 hostname 正确', calls[0].options.hostname, '93.184.216.34');
    ok('纯文本 content-type 允许', r.text === 'plain');
  }
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html' }, body: 'v6ok' }]);
    let lookupCalled = 0;
    const lookup = async () => { lookupCalled++; return [{ address: '8.8.8.8', family: 4 }]; };
    const r = await guard.fetchWithGuard('http://[2606:4700:4700::1111]:8080/x', { lookup, requestImpl });
    ok('公网 IPv6 字面量允许', r.ok === true, JSON.stringify(r));
    eq('IPv6 字面量 hostname 去掉方括号、Host 保留方括号', [calls[0].options.hostname, calls[0].options.headers.Host, lookupCalled], ['2606:4700:4700::1111', '[2606:4700:4700::1111]:8080', 0]);
  }

  /* ══════════ B4. 各种内网/绕过形式：请求根本不会发出 ══════════ */
  console.log('\n[B4] 内网目标 / 特殊形式 → 拒绝且不发起连接');
  const blockedUrls = [
    ['http://localhost:8761/api/ping', /内网|安全/],
    ['http://127.0.0.1:8761/api/ping', /内网|安全/],
    ['http://[::1]:8761/', /内网|安全/],
    ['http://[::ffff:127.0.0.1]/', /内网|安全|IPv4-mapped/],
    ['http://10.0.0.1/', /内网|安全/],
    ['http://192.168.1.1/', /内网|安全/],
    ['http://169.254.169.254/latest/meta-data/', /内网|安全/],
    ['http://172.16.0.1/', /内网|安全/],
    ['http://[fe80::1]/', /内网|安全|链路本地/],
    ['http://[fc00::1]/', /内网|安全|本地/],
    ['http://2130706433/', /内网|安全/],
    ['http://0x7f000001/', /内网|安全/],
    ['http://0177.0.0.1/', /内网|安全/],
    ['http://127.1/', /内网|安全/],
    ['http://0/', /内网|安全/],
    ['http://0.0.0.0/', /内网|安全/]
  ];
  for (const [url, re] of blockedUrls) {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, body: 'should never' }]);
    const lookup = async () => [{ address: '8.8.8.8', family: 4 }];
    const r = await guard.fetchWithGuard(url, { lookup, requestImpl });
    ok(`拒绝 ${url}`, r.ok === false && re.test(r.error || ''), JSON.stringify(r));
    eq(`未发起连接：${url}`, calls.length, 0);
  }
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, body: 'should never' }]);
    const lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    const r = await guard.fetchWithGuard('http://public-looking.example/', { lookup, requestImpl });
    ok('公网域名 → 内网 IP：拒绝', r.ok === false && /不抓取本机或内网地址/.test(r.error), JSON.stringify(r));
    eq('公网域名→内网：不发起连接', calls.length, 0);
  }
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, body: 'should never' }]);
    const lookup = async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }];
    const r = await guard.fetchWithGuard('http://multi.example/', { lookup, requestImpl });
    ok('DNS 多地址含一个内网：拒绝', r.ok === false && /内网/.test(r.error), JSON.stringify(r));
    eq('混合地址：不发起连接', calls.length, 0);
  }
  {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, body: 'should never' }]);
    const lookup = async () => { const e = new Error('ENOTFOUND'); e.code = 'ENOTFOUND'; throw e; };
    const r = await guard.fetchWithGuard('http://nx.example/', { lookup, requestImpl });
    ok('DNS 解析失败：拒绝', r.ok === false && /DNS 解析失败/.test(r.error), JSON.stringify(r));
    eq('DNS 失败：不发起连接', calls.length, 0);
  }
  for (const [url, re] of [
    ['file:///etc/passwd', /只支持 http\/https/],
    ['ftp://example.com/x', /只支持 http\/https/],
    ['javascript:alert(1)', /只支持 http\/https/],
    ['not a url', /URL 格式不正确/],
    ['http://user:pass@example.com/', /用户名或密码/]
  ]) {
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, body: 'x' }]);
    const r = await guard.fetchWithGuard(url, { lookup: async () => [{ address: '8.8.8.8', family: 4 }], requestImpl });
    ok(`协议/格式拒绝 ${url}`, r.ok === false && re.test(r.error || ''), JSON.stringify(r));
    eq(`协议/格式拒绝不发连接：${url}`, calls.length, 0);
  }

  /* ══════════ B5. DNS rebinding 模拟 ══════════ */
  console.log('\n[B5] DNS rebinding：只解析一次，连接用固定地址');
  {
    let lookupCalls = 0;
    const lookup = async () => {
      lookupCalls++;
      // 第一次校验时返回公网；之后若再解析会变成内网（模拟 rebinding）
      return lookupCalls === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
    };
    const { requestImpl, calls } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<title>rebind</title>safe' }]);
    const r = await guard.fetchWithGuard('http://rebind.example/', { lookup, requestImpl });
    ok('rebinding 场景：抓取按已验证公网地址成功', r.ok === true && r.title === 'rebind', JSON.stringify(r));
    eq('整个请求只调用了一次 DNS 解析', lookupCalls, 1);
    eq('只发起一次连接', calls.length, 1);
    const pinned = await new Promise(res => calls[0].options.lookup('rebind.example', { all: true }, (e, a) => res(a)));
    eq('连接阶段 lookup 返回的仍是已验证公网 IP（不是再次解析出的 127.0.0.1）', pinned, [{ address: '93.184.216.34', family: 4 }]);
    ok('连接阶段没有触发新的 DNS 解析', lookupCalls === 1);
  }

  /* ══════════ B6. 重定向逐跳重校验 ══════════ */
  console.log('\n[B6] 重定向：每一跳重新 DNS + IP 校验');
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl, calls } = fakeTransport([{ statusCode: 302, headers: { location: 'http://127.0.0.1/secret' } }]);
    const r = await guard.fetchWithGuard('http://example.test/start', { lookup, requestImpl });
    ok('重定向到 127.0.0.1 → 拒绝', r.ok === false && /重定向到不安全的地址|不抓取本机或内网地址/.test(r.error), JSON.stringify(r));
    eq('重定向到内网：只请求了第一跳', calls.length, 1);
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl, calls } = fakeTransport([{ statusCode: 302, headers: { location: 'http://internal.example/secret' } }]);
    // 第二次 lookup（对 internal.example）返回内网 → 必须被拒
    let n = 0;
    const lookup2 = async host => {
      n++;
      return host === 'internal.example' ? [{ address: '10.1.2.3', family: 4 }] : [{ address: '93.184.216.34', family: 4 }];
    };
    const r = await guard.fetchWithGuard('http://example.test/start', { lookup: lookup2, requestImpl });
    ok('重定向到「公网域名但解析为内网」→ 拒绝', r.ok === false && /不抓取本机或内网地址|重定向/.test(r.error), JSON.stringify(r));
    eq('重定向到内网域名：只请求了第一跳', calls.length, 1);
  }
  {
    let n = 0;
    const lookup = async host => {
      n++;
      return host === 'second.test' ? [{ address: '2606:4700:4700::1111', family: 6 }] : [{ address: '93.184.216.34', family: 4 }];
    };
    const { requestImpl, calls } = fakeTransport([
      { statusCode: 301, headers: { location: 'https://second.test/final' } },
      { statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<title>第二站</title>final body' }
    ]);
    const r = await guard.fetchWithGuard('http://first.test/start', { lookup, requestImpl });
    ok('重定向到公网（换域名 + HTTPS）→ 成功', r.ok === true && r.title === '第二站' && r.url === 'https://second.test/final', JSON.stringify(r));
    eq('重定向后共解析两次、请求两跳', [n, calls.length], [2, 2]);
    eq('第二跳：新主机名 + 新 SNI + 新固定地址', [calls[1].options.hostname, calls[1].options.servername, calls[1].options.protocol], ['second.test', 'second.test', 'https:']);
    const pinned2 = await new Promise(res => calls[1].options.lookup('second.test', { all: true }, (e, a) => res(a)));
    eq('第二跳连接用第二跳校验出的 IPv6 地址', pinned2, [{ address: '2606:4700:4700::1111', family: 6 }]);
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl, calls } = fakeTransport([
      { statusCode: 302, headers: { location: '/next' } },
      { statusCode: 200, headers: { 'content-type': 'text/html' }, body: 'relative ok' }
    ]);
    const r = await guard.fetchWithGuard('http://example.test/a/start', { lookup, requestImpl });
    ok('相对重定向按当前 URL 解析并成功', r.ok === true && calls[1].options.path === '/next', JSON.stringify(r));
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const redirect = { statusCode: 302, headers: { location: 'http://example.test/loop' } };
    const { requestImpl, calls } = fakeTransport([redirect, redirect, redirect, redirect, redirect]);
    const r = await guard.fetchWithGuard('http://example.test/loop', { lookup, requestImpl });
    ok('重定向超过 3 跳 → 停止', r.ok === false && /重定向次数过多/.test(r.error), JSON.stringify(r));
    eq('最多请求 4 次（首跳 + 3 次重定向）', calls.length, 4);
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl, calls } = fakeTransport([{ statusCode: 302, headers: { location: 'file:///etc/passwd' } }]);
    const r = await guard.fetchWithGuard('http://example.test/', { lookup, requestImpl });
    ok('重定向到 file:// → 拒绝', r.ok === false && /不支持的协议/.test(r.error), JSON.stringify(r));
    eq('重定向到 file:// 不发起第二跳', calls.length, 1);
  }

  /* ══════════ B7. 响应限制 / 错误 / 截断 ══════════ */
  console.log('\n[B7] 响应大小 / 超时 / 类型 / 截断');
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl } = fakeTransport([{ statusCode: 404, headers: { 'content-type': 'text/html' }, body: 'nope' }]);
    const r = await guard.fetchWithGuard('http://example.test/missing', { lookup, requestImpl });
    ok('非 2xx → 网页返回 404', r.ok === false && r.error === '网页返回 404', JSON.stringify(r));
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'image/png' }, body: 'PNG' }]);
    const r = await guard.fetchWithGuard('http://example.test/a.png', { lookup, requestImpl });
    ok('非网页 content-type → 拒绝', r.ok === false && /不是网页正文/.test(r.error), JSON.stringify(r));
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const big = 'a'.repeat(2 * 1024 * 1024 + 10);
    const { requestImpl } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html' }, body: big }]);
    const r = await guard.fetchWithGuard('http://example.test/big', { lookup, requestImpl });
    ok('响应体超过 2MB → 拒绝', r.ok === false && /网页太大/.test(r.error), JSON.stringify(r));
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl } = fakeTransport(['hang']);
    const t0 = Date.now();
    const r = await guard.fetchWithGuard('http://example.test/hang', { lookup, requestImpl, timeoutMs: 150 });
    const elapsed = Date.now() - t0;
    ok('超时 → 抓取失败：超时', r.ok === false && /超时/.test(r.error), JSON.stringify(r));
    ok('超时按配置时间结束（不挂死）', elapsed < 1500, `${elapsed}ms`);
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const long = '<html><body>' + '字'.repeat(500) + '</body></html>';
    const { requestImpl } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: long }]);
    const r = await guard.fetchWithGuard('http://example.test/long', { lookup, requestImpl, limit: 50 });
    ok('正文按 limit 截断并标记 truncated', r.ok === true && r.text.length === 50 && r.truncated === true && r.chars === 500, JSON.stringify({ chars: r.chars, len: r.text && r.text.length, tr: r.truncated }));
  }
  {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const { requestImpl } = fakeTransport([{ statusCode: 200, headers: { 'content-type': 'text/html; charset=gbk' }, body: Buffer.from([0xc4, 0xe3, 0xba, 0xc3]) }]);
    const r = await guard.fetchWithGuard('http://example.test/gbk', { lookup, requestImpl });
    ok('按 Content-Type charset 解码（gbk → 你好）', r.ok === true && r.text === '你好', JSON.stringify(r));
  }

  /* ══════════ C. 真实 socket 集成 ══════════ */
  console.log('\n[C] 真实 socket：Host 保持 / pinned lookup 生效 / 代理边界');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<html><head><title>real</title></head><body><p>host=${req.headers.host}</p><p>url=${req.url}</p></body></html>`);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  {
    /* 真实 http.request；仅把「连接地址」改写到本地 server（模拟 93.184.216.34 实际路由到本机） */
    const requestImpl = (options, cb) => http.request({
      ...options,
      lookup: localRewriteLookup
    }, cb);
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const r = await guard.fetchWithGuard(`http://public.example.test:${port}/hello?x=1`, { lookup, requestImpl });
    ok('真实 socket：抓取成功', r.ok === true, JSON.stringify(r));
    eq('真实 socket：标题', r.title, 'real');
    ok('真实 socket：Host 头保持原始主机名:端口', r.text.includes(`host=public.example.test:${port}`), r.text);
    ok('真实 socket：路径/查询串保持', r.text.includes('url=/hello?x=1'), r.text);
  }
  {
    /* 证明 pinned lookup 真的用于连接：hostname 是根本解析不了的 .invalid，只有 pinned lookup 返回 127.0.0.1 才能连上 */
    const got = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: 'no-such-host.invalid',
        port,
        path: '/pinned',
        method: 'GET',
        headers: { Host: `no-such-host.invalid:${port}` },
        lookup: guard.createPinnedLookup([{ address: '127.0.0.1', family: 4 }]),
        agent: false
      }, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
      req.on('error', reject);
      req.end();
    });
    ok('Node http.request 使用 pinned lookup 连到已验证 IP（不可解析主机名也能成功）', got.status === 200 && got.body.includes('url=/pinned'), JSON.stringify(got));
  }
  {
    /* 代理环境变量边界：设 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY 指向本地陷阱 server → 请求不得经过它 */
    let trapHits = 0;
    const trap = http.createServer((req, res) => { trapHits++; res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('trap'); });
    await new Promise(r => trap.listen(0, '127.0.0.1', r));
    const trapUrl = `http://127.0.0.1:${trap.address().port}`;
    const saved = { HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, ALL_PROXY: process.env.ALL_PROXY, http_proxy: process.env.http_proxy };
    process.env.HTTP_PROXY = trapUrl; process.env.HTTPS_PROXY = trapUrl; process.env.ALL_PROXY = trapUrl; process.env.http_proxy = trapUrl;
    try {
      const requestImpl = (options, cb) => http.request({
        ...options,
        lookup: localRewriteLookup
      }, cb);
      const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
      const r = await guard.fetchWithGuard(`http://proxy-boundary.example.test:${port}/direct`, { lookup, requestImpl });
      ok('设了代理环境变量仍直连目标（抓取成功）', r.ok === true && r.text.includes('url=/direct'), JSON.stringify(r));
      eq('代理陷阱服务器未收到任何请求（环境变量代理不能绕过 IP 校验）', trapHits, 0);
    } finally {
      for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
      await new Promise(r => trap.close(r));
    }
  }
  await new Promise(r => srv.close(r));

  /* ══════════ D. /api/web/fetch 路由真实调用 ══════════ */
  console.log('\n[D] /api/web/fetch 路由：本机地址被拒');
  {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-webfetch-test-'));
    let server = null;
    try {
      server = startServer({ port: 0, dataDir: path.join(tmpRoot, 'data') });
      await new Promise(r => server.once('listening', r));
      await server.dataReady;
      const base = 'http://127.0.0.1:' + server.address().port;
      const token = (/name="wb-token" content="([0-9a-f]+)"/.exec(await (await fetch(base + '/')).text()) || [])[1];
      const call = async url => (await (await fetch(base + '/api/web/fetch', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-wb-token': token }, body: JSON.stringify({ url })
      })).json());
      for (const u of [`http://127.0.0.1:${server.address().port}/api/ping`, `http://localhost:${server.address().port}/api/ping`, 'http://[::1]:8761/', 'http://169.254.169.254/latest/meta-data/']) {
        const r = await call(u);
        ok(`路由拒绝本机/内网：${u}`, r.ok === false && /不抓取本机或内网地址|内网|安全/.test(r.error || ''), JSON.stringify(r));
      }
      const f = await call('file:///etc/passwd');
      ok('路由拒绝 file://', f.ok === false && /只支持 http\/https/.test(f.error || ''), JSON.stringify(f));
    } finally {
      if (server) await new Promise(r => server.close(r));
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
