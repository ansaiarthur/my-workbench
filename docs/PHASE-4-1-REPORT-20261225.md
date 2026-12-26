# 阶段 4 · 小任务 4.1 报告：CollectionRepository 数据访问边界 + 集合读缓存

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.1（并落地 4.2 的缓存基础，为 4.2/4.3/4.6 铺路）
> 前置：阶段 3 `fcfa510`；本轮仅做拆分后的第 1 个小任务，4.2–4.7 待逐项确认后进行。
> 数据安全：全部测试使用 `os.tmpdir()` 临时目录，未触碰 `data/` 真实数据。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| Repository 边界 | 新增 `collectionRepository.js`：`业务模块 → /api/data/*（dataApi）→ CollectionRepository → JSON 文件`；集合路径映射 `collectionRelPath` 只存在于仓库；dataApi 不再直接读/写集合文件 |
| 读缓存 | 每 dataDir 一个仓库；每次读先 `stat` 取 stamp（`mtimeMs|ctimeMs|size|ino`）：一致 → 直接返回缓存数组（不读盘/不 JSON.parse）；不一致 → 重读 |
| 写后一致 | `mutate()` 在集合写队列内「读 → 改 → 写」；`atomicWrite` 成功后用写后 stamp 更新缓存；**写失败不改缓存**、`writeFailures++`、错误上抛 |
| 外部变更 | 手工编辑 / 外部删除 / 重建 / 恢复 / 回滚 → stamp 变化自动重读（测试覆盖）；恢复/回滚/启动崩溃恢复后再 `invalidateAll()` 兜底 |
| 队列协同 | 同集合 PUT / DELETE / 批量 / 迁移导入 / `replaceAll` 共用同一队列（原阶段 1 语义不变）；`waitForAllWritesIdle()` 供恢复前等待 |
| 生命周期 | server 关闭 → `releaseRepository(DATA_DIR)` 释放缓存；重启首次读重新从盘加载 |
| 新增测试 | `tools/collectionRepository.test.mjs` **65 条**（A 单元 10 组 + B HTTP 集成 7 组） |
| 全量回归 | **16 个文件 / 1057 通过 / 0 失败**（阶段 3 为 15 / 992）；storage 套件 487 条；lint 236 文件、contracts 102、build:check 27 全 PASS |

---

## 2. 修改前的问题

- `dataApi.js` 直接持有集合路径（`collectionPath`）与读写函数（`readCollection`/`writeCollection`），
  每个 GET / `countOnly` / `manifest.counts` 都 `readJson` 整文件并 `JSON.parse`：
  - 首页 `summary()`（`countOnly`）每次全量解析；`manifest` 逐个集合读全量；
  - 同一请求周期内多次读同一集合（分页、下拉、刷新）重复读盘解析；
  - 没有统一的数据访问抽象，将来换 SQLite 需要改 dataApi 各 handler。
- 阶段 1 的写队列在 dataApi 内；读与写没有共享的「缓存失效」概念。

---

## 3. 方案（`collectionRepository.js`）

```
业务模块（assets/js/views/*）
  → Storage API：HTTP /api/data/*（dataApi.js：参数校验、filter/sort/分页、响应形状）
    → CollectionRepository（collectionRepository.js：路径映射、读缓存、队列内读-改-写、统计）
      → JSON 文件（dataStore.readJson / atomicWrite）
```

### 3.1 接口（将来 SQLite Repository 实现同一组方法）

| 方法 | 语义 |
|---|---|
| `read(module, collection)` | 返回当前记录数组（**只读视图**：命中缓存时返回缓存数组本身，调用方不得修改） |
| `count(module, collection)` | 记录数（命中缓存只做一次 stat，不读盘/不解析） |
| `mutate(module, collection, mutator)` | 队列内「读 → 改 → 写」。`mutator(draft)` 收到数组浅拷贝；返回 `{ result, changed?, rows? }`（`changed:false` 不写盘；`rows` 可返回新数组） |
| `replaceAll(module, collection, rows)` | 整集合替换（迁移导入）→ 队列内原子写 + 缓存更新，返回 `{total}` |
| `invalidate(module, collection)` / `invalidateAll()` | 显式失效（恢复 / 回滚 / 启动恢复 / 测试） |
| `waitForIdle()` | 等该仓库写队列清空 |
| `stats()` | `{ loads, hits, misses, writes, writeFailures, invalidations, cached, queued, active }` |

`collectionRelPath(module, collection)`：`library → library/collections/<col>.json`；`notes/tasks → <module>/<col>.json`（唯一一份映射）。

### 3.2 缓存与一致性

- **key**：`<module>/<collection>`，按 dataDir 隔离（`repositories: Map<resolvedDataDir, repo>`）。
- **stamp**：`stat` 的 `mtimeMs|ctimeMs|size|ino`；原子写 rename 会换 ino/mtime/ctime，外部就地编辑会变 mtime/size/ctime。
- **读**：`stat` → 与缓存 stamp 相同 → 命中（`hits++`，不读盘）；不同 → `readJson`（`misses++`）→ 校验数组 → 更新缓存。
  - 文件不存在 → `[]`（stamp=null，不调用 readJson）；之后文件出现（stamp 变化）→ 自动重读。
  - 文件存在但非数组 → 抛 `COLLECTION_CORRUPT`（status 500），不缓存空数组、不静默覆盖（沿用旧语义）。
- **写**：`mutate` 的 mutator 拿 `current.slice()`（浅拷贝）→ 修改 draft → `atomicWrite` 成功 → `stat` 取真实 stamp → 缓存替换为 `nextRows`；
  失败 → `writeFailures++` → 缓存保持旧数组 → 抛错（**绝不把未落盘数据当已保存返回**）。
- **失效**：平时靠 stamp 变化；恢复（目录切换 / 回滚）、启动崩溃恢复后 `dataApi.invalidateAllCollectionCaches()` 显式作废（兜底同毫秒同大小极端巧合）。
- **队列**：仓库持有自己的 `createWriteQueue()`（key = `collection:<module>/<collection>`）；manifest 迁移日志仍用 dataApi 的独立队列（`file:manifest.json`）。
  `handleRestore` 关闸后 `waitForAllWritesIdle()` = 等 manifest 队列 + 所有仓库队列空闲。
- **生命周期**：`server.close` → `dataApi.releaseRepository(DATA_DIR)`；下次 `startServer` 新建仓库（首次读从盘加载）。

### 3.3 dataApi 改动

| 位置 | 改动 |
|---|---|
| `collectCounts` | `repo.count()`（manifest.counts / migration verify 走缓存） |
| GET 集合 | `repo.read()`（filter/sort/分页逻辑不变，仍生成新数组，不改缓存） |
| PUT | `repo.mutate(rows => { upsert; return {result:{ok,item}} })` |
| DELETE | `repo.mutate(rows => { …; 不存在 → {changed:false,result:{ok,deleted:false}}; 存在 → {rows:next,result:{ok,deleted:true}} })` |
| batch | `repo.mutate(rows => { applyBatchOps; return {result:{ok,applied,total,counts}} })` |
| migration import | `repo.replaceAll(...)` 后 `logMigration(...)` |
| restore | `waitForAllWritesIdle()`；`performRestore` 外层 `finally { invalidateAllCollectionCaches(); }` |
| 导出 | 新增 `invalidateAllCollectionCaches`、`releaseRepository` |

`server.js`：`dataReady` 的崩溃恢复之后调用 `invalidateAllCollectionCaches()`；`server.on('close')` 调 `releaseRepository(DATA_DIR)`。

---

## 4. 测试（`tools/collectionRepository.test.mjs`，65 条）

| 组 | 断言 |
|---|---|
| A1 路径映射 | library / notes / tasks 三个映射 |
| A2 空集合 + 缓存 | 缺文件 → `[]`（不读盘）；两次重复读命中缓存（`readJson` 0 次）；返回同一数组；hits/misses 计数 |
| A3 mutate | 写后读可见、不再读盘（缓存已由写更新）、writes 计数 |
| A4 外部变更 | 外部写文件 → 读到新内容且只重读一次；外部删除 → `[]`；重建 → 读到新内容；共 2 次读盘 |
| A5 写失败不污染 | 注入 `atomicWrite` 抛错 → mutate 抛错；缓存仍旧值（长度/内容）；`writeFailures=1`；writes 不增；同仓库下一次写成功并更新缓存 |
| A6 changed:false / replaceAll | 不写盘、不增 writes；replaceAll 1 次原子写、返回 total、读新数组 |
| A7 并发 mutate | 20 个并发 push → 20 条全在（不丢）；waitForIdle 后 queued/active 为 0 |
| A8 损坏文件 | 非数组 → `COLLECTION_CORRUPT`；再次读仍报错（没缓存空数组）；修复后可读 |
| A9 invalidate / count | invalidate 后重读；count 命中缓存不读盘；invalidateAll 后重读 |
| A10 dataDir 隔离 | 两个仓库同名集合互不串数据 |
| B1 HTTP 缓存命中 | PUT 种子后：连续 GET、`?ids=`、`?countOnly=1` → `readJson` 0 次，结果正确 |
| B2 HTTP 写后可见 | PUT → GET 新值、`readJson` 0 次 |
| B3 批量/迁移一致 | batch 后 GET 立即反映（删/改/增）；migration import 后 GET 反映；`manifest.counts` 一致 |
| B4 外部改文件 | HTTP GET 自动发现新内容（不返回旧缓存），total 同步 |
| B5 HTTP 写失败 | 注入 atomicWrite 异常 → PUT 500；GET 仍旧值；下一次 PUT 200；GET 新值（含旧数据） |
| B6 恢复失效 | 恢复（目录切换）后 GET 返回恢复的数据（缓存未陈旧） |
| B7 关闭/重启 | close 释放仓库；重启首次 GET 从盘加载（`readJson` ≥1）并返回正确数据 |

**全量**：`npm run check` → lint 236 文件 0 失败；contracts 102 通过；build:check 27 通过；**16 文件 / 1057 通过 / 0 失败**。
原有 5 个 storage 测试（dataStore 91 / dataApi 111 / dataConcurrency 56 / dataDirLock 26 / restoreTransaction 138）**未改动、全部通过**。

---

## 5. 行为变化 / 兼容性

1. GET 集合、`countOnly`、`manifest.counts` 现在可能由缓存提供 —— 返回值与读盘结果一致（stamp 校验 + 写后更新 + 恢复失效）；外部修改会自动发现。
2. 读缓存是**进程内**的（单写者锁保证同一 dataDir 只有一个 server 进程）；多进程/多机不适用。
3. `read()` 返回缓存数组本身：dataApi 的 GET 路径只做 `filter/slice/sort` 新数组操作，不修改它；后续新增 handler 必须遵守「只读视图」约定。
4. 写入失败行为不变（500 + 原数据保留）；新增 `writeFailures` 统计（仅仓库内部观测）。
5. 无数据格式变化、无迁移、无 API 形状变化。
6. 新增 `invalidateAllCollectionCaches` / `releaseRepository` 两个 dataApi 导出（内部使用）。

---

## 6. 已知限制 / 后续任务

1. **filter/sort/分页仍是线性扫描 + 全量排序**（缓存减少了读盘/解析，但未建索引）→ **4.2**。
2. 前端批量操作仍是多次 PUT/DELETE（服务端 batch 接口已就绪）→ **4.3**。
3. 缓存失效事件仍分散在各模块（`wb:data-restored` 等）→ **4.4 CacheRegistry**。
4. 设置写透无版本比对 → **4.5**。
5. 仓库缓存无容量上限（按需加载已访问集合，个人数据规模下可接受；阶段 4.2 评估是否按查询加索引结构）。
6. `read()` 返回的数组若被调用方误改会污染缓存 —— 目前 dataApi 无此问题，已在注释与测试中固定约定；如需更强隔离可改为深拷贝（性能取舍，未做）。
7. 本任务未引入 SQLite（按任务书：只做准备，设计文档在 4.6）。

---

## 7. Git

- 独立提交：`feat(phase-4.1): CollectionRepository 数据访问边界 + 集合读缓存`（紧随阶段 3 `fcfa510`）。
