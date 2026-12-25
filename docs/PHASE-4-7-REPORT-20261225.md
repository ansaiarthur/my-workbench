# 阶段 4 · 小任务 4.7 报告：存储性能基准（JSON 存储 · 1k / 10k / 50k）

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.4「建立性能基准」
> 前置：4.1 `451d789`、4.2 `171ffa4`、4.3 `b484215`、4.4 `6542588`、4.5 `a209741`、4.6 `5a3f589`
> 本轮只做 4.7（阶段 4 的最后一个拆分小任务）；未开始阶段 5 或图书馆 AI 重构，等用户决定。
> 数据安全：所有数据都在 `os.tmpdir()` 下的 `mw-perf-storage-*` 临时目录生成、测完删除；**不读写项目 `data/`、`.desktop-userdata/`**，不访问外网，不新增任何依赖或运行时代码。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 新增基准脚本 | `tools/perf-storage.js`（CJS，零依赖；`npm run perf:storage` = `node --expose-gc tools/perf-storage.js`） |
| 数据规模 | 每规模 **N 条 `library/cards`（主集合）+ N 条 `tasks/tasks`（对照）**：1,000 / 10,000 / 50,000 |
| 测量层次 | **repo**（进程内直接 `createCollectionRepository`）+ **HTTP**（真实 `startServer({port:0,dataDir})` + keep-alive）；共 2 层 × 2 集合 |
| 测量指标 | 列表 / 分页 / 排序分页 / 范围筛选 / 等值筛选 / ids 查询（冷 + 热）、单条 PUT、100 条 batch patch、JSON 文件体积、内存（RSS / heapUsed 等） |
| 隔离与内存 | 每个规模两个独立子进程：seed 落盘 → **全新 measure 进程**测量（`--expose-gc`）；baseline 为空载进程 ~52MB RSS / 6.3MB heapUsed |
| 实测结论 | **≤ 10,000 条：0 项 SQLite 阈值命中，继续 JSON 很舒适**；**50,000 条：命中 3 项（集合规模、单条修改 P95、冷查询 P95）→ 达到设计文档「≥2 项才进入 SQLite 实施」的触发条件**；批量 100 条、热查询、常驻内存未触发（内存 +267MB 已接近 300MB 阈值，列为临界预警） |
| 新增测试 | `tools/perfStorage.test.mjs` **119 条**（数据生成确定性/形状、统计口径、参数解析、进程内 120/240 条端到端、CLI 隔离模式 40 条冒烟） |
| 结果 JSON | `docs/perf-storage-20261225.json`（60.7KB，含全部原始样本、逐检查点内存、仓库诊断计数、方法与配置） |
| 全量回归 | 见 §8（`npm run check` 全绿：lint 246 文件 / contracts 102 / build:check 27 / 23 个测试文件 / 1519 断言） |
| 阈值回填 | `docs/SQLITE-MIGRATION-DESIGN.md` §0 / §1.3 / §2 / §13 已按实测校准（逐项见 §6） |

**一句话**：当前 JSON 存储在 10,000 条卡片（7.27MB）时仍然轻松（冷查询 41–46ms、单条写 44ms、热查询 1.6–1.7ms）；到 50,000 条（36.42MB）时**写入全量序列化**成为主瓶颈（单条 PUT 中位 186ms / P95 200ms，单次写即一次全量落盘），冷查询也到 189–259ms；**以实测为准的迁移触发点约在 3.5–4 万条 cards（不是 2 万条）**，文件超过 10MB 约在 1.37 万条（只命中「集合规模」1 项，不足以触发）。

---

## 2. 测试环境

| 项 | 值 |
|---|---|
| 主机 / 系统 | Windows 10（`win32` 10.0.19045）x64 · 笔记本 |
| CPU | Intel Core i7-9750H @ 2.60GHz · 12 逻辑核（`os.cpus().length`） |
| 内存 | 总 17,009,004,544 B（约 16.2GB）；运行时空闲约 4.6GB |
| 运行时 | Node **v26.12.1** · V8 14.6.202.34-node.40（与 4.1–4.6 相同） |
| Electron | 37.10.3 内置 Node 22.21.1 —— **本轮未在 Electron 里单独跑**（纯 Node 脚本；同机同盘，写延迟主要取决于 fsync） |
| 测量时间 | 2026-12-25 22:47:11 +08:00（正式结果，JSON `meta.generatedAt`） |
| 正式命令 | `npm run perf:storage -- --json docs/perf-storage-20261225.json` |
| 总耗时 | 23.6s（外层 wall 24.2s） |
| 临时目录 | `os.tmpdir()/mw-perf-storage-*`（每个规模 `scale-N/{data,pristine}`；结束即删） |
| 并发 | 单进程、单连接串行；无并发读写混合（并发正确性见 `dataConcurrency.test.mjs`，不在本基准） |
| 磁盘 | 系统盘 NTFS（临时目录默认在系统盘）；fsync 延迟受本机磁盘/杀软影响 |

---

## 3. 数据生成方式

- **确定性伪随机**：`mulberry32`；cards `seed=20261225`，tasks `seed=20261226`。按 `index` 逐条生成、**不依赖总数** → 同一规模每次跑完全一致；规模变大只追加记录（`buildCards(180)` 的前 60 条 === `buildCards(60)`）。
- **固定基准时刻** `BASE_NOW = Date.parse('2026-12-25T04:00:00Z')`（= 2026-12-25 12:00 +08:00，epoch 1798171200000）：数据生成与 `due:<=now` 过滤共用，避免跨天漂移。
- **`library/cards`（主集合）**：字段对齐 `assets/js/views/library/study/cardGen.js` 的 `normalizeCard` 输出共 19 个：
  `id / bookId / chapterId / chapterTitle / cfi / question / answer / keyPoints / excerpt / createdAt / due / interval / ease / reps / lapses / state / lastGrade / generatedBy / updatedAt`。
  - 中文文本模拟真实卡片：问题约 30–45 字、答案约 60–90 字、`keyPoints` 2–4 条（每条约 8–12 字）、`excerpt` 约 30–40 字；8 本书 × 12 个章节标题。
  - 约 **62%** 的卡 `due <= BASE_NOW`（供 `filter=due:<=now`）；`state` 约 **52%** 为 `review`（供 `filter=state:review`）；`lastGrade` 为 `null` 或 0/2/4/5；`ease` 2.1–2.9；`reps` 0–8。
  - 实测体积：**762–764 B/条**（≈0.75 KB/条；UTF-8 中文 + 紧凑 JSON）。
- **`tasks/tasks`（对照集合）**：字段对齐 `assets/js/views/tasks/taskStore.js` 的 `normalizeTask` 输出共 9 个：
  `id / title / note / due / priority / done / doneAt / createdAt / updatedAt`；约 **62%** `done=false`（供 `filter=done:false`）；约 **0.232–0.244 KB/条**。
- **初始落盘**：`repository.replaceAll()`（= 迁移导入语义：一次 `JSON.stringify` + 一次 `tmp→fsync→rename` 原子写），同时保存一份 pristine 副本供 HTTP 层测量前恢复，确保 repo 层与 HTTP 层从同一份数据出发。
- 目标样本（单条 PUT 的 6 条不同记录、batch 的 6 批 × 100 个 id、ids40 的 40 个 id）用等距取样，跨规模分布一致；`--scales 40 --batch 10` 等小规模会自动把批大小降为 `min(batch, N)`。
- 所有记录在临时目录内；**生成脚本不接触真实数据目录**。

---

## 4. 测量口径

### 4.1 两层 + 子进程隔离

| 层 | 做法 | 包含 |
|---|---|---|
| **repo** | 进程内 `createCollectionRepository({dataDir})` 直接调 `read / query / mutate` | 存储引擎本身：stat、读盘解析、索引/缓存、`atomicWrite`（序列化 + fsync + rename） |
| **HTTP** | 真实 `startServer({port:0, dataDir})`；`http.Agent({keepAlive:true,maxSockets:1})`；带 `x-wb-token` 调 `/api/data/*` | 以上全部 + HTTP 往返、请求/响应 JSON 序列化/解析（与浏览器真实路径一致） |

- CLI 正式模式为每个规模启动**两个独立子进程**：`--internal-seed`（生成 + `replaceAll` + pristine 副本 + 目标样本）→ `--internal-measure`（全新进程，仅加载模块，**尚未碰数据集**）。
- 因此 `memory.checkpoints.baseline` 是真正的**空载进程**（~52MB RSS / 6.3MB heapUsed），不会被生成 5 万条对象的分配 / V8 堆保留污染。子进程统一带 `--expose-gc`。
- 进程内 `runBenchmark()`（测试用）两步同进程顺序执行，口径相同但 baseline 含已释放堆的 RSS 保留 —— 测试只断言字段与流程，不比较内存绝对值。

### 4.2 冷 / 热

| 口径 | 定义 | 次数 |
|---|---|---|
| **冷查询** | 先清空仓库读缓存（repo：`repo.invalidateAll()`；HTTP：`dataApi.invalidateAllCollectionCaches()`），立即执行；含 stat、读盘、`JSON.parse`、建索引/排序、查询 | 重复 **3** 次 |
| **热查询** | 同一查询连续执行：预热 **3** 次后正式 **7** 次；命中读缓存 + 筛选/排序结果缓存 | 正式 7 个样本 |

- 另有「仓库冷读」（`repo.read` 整集合）与「HTTP 首请求」（server 启动后第一个 `GET ?limit=200`）作为参考。
- 注意：**写成功会更新缓存**，所以「写后立即查询」在当前架构里是热查询；冷查询对应的是「重启 / 恢复 / 缓存失效后的首次查询」。设计文档 §2 的冷查询阈值措辞已据此校准（见 §6）。

### 4.3 查询清单（cards 6 类 + tasks 1 类）

| 名称 | 请求 | 说明 |
|---|---|---|
| `list` | `GET ?limit=200` | 无筛选无排序列表 |
| `page` | `GET ?limit=200&offset=floor(N/2)` | 中段分页（1k→500；10k→5000；50k→25000） |
| `sortedPage` | `GET ?sort=-updatedAt,id&limit=100&offset=min(1000,floor(N/2))` | 排序分页（首次排序 O(n log n)，之后命中排序缓存） |
| `filterDue` | `GET ?filter=due:<=1798171200000&limit=200` | 到期范围筛选（线性扫内存数组） |
| `filterEq` | `GET ?filter=state:review&limit=200` | 等值索引 + 筛选结果缓存 |
| `ids40` | `GET ?ids=<40 个 id>` | id 索引（对应 `byIds` 每 40 个一段） |
| `filterDone` | `GET ?filter=done:false&limit=200` | tasks 等值索引（对照集合） |

- 每个查询都校验返回的 `total/offset/items.length` 符合预期，避免「测了个空查询」。
- 真实前端 `listAll()` 使用 `limit=1000` 翻页；本基准按任务书/交接建议用 `limit=200` 作为列表口径，`sortedPage` 用 100。

### 4.4 写入口径

| 操作 | 请求 | 说明 |
|---|---|---|
| **单条 PUT** | `PUT /api/data/library/cards/<id>`（tasks 同理） | 完整记录，只改少量字段：cards `reps+1 / lastGrade:4 / updatedAt`；tasks `priority:'high' / updatedAt` |
| **批量 patch** | `POST /api/data/:module/:collection/batch`，**100 条** `{op:'patch',id,patch}` | cards：`state:'review' + updatedAt`（对应 `setCardsState`）；tasks：`done:true + doneAt + updatedAt` |

- 每次写都是**一条已有记录**（不改变条数）；单条 PUT 用 6 条不同记录（1 条冷首写 + 5 条热写），batch 用 6 批不同 id 集合（1 批冷首写 + 5 批热写），避免总改同一条。
- `coldFirst` = 清缓存后**首次写**（含读盘解析 + 全量序列化 + fsync + rename）；`warm` = 之后连续 5 次（中位数 / P95）。
- 写入后通过查询读回校验：单条 PUT 的最后一条、最后一批 100 条全部字段与预期一致（repo 走 `repo.query`，HTTP 走 `GET ?ids=`）；不通过直接抛错。
- `payloadBytes` 为实际请求体 JSON 字节数（单条 cards 721–785 B；batch100 cards 7,899 B）。

### 4.5 统计 / 内存 / 体积

- **计时**：`process.hrtime.bigint()`（纳秒 → ms），单次测量含 `await` 全程。
- **统计**：每组样本输出 `n / min / median / mean / p95 / max` + 全部原始值（JSON 保留）。**P95 = 线性插值分位数**（`rank = (n-1) × 0.95`，与 Excel `PERCENTILE.INC` 一致）。n=5（写）与 n=3（冷）时 P95 接近最大值，**中位数更稳**，两者都给出。
- **内存**：`process.memoryUsage()` 的 `rss / heapTotal / heapUsed / external / arrayBuffers`；每阶段先 `global.gc()`（调两次）再采样；Δ 相对 baseline。`heapUsed` 更接近活跃数据占用；`rss` 含 V8 堆扩容与保留页（GC 后不立即归还 OS），波动 ±20MB 量级。
- **文件体积**：`fs.statSync` 字节数（`dataStore.atomicWrite` 写紧凑 JSON，无缩进）。
- **仓库诊断**：`repo.stats()` 落 JSON（loads/hits/misses/writes/writeFailures/queries/queryHits/sortHits/eqIndexBuilds/idIndexHits 等）。

---

## 5. 实测结果（正式运行 2026-12-25 22:47:11）

### 5.1 JSON 文件体积与初始写入

| 项目 | 1,000 条 | 10,000 条 | 50,000 条 |
|---|---:|---:|---:|
| `library/cards` 体积 | **744.5 KB**（762,367 B） | **7.27 MB**（7,623,712 B） | **36.42 MB**（38,191,952 B） |
| `tasks` 体积 | 232.4 KB（238,001 B） | 2.31 MB（2,418,730 B） | 11.64 MB（12,203,250 B） |
| 初始写入 cards（`replaceAll`） | 20.6 ms | 68.9 ms | 269 ms |
| 初始写入 tasks（`replaceAll`） | 9.66 ms | 21.4 ms | 96.8 ms |
| 仓库冷读 cards（`repo.read` 整集合） | 9.28 ms | 44.9 ms | 220 ms |
| 仓库冷读 tasks | 4.35 ms | 15.1 ms | 65.1 ms |
| HTTP 首请求 cards（启动后首次 `?limit=200`） | 9.90 ms | 39.1 ms | 197 ms |
| server 启动到 `dataReady` | 11.9 ms | 14.5 ms | 14.8 ms |

> 写后文件体积几乎不变（cards 50k：38,191,952 → 38,192,060 B；tasks 50k：12,203,250 → 12,211,753 B），说明单条/批量修改没有造成 JSON 膨胀。

### 5.2 查询 · HTTP 端到端（真实 server + keep-alive；中位数 / P95，ms）

| 查询 | 1,000 条 | 10,000 条 | 50,000 条 |
|---|---:|---:|---:|
| cards.list 冷 | 7.82 / 8.32 | 41.2 / 44.2 | **189 / 220** |
| cards.list 热 | 1.72 / 3.37 | 1.74 / 2.88 | 1.84 / 2.99 |
| cards.page 冷 | 8.08 / 9.47 | 42.5 / 46.5 | **199 / 224** |
| cards.page 热 | 1.47 / 2.76 | 1.63 / 3.53 | 1.78 / 2.78 |
| cards.sortedPage 冷 | 8.46 / 9.11 | 45.8 / 58.6 | **259 / 277** |
| cards.sortedPage 热 | 0.90 / 2.43 | 1.02 / 6.32 | 0.98 / 1.58 |
| cards.filterDue 冷 | 7.93 / 8.80 | 41.3 / 45.5 | **211 / 232** |
| cards.filterDue 热 | 1.40 / 4.17 | 1.50 / 2.60 | 1.60 / 2.89 |
| cards.filterEq 冷 | 9.54 / 12.0 | 44.9 / 49.0 | **216 / 241** |
| cards.filterEq 热 | 1.30 / 2.76 | 1.56 / 2.09 | 1.59 / 1.67 |
| cards.ids40 冷 | 6.33 / 7.19 | 41.0 / 48.4 | **221 / 246** |
| cards.ids40 热 | 0.63 / 0.70 | 0.69 / 5.59 | 0.69 / 0.74 |
| tasks.filterDone 冷 | 4.89 / 6.41 | 17.9 / 18.4 | **80.1 / 85.5** |
| tasks.filterDone 热 | 0.78 / 1.60 | 0.80 / 1.01 | 0.73 / 0.74 |

### 5.3 查询 · Repository 层（进程内直接调用；中位数 / P95，ms）

| 查询 | 1,000 条 | 10,000 条 | 50,000 条 |
|---|---:|---:|---:|
| cards.list 冷 | 5.86 / 8.18 | 36.3 / 43.1 | 208 / 230 |
| cards.list 热 | 0.18 / 0.20 | 0.18 / 0.22 | 0.11 / 0.13 |
| cards.page 冷 | 8.76 / 9.72 | 34.5 / 39.6 | 196 / 256 |
| cards.page 热 | 0.17 / 0.17 | 0.11 / 0.13 | 0.18 / 0.19 |
| cards.sortedPage 冷 | 6.77 / 9.09 | 50.7 / 53.5 | 245 / 293 |
| cards.sortedPage 热 | 0.17 / 0.21 | 0.12 / 0.14 | 0.13 / 0.14 |
| cards.filterDue 冷 | 6.91 / 7.34 | 39.7 / 45.9 | 205 / 246 |
| cards.filterDue 热 | 0.14 / 0.17 | 0.13 / 0.14 | 0.13 / 0.15 |
| cards.filterEq 冷 | 6.50 / 6.80 | 50.7 / 53.8 | 205 / 232 |
| cards.filterEq 热 | 0.13 / 0.13 | 0.13 / 0.14 | 0.17 / 0.18 |
| cards.ids40 冷 | 5.91 / 6.63 | 38.8 / 48.2 | 207 / 225 |
| cards.ids40 热 | 0.13 / 0.13 | 0.14 / 0.20 | 0.13 / 0.18 |
| tasks.filterDone 冷 | 3.41 / 4.06 | 16.0 / 23.0 | 76.1 / 78.2 |
| tasks.filterDone 热 | 0.12 / 0.13 | 0.13 / 0.16 | 0.16 / 0.17 |

### 5.4 写入耗时（ms；冷首写 = 清缓存后单次样本；热 = 中位数 / P95）

| 写入 | 1,000 条 | 10,000 条 | 50,000 条 |
|---|---:|---:|---:|
| **HTTP** cards 单条 PUT 冷首写 | 26.7 | 73.6 | **397** |
| HTTP cards 单条 PUT 热 | 11.9 / 18.3 | 44.2 / 45.1 | **186 / 200** |
| HTTP cards batch100 冷首写 | 28.5 | 78.9 | 361 |
| HTTP cards batch100 热 | 12.3 / 14.7 | 44.7 / 47.1 | 181 / 262 |
| HTTP tasks 单条 PUT 冷首写 | 12.7 | 39.5 | 152 |
| HTTP tasks 单条 PUT 热 | 9.21 / 9.75 | 19.3 / 20.6 | 64.4 / 69.4 |
| HTTP tasks batch100 冷首写 | 12.8 | 35.0 | 121 |
| HTTP tasks batch100 热 | 9.92 / 10.9 | 23.1 / 25.3 | 59.6 / 76.7 |
| repo cards 单条 PUT 冷首写 | 28.1 | 86.1 | 357 |
| repo cards 单条 PUT 热 | 11.5 / 12.2 | 41.0 / 42.2 | 189 / 202 |
| repo cards batch100 冷首写 | 17.9 | 73.1 | 370 |
| repo cards batch100 热 | 11.7 / 12.6 | 40.4 / 50.6 | 179 / 212 |
| repo tasks 单条 PUT 冷首写 | 11.4 | 38.7 | 147 |
| repo tasks 单条 PUT 热 | 8.74 / 9.82 | 17.8 / 17.9 | 72.3 / 76.1 |
| repo tasks batch100 冷首写 | 10.5 | 31.1 | 135 |
| repo tasks batch100 热 | 8.99 / 9.75 | 18.0 / 20.1 | 65.9 / 77.6 |

写入请求体大小：单条 PUT cards 785 / 779 / 721 B；batch100 cards 7,899 B（三规模一致）；tasks 单条 259 / 226 / 202 B，batch100 12,299 B。

### 5.5 内存占用（GC 后采样；Δ 相对 baseline 空载进程：RSS / heapUsed）

| 检查点 | 1,000 条 | 10,000 条 | 50,000 条 |
|---|---:|---:|---:|
| baseline 空载绝对值（RSS / heapUsed） | 52.4 MB / 6.3 MB | 52.2 MB / 6.3 MB | 52.4 MB / 6.3 MB |
| 仓库层 仅 cards 已加载 | +2.7 MB / +0.9 MB | +16.4 MB / +8.8 MB | +76.8 MB / +43.8 MB |
| 仓库层 cards+tasks 已加载 | +3.5 MB / +1.3 MB | +28.0 MB / +12.1 MB | +97.5 MB / +60.4 MB |
| HTTP 层 仅 cards 已加载 | +41.1 MB / +2.2 MB | +120.8 MB / +9.0 MB | +217.3 MB / +43.9 MB |
| HTTP 层 cards+tasks 已加载 | +41.0 MB / +2.3 MB | +120.4 MB / +12.1 MB | +237.4 MB / +60.4 MB |
| **峰值 RSS 增量**（所有检查点最大） | **+57.4 MB** | **+145.6 MB** | **+267.0 MB** |
| **峰值 heapUsed 增量**（所有检查点最大） | **+2.3 MB** | **+12.1 MB** | **+60.4 MB** |
| 全部关闭后（HTTP server close + GC） | +57.4 MB / +0.7 MB | +145.2 MB / +0.7 MB | +264.7 MB / +0.6 MB |

说明：
- 活跃对象（heapUsed）在 **cards+tasks 刚加载时**达到峰值：50k = **+60.4 MB**（其中 cards 单独 +43.8MB，tasks 约 +16.6MB）；关闭后 heapUsed 回到 baseline +0.6MB（缓存已释放，无泄漏迹象）。
- **峰值 RSS 出现在查询/写入之后**（50k +267.0MB）：主要是 V8 解析 38MB JSON + 排序/索引期间堆扩容与保留页（GC 后不立即归还 OS）；RSS 有 ±20MB 级波动（同日 22:44 一次运行为 +261.1MB）。
- 查询阶段的冷查询会反复 `invalidateAll()`，所以「查询后」检查点只保留最后查询的集合缓存（tasks）；逐检查点原始值都在 JSON 的 `memory.checkpoints` 里（共 11 个检查点）。
- 10k 时 RSS 峰值已达 +145.6MB（V8 堆扩容主导），但 heapUsed 仅 +12.1MB —— **看常驻数据用 heapUsed，看进程内存占用用 RSS**。

### 5.6 观察 / 分析

1. **冷查询 ≈ 读盘 + `JSON.parse` + 建索引，随条数线性增长**：HTTP 50k 冷查中位 189–259ms（10k 为 41–46ms，约 4.5–5.7×）；其中 `repo.read` 单独 220ms、HTTP 首请求 197ms，说明冷查询耗时几乎全部来自整集合读盘解析，查询本身（索引/筛选/排序）只占小头。`sortedPage` 冷查最贵（50k 259ms / P95 277ms），因为还要建全量排序。
2. **热查询与规模无关**：repo 热查询 0.11–0.18ms（4.2 微基准的 0.13–0.19ms 复现）；HTTP 热查询 0.63–1.84ms，多出的 ~0.7–1.8ms 是 HTTP 往返 + 200 条响应 JSON 序列化。**缓存命中后 50k 与 1k 一样快**。
3. **写入是真正的规模瓶颈（全量序列化 + fsync + rename）**：cards 单条 PUT 热中位 11.9 → 44.2 → 186ms（每 10 倍规模约 3.7–4.2×）；50k 时一次「改 1 个字段」要重写 **36.4MB**。冷首写再叠加读盘解析：50k 397ms。tasks（0.24KB/条、12.2MB）50k 单条 PUT 64ms，约为 cards 的 1/3 → **写延迟基本由文件字节数驱动**。
4. **batch100 的价值是省请求/省写次数，不是让单次写变快**：50k 时 batch100（中位 181ms，P95 262ms）与单条 PUT（中位 186ms，P95 200ms）几乎同价 —— 因为两者都是一次全量落盘；但相比逐条 PUT，100 条修改从 100×186ms ≈ **18.6s** 降到一次 **181ms**（约 100× 写放大节省）。4.3 的批量接入在 50k 规模下收益最大。
5. **冷 / 热差距在 50k 达到 ~100×**（189ms vs 1.84ms），说明 4.1 读缓存 + 4.2 查询缓存/索引对读路径非常有效；SQLite 迁移的主要动机是**写延迟**与**冷启动读**，而不是热查询。
6. **缓存/索引按预期工作**：每个规模 `repo.stats()` 都是 `loads 121 / hits 94 / misses 27 / writes 24 / writeFailures 0 / queries 95 / queryHits 40 / sortHits 10 / eqIndexBuilds 6 / idIndexHits 7`；`writeFailures=0`，写后读回校验全部通过。
7. **初始写入 / 迁移导入**：`replaceAll` 一次写 50k cards 269ms、tasks 97ms —— 全量导入本身不是问题；问题在导入后的每次增量写。

---

## 6. SQLite 迁移阈值校准（回填 `docs/SQLITE-MIGRATION-DESIGN.md` §2）

> 原则不变：**以实测性能与真实维护需求决定，不以条数或技术偏好拍板**；命中 **≥2 项**才进入 SQLite 实施。

| 维度 | 原阈值（4.6 设计稿） | 4.7 实测（1k / 10k / 50k，HTTP 为主） | 50k 是否命中 | 校准结论 |
|---|---|---|---|---|
| 集合规模 | 单集合 > 20,000 条 或 单文件 > 10MB | cards 文件 0.73 / 7.27 / **36.42MB**；按实测约 763 B/条，**10MB ≈ 13.7k 条**、20k 条 ≈ 14.6MB | **命中**（条数与体积都超） | **保留**。补充：文件体积阈值会先于条数阈值出现（≈1.37 万条）；20k 条时预计只命中「集合规模」1 项，不足以触发迁移 |
| 单条修改延迟 | P95 > 150ms | cards PUT P95 18.3 / 45.1 / **200ms**（中位 11.9 / 44.2 / 186ms） | **命中** | **保留 150ms**。10k 未触发、50k 触发；按 10k→50k 线性外推约 **3.5–4 万条**到 150ms |
| 批量修改延迟 | 100 条 batch > 500ms | cards batch100 P95 14.7 / 47.1 / **262ms**（中位 181ms；冷首写 361ms） | 未命中（余量约 1.4–1.9×） | **保留 500ms**。注意 batch 成本 ≈ 单条写（一次全量落盘），批量不是独立瓶颈；真正先触发的是单条修改 |
| 冷查询延迟 | 写后/重启后首次查询 P95 > 200ms | 50k 六类 cards 冷查 P95 **220–277ms**（中位 189–259ms）；10k 44.2–58.6ms | **命中**（6 类全部 >200ms） | **保留 200ms，修正措辞**：当前写成功会更新缓存，「写后立即查询」是热查询；改为「**重启或缓存失效后的首次查询** P95 > 200ms」。按外推约 **3.6–4.5 万条**触发 |
| 热查询延迟 | P95 > 50ms | 50k 中位 0.69–1.84ms、P95 最大 2.99ms（10k sortedPage 6.32ms 为偶发） | 未命中（远低于） | **保留 50ms**。热查询不构成迁移理由 |
| 常驻内存 | 进程 RSS 相对空载增长 > 300MB | 峰值 RSS 增量 **+57.4 / +145.6 / +267.0MB**；峰值 heapUsed 增量 +2.3 / +12.1 / +60.4MB | 未严格命中（50k 达阈值 **89%**） | **保留 300MB，列为临界预警**：50k 已接近（+267MB，另一次运行 +261MB，波动 ±20MB）；RSS 含 V8 保留页，heapUsed 更能代表活跃数据（50k +60MB） |
| 业务需求 | 跨集合事务 / 复杂查询 JOIN / 多进程并发写 | 本轮未改变现状 | — | 未变：当前仍无必须迁 SQLite 的业务需求 |
| 备份耗时 | 整库备份 > 30s 或 zip > 500MB | **4.7 未测**（不在任务 4.4 的六项指标内） | — | 保留为待补测项；不参与本次判定 |

**实测判定**：

- **1,000 条**（cards 0.73MB / tasks 0.23MB）：0 项命中 → 保持 JSON，几乎无感（冷查 6–10ms、热查 0.6–1.7ms、单条写 12ms）。
- **10,000 条**（cards 7.27MB / tasks 2.31MB）：**0 项命中** → 保持 JSON 很舒适（冷查 41–46ms、单条 PUT 44–45ms、batch100 P95 47ms、热查 1.6–1.7ms、RSS 峰值 +146MB）。
- **50,000 条**（cards 36.42MB / tasks 11.64MB）：**命中 3 项**（集合规模、单条修改 P95、冷查询 P95）→ **达到「≥2 项 → 进入 SQLite 实施」的触发条件**。批量、热查询未触发；常驻内存 +267MB 接近 300MB（临界预警，不计入命中也不影响结论）。
- **首次 ≥2 项命中点估计**：按 10k→50k 外推，单条 PUT P95 150ms ≈ **3.5–4 万条**；冷查询 P95 200ms ≈ **3.6–4.5 万条**；文件 10MB ≈ **1.37 万条**（仅 1 项）。→ **建议：单集合 ~1.4 万条 / 10MB 作为「开始评估」的观察线；~3.5–4 万条（命中 ≥2 项）作为「进入迁移实施」的触发点**。
- **不迁移区间（更新）**：单集合 **≤ 10,000 条**（实测 cards 7.27MB、冷查 41–46ms、单条 PUT 44–45ms、batch100 47ms、热查 1.6–1.7ms、RSS 峰值 +146MB）→ 保持 JSON 即可；1,000 条以内几乎无感。原「< 5,000 条、< 2MB」的表述偏保守，按实测可放宽到 10,000 条 / 7.3MB。
- **未决/未测**：`synchronous=FULL` vs `NORMAL` 的 SQLite 写延迟对比（设计文档 §13.3）未做 —— 4.7 不引入任何 SQLite 运行时代码，留待 S1 实测；备份耗时也待补测。

---

## 7. 改动文件

| 文件 | 变化 |
|---|---|
| `tools/perf-storage.js`（新增） | 零依赖 CJS 基准脚本：确定性数据生成（cards/tasks）、仓库层 + HTTP 层测量、冷/热、单条 PUT/batch100、文件体积、内存检查点、统计、控制台表格、`--json` 报告、子进程隔离（seed → measure）、`--scales/--warmup/--reps/--cold/--writes/--batch/--keep-temp/--help`；导出 `buildCards/buildTasks/summarize/parseArgs/runBenchmark/buildReportJson/formatReport` 供测试 |
| `tools/perfStorage.test.mjs`（新增） | **119 条断言**：数据生成确定性/形状/分布；`summarize` 口径；`parseArgs` 默认/自定义/非法参数；进程内 120/240 条端到端（六类查询冷热、写、内存检查点、体积随规模增长、临时目录清理、表格输出、JSON 往返）；CLI 隔离模式 40 条冒烟（`meta.isolated=true`、JSON 落盘、临时目录清理、`--help`） |
| `tools/run-tests.mjs` | `storage` 套件加入 `tools/perfStorage.test.mjs`（套件 7 → 8 个文件） |
| `package.json` | 新增脚本 `"perf:storage": "node --expose-gc tools/perf-storage.js"` |
| `docs/perf-storage-20261225.json`（新增） | 正式基准的完整结果（60.7KB）：meta/环境/方法/配置 + 三规模 × 全部指标 + 原始样本 + 11 个内存检查点 + repo 诊断统计 |
| `docs/PHASE-4-7-REPORT-20261225.md`（新增） | 本报告 |
| `docs/SQLITE-MIGRATION-DESIGN.md` | §0 摘要、§1.3 基准引用、§2 阈值表（实测列 + 校准结论 + 判定 + 不迁移区间）、§13 第 3 条（注明 4.7 未做）按实测回填 |
| `README.md` | 文档索引加 4.7 报告 / 基准 JSON；测试命令加 `npm run perf:storage`；架构说明加「存储性能基准（阶段 4.7）」一段 |
| `tools/README.md` | 套件表 `test:storage` 提到 perfStorage；第二节加 `perf:storage` 行；lint 文件数描述更新为不写死数字 |
| `.gitignore` + 4 个既有脚本（见 §7.1） | 增加白名单并补交 `tools/run-tests.mjs`、`tools/check-syntax.mjs`、`tools/check-module-contracts.mjs`、`tools/check-build.mjs`（阶段 0 起就在磁盘上运行但被 `*.mjs` 规则误忽略、从未入库） |

**未改任何运行时代码**（`server.js / dataApi.js / collectionRepository.js / collectionQuery.js / dataStore.js / 前端 assets/js/**` 全部原样）——本任务只新增基准工具、测试与文档。

### 7.1 顺带发现并修复的既有问题：测试/检查入口脚本被 `.gitignore` 误忽略、从未入库

- **发现**：给 `tools/run-tests.mjs` 加 `perfStorage.test.mjs` 归组时，`git status` 看不到它的改动。核查：`git ls-files tools/run-tests.mjs` 为空、`git cat-file -e HEAD:tools/run-tests.mjs` 报「exists on disk, but not in 'HEAD'」；同理 `tools/check-syntax.mjs`、`tools/check-module-contracts.mjs`、`tools/check-build.mjs` 也都没入库。
- **原因**：`.gitignore` 的 `*.mjs` 规则只给 `assets/js/**/*.test.mjs`、`tools/**/*.test.mjs`、`tools/_gen-*.mjs` 开了白名单，**漏了这 4 个 runner/check 脚本**。阶段 0 的 `ce98fbf` 实际只提交了 `.github/workflows/ci.yml`（`git show --name-only ce98fbf` 可证）；交接文档 §3 说它们已在 `ce98fbf` 提交，与 git 实际不符 —— **以 git 为准**。因此干净 clone 上 `npm run lint` / `npm test` / `npm run check` 都会因找不到 `tools/*.mjs` 失败，CI 也会失败；本次 4.7 新增的 `perfStorage.test.mjs` 归组也进不了 git。
- **修复**：`.gitignore` 增加 4 行白名单（`!tools/run-tests.mjs`、`!tools/check-syntax.mjs`、`!tools/check-module-contracts.mjs`、`!tools/check-build.mjs`），并把磁盘上一直在运行、内容未改动的这 4 个脚本**单独一个提交**补交（`51bc847` `fix(phase-0): 补交被 .gitignore 误忽略的 run-tests / check-* 脚本`，5 文件 +737 行）。没有改它们的行为；`npm run check` 基线跑的就是这 4 个文件。
- **验证**：`git archive HEAD` 导出干净树到临时目录跑 `npm run check` 全绿（见 §8）。
- **说明**：这是既有问题、不是 4.7 引入；但不修则 4.7 的测试归组无法随提交交付，所以顺手修掉并单独说明。若用户希望改为其它处理方式（例如单独 PR），可以再调整。

---

## 8. 测试与验证（实际执行）

| 命令 | 结果 |
|---|---|
| `node tools/perfStorage.test.mjs` | **119 通过，0 失败**（约 2s） |
| `npm run perf:storage -- --json docs/perf-storage-20261225.json` | 三规模全部完成；总耗时 **23.6s**（wall 24.2s）；JSON 60.7KB；无写失败、读回校验全过；临时目录已清理 |
| `npm run check` | 见下（提交前最终实测） |

最终 `npm run check` 实测（2026-12-25，改动全部完成后）：

- `npm run lint`：语法检查 **246 个文件，0 个失败**（PASS）
- `npm run test:contracts`：模块契约 **102 通过 / 0 失败 / 0 已知缺口**（PASS）
- `npm run build:check`：构建完整性 **27 通过 / 0 失败**（PASS）
- `npm test`：**23 个测试文件 / 1519 通过 / 0 失败**（PASS；4.7 前基线 22 文件 / 1400 断言；新增 `perfStorage.test.mjs` 119 条，其余 22 个文件原样全绿）
- 其中 `npm run test:storage`：8 个文件（dataStore 91 · dataApi 111 · dataConcurrency 56 · dataDirLock 26 · restoreTransaction 138 · collectionRepository 65 · collectionQuery 71 · perfStorage 119 = **677**）

其它核对：
- 跑完检查 `os.tmpdir()` 无 `mw-perf-storage-*` 残留（测试里也断言了 CLI 结束清理）。
- 正式 JSON 中 `meta.isolated=true`、`meta.gcExposed=true`；三规模 `writeFailures=0`；所有查询/写入读回校验通过（否则脚本直接抛错）。
- **干净导出验证**：`git archive HEAD` 解包到 `os.tmpdir()` 临时目录（不含工作区未跟踪文件）后跑 `npm run check` → lint / contracts / build:check / 23 文件 1519 断言全绿（证明 4 个 runner 脚本已真正入库、干净 clone 可复现；验证后临时目录已删）。
- 未运行浏览器探针（本次无 UI/运行时行为变化，无需）。

---

## 9. 数据安全

- 全部临时数据位于 `os.tmpdir()` 下 `mw-perf-storage-<随机>`；`dataDir` 与 pristine 副本都在其中。
- 清理函数 `safeRemoveTmp` 先校验：解析后的绝对路径必须位于 `os.tmpdir()` 内且目录名以 `mw-perf-storage-` 开头，否则拒绝删除；`--keep-temp` 才保留（排障用，默认关闭）。
- **未读写** 项目 `data/` 与 `.desktop-userdata/`；未启动默认端口（`port: 0` 系统分配）；未访问外网。
- 未修改真实数据或运行期配置；基准脚本没有默认写入仓库内文件（只有显式 `--json` 才写指定路径）。

---

## 10. 已知限制 / 未测

1. **合成数据**：中文长度按真实卡片常见范围模拟（cards 约 763 B/条）；真实数据里 `answer` 最长 2000 字、`keyPoints` 最多 8 条，单条可能更大 → 同样条数下文件更大、写更慢。阈值判断时请同时看「文件体积」这一维度。
2. **只测 cards（主）与 tasks（对照）**；`notes / annotations / reviewLogs / sessions / books` 未单独测。notes 的排序键 `-pinned,-updatedAt,id` 比 cards 的 `-updatedAt,id` 多一个布尔字段，量级应与 cards 同阶；notes 内容可很长，写延迟同样由文件体积决定。
3. **单进程单连接、无并发**：未测并发读写混合、多标签同时写、恢复期间 503 等（这些由 `dataConcurrency` / `restoreTransaction` 等功能测试覆盖，不是性能基准）。
4. **冷查询 = 清空进程内缓存**（`invalidateAll`），不是真的重启进程；不过「仓库冷读 220ms / HTTP 首请求 197ms」与冷查询 189–259ms 一致，可互相印证。
5. **环境依赖**：Windows NTFS + 本机系统盘；换机器、机械盘、杀软实时扫描都会显著改变 fsync/写延迟。Node 26.12.1 实测；Electron 内置 Node 22.21.1 未单独跑（纯 Node 脚本，同机同盘预期一致）。
6. **RSS 波动**：V8 堆扩容与保留页导致峰值 RSS ±20MB 级波动（50k 两次运行 +261.1MB / +267.0MB）；`heapUsed` 更稳定。查询阶段反复 `invalidateAll` 使「查询后」检查点只保留最后查询的集合；JSON 保留全部 11 个检查点。
7. **P95 样本数**：冷 n=3、写 n=5 时 P95 接近最大值；热 n=7。报告同时给中位数与全部原始值。
8. **未测**：备份耗时（§2 阈值表保留待补测）、SQLite `synchronous=FULL/NORMAL` 写延迟（4.7 不引入 SQLite，留待 S1）、并发写吞吐、真实浏览器端到端（HTTP 已覆盖服务端端到端）。

---

## 11. 文档更新 / 下一步

- 已更新：`docs/SQLITE-MIGRATION-DESIGN.md`（阈值回填）、`README.md`、`tools/README.md`、本报告、结果 JSON。
- **未改** `docs/HANDOFF-20261225.md`（仍是 4.6 完成时的交接状态；等用户决定下一步后再按新阶段更新交接/报告）。
- 阶段 4（4.1–4.7）至此全部完成；**下一步二选一，等用户确认后再开始**：
  1. 工程优化任务书 **阶段 5**（`library/study/` 纯函数单测 + 大文件拆分 + 迁移完成标记）；
  2. **图书馆 AI 学习体验重构**（阶段 1 起，按需求文档分小阶段）。

---

## 12. Git

- `51bc847` `fix(phase-0): 补交被 .gitignore 误忽略的 run-tests / check-* 脚本`（顺带修复的既有问题，见 §7.1；5 文件 +737 行）
- 独立提交（只含本轮 4.7 改动）：`perf(phase-4.7): 存储性能基准（1k/10k/50k × 冷热 × 仓库/HTTP）+ SQLite 阈值实测校准`
- 4.7 提交范围：`tools/perf-storage.js`、`tools/perfStorage.test.mjs`、`tools/run-tests.mjs`（+1 行归组）、`package.json`、`docs/perf-storage-20261225.json`、`docs/PHASE-4-7-REPORT-20261225.md`、`docs/SQLITE-MIGRATION-DESIGN.md`、`README.md`、`tools/README.md`。
