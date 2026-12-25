# 阶段 4 · 小任务 4.2 报告：查询优化（id 索引 / 等值索引 / 筛选排序结果缓存 / 分页）

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.2 第 9/10/11 条
> 前置：4.1 `451d789`；本轮仅做拆分后的第 2 个小任务，4.3–4.7 待逐项确认。
> 数据安全：全部测试与基准使用 `os.tmpdir()` 临时目录，未触碰 `data/` 真实数据。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 查询解析独立 | 新增 `collectionQuery.js`：`parseFilterString` / `parseSortString` / `parseOffsetLimit` / `parseCollectionQuery` / `recordTime` / `matchCondition` / `compareBySpecs`（复用 `Intl.Collator('zh-CN')`）——语义与原 dataApi 内联实现逐条一致 |
| 查询执行下移到仓库 | `CollectionRepository.query(module, collection, parsed)`；dataApi 的 GET 只做「解析参数 → repo.query → send」，filter 格式错误仍 400、响应形状不变 |
| 索引 / 缓存（挂当前 rows 快照） | `idMap`（`?ids=` O(k)，重复 id 时退回线性保证等价）· 字段等值索引（`=` 条件，≤16 字段，懒建）· 筛选结果缓存（≤32 条）· 排序顺序缓存（≤16 条）· `allIndices` 懒建 |
| 失效一致性 | 写成功 → 换新快照（索引/查询缓存全自动作废）；外部改文件 → stat stamp 变化重读；恢复/回滚 → invalidateAll（4.1 已接） |
| 对拍 | **500 组随机查询**（普通 80 行数据 250 组 + 怪异数据 250 组：null 行 / 重复 id / 缺 id / 原始值行 / 类型混杂）与旧实现**逐字节一致** |
| 微基准（20k cards，2.8MB JSON） | 旧路径 17–87 ms/次 → 新实现**热查询 0.13–0.19 ms/次**（约 100–600×）；冷首查 22–75 ms（比旧略慢，多建索引/校验） |
| 新增测试 | `tools/collectionQuery.test.mjs` **71 条断言**（含 500 组对拍查询） |
| 全量回归 | **17 个文件 / 1128 通过 / 0 失败**（4.1 为 16 / 1057）；storage 套件 558 条；lint 238 文件、contracts 102、build:check 27 全 PASS |

---

## 2. 修改前的问题

- GET 每个请求都：`readJson` 整文件 + `JSON.parse` → `ids` 线性 filter → `filter` 线性扫 → `sort` 每次 `slice().sort()` 全量排序（`localeCompare` 每次比较）→ 分页 slice。
- 分页翻页（`offset=0,1000,2000…`）每页都重新全量排序；`?ids=`（按 id 取 1 条/40 条）扫全表；重复 `countOnly` 每次重新过滤。
- 没有 id 索引 / 字段索引 / 排序缓存；排序比较器每次调用 `String.localeCompare`（内部重新构造 collator）。

---

## 3. 方案

### 3.1 `collectionQuery.js`（纯函数）

- 解析：`ids`（去重/去空，保留原始 rows 顺序）、`since`、`filter`（`k:v`，`<= >= < >` 前缀）、`sort`（`-field`）、`limit` 夹取 `1..1000`（默认 200）、`offset ≥ 0`（默认 0）、`countOnly`。
- 求值：`matchCondition`（`=` 规则：boolean/number → `String(actual)`；其余 `String(actual ?? '')`；范围：`Number()` 均有限才比较）、`compareBySpecs`（布尔→1/0、null→''、双 number 数值比否则 `Intl.Collator('zh-CN').compare`、`-` 降序）、`recordTime`（updatedAt/ts/startedAt/addedAt/createdAt/doneAt 首个有值者）。
- 与旧实现逐条对齐；`Intl.Collator` 默认选项与 `String.prototype.localeCompare(s, 'zh-CN')` 等价（对拍验证）。

### 3.2 `repository.query()` 的辅助结构（全部挂在当前快照的 `entry.idx` 上）

| 结构 | 作用 | 何时建 / 上限 |
|---|---|---|
| `idMap: Map<idString, 首个下标>` + `idDup` | `?ids=` 直接取下标、升序还原 rows 顺序 → O(k)；发现重复 id 时 `idDup=true` 退回线性过滤（与旧 `filter` 等价） | 首次 ids 查询懒建；随快照生灭 |
| `valueIndexes: Map<字段, Map<值字符串, 下标[]>>` | 等值条件（`=`）候选集：挑桶最小的等值条件作为起点，再对其余条件逐一校验。服务 `done:false`、`recycledAt:`、`pinned:true`、`state:review`、`bookId:b1` 等热查询 | 按字段懒建；最多 16 个字段（超限淘汰最旧，防任意字段名撑爆内存） |
| `baseCache: Map<baseKey, 下标[]>` | 筛选结果（升序下标）缓存：`baseKey = ids(去重排序)+since+filter` → 重复 `countOnly` / 相同筛选的分页请求 O(1) | 每集合最多 32 条（超限淘汰最旧） |
| `sortCache: Map<baseKey\|sortKey, 下标[]>` | 排序后的下标顺序缓存 → 翻页不再重排（稳定排序保序：平局按原下标升序） | 每集合最多 16 条 |
| `allIndices` | 无筛选但排序时的 `[0..n-1]` | 懒建 |

- 范围谓词（`due:<=now` 等）与 `since`：无等值条件时仍线性扫描**内存中的缓存数组**（不读盘、不解析）。
- 一致性：`persist()` 成功 → `cache.set(key, {rows, stamp, idx: newIndexState()})` → 所有索引/缓存自动作废；写失败不动缓存；外部改文件 → stamp 变化 → 重读 → 新 `idx`。
- 观测：`stats()` 新增 `queries / queryHits / sortHits / eqIndexBuilds / idIndexHits / queryCacheEntries / sortCacheEntries / eqIndexFields`。

### 3.3 dataApi 改动

- GET 集合：`parseCollectionQuery(query 参数)`（错误 → `HttpError(400)`）→ `repositoryFor(ctx.dataDir).query(module, collection, parsed)` → `ctx.send(200, result)`。
- 删除 dataApi 内联的 filter/sort/分页逻辑及 `parseOffsetLimit`/`recordTime`（迁到 collectionQuery.js）。
- 其余路由（PUT/DELETE/batch/migration/manifest/restore）未改。

---

## 4. 测试（`tools/collectionQuery.test.mjs`，71 条断言 + 500 组对拍）

| 节 | 内容 |
|---|---|
| 1 解析单测 | filter 单/多条件、比较符、空值 `recycledAt:`、格式错误抛错；sort 解析；offset/limit 默认值与夹取（0/负数/非数字/超上限）；`parseCollectionQuery` ids 去重去空、countOnly、since；`recordTime` 优先级/数字转字符串/空 |
| 2 随机对拍 | 参考实现 = 旧 dataApi 内联逻辑逐行复刻（`readJson` 之后的 filter/sort/分页全部原样）；确定性随机（mulberry32）生成 250 组/数据集：随机 ids（含不存在/重复）、since、1–3 个 filter 条件（字段×5 种 op×22 个值，含空值/布尔/数字/中文/日期/错误类型）、1–3 个 sort（含 `-`、不存在字段）、随机 limit/offset（含 0/-5/abc/2000）、countOnly。**2 组数据集共 500 组全部逐字节一致**（普通 80 行 + 怪异数据：null 行、重复 id、缺 id、原始值行、类型混杂） |
| 3 索引与缓存 | ids 走 id 索引（`idIndexHits` 增加）、结果按 rows 原顺序（与 ids 书写顺序无关）；等值条件建索引；重复查询/换页命中筛选缓存与排序缓存；分页拼接（7 条/页）== 全量排序；写入后筛选/排序反映新数据且 `queryHits` 不再增长（新快照）；外部改文件后查询反映新内容；40 个 filter → 筛选缓存 ≤32；25 个 sort → 排序缓存 ≤16；20 个字段等值查询 → 等值索引字段 ≤16 |
| 4 HTTP 集成 | 120 行种子，13 种 query string（默认分页/limit+offset/夹取/非法 limit/ids 逆序/since/filter 等值/数值范围/filter+sort+分页/中文+布尔+数字排序/countOnly+filter/countOnly 无筛选/综合）与参考实现一致；响应形状 `{items,total,offset,limit}` / `{total}`；非法 filter → 400 且文案不变；写后 HTTP 查询立即反映（负 due 新记录排序首位、pinned 列表含新记录、countOnly 计数 +1） |

**全量**：`npm run check` → lint 238 文件 0 失败；contracts 102；build:check 27；**17 文件 / 1128 通过 / 0 失败**。
原有 6 个 storage 测试文件（含 4.1 的 65 条）未改动全部通过。

---

## 5. 微基准（临时脚本，非 CI 断言）

环境：Windows · Node v26.12.1 · 同一进程内直接调用（无 HTTP）；数据集 20,000 条 cards（2.83MB JSON）；
旧路径 = `readFileSync + JSON.parse + 旧内联 filter/sort/slice`（每次请求重新读盘解析），取 5 次中位数；
新冷 = `repo.invalidateAll()` 后首次 `repo.query()`（stat + 读盘解析 + 建索引/缓存）；新热 = 相同查询重复 10 次取末次。结果与旧实现 `same:true`。

| 查询 | 旧路径中位数 | 新实现（冷首查） | 新实现（热查询） |
|---|---:|---:|---:|
| `filter=due:<=500&limit=1000` | 17.68 ms | 22.72 ms | **0.16 ms** |
| `sort=-pinned,-updatedAt,id&limit=100`（第 1 页） | 85.75 ms | 75.37 ms | **0.19 ms** |
| 同上 `offset=1000`（第 2 页） | 87.41 ms | 73.25 ms | **0.14 ms** |
| `ids=40`（随机 40 个 id） | 21.06 ms | 28.43 ms | **0.13 ms** |
| `countOnly=1&filter=done:false` | 17.32 ms | 26.13 ms | **0.16 ms** |
| `filter=state:review&sort=-updatedAt&limit=50` | 27.93 ms | 37.76 ms | **0.13 ms** |

结论与口径说明：
- **热查询（重复查询 / 翻页 / 重复 countOnly）收益最大**：约 100–600×；排序类从 ~86ms → 0.2ms。
- **冷首查略慢于旧路径**（+5–10ms）：多做了 stat 校验、路径安全检查与索引/缓存构建；之后同快照的查询都走缓存。
- 这是阶段 4.2 的「微基准」（验证优化方向），完整 1k/10k/50k 基准（含 HTTP、内存、文件体积、单条/批量修改）在 4.7 交付。
- 单机、内存中数据、无并发干扰；不同机器/数据分布会有差异，但量级结论一致。

---

## 6. 行为变化 / 兼容性

1. GET 集合的返回结果与旧实现**完全一致**（500 组随机对拍 + 原有 dataApi 测试 + 13 种 HTTP 用例）；响应形状不变。
2. `filter` 格式错误仍是 400（文案 `filter 格式应为 字段:值 —— …` 不变）。
3. 排序比较器改用共享 `Intl.Collator('zh-CN')`（与 `localeCompare(..., 'zh-CN')` 默认参数等价，已对拍）。
4. 内存：每个已访问集合的当前快照 + 懒建索引/有界查询缓存（≤32 筛选 + ≤16 排序 + ≤16 字段索引）。写成功或外部改动换新快照后旧结构随 GC 释放。
5. 无数据格式变化、无迁移、无新 API。

---

## 7. 已知限制 / 后续任务

1. **范围谓词（`due:<=now`、`since`）仍是线性扫描**（内存数组，无读盘/解析）；未建数值范围索引（如排序树）——个人规模 + 20k 下 ~10ms 内可接受；4.7 基准若显示瓶颈再考虑。
2. 单条 PUT/DELETE/batch 的按 id 查找仍 `findIndex` 线性（4.1 未改；单条修改耗时由 `JSON.stringify` 全量写主导，索引收益有限；4.7 会量化）。
3. `?ids=` 使用 `idMap` 的前提是 rows 内 id 唯一；发现重复 id 自动退回线性（保持与旧实现完全等价）。
4. 查询缓存按「集合快照」生效：任一写入（哪怕只改一条）都会换快照 → 该集合全部查询缓存失效（下次重建）。写多读少场景收益下降；个人使用读远多于写，可接受。
5. 未做 HTTP 层的 gzip/压缩响应等（不属于本任务）。
6. 前端批量接入（4.3）、CacheRegistry（4.4）、设置脏写（4.5）、SQLite 设计（4.6）、完整性能基准（4.7）仍待做。

---

## 8. Git

- 独立提交：`feat(phase-4.2): 查询引擎 + id/等值索引 + 筛选/排序缓存（500 组随机对拍一致）`
