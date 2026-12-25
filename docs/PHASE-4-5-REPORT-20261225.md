# 阶段 4 · 小任务 4.5 报告：设置同步多标签脏写检测（版本号比对 + 冲突提示）

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.2 第 8 条「多标签页/回滚写冲突检测」
> 前置：4.4 `6542588`；本轮仅做拆分后的第 5 个小任务，4.6–4.7 待逐项确认。
> 数据安全：测试使用 `os.tmpdir()` 临时数据目录 + 内存 localStorage；不触碰 `data/` 真实数据、不访问外网。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 服务端版本号 | `x-wb-settings-rev` = 设置文件原始文本的 sha1 前 16 位（内容哈希）；**不改 `settings/*.json` 格式**，GET 响应体仍是原样设置对象（旧测试/探针/备份格式完全兼容） |
| PUT 语义 | 不带版本头 → 旧语义无条件覆盖（向后兼容旧调用方 / 探针）；带且匹配 → 200 + 新 rev；带但过期 → **409 `SETTINGS_CONFLICT`**，响应带 `server` 当前值与当前 `rev`，**不写盘** |
| 并发 | 读-比对-写放进队列 key `file:settings/<scope>`：两个并发 PUT 带同一旧 rev → 恰好一个 200、一个 409（不会互相覆盖） |
| 客户端基线 | `settingsSync` 为每个 scope 记 `baseRev`：hydrate 时取服务端当前 rev（即使按既有规则本地优先），自己 PUT 成功 → 更新为新 rev |
| 脏写检测 | 写透（防抖 200ms）带 `x-wb-settings-rev: baseRev`；409 → 记录冲突 `{scope, local, server, serverRev, at}`，**不覆盖**，触发 `onSettingsConflict` 监听；冲突未决期间本地再改只更新冲突里的 `local`，不再重复 PUT |
| 冲突提示 UI | `app.js`：冲突 → `modal('设置同步冲突')` 展示「两边不同的设置项」，三个选择：**使用其它窗口的设置**（`resolve('server')`）/ **保留本机设置**（`resolve('local')`）/ 稍后决定；选 server 且 scope=shell 时重新 `applyTheme` |
| 冲突持久化 | `localStorage['mw.settings.conflicts']`：刷新/关闭后下次启动 `hydrateSettings` 读回并刷新 `serverRev`/`server`，启动后仍提示；页面卸载 keepalive 写透遇 409 同样持久化 |
| 解决冲突 | `resolveSettingsConflict(scope,'server')` → 本地 store 换成服务端值 + 更新 baseRev + 清冲突；`'local'` → 以冲突里的服务端 rev 为基线写本机完整设置；若期间服务端又被改 → 返回 `conflict:true` 并记新冲突（UI 再问一次） |
| 新增测试 | `tools/settingsConflict.test.mjs` **45 条**（服务端真实 HTTP）+ `tools/settingsSyncClient.test.mjs` **61 条**（真实 server + 真实 `settingsSync.js`/`settings.js`） |
| 全量回归 | **22 个文件 / 1400 通过 / 0 失败**（4.4 为 20 / 1294）；lint 244 文件、contracts 102、build:check 27 全 PASS |

---

## 2. 修改前的问题

`settingsSync.js` 原逻辑（防抖写透 + 冷启动回填）：

```
installSettingsSync: store.onChange → 200ms 后 PUT /api/data/settings/<scope>（无任何版本信息）
```

- **多标签脏写**：Tab A、B 都基于同一份旧缓存；A 改主题 → PUT；B 再改（或 B 的防抖请求晚到）→ PUT 直接覆盖，A 的修改静默丢失，没有任何提示。
- 服务端 `handleSettings` PUT 是「读 body → 直接 atomicWrite」，无并发串行化、无比较；`data/settings/*.json` 是裸对象，无版本字段。
- 恢复备份/回滚后，旧标签页的下一笔写透同样会直接覆盖恢复结果。
- 没有「冲突记录 / 用户选择 / 刷新后仍提示」的机制。

---

## 3. 方案

### 3.1 版本号：内容哈希 + 响应头（零格式变更）

- `rev = sha1(文件原始文本).slice(0,16)`；文件不存在 → `rev = sha1('').slice(0,16)`（常量 `SETTINGS_EMPTY_REV`）。
- **GET**：`res.setHeader('x-wb-settings-rev', rev)` + 响应体仍是原对象（`{}` / 设置对象，**无任何新字段**）。
- **PUT**：请求头 `x-wb-settings-rev` 可选：
  - 缺省 → 无条件覆盖（旧语义；探针 `_probe78` 的 `api('PUT','/settings/…')` 仍工作）；
  - 等于当前 rev → 写盘（`atomicWrite`），响应头 + body 返回新 rev（`{ok:true, rev}`）；
  - 不等 → `409 {error, code:'SETTINGS_CONFLICT', server: <当前值>, rev: <当前 rev>}`，不写盘。
- 为什么用内容哈希而不是存 `_rev` 字段：不污染设置对象（`settingsStore.get()` 合并、备份脱敏、恢复白名单、探针断言全不受影响）；恢复/手工改文件后 rev 自动变化，旧客户端 rev 自然失配。
- 并发：`writeQueue.enqueue('file:settings/' + scope, async () => { readSettingsState → 比较 → atomicWrite → 返回 rev })`。`waitForAllWritesIdle()`（恢复前等待）也覆盖此队列。
- `readSettingsState`：不存在 → `{}`；BOM 去除；JSON 损坏或非对象 → 500（沿用「不把损坏当空」）。

### 3.2 客户端 `settingsSync.js`

- 新增状态：`baseRev: Map<scope, rev>`、`conflicts: Map<scope, {scope, local, server, serverRev, at}>`、`conflictListeners`。
- `hydrateSettings()`：
  - 先 `loadPersistedConflicts()`（读 `mw.settings.conflicts`）；
  - 每个 scope `getScopeWithRev` → 记 `baseRev`；若该 scope 有遗留冲突 → 用刚拉到的 `remote`/`rev`/`store.get()` 刷新冲突记录；
  - 原有合并规则不变（远端空 → 推本地；本地空 → 回填；两边都有 → 本地优先）；返回新增 `conflicts` 数量（旧字段 `mode/adopted/uploaded/failed` 不变）。
- `putScope(scope, value, {keepalive, rev})`：带 `x-wb-settings-rev`（默认 `baseRev`）；409 → `recordConflict(...)` 并返回 `{ok:false, conflict:true, entry}`；200 → 更新 `baseRev`，清除该 scope 冲突。
- `installSettingsSync`：onChange → 若该 scope 有未决冲突 → `updateConflictLocal(scope, value)` 后 return（不 PUT）；否则防抖 200ms → `flushScope`（同 `putScope`，失败 `warnOnce`）。`pagehide/beforeunload` flush 保留 keepalive；409 也会持久化冲突。
- 新增导出：`getSettingsConflicts()`、`onSettingsConflict(fn)`、`resolveSettingsConflict(scope, 'server'|'local')`。
  - `'server'`：`hydrating=true` 下 `store.replace(server)`（不触发写透）、`baseRev = serverRev`、清冲突。
  - `'local'`：取 `store.get()`（完整合并设置），以 `serverRev` 为基线 `putScope`；再 409 → 记新冲突并返回 `{ok:false, conflict:true}`。

### 3.3 冲突提示 UI（`app.js`）

- boot：`hydrateSettings()` → `installSettingsSync()` → `onSettingsConflict(() => showSettingsConflicts())`；`await route()` 之后 `showSettingsConflicts()`（处理启动时遗留冲突）。
- `showSettingsConflicts()`：取第一条冲突 → `modal('设置同步冲突', …)`：
  - 说明「另一个窗口/标签页改过，本窗口还拿着旧缓存；本次没有自动覆盖服务端」；
  - 列出两边不同的顶层设置项（只列 key，不显示敏感值）；
  - 按钮：`使用其它窗口的设置`（`conflict-server`）· `保留本机设置`（`conflict-local`）· `稍后决定`（`close-modal`）。
- 选择 server 且 `scope==='shell'` → `applyTheme(settings.get().theme || 'chenwu', false)` 让主题立即生效。
- 处理完弹下一个冲突（如有）；「稍后决定」保留冲突记录（已持久化），下次启动再提示。
- 探针页不参与（`isProbePage()` 分支内不注册/不提示），不污染探针基线。

---

## 4. 测试

### 4.1 `tools/settingsConflict.test.mjs`（45 条 · 服务端真实 HTTP）

| 组 | 断言 |
|---|---|
| 1 GET | 不存在 → `{}`；响应头 rev 为 16 位 hex；同内容 rev 稳定；响应体无 rev/meta 字段 |
| 2 无版本头 PUT | 200；响应头新 rev ≠ 空 rev；body `{ok:true, rev}`；GET 读回原样对象；再次无版本头覆盖仍 200（旧语义）；内容变 rev 变 |
| 3 带版本头 | 匹配 → 200、新 rev、响应头=body.rev、GET 新值；**过期 → 409**：`code=SETTINGS_CONFLICT`、`server`=当前值、`rev`=当前 rev、文案含「其它窗口/版本冲突」、GET 值与 rev 均未变（未写盘）；用 409 返回 rev 重试 → 200 |
| 4 边界 | 数组 body 带 rev → 400 且 rev 不变；相同内容重写 → rev 不变（内容哈希）；library 空 rev 首写 200 且不影响 shell rev；用 shell 的 rev 写 library → 409；设置文件损坏 → GET 500、带 rev PUT 500（不把损坏当空） |
| 5 并发 | 两个 PUT 带同一旧 rev 同时发 → 状态恰为 `[200,409]`；409 的 `rev` = 200 的新 rev；最终值/最终 rev = 成功那次 |
| 6 恢复 | 备份 → 改 library（rev 变）→ 恢复 → 内容回到备份时、rev 回到备份内容对应版本；用恢复前 rev 写 → 409 且 `server` 为恢复后的值；用恢复后 rev 可正常写 |

### 4.2 `tools/settingsSyncClient.test.mjs`（61 条 · 真实 `settingsSync.js` + 真实 server）

| 组 | 断言 |
|---|---|
| 1 hydrate | 服务端空 → 本地上传（uploaded≥1）、无冲突、服务端值=本地、rev 生成、本地不变 |
| 2 正常写透 | `save({theme:'zhuyue'})` → 380ms 后服务端 theme=zhuyue、无冲突 |
| 3 冲突检测 | 其它标签页 raw PUT `from-other-tab` → 本窗口 `save({theme:'my-stale-change'})` → 380ms 后：1 个冲突（scope=shell、server.theme=from-other-tab、local.theme=my-stale-change、serverRev 16 位、监听被通知、已持久化）；**服务端仍 from-other-tab（未覆盖）**；冲突 rev=当前服务端 rev |
| 4 冲突未决 | 本地再改 → 无新 PUT（putCount 不变）、冲突 local 更新为最新、服务端不变 |
| 5 resolve(server) | 返回 ok/resolved/choice；本地 theme=from-other-tab；冲突清空；localStorage 键移除；之后 save 正常写透、无新冲突 |
| 6 resolve(local) | 再冲突 → resolve local → 服务端=mine-2、冲突清空；之后 save 正常写透（基线更新） |
| 7 resolve(local) 再遇新版本 | 冲突后服务端又被改 → resolve local 返回 `conflict:true` 不覆盖；冲突 server 刷新为 other-3b；再 resolve → 成功、服务端=mine-3 |
| 8 持久化/刷新 | 冲突持久化；新模块实例（`?reload=1`）`hydrateSettings()` → `conflicts=1`、读到 shell 冲突、serverRev/server 被刷新；resolve(server) 成功、本地=other-4、冲突清空；旧实例同步清理 |
| 9 idb/本地优先 | idb 模式 save 不写服务端；冷启动本地有值→本地优先（服务端不被覆盖、不记冲突）；之后 save 带最新基线写透成功、无冲突 |
| 10 接线 | app.js 含 `onSettingsConflict(`、`showSettingsConflicts();`、`data-act="conflict-server"` / `"conflict-local"`、`resolveSettingsConflict(`、`applyTheme(settings.get().theme` |

**全量**：`npm run check` → lint 244 文件 0 失败；contracts 102；build:check 27；**22 文件 / 1400 通过 / 0 失败**（新增 `settings` 套件 106 条；原 20 文件 1294 条未改动全部通过）。

### 与既有探针/测试的兼容性

- `tools/dataApi.test.mjs`（111 条）原样通过：`GET settings` 返回 `{theme:'chenwu', n:1}` 原样对象；PUT 状态 200；数组 400；未知 scope 404。
- `_probe78`（设置同步探针）逻辑核对：① 首次接管上传 → 带空 rev 的 PUT（服务端 `{}` 的 rev）→ 匹配；④ 本地优先 → 仍本地优先、服务端不被覆盖（`r2` 仍含 adopted）；⑤ `installSettingsSync` 后 `shellSettings.save({theme:'zhuyue'})` → 此时 baseRev 是 ④ hydrate 记下的服务端当前 rev，无并发写入 → 200 写透成功；⑥ idb 模式不写；⑦ 原始无版本头 PUT → 无条件覆盖。**预期仍全通过**（本环境无 Edge，未实跑，需 Windows 本地确认）。
- 备份/恢复：`settings/*.json` 格式未变；恢复后内容 rev 变化 → 旧标签页 rev 失配 → 409 提示（测试 6 覆盖）。

---

## 5. 行为变化 / 兼容性

1. `GET /api/data/settings/:scope` 新增响应头 `x-wb-settings-rev`；响应体不变。
2. `PUT /api/data/settings/:scope` 返回体由 `{ok:true}` 变为 `{ok:true, rev}`（仅新增字段；旧测试只断言状态码）；请求头可选 `x-wb-settings-rev`；带过期 rev 时新增 409。
3. 客户端写透现在可能因冲突而**不发送/不覆盖**：409 后等待用户选择；冲突持久化在 `mw.settings.conflicts`（localStorage，清理浏览器数据会清掉该提示，但服务端设置仍在）。
4. `hydrateSettings()` 返回值新增 `conflicts` 字段（旧字段不变）；`settingsSync.js` 新增 3 个导出（`getSettingsConflicts`、`onSettingsConflict`、`resolveSettingsConflict`）。
5. `app.js` 启动时可能弹出「设置同步冲突」模态框（仅当有冲突时）；`ui.modal` 现有样式，无新 CSS。
6. 未改 `settingsStore.js` / `settings.js` / 数据格式 / 备份格式。

---

## 6. 已知限制 / 后续任务

1. **冷启动「两边都有值」仍本地优先**（既有规则，`_probe78` ④ 固定）：若 Tab B 在 Tab A 写入之后才打开，它显示的是本地旧值（baseRev 已是服务端最新）；Tab B 之后主动改设置会以最新基线写成功、覆盖 Tab A 的改动而**不**报冲突（因为基线已被 hydrate 刷新）。这是「本地优先 + 用户主动修改」的既有设计取舍；本次检测覆盖的是「已打开的旧窗口/标签页用旧基线写透」这一主场景。若要更严格，可改成 hydrate 时两边不同也记冲突（会改探针契约，需另行确认）。
2. 冲突检测是**每 scope 整体**的（不逐字段合并）；`resolve('local')` 会用本机该 scope 的完整设置覆盖服务端该 scope。
3. 冲突记录存 `localStorage`（单浏览器）；其它浏览器/设备上的标签页各自有基线，同样会被 409 拦下。
4. 409 时响应体返回完整 `server` 设置对象（含 apiKey 等），仅通过带令牌的同源请求可见（与 GET 权限相同）。
5. keepalive 写透在页面卸载瞬间遇 409 无法当场弹窗 → 持久化后下次启动提示（测试 8 覆盖持久化/刷新路径）。
6. 未跑浏览器探针 `_probe78`（需 Edge）；逻辑核对见上。
7. 4.6 SQLite 升级设计、4.7 完整性能基准仍待逐项确认。

---

## 7. Git

- 独立提交：`feat(phase-4.5): 设置同步多标签脏写检测（x-wb-settings-rev 版本号 + 409 冲突提示）`
