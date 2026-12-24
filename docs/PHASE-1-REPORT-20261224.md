# 阶段 1 报告：集合数据并发写入保护

> 日期：2026-12-24
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 1（P1 最高优先级）
> 前置：阶段 0 提交 `ce98fbf`（测试基线 10 文件 / 535 断言）
> 数据安全：所有新增测试使用 `os.tmpdir()` 临时数据目录，**未触碰**项目 `data/` 真实数据。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 并发丢更新问题 | 已修复：同一集合 PUT / DELETE / 批量 / 迁移导入统一走按集合串行队列，读-改-写整段在队列任务内完成 |
| 批量操作 | 新增 `POST /api/data/:module/:collection/batch`（put / patch / delete，整批一次读一次原子写；任一条失败整批不落盘） |
| 不同集合并行 | 保留：按 key 分链，实测 `annotations` 写盘慢 300ms 时 `cards` 写入 <200ms 完成 |
| 失败隔离 | 前一个任务抛错不阻塞后续任务；实测注入写盘异常返回 500 后，同队列下一请求正常 200，原数据未被污染 |
| 嵌套死锁 | 用 `AsyncLocalStorage` 检测「同键嵌套入队」→ 立即 reject 报错（不会挂起）；不同键嵌套允许 |
| 跨进程 | 新增 `dataDirLock.js` 单写者锁：**同一 `dataDir` 只允许一个 server 实例**；子进程持锁时父进程启动被拒；子进程被杀后的陈旧锁可自动接管 |
| 新增测试 | `tools/dataConcurrency.test.mjs` 56 条 + `tools/dataDirLock.test.mjs` 26 条 = **82 条** |
| 全量回归 | 12 个文件 / **617 通过 / 0 失败**（原 535 条全部保留通过） |
| `npm run check` | lint（225 文件）/ contracts（90 通过）/ build:check（27 通过）/ tests（617 通过）全部 PASS |

---

## 2. 问题与现状证据（修改前）

`dataApi.js` 原来对集合的修改是典型的「读整文件 → 内存改 → 整文件写回」：

```js
// PUT（修改前）
const rows = await readCollection(ctx.dataDir, module, collection);
const i = rows.findIndex(r => r && String(r.id) === id);
if (i >= 0) rows[i] = row; else rows.push(row);
await writeCollection(ctx.dataDir, module, collection, rows);
// DELETE（修改前）：同样先 readCollection 再 writeCollection
```

两个请求同时到达时（HTTP 回调并发执行，`await` 之间让出事件循环）：

```
A: read rows(旧) ──┐
B: read rows(旧) ──────┐
A: rows[i]=A; write ───┘
B: rows[j]=B; write      ← 用旧数组覆盖 → A 的修改丢失
```

`dataStore.atomicWrite` 只保证「单次写不产生半截文件」，**不解决**两个完整写入互相覆盖。
`handleMigrationImport` 的最后一批也是直接 `writeCollection`，会和并发的单条 PUT 竞争；
`logMigration` 对 `manifest.json` 的读-改-写同样会被并发迁移互相覆盖。

---

## 3. 技术方案

### 3.1 按集合串行写入队列 `dataWriteQueue.js`（新增，零依赖）

- `createWriteQueue()` → `{ enqueue(key, task), waitForIdle(), snapshot() }`。
- 结构：`Map<key, Promise>` —— 每个 key 一条 Promise 链（链尾保存「已消化错误」的 tail），**没有全局大锁**；
  不同 key（不同集合、`file:manifest.json`）互不等待。
- 任务在链上按到达顺序执行；`tail = run.then(noop, noop)` 保证前一个任务失败不会让后续任务卡死；
  调用方拿到的是 `run`，保留原始结果/异常。
- **防嵌套死锁**：`AsyncLocalStorage` 记录当前任务已持有的 key 集合；同一异步调用链中再次对同一 key
  `enqueue` → 立即返回 rejected Promise（错误信息「写队列检测到同键嵌套入队（会死锁）」）；
  不同 key 的嵌套（如集合任务里写 manifest）允许。
- `waitForIdle()`：等所有队列清空（阶段 2 恢复前「等待已有写入完成」将复用）。
- **范围声明（写进文件头与 README）**：仅当前 Node 进程内串行；**不是跨进程锁**。

### 3.2 `dataApi.js` 接入

| 写路径 | 修改前 | 修改后 |
|---|---|---|
| `PUT /api/data/:m/:c/:id` | 无保护 read-modify-write | `enqueueCollectionWrite(module, collection, async () => { read → upsert → write })` |
| `DELETE /api/data/:m/:c/:id` | 无保护 | 同上队列任务内 read → filter → write |
| `POST /api/data/:m/:c/batch`（新增） | 无 | 校验后入同一集合队列：一次 read → 内存顺序应用 ops → 一次 `atomicWrite` |
| `POST /api/data/migration/import` 最后一批 | 直接 `writeCollection` | 同一集合队列任务内 `writeCollection` + `logMigration` |
| `manifest.json` 迁移日志 | 并发读改写会丢日志 | 独立 key `file:manifest.json` 队列 |
| 设置 / 二进制 / 索引 | 各自整文件原子写（非「读-改-写」集合） | 不变（本次范围外；索引整书覆盖为 last-write-wins 语义） |

**批量接口契约**（`POST /api/data/:module/:collection/batch`）：

```jsonc
// 请求
{ "ops": [
  { "op": "put", "record": { "id": "c1", "...": "..." } },   // upsert 整条
  { "op": "patch", "id": "c1", "patch": { "state": "paused" } }, // 合并字段；id 不可改
  { "op": "delete", "id": "c2" }                              // 不存在则 no-op
] }
// 响应 200
{ "ok": true, "applied": 3, "total": 120, "counts": { "put": 1, "patch": 1, "delete": 1, "deleted": 1 } }
```

- 上限 5000 条 / 次（与迁移单批一致）；`ops` 为空 → 400；非法 op → 400；`patch` 目标不存在 → 404，**整批不写**；
  结构校验在入队前完成，目标存在性在队列内基于最新数据判断；GET 该路径 → 405。
- 顺序语义：按 `ops` 顺序逐条应用，后一条能看到前一条的结果。
- 语义是**增量**（put/patch/delete），不是整集合替换；整集合替换仍走 migration/import。
- 前端批量操作（如复习页 `bulkSetState`）**本阶段尚未改为调用批量接口**——按任务书属阶段 4「批量接口 + 避免多次 PUT」，
  但服务端统一入口与并发保证已就位（阶段 4 接入时无需再动队列）。

### 3.3 跨进程写入保护 `dataDirLock.js` + `server.startServer`（新增）

- 现状：`electron/main.js` 用 `requestSingleInstanceLock()` 保证桌面壳单实例；但
  `node server.js`（浏览器开发服务）与桌面壳**开发模式**都指向同一个 `<repo>/data/`，或用户手动开两个
  不同端口的 server，两个进程各有各的进程内队列 → 仍会互相覆盖。
- 方案：**单写者**。`startServer()` 在监听端口前调用 `acquireDataDirLock(DATA_DIR)`：
  - 锁文件 `<dataDir>/.server.lock`，内容 `{app, pid, hostname, startedAt}`；
  - 创建：先写同目录临时文件再 `fs.linkSync(tmp, lock)`（目标已存在原子失败；内容完整）；
    不支持硬链接的文件系统退化为 `flag:'wx'`；
  - 已存在时：同主机且 PID 存活（`process.kill(pid,0)` 成功或 EPERM）→ **抛错拒绝启动**，
    错误信息含持有者 PID 与锁路径；同主机 PID 已死 → 判为陈旧锁，删除后重试一次；
    异主机 / 锁文件损坏 → 保守视为占用（提示确认后手工删锁）；
  - 释放：`server.on('close')` 与 `process.once('exit')`，释放前核对锁内 PID 等于本进程（不误删别人的锁）。
- `startServer` 顺带修正：close 时把 `server` 置 null 并把 `dataReady` 挂到 `server.dataReady`，
  关闭后同一进程可再次启动（测试与重启需要）；重复启动仍抛「服务已启动」。
- 锁文件不是用户数据：`zipStore.zipDirectory(..., {skipRootNames:['.server.lock']})` 不进备份；
  `copyDataForSnapshot` 跳过；`handleRestore` 跳过同名条目（恢复不会覆盖当前实例的锁）。
- Electron 行为：锁被占用时 `startServer` 同步抛错 → `main.js` 已有 catch → 弹「桌面版启动失败」并退出。

### 3.4 数据流与锁的边界（如实说明）

| 场景 | 保护方式 |
|---|---|
| 同一进程，两个 HTTP 请求并发写同一集合 | 进程内按集合队列（本阶段） |
| 同一进程，不同集合并发写 | 各自队列，可并行 |
| 同一进程，批量 / 迁移导入与单条并发 | 同一集合队列 |
| 两个进程（浏览器服务 + 桌面壳 dev / 两个 server）同一 dataDir | 单写者锁：第二个进程启动失败（不静默并行写） |
| 多台机器共享网络盘同时写同一 dataDir | **不保证**：异主机锁保守拒绝启动；若用户强制删除锁则无保护（不在个人本地应用威胁模型内） |
| 两个 `node server.js` 写**不同** dataDir | 各自持锁，互不影响 |
| 文件系统层断电/崩溃半截 | 仍由 `dataStore.atomicWrite`（tmp → fsync → rename）保证 |

> 没有把进程内 Promise 队列称为跨进程锁：两者是两个独立机制，README 与代码注释均明确区分。

---

## 4. 新增测试（`npm run test:storage` 内，全部真实 HTTP + 临时目录）

### 4.1 `tools/dataConcurrency.test.mjs`（56 条）

| # | 用例 | 断言点 |
|---|---|---|
| 1 | 两个请求同时修改 12 条不同记录 | 全部 200；12 条修改全部保留（无 lost update） |
| 2 | 24 个请求同时新增 | 全部 200；总数 12+24；每条都在 |
| 3 | 同时修改 10 条 + 删除 10 条 | 剩余 10 条为新值；被删 10 条不存在 |
| 4 | 批量 patch 40 条 | 200；`applied=40`；**只触发 1 次集合文件写入**；原字段保留；未涉及记录不受影响 |
| 5 | 批量（30 patch + 5 delete + 2 put）与单条（2 PUT + 1 DELETE）同时执行 | 全部生效、互不覆盖 |
| 6 | 批量校验/应用失败（非法 op / patch 目标不存在 / 空 ops / GET） | 400 / 404 / 400 / 405；**整批一条都没写**；第一个合法 op 也未生效 |
| 7 | 注入 `atomicWrite` 抛错 | 该请求 500（错误含「内部错误」）；**同队列下一个请求 200**；失败写入未污染原值；后续写入已持久化 |
| 8 | 不同集合并行 | `annotations` 写盘延迟 300ms 时，`cards` 写入 <200ms 完成；两者最终都持久化 |
| 9 | 迁移导入（整集合替换，写盘延迟 150ms）与并发 PUT | 导入 200、PUT 200；最终 30 条导入 + 1 条并发 PUT 追加 = 31 条（PUT 基于导入结果，未被覆盖） |
| 10 | 写队列单元：同键嵌套 / 不同键嵌套 / 任务失败 / 顺序 / waitForIdle | 同键嵌套 reject「死锁」且队列仍可用；不同键嵌套 OK；失败后后续任务正常；顺序 [1,2]；idle 后无残留 key/active |
| 11 | 并发后文件仍是合法 JSON 数组；`tmp/` 无残留 `*.tmp` | 3 个集合文件均 parse 成功；无 tmp 残留 |

### 4.2 `tools/dataDirLock.test.mjs`（26 条）

| # | 用例 | 断言点 |
|---|---|---|
| 1 | 子进程（真实 spawn `node -e`）持锁启动 | 锁文件存在且 PID = 子进程 PID |
| 2 | 父进程再 `startServer` 同一 dataDir | 抛错；文案含「数据目录已被另一个…服务实例占用」与持有者 PID；子进程锁未被破坏 |
| 3 | 杀子进程（模拟崩溃，锁残留）→ 父进程启动 | 陈旧锁被接管；锁 PID = 当前进程；服务可响应（无令牌 401） |
| 4 | 接管后备份 + 恢复 | 备份 zip **不含** `.server.lock`、含 `library/collections/` 用户数据；恢复前快照不含 `.server.lock`；恢复后当前锁仍是本进程 |
| 5 | 正常关闭 | 锁文件被删除 |
| 6 | 死 PID 陈旧锁直接启动 | 成功并接管 |
| 7 | 损坏锁文件 / 异主机锁 | 保守拒绝启动（含「占用」提示） |
| 8 | 同进程重复 `startServer` | 仍抛「服务已启动」；锁未被破坏 |
| 9 | 关闭后可再次启动、再次关闭 | 锁正常获取/释放 |

### 4.3 原有测试兼容

- 原 `tools/dataApi.test.mjs` 的 `tmp 里没有残留临时文件` 断言仍然通过：锁文件在 `data/` 根（不在 `tmp/`），
  临时锁文件 `*.tmp` 在 `finally` 中清理且会被 `zipDirectory` 忽略。
- 原有 10 个测试文件 535 条断言**未改动、全部通过**。

---

## 5. 修改文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `dataWriteQueue.js` | 新 | 按 key 串行队列 + 防嵌套死锁 + waitForIdle |
| `dataDirLock.js` | 新 | dataDir 单写者锁（PID/hostname、陈旧锁接管、释放核对） |
| `dataApi.js` | 改 | PUT/DELETE/迁移导入入队；新增批量接口；manifest 迁移日志队列；备份/快照/恢复跳过 `.server.lock` |
| `server.js` | 改 | 启动取单写者锁；close/exit 释放；close 后重置实例；`server.dataReady` |
| `zipStore.js` | 改 | `zipDirectory` 支持 `skipRootNames`（仅根级），备份排除锁文件 |
| `tools/dataConcurrency.test.mjs` | 新 | 56 条并发/批量/异常/并行测试 |
| `tools/dataDirLock.test.mjs` | 新 | 26 条跨进程锁/陈旧锁/备份排除测试 |
| `tools/run-tests.mjs` | 改 | storage 套件加入两个新测试文件 |
| `README.md` | 改 | 测试命令、`tools/` 结构、并发写入与单写者锁说明 |
| `docs/PHASE-1-REPORT-20261224.md` | 新 | 本报告 |

### 行为变化（明确列出）

1. **新增**批量接口 `POST /api/data/:module/:collection/batch`（纯新增，不影响旧接口）。
2. **新增**单写者约束：同一 `dataDir` 第二个 server 实例不再能启动（以前能启动但会并发写坏数据）。错误信息为中文并带 PID 与锁路径。
3. `server.close()` 后 `startServer()` 可再次调用（以前永远抛「服务已启动」）；运行中重复调用仍抛错。
4. 备份 zip 不再包含 `.server.lock`（该文件本就不该属于用户数据）；恢复会跳过它。
5. `dataApi` 集合写请求在并发时排队执行，单请求延迟基本不变（同一集合的并发请求会依次完成）。

### 未改变

- 原有 API 路径、请求/响应形状（PUT 仍返回 `{ok,item}`，DELETE 仍返回 `{ok,deleted}`）。
- 原子写机制（`dataStore.atomicWrite`：tmp → fsync → rename）。
- 前端代码零改动；数据格式零变化；无需数据迁移。

---

## 6. 验收对照

| 任务书要求 | 结果 | 证据 |
|---|---|---|
| 1. 同一集合所有修改走统一写入队列 | ✅ | PUT / DELETE / batch / migration import 全部经 `enqueueCollectionWrite` |
| 2. 读-改-写完整在同一个队列任务内 | ✅ | 各 handler 内 read→modify→write 都在 task 闭包中 |
| 3. 不同集合可并行 | ✅ | 测试 8：cards <200ms 完成（annotations 延迟 300ms） |
| 4. PUT、DELETE、批量修改统一机制 | ✅ | 同上 + 新增 batch 接口 |
| 5. 保留现有原子文件写入 | ✅ | `writeCollection` 仍调 `dataStore.atomicWrite`；测试 11 校验合法 JSON、无 tmp 残留 |
| 6. 某个写入失败不导致队列永久阻塞 | ✅ | 测试 7 / 10；`tail` 消化错误 |
| 7. 批量/单条不得绕过队列 | ✅ | 批量 handler 仅通过 `enqueueCollectionWrite` 写；`writeCollection` 未导出 |
| 8. 避免嵌套调用死锁 | ✅ | AsyncLocalStorage 检测 → 立即 reject（测试 10） |
| 9. 明确队列适用范围 | ✅ | `dataWriteQueue.js` 文件头、README、本报告 §3.4 |
| 10. 多进程：进程级互斥或确保单写者 | ✅ | `dataDirLock.js` 单写者锁 + 真实子进程测试（`dataDirLock.test.mjs`） |
| 必须测试：并发改不同记录 / 并发新增 / 改+删 / 批量+单条 / 写异常 / 失败后恢复 / 跨集合并行 | ✅ | `dataConcurrency.test.mjs` 用例 1–9 |
| 若实现跨进程锁，增加多进程竞争测试 | ✅ | `dataDirLock.test.mjs`（真实子进程持锁 → 父进程被拒 → 接管） |
| 原有 API 返回格式与业务行为兼容 | ✅ | 原有 111 条 dataApi 测试全部通过；响应形状不变 |
| 相关测试在 CI 中执行 | ✅ | `npm test` / `npm run test:storage` 已含新文件，CI 已调用 |

---

## 7. 已知限制 / 未解决问题

1. **批量接口前端未接入**：`review.js bulkSetState`、`taskStore.replaceAll` 等仍是逐条 PUT（阶段 4 任务 4.2 接入批量接口，届时无需改队列）。
2. **单写者锁只防「同一 dataDir 多进程」**：不提供跨进程的细粒度读写锁；若未来要做多进程并行写，需要换文件锁/数据库，不在当前规模考虑内。
3. 锁文件损坏/异主机的保守策略需要用户确认后手工删除 `.server.lock`（错误信息已给出路径）。
4. `MIGRATION_BUFFERS` 暂存区仍按 `module/collection` 存在内存：两个客户端同时向同一集合做分批迁移会共享暂存区（迁移是一次性维护操作，且服务端单进程；未在本次范围处理，记为已知限制）。
5. 设置 `PUT /api/data/settings/:scope`、书籍二进制、chunks 索引不走集合队列（它们不是「读-改-写集合 JSON」；各自整文件原子写 / 流式写，last-write-wins 语义不变）。
6. 前端在旧版本浏览器缓存下无法感知新批量接口——纯新增无影响。

---

## 8. Git

- 独立提交：`feat(phase-1): 集合写队列 + 批量接口 + 数据目录单写者锁`（紧随阶段 0 `ce98fbf`）。
- 修改统计见提交 `git show --stat`。
