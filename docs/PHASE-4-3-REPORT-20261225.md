# 阶段 4 · 小任务 4.3 报告：批量接口前端接入（避免多次 PUT/DELETE）

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.2 第 1–4 条（批量新增/更新/删除接口，避免通过多次 PUT 实现批量修改）
> 前置：4.2 `171ffa4`；本轮仅做拆分后的第 3 个小任务，4.4–4.7 待逐项确认。
> 数据安全：测试全部使用内存假后端 + 假 fetch，不访问网络、不触碰 `data/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 服务端 | **无需改动**——阶段 1 已交付 `POST /api/data/:module/:collection/batch`（put / patch / delete，整批一次读一次原子写，失败整批不落盘） |
| 图书馆 · 批量改状态 | `storage.setCardsState(ids, state)`：旧「`?ids=` GET + 逐条 PUT」→ **1 次 GET + 1 次 `POST /batch`（只 `patch {state}`）**；85 张卡：88 请求 → 4 请求（3 GET 分段 + 1 POST），PUT 85 → 0 |
| 图书馆 · 批量新增卡片 | 新增 `storage.putCards(recs)`：**1 次 `POST /batch`（put）** 代替逐张 PUT；`reader.js` 生成卡片已改用它 |
| 随手记 · 手动排序 | `reorder` / `ensureOrder`：**1 次 `POST /batch`（patch `{order}`）** 代替 N 次 `saveNote`（PUT） |
| 随手记 · 清空回收站 | `purgeAll`：**1 次 `POST /batch`（delete）** 代替 N 次 DELETE |
| 随手记 · 导入 JSON | `importJSON`：每 500 条 1 个 batch（put）；1201 条 = **3 次请求**（旧 1201 次 PUT） |
| 任务管理 | `taskStore.replaceAll` 原本就是单次 `POST /api/data/migration/import`（替换语义）——已核对，无需改 |
| IndexedDB 回滚路径 | 行为不变（`setCardsStateBulk` 原样；`putCards` 逐条 `put`；noteStore 逐条 `saveNote`） |
| 新增测试 | `tools/batchClient.test.mjs` **70 条**（内存假后端 + 请求计数 + 结果语义断言） |
| 全量回归 | **18 个文件 / 1198 通过 / 0 失败**（4.2 为 17 / 1128）；lint 239 文件、contracts 102、build:check 27 全 PASS |

---

## 2. 修改前的问题

| 位置 | 旧实现 | 问题 |
|---|---|---|
| `storage.js` → `ServerAdapter.setCardsState` | `byIds('cards', list)` 取完整记录 → `for (const rec of rows) await putCol('cards', {...rec, state})` | N 张卡 = N 次 PUT，每次全量重写 `cards.json`（N 次读-改-写 + N 次 JSON 序列化）；中途失败留下「改了一半」的状态 |
| `reader.js` 生成卡片 | `for (const c of cards) await storage.putCard(c)` | 一次生成 3–5 张 → 3–5 次 PUT（各自重写整个集合） |
| `noteStore.js` → `reorder` / `ensureOrder` | `for (const n of writes) await active.saveNote(n)` | 拖拽一次可能改多张 → 多次 PUT；`ensureOrder` 首次拖拽可能改全部 → N 次 PUT |
| `noteStore.js` → `purgeAll` | `for (const n of rows) await active.deleteNote(n.id)` | 回收站 N 条 → N 次 DELETE，每次整文件读-改-写 |
| `noteStore.js` → `importJSON` | `for (const raw of data.notes) await active.saveNote(rec)` | 导入 1000 条 → 1000 次 PUT |

（阶段 1 已新增 `/batch` 接口，但前端未接入；4.2 查询侧优化完毕，写侧仍逐条。）

---

## 3. 改动内容

### 3.1 `assets/js/lib/storage.js`

**新增 `putCards(recs)`（两个适配器）**
- IndexedDBAdapter：`for (const rec of list) await put('cards', rec); return list.length;`
- ServerAdapter：`POST /api/data/library/cards/batch`，`ops = list.map(record => ({op:'put', record}))`，返回写入数量。
- `storage` 门面按 `IndexedDBAdapter` 方法名自动生成 → 自动暴露 `putCards`。

**重写 `ServerAdapter.setCardsState(ids, state)`**

```js
const list = dedupe(ids);
if (!list.length) return { updated: 0 };
const rows = await byIds('cards', list);           // 1 次（或每 40 个一段）GET ?ids=
if (!rows.length) return { updated: 0 };
await request('POST', colUrl('cards', '/batch'), {
  ops: rows.map(rec => ({ op: 'patch', id: rec.id, patch: { state } }))
});
return { updated: rows.length };
```

- **只 patch `state`**：服务端合并 `{...rows[idx], ...patch, id}` → `due/interval/ease/reps/lapses` 等 SM-2 调度字段原样保留（不会像整条 PUT 漏字段那样被洗掉）。
- **不存在的 id 跳过**：只对 GET 到的记录发 patch（与旧行为一致：脏 id 不让整批失败）。
- **整批原子**：一次 atomicWrite；旧实现逐条 PUT 中途失败会半改，新实现整批成功或整批不写。
- 空 ids / 全 null / 全部不存在 → 0 写请求（不 POST batch）。

### 3.2 `assets/js/views/library/reader.js`

`generateCards()`：`for (const c of cards) await storage.putCard(c)` → `await storage.putCards(cards)`（1 次 batch put）。

### 3.3 `assets/js/lib/noteStore.js`

- 新增 `ServerAdapter.batchOps(ops)`：`POST /api/data/notes/notes/batch`。
- 门面 `reorder` / `ensureOrder` / `purgeAll` / `importJSON`：先 `const a = await pickAdapter()`；
  `a.name === 'server' && typeof a.batchOps === 'function'` → 走 batch；否则按原逻辑逐条 `saveNote`/`deleteNote`（IDB 路径不变）。
- `reorder`：`writes` 仍是「order 变了的那些」→ batch `patch {order}`（常见只动 1–2 条）；无改动 → 不写库。
- `ensureOrder`：按当前显示顺序给缺失 `order` 的便签编号 → batch `patch {order}`。
- `purgeAll`：`filterTrash(listNotes())` → batch `delete` 这些 id；空回收站 → 不写库。
- `importJSON`：先 `normalizeNote` 收口（保持原有字段归一化），无 id 跳过；服务端模式每 **500** 条一个 batch `put`（单批上限 5000，500 兼顾请求体大小）；IDB 模式逐条 `saveNote`。

### 3.4 `assets/js/views/tasks/taskStore.js`

**未改**：`replaceAll` 已经使用 `POST /api/data/migration/import`（整集合替换语义，一次请求）；`saveTask` / `deleteTask` 为单条操作，保持 PUT/DELETE。测试中固定了「replaceAll 只发 1 次 migration/import，无 PUT/DELETE」。

---

## 4. 新增测试 `tools/batchClient.test.mjs`（70 条）

在 Node 里加载**真实**浏览器模块（`storage.js` / `noteStore.js` / `taskStore.js`）；`document/localStorage/location/window/fetch` 用最小替身；fetch 指向「内存假后端」：
记录每次 `{method, path, query, body}` 并真实应用 batch ops（put / patch / delete），所以既断言**请求次数**也断言**最终数据**。

| 组 | 断言 |
|---|---|
| **1. setCardsState** | 3 个 id（含不存在）：`{updated:2}`；请求恰为 `[GET cards?ids=…, POST cards/batch]`，无 PUT/DELETE；ops 只含 `{op:'patch',id,patch:{state}}`；c1/c2 的 `ease/interval/due/reps/lapses` 原样保留；不存在的 c3 未被创建；空/null → 0 请求；重复 id 去重（GET ids 2 个、ops 2 条）；全部不存在 → 只 1 次 GET、`updated 0`；**85 张**：0 PUT（旧 85）、1 POST batch、3 段 GET、总请求 4（旧 88）、ops 85 条、state 改 & due 保留；batch 500 → 抛错且状态未变 |
| **2. putCards** | 3 张卡 → 返回 3；仅 1 次 `POST cards/batch`；ops 全 `put` 且 record 完整；假后端 3 张；空数组 → 0 且无请求；门面暴露 `putCards` |
| **3. noteStore** | `reorder(['n2','n1','n3'])` → 2 改动；`[GET notes, POST notes/batch]`；ops 只含 order 变了的 2 条 `patch {order}`；order 更新、其它字段不变；同顺序 → 0 改动且不写库（仅 1 GET）。`ensureOrder`：a(MAX)→0、b(5)不动、c(undefined)→2；1 GET + 1 POST batch。`purgeAll`：2 条回收站 → 1 GET + 1 POST batch delete，无 DELETE 请求，正常便签保留；空回收站 → 不写库。`importJSON`：3 条（1 条无 id）→ 返回 2、1 POST batch put、归一化字段正确（tags/pinned/recycledAt/order）；**1201 条 → 3 个 batch（500/500/201）、0 PUT、全部入库**；非法 JSON / 非随手记备份 → 抛错且 0 请求 |
| **4. taskStore** | `replaceAll` → 只 1 次 `POST migration/import`、无 PUT/DELETE；替换后只剩新任务；归一化（done=false、createdAt 为 ISO 字符串、priority 默认 'normal'） |
| **5. 接线检查** | `reader.js` 使用 `storage.putCards(cards)` 且不再有逐张 `putCard` 循环；`review.js` 批量暂停/恢复仍走 `storage.setCardsState`（≥2 处） |

**全量**：`npm run check` → lint 239 文件 0 失败；contracts 102；build:check 27；**18 文件 / 1198 通过 / 0 失败**（新增 `client` 套件 70 条；原 17 文件 1128 条未改动全部通过）。

---

## 5. 行为变化 / 兼容性

1. **请求数**：批量操作从 N 次 PUT/DELETE 降为 1 次 `/batch`（`setCardsState` 为 1 次 GET + 1 次 batch；`importJSON` 每 500 条一批）。
2. **原子性增强**：`setCardsState`、`reorder`、`ensureOrder`、`purgeAll`、单批 `importJSON` 从「逐条写、中途可能半改」变为「整批一次原子写」。
3. `setCardsState` 返回值 `{updated}` 不变（仍为实际更新的记录数）；不存在的 id 仍跳过。
4. `putCards` 为**新增**方法（返回写入数量）；旧 `putCard` 保留。
5. `noteStore.importJSON` 返回值不变（成功导入条数）；字段归一化仍走 `normalizeNote`。
6. 边界差异（记录在案）：
   - `reorder`/`ensureOrder` 现在只 `patch {order}`：若某便签在「列表拉取 → 提交」之间被别的窗口删掉，服务端 patch 返回 404 → 整批失败并抛错（旧实现 `saveNote` 是 upsert，会把那条重新创建）。正常单用户场景窗口极小；失败时不会半改。
   - `importJSON` 多批之间非原子（第 2 批失败时第 1 批已落盘）——与旧实现「逐条导入、中途失败前已写入的保留」性质相同，未变差。
7. 无数据格式变化、无新 API、无服务端改动、无 IndexedDB 路径改动。

---

## 6. 已知限制 / 后续任务

1. 4.4 `CacheRegistry` 统一失效事件、4.5 设置同步多标签脏写检测、4.6 SQLite 升级设计、4.7 完整性能基准（1k/10k/50k，含 HTTP、单条/批量修改、内存）仍待做。
2. 浏览器端探针（`_probe58/75/80` 等）本环境无法运行（需 Edge + server）；改动的是 store 写路径，已在 Node 用真实模块 + 假后端覆盖，建议 Windows 本地跑相关探针确认。
3. `setCardsState` 仍先 GET 完整记录（拿到存在的 id 与 `updated` 计数）——若将来想再省掉这次 GET，可给服务端 batch 加 `optional` patch 语义；当前 2 次请求已足够。
4. `taskStore` 没有多选批量写操作（仅 replaceAll 整体替换），故本轮无 task 侧批量改动。
5. `reader.js` 的 `putCards` 批量写与 `recordCardsGenerated` 顺序保持不变（先写后计数）。

---

## 7. Git

- 独立提交：`feat(phase-4.3): 前端批量写入接入 /batch（setCardsState / putCards / noteStore 批量）`
