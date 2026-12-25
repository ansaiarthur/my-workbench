# 阶段 3 报告：网页抓取 SSRF 安全防护（DNS/IP 级）

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 3（P1）
> 前置：阶段 0 `ce98fbf`、阶段 1 `dbe061f`、阶段 2 `fbe2281`
> 数据安全：本阶段所有测试均为本地回环 / 注入替身，不访问外网、不触碰 `data/` 真实数据。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 入口 | 新增 `webFetchGuard.js`（零依赖）；`server.js` 的 `doWebFetch` 改为委托它，路由 `/api/web/fetch` 响应形状不变 |
| DNS 解析 | `dns.promises.lookup(host, {all:true, verbatim:true})`；IP 字面量直接用（URL 已归一化 2130706433 / 0x7f000001 / 127.1 等） |
| IPv4/IPv6 分类 | 拒绝回环、私有、链路本地、CGNAT、未指定、IETF 保留、文档、基准、组播、保留/广播；IPv6 含 ULA、link-local、site-local、multicast、6to4、Teredo/IETF 特殊、文档、NAT64、IPv4-mapped / IPv4-compatible |
| 全地址校验 | DNS 返回的**所有**地址必须公网；混入任意一个内网 → 整体拒绝 |
| 固定连接地址 | Node `http/https.request` 的 `lookup` 传入 `createPinnedLookup(已验证地址)`；连接阶段不再调用系统 DNS（DNS rebinding 无法生效） |
| Host / SNI / 证书 | `Host` 头保持原主机名（含端口）；HTTPS `servername` = 原主机名；`rejectUnauthorized:true` 显式保留；`agent:false` 不复用连接池 |
| 重定向 | 每次 3xx 都回到循环开头重新 DNS + 全量 IP 校验 + 固定地址；最多 3 跳；禁止 file:// 等非 http(s)；禁止带凭据 URL |
| 失败默认拒绝 | DNS 失败 / 空结果 / 无法解析的地址 / 非 http(s) / 带用户名密码 → 拒绝 |
| 保留限制 | 20 秒总超时（跨重定向）；2MB 流式响应上限（超限立即销毁）；12000 字截断（由调用方 limit 决定，2000–20000） |
| 代理边界 | **不读取** `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`，不经过环境变量代理；测试验证代理陷阱服务器收到 0 请求。不支持代理，边界写进注释与 README |
| 新增测试 | `tools/webFetchGuard.test.mjs` **197 条**（A 分类 / B 解析与抓取逻辑 / C 真实 socket / D 路由） |
| 全量回归 | 15 个文件 / **992 通过 / 0 失败**（阶段 2 为 14 文件 / 795 条） |
| 契约 / 构建 | contracts 102 通过 / 0 失败；build:check 27 通过；lint 234 文件 0 失败 |

---

## 2. 修改前的问题（证据）

旧 `server.js`（阶段 0 报告 §6 已记录）：

```js
function isPrivateHost(hostname) {           // 只做字符串判断
  ... /^127\./.test(h) || /^10\./.test(h) ... // 无 DNS、无 IPv6 完整范围
}
async function doWebFetch(rawUrl, limit) {
  ...
  r = await fetch(target, { headers: ua, signal: ctrl.signal, redirect: 'manual' });
  // fetch 自己解析 DNS → 校验与连接之间可被 DNS rebinding 绕过
}
```

缺口：
1. 公网域名解析到内网 IP（`evil.example → 10.0.0.5`）直接绕过；
2. DNS rebinding：字符串检查通过 → fetch 建连时重新解析到 127.0.0.1；
3. `::ffff:127.0.0.1`、`0.0.0.0`、`100.64/10`、`198.18/15`、`192.0.2/24`、IPv6 文档/组播等未覆盖；
4. 无「全部解析地址都要安全」的语义（只看字符串）；
5. 响应体先 `arrayBuffer()` 再判断 2MB（先读进内存）；
6. 全局 `fetch` 的行为（代理环境变量、连接池）不完全可控。

---

## 3. 技术方案（`webFetchGuard.js`）

### 3.1 IP 分类 `classifyIp(ip)` / `isPublicIp(ip)`

- **IPv4**（CIDR 表 `BLOCKED_V4`）：`0.0.0.0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`、`172.16/12`、`192.0.0/24`、`192.0.2/24`、`192.88.99/24`、`192.168/16`、`198.18/15`、`198.51.100/24`、`203.0.113/24`、`224/4`、`240/4`；其余为公网。
- **IPv6**（`parseIPv6` 支持 `::` 压缩 + 末尾内嵌 IPv4 + `%zone`）：
  - `::`、`::1` 拒绝；
  - `::ffff:0:0/96`（IPv4-mapped）、`::/96`（IPv4-compatible）、`64:ff9b::/96`（NAT64）→ 取内嵌 IPv4 按 IPv4 规则判定（`::ffff:127.0.0.1`、`::ffff:7f00:1`、`64:ff9b::7f00:1` 拒绝；`::ffff:8.8.8.8` 允许）；
  - `2002::/16`（6to4）、`2001:0000::/23`（Teredo/基准/ORCHID 等）、`2001:db8::/32`、`3fff::/20`、`100::/64`、`fc00::/7`、`fe80::/10`、`fec0::/10`、`ff00::/8` 拒绝；
  - `2000::/3` 其余为公网；其它（保留）拒绝。
- 无法识别 / 空值 / 非 IP → 非公网（默认拒绝）。
- `isPrivateHostname` 仅作早期快速拒绝与提示（`localhost`、`*.localhost`、`*.local`、`*.internal`、`*.home.arpa`、`metadata` 等）；**安全判定以 DNS + IP 分类为准**。

### 3.2 解析 + 全量校验 `resolvePublicAddresses(hostname, {lookup})`

```
hostname 去方括号 / 尾点 / 小写
  → isPrivateHostname 快速拒绝
  → IP 字面量：直接用（family 4/6）
  → 域名：lookup(host, {all:true, verbatim:true})  ← 失败/空 → 抛错（默认拒绝）
  → 对返回的每一个地址 classifyIp：任意一个非公网 → 抛错（错误信息带 host → ip：原因）
  → 返回 [{address, family}]
```

### 3.3 固定连接地址 `createPinnedLookup(addresses)`

- Node `http.request / https.request` 的 `lookup` 选项：建连时 Node 调它而**不再调系统 DNS**；返回列表里的已验证地址。
- 兼容 Node 两种调用形态：`(host, options, cb) → cb(err, address, family)` 与 `options.all === true → cb(err, [{address,family}])`；`family` 过滤。
- `agent:false`：不复用连接池（避免别的请求/别的主机 socket 被复用）。

### 3.4 `fetchWithGuard(rawUrl, opts)`

```
for hop = 0.. :
  protocol 必须 http/https；拒绝 URL 内 username/password
  hostname → isPrivateHostname → resolvePublicAddresses（每跳重新解析 + 全量校验）
  requestOnce：http/https.request({
      hostname: 原主机名（IPv6 去方括号）,
      port, path: pathname+search,
      headers: { Host: u.host（含端口）, UA, Accept, Accept-Language, Connection: close },
      lookup: createPinnedLookup(已验证地址),
      agent: false, rejectUnauthorized: true,
      servername: https 且非 IP 字面量 ? 原主机名 : 不设置
  })
  3xx：location 解析（相对当前 URL）→ 协议检查 → 主机名快速检查 → 跳数检查（≤3）→ continue（下一轮重新校验）
  非 2xx → {ok:false, error:'网页返回 <status>'}
  content-type 非 html/plain/xhtml/xml → {ok:false, error:'不是网页正文（…）'}
  readBodyLimited(stream, 2MB) → 超限销毁 → {ok:false, error:'网页太大（超过 2MB）'}
  charset（content-type 或 meta）解码 → htmlToText → title / chars / truncated / text.slice(0, limit)
  → {ok:true, url: current.href, title, chars, truncated, text}
错误：超时（20 秒总预算）→ '抓取失败：超时（20 秒）'；网络错误 → '抓取失败：…'；DNS → 'DNS 解析失败：…'；内网 → '出于安全考虑，不抓取本机或内网地址（host → ip：原因）'
```

**响应形状与旧实现一致**（`{ok:true,url,title,chars,truncated,text}` / `{ok:false,error}`），`/api/web/fetch` 路由与 `ai.js` 的 `webFetchTool` 无需改动。

### 3.5 代理边界

- 代码不读 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`，直接用 `http/https.request` 连 pinned IP → 环境变量代理不会成为绕过路径。
- **不支持代理**。若将来要支持（企业代理），必须：校验代理地址本身、明确「目标 IP 校验由本端做还是代理做」、并防止代理侧再解析目标主机（应把已校验 IP 作为请求目标/由代理做同等校验）。此边界已写进 `webFetchGuard.js` 文件头与 README 安全章节。

---

## 4. 新增测试 `tools/webFetchGuard.test.mjs`（197 条）

| 组 | 内容 | 条数（约） |
|---|---|---|
| **A1 IPv4** | 24 个非公网段（回环/私有/链路本地/CGNAT/文档/基准/组播/保留/未指定）全拒；10 个公网边界（100.128、172.15/172.32、192.0.1、198.20、203.0.114、223.255 等）允许 | 34 |
| **A2 IPv6** | 28 个拒绝（`::1`、`::`、`fc00::/7`、`fe80::`、`fec0::`、`ff02::`、`2001:db8::`、`2001::`（Teredo）、`2002::`（6to4）、`2001:2::`、`2001:10::`、`100::`、`3fff::`、`64:ff9b::7f00:1`、`::ffff:127.0.0.1`、`::ffff:7f00:1`、`::ffff:10.0.0.1`、`::ffff:192.168.1.1`、`::ffff:169.254.169.254`、`::127.0.0.1`、带 zone 的 `fe80::1%eth0` 等）；4 个公网允许（含 `::ffff:8.8.8.8`、NAT64→8.8.8.8） | 33 |
| **A3 主机名** | localhost / *.localhost / *.local / *.internal / metadata 拒绝；公网域名/公网 IP 放行 | 8 |
| **B1 DNS 解析** | 多公网地址全返回；lookup 参数 `{all:true,verbatim:true}`；**多地址混入一个内网 → 整体拒绝**；公网域名→127.0.0.1 拒绝；DNS 返回 `::ffff:10.0.0.1` 拒绝；ENOTFOUND → DNS 解析失败；空列表拒绝；`::1`/`10.1.2.3`/`localhost` 不查 DNS 直接拒 | 13 |
| **B2 pinned lookup** | 普通形态、`all:true`、`family:6`、旧 `(host, cb)` 签名 | 4 |
| **B3 正常抓取** | HTTP 200 → title/text/chars/truncated/url；Host/hostname/path/port/agent/lookup 断言；HTTPS → protocol/port/path/servername/rejectUnauthorized/Host；非默认端口；公网 IPv4 字面量（不查 DNS）；公网 IPv6 字面量（去方括号 + Host 保留）；纯文本允许 | 27 |
| **B4 拒绝** | 17 个 URL：localhost、127.0.0.1、`[::1]`、`[::ffff:127.0.0.1]`、10/192.168/169.254/172.16、`[fe80::1]`、`[fc00::1]`、2130706433、0x7f000001、0177.0.0.1、127.1、0、0.0.0.0 → 均 `ok:false` 且 **requestImpl 调用 0 次**；公网域名→内网、多地址含内网、DNS 失败同样不发起连接；file/ftp/javascript/坏 URL/带凭据 → 拒绝 | 44 |
| **B5 DNS rebinding** | lookup 第 1 次公网、之后返回 127.0.0.1 → 抓取成功、**lookup 只调用 1 次**、连接用 pinned lookup 仍返回 93.184.216.34、不触发新解析 | 5 |
| **B6 重定向** | 302→127.0.0.1 拒绝（只 1 跳）；302→内网域名（公网域名解析为 10.x）拒绝；301→公网新域名 HTTPS 成功（解析 2 次、请求 2 跳、第二跳 SNI/hostname/固定 IPv6）；相对 Location；超过 3 跳停止（4 次请求）；`file://` 重定向拒绝 | 17 |
| **B7 限制** | 404 → 网页返回 404；image/png → 不是网页正文；>2MB → 网页太大；超时（150ms 配置）→ 超时且不挂死；limit 截断 + truncated；gbk charset 解码 | 8 |
| **C 真实 socket** | 真实 `http.request` + 本地 server：抓取成功、title、**Host 头保持 `public.example.test:端口`**、路径保持；`createPinnedLookup` 用于真实 `http.request`：不可解析主机名 `no-such-host.invalid` 也能连到 127.0.0.1（证明 pinned lookup 决定连接地址）；设置 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY` 指向陷阱 server → 抓取仍成功且**陷阱 0 命中** | 8 |
| **D 路由** | 起真实 server：`/api/web/fetch` 对 127.0.0.1 / localhost / `[::1]` / 169.254.169.254 → `{ok:false}`；`file://` → 只支持 http/https | 5 |

### 对照任务书「测试要求」

| 要求 | 覆盖 |
|---|---|
| localhost | B4 `http://localhost:8761/…`、A3、D |
| 127.0.0.1 | A1、B4、D |
| IPv6 回环地址 | A2 `::1`、B4 `http://[::1]:8761/`、D |
| 私有 IPv4 | A1（10/172.16/192.168）、B4、B1（公网域名→内网） |
| 链路本地地址 | A1 `169.254.169.254`、B4、D |
| IPv6 私有和链路本地 | A2 `fc00::/fd..`、`fe80::`、`fec0::`；B4 |
| 公网域名解析到内网 IP | B1、B4、B6（重定向到内网域名） |
| DNS 多地址其中一个不安全 | B1、B4 |
| 正常公网地址 | B3、B6（重定向公网）、C（真实 socket） |
| 重定向到内网地址 | B6 |
| DNS 解析失败 | B1、B4 |
| DNS rebinding 模拟 | B5 |
| 代理配置下的安全边界 | C（环境变量代理陷阱 0 命中）+ README 边界说明 |

---

## 5. 修改文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `webFetchGuard.js` | 新 | IP 分类、DNS 全量校验、pinned lookup、重定向重校验、流式大小限制、超时、htmlToText |
| `server.js` | 改 | 删除旧 `isPrivateHost`/`htmlToText`/fetch 版 `doWebFetch`；`doWebFetch` 委托 `fetchWithGuard`；import |
| `tools/webFetchGuard.test.mjs` | 新 | 197 条 |
| `tools/run-tests.mjs` | 改 | 新增 `security` 套件 |
| `package.json` | 改 | `test:security` 脚本 |
| `README.md` | 改 | 安全与隐私：SSRF 说明、备份脱敏说明更新；测试命令与数量 |
| `tools/README.md` | 改 | 套件与命令表加 security |
| `docs/PHASE-3-REPORT-20261225.md` | 新 | 本报告 |

### 行为变化

1. `/api/web/fetch` 内部改用 `http/https.request` + pinned lookup（响应 JSON 形状不变；`ai.js` 的 `web_fetch` 工具、`_probe32` 的 `fr.ok === false` 断言兼容）。
2. 内网拒绝错误文案更具体：`出于安全考虑，不抓取本机或内网地址（host → ip：原因）`（仍以「出于安全考虑」开头）。
3. 重定向到内网/非 http(s)/超过 3 跳 → 拒绝（与旧行为一致，判定更严格）。
4. 不再自动解压 gzip/br：请求不发送 `Accept-Encoding`（旧 fetch 会自动带并解压；现在由服务端按 identity 返回）。若未来遇到强制压缩的站点，需在 `requestOnce`/`readBodyLimited` 加解压（已记为限制）。
5. 不支持代理（明确边界）。

### 未改变

- 路由路径、请求体 `{url, limit}`、响应字段、`limit` 夹取范围（2000–20000）。
- `/api/web/search`（Bing RSS / Tavily）与 `/api/ai/*` 未动。
- 前端 `ai.js` / `reader.js` 未动。

---

## 6. 验收对照

| 任务书要求 | 结果 | 证据 |
|---|---|---|
| 1 DNS 解析目标域名 | ✅ | `resolvePublicAddresses`；B1/B5 |
| 2 同时检查 IPv4 与 IPv6 | ✅ | A1/A2；B1 返回 v4+v6 |
| 3 拒绝回环/私有/链路本地/保留/非公网 | ✅ | A1（24 段）、A2（28 形式） |
| 4 所有解析地址都检查 | ✅ | B1、B4「多地址混入内网 → 拒绝且不连接」 |
| 5 实际连接用已验证地址 | ✅ | pinned lookup 断言 + B5 rebinding + C 真实 socket「不可解析主机名仍连上」 |
| 6 保持 HTTPS 主机名验证与 SNI | ✅ | B3 `servername` / `rejectUnauthorized:true` / `Host`；B6 第二跳 SNI |
| 7 每次重定向重新检查 | ✅ | B6（新域名解析两次、新 pinned 地址、内网域名拒绝） |
| 8 DNS 失败/不确定默认拒绝 | ✅ | B1/B4；无法解析地址按非公网 |
| 9 保留超时与大小限制 | ✅ | B7（20s 默认 / 2MB 流式 / 截断） |
| 10 IPv4-mapped 等特殊形式 | ✅ | A2：mapped / compatible / NAT64 / 6to4 / Teredo / zone |
| 11 代理设置不能绕过 | ✅ | C：环境变量代理陷阱 0 命中；不支持代理边界写明 |
| 12 兼容项目 Node 与 HTTP 客户端 | ✅ | Node 22（Electron 内置）/ 26 均用内置 `http/https`；无新依赖；全量 992 条在 Node 26 通过 |

---

## 7. 已知限制 / 未解决问题

1. **不支持代理**：若用户依赖系统代理/企业代理访问外网，`web_fetch` 会直连失败（`web_search` 的 Bing/Tavily 仍走 fetch）。这是明确的边界取舍（代理会带来额外绕过面）；需要时再按 §3.5 设计代理模式。
2. **不做 gzip/br 解压**：不发送 `Accept-Encoding`，正常站点返回 identity；极少数强制压缩站点会得到乱码/失败（旧 fetch 会自动解压）。可后续在 `readBodyLimited` 后按 `Content-Encoding` 解压（注意解压后大小上限）。
3. **DNS 解析时间不计入 20s 总预算**：`dns.promises.lookup` 由系统 resolver 控制超时；极端慢 DNS 可能超过 20s 才进入请求阶段（进入后按剩余预算）。
4. **每次重定向重新解析**：若合法站点在重定向期间 DNS 变化，可能被拒（安全优先）；同一次连接内部不会二次解析。
5. **不处理 HTTP/2、cookie、认证**：纯 GET 单请求；不支持自定义头（原有能力也没有）。
6. **未做真实公网抓取回归**（本环境不访问外网）：`example.com` 等真实站点抓取未执行；逻辑通过真实 socket（本地 server）+ 注入 DNS/传输覆盖。建议 Windows 本地跑 `_probe32`（需真实联网 + mock-llm）确认 `web_fetch example.com` 仍成功。
7. `doWebFetch` 不再导出/不再有 `isPrivateHost` 函数（仓库内无其它引用；仅内部实现替换）。

---

## 8. Git

- 独立提交：`feat(phase-3): 网页抓取 SSRF 防护 — DNS 全地址校验 + 固定 IP 连接 + 重定向重校验`
- 提交后 `git status` clean；HEAD 位于 `feat/pc-update-0.1.1`。
