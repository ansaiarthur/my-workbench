# 阶段 4 · 小任务 4.4 报告：`CacheRegistry` 统一缓存失效入口

> 日期：2026-12-25
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 4 · 任务 4.2 第 7 条「统一 CacheRegistry 失效入口」
> 前置：4.3 `b484215`；本轮仅做拆分后的第 4 个小任务，4.5–4.7 待逐项确认。
> 数据安全：测试使用假 window / 假后端与叶子依赖替身，不访问网络、不触碰 `data/`。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 新增 `assets/js/lib/cacheRegistry.js` | 事件常量 `CACHE_EVENTS`；`registerCache(name, {events, invalidate})`、`unregisterCache`、`invalidateEvent(name, detail)`、`invalidate(name)`、`invalidateAll()`、`attach(win)` / `detach()`、`listCaches()`、`registryStats()`、`resetRegistry()` |
| 统一监听 | 每个事件名只挂 **1 个** window 监听（原来分散在 4 个模块共 5 个监听）；按事件过滤、`detail` 透传；`attach` 幂等；浏览器 import 自动 attach，Node 测试可注入假 window |
| 错误隔离 | 单个缓存 `invalidate` 抛错不影响其它缓存（`console.warn` + `stats.errors++`） |
| 已迁移的缓存（5 个登记点） | `library.search.chunks`（search.js）· `library.annotations` / `library.books`（state.js）· `library.stats`（stats.js）· `library.review.state`（review.js） |
| 保留的显式局部失效 | 写入后仍各自删对应项：`invalidateChunks(bookId)`、`saveAnnotation`/`deleteAnnotation`、`saveBook`/`removeBook`、`resetStatsCache()`（导出保留）——与 registry 互补 |
| 保留的 UI 监听 | `review.js` 的 `wb:data-restored` 视图重载（`reloadCurrent()`）仍由 review 自己监听——这是**视图刷新**不是缓存失效；静态扫描只允许这一处 |
| 新增测试 | `tools/cacheRegistry.test.mjs` **60 条**（registry 单测 + 静态扫描）+ `tools/cacheRegistryWiring.test.mjs` **36 条**（真实模块接线 + 失效行为） |
| 全量回归 | **20 个文件 / 1294 通过 / 0 失败**（4.3 为 18 / 1198）；lint 242 文件、contracts 102、build:check 27 全 PASS |

---

## 2. 修改前的问题

失效订阅散落在 4 个模块（5 处 `addEventListener`）：

| 文件 | 监听 | 失效动作 |
|---|---|---|
| `search.js` | `wb:data-restored` | `chunkCache.clear()` |
| `search.js` | `wb:chunks-changed` | 有 `detail.bookId` 时 `chunkCache.delete(id)`（无 detail 不删） |
| `state.js` | `wb:data-restored` | `annCache.clear()` + `invalidateBooksCache()` |
| `stats.js` | `wb:data-restored` | `resetStatsCache` |
| `review.js` | `wb:data-restored` | 重置复习队列/列表状态 + 视图重载 |

风险：
- 新增缓存（如 4.1/4.2 之后）若忘记订阅 → 备份恢复/索引重建后读到旧缓存；
- 没有地方能列出「哪些缓存、订阅了哪些事件」；排查时靠 grep；
- 每加一个缓存就多一个 window 监听；一个缓存的异常会中断同一事件上后续监听器的执行（DOM 事件处理器抛错不影响同事件其它监听，但行为不可控、无统计）；
- 无法在非 DOM 环境（Node 测试）或代码里直接触发失效并断言。

---

## 3. 方案

### 3.1 `cacheRegistry.js` API

```js
import { registerCache, CACHE_EVENTS } from '../../lib/cacheRegistry.js';

registerCache('library.search.chunks', {
  events: [CACHE_EVENTS.DATA_RESTORED, CACHE_EVENTS.CHUNKS_CHANGED],
  invalidate: ({ event, detail }) => {
    if (event === CACHE_EVENTS.DATA_RESTORED) { chunkCache.clear(); return; }
    const id = detail && detail.bookId;
    if (id) chunkCache.delete(id);
  }
});
```

| API | 说明 |
|---|---|
| `CACHE_EVENTS` | `DATA_RESTORED: 'wb:data-restored'`、`CHUNKS_CHANGED: 'wb:chunks-changed'`、`CARDS_CHANGED: 'wb:cards-changed'` |
| `registerCache(name, {events, invalidate})` | 校验参数（非法抛 TypeError）；同名重登记 = 替换（不会重复调用）；返回注销函数（只删自己这次登记） |
| `unregisterCache(name)` | 按名字注销 |
| `invalidateEvent(eventName, detail)` | 调用所有订阅该事件的缓存，`invalidate({event: eventName, detail})`；返回命中数；记录 `stats.events[eventName]` |
| `invalidate(name, detail)` | 只调用指定缓存，`ctx = {event: null, detail}`；返回 bool |
| `invalidateAll(detail)` | 全部缓存，`event: null` |
| `attach(win = window)` / `detach()` | 给所有已知事件名 + 已登记事件名各挂 1 个监听（幂等）；`detach` 移除；import 时若 `window.addEventListener` 存在自动 attach |
| `listCaches()` | `[{name, events}]`（诊断/测试） |
| `registryStats()` | `{registrations, invalidations, errors, events:{...}, attached, cacheCount}` |
| `resetRegistry()` | 仅测试：清空 + detach |

设计要点：
- 每个事件名只有一个监听器 → `invalidateEvent` 内逐个 `try/catch`，一个缓存抛错不影响其它缓存，`errors++` 并 warn。
- `attach` 之后新登记的自定义事件也会自动 `bindEvent`；`CACHE_EVENTS` 三个事件即使当前无订阅也会绑定（统一入口 + 统计；`cards-changed` 目前 0 订阅，dispatch 安全）。
- 浏览器自动 attach 的时机在 `cacheRegistry.js` 模块求值末尾；review.js 的 UI reload 监听在其后注册 → 数据恢复时 registry 先重置状态、UI 再重载（与原单监听顺序一致）。

### 3.2 迁移明细

| 文件 | 改动 |
|---|---|
| `search.js` | import registry；`registerCache('library.search.chunks', …)` 取代 2 个 `addEventListener`；行为保持：data-restored 全清；chunks-changed 仅 `detail.bookId` 对应书删除，无 detail 不误删；`invalidateChunks(id)` 导出保留 |
| `state.js` | import registry；两个缓存分别登记 `library.annotations`（`annCache.clear`）与 `library.books`（`invalidateBooksCache`），均订阅 data-restored；移除原单监听；写入后的局部失效（`saveAnnotation` / `deleteAnnotation` / `saveBook` / `removeBook`）不变 |
| `stats.js` | import registry；`registerCache('library.stats', …)` 调用 `resetStatsCache()`；移除原监听；`resetStatsCache` 导出保留 |
| `review.js` | import registry；`registerCache('library.review.state', …)` 做 `resetQueueState()` / `cardList=[]` / `expanded=new Set()` / `resetListState()`；**UI 重载**仍由自己的 `window.addEventListener(CACHE_EVENTS.DATA_RESTORED, …)` 负责（注释写明是视图刷新，不是缓存失效） |

---

## 4. 测试

### 4.1 `tools/cacheRegistry.test.mjs`（60 条）

| 节 | 断言 |
|---|---|
| 1 注册校验 | 空名 / events 空 / events 非数组 / invalidate 非函数 → TypeError；`listCaches`、`CACHE_EVENTS` 常量 |
| 2 `invalidateEvent` | 按事件过滤（data-restored 命中 a、c；chunks-changed 只命中 b；cards-changed 只命中 c）；`{event, detail}` 透传；未知事件 0 且不调用 |
| 3 `invalidate` / `invalidateAll` | 单缓存只调它、`event:null`、未知名 false；全部调用顺序与 ctx |
| 4 `attach` | 首次 true、重复 false；每个事件 1 个监听；dispatch → 订阅缓存被调、detail 透传 |
| 5 attach 后登记 | 新自定义事件自动挂监听并触发；同名重登记替换（只调新函数）；旧注销函数不误删新登记 |
| 6 错误隔离 / 注销 / detach / 统计 | 一个缓存抛错其它仍被调用、返回命中数含抛错者、errors=1、warn 1 次；注销后不再被调用；stats 字段；detach 后监听为 0 且 dispatch 不触发；可再次 attach；resetRegistry 清空 |
| 7 **静态扫描** | 除 `cacheRegistry.js` 外**没有任何**直接监听 `wb:data-restored` / `wb:chunks-changed` / `wb:cards-changed` 的代码；`CACHE_EVENTS.*` 监听只剩 review.js 的 1 处 UI reload；5 个 `registerCache('…')` 登记点恰在预期 4 个模块（state 2 处、其余各 1 处）；无其它文件散落 `registerCache(` |

### 4.2 `tools/cacheRegistryWiring.test.mjs`（36 条）

用 `registerHooks` 替换叶子依赖（storage / foliate / perf / fontProvider / theme / settings），**真实加载** `cacheRegistry` + `search.js` + `state.js` + `stats.js` + `review.js`；假 window 统计监听数。

| 断言 | 结果 |
|---|---|
| window 存在时 import 自动 attach；初始三个事件各 1 监听 | ✓ |
| 5 个缓存全部登记且事件正确（search 两个事件、其余 data-restored） | ✓ |
| data-restored 监听数 = registry 1 + review UI reload 1 = 2；chunks-changed / cards-changed 各 1 | ✓ |
| `getChunks('b1')` 第二次命中缓存（storage.listChunks 1 次）→ dispatch data-restored → 重新读取（2 次） | ✓ |
| dispatch `chunks-changed {bookId:'b1'}` → 只重读 b1，b2 仍命中；别的 bookId / 无 detail → 不误删 | ✓ |
| `invalidateEvent('wb:chunks-changed', {bookId:'b1'})` 直接调用生效；`invalidateChunks('b1')` 仍可用 | ✓ |
| `state.data.annotations('b1')` 两次命中 → data-restored 后重读；`data.books()` 同理 | ✓ |
| `invalidate('library.annotations')` / `invalidate('library.books')` 单缓存失效生效 | ✓ |
| 同一次 data-restored 同时让 chunkCache（b2）失效 | ✓ |
| stats 模块 `resetStatsCache` 仍导出；review 模块可加载并注册 `library.review.state` | ✓ |
| dispatch `cards-changed` 不抛错、命中 0 缓存、事件计数增加 | ✓ |
| registry 统计：data-restored ≥2、chunks-changed ≥4、errors=0、invalidations > 0 | ✓ |

**全量**：`npm run check` → lint 242 文件 0 失败；contracts 102；build:check 27；**20 文件 / 1294 通过 / 0 失败**（新增 `cache` 套件 96 条；原 18 文件 1198 条未改动全部通过）。

---

## 5. 行为变化 / 兼容性

1. 缓存失效的**触发条件与结果与迁移前一致**：data-restored 清空全部相关缓存；chunks-changed 只删 `detail.bookId` 对应项（无 detail 不删）；review 数据恢复后仍先重置状态再重载当前视图。
2. 监听方式：5 个分散监听 → 3 个 registry 统一监听 + review 的 1 个 UI reload 监听。
3. 新增诊断能力：`listCaches()` / `registryStats()`；新增手动失效入口 `invalidate` / `invalidateEvent` / `invalidateAll`。
4. 同名缓存重复登记会替换旧登记（不再叠加）；注销函数只删自己那次登记。
5. 未改任何存储格式、接口、UI 交互；未改 `lruCache.js`、`storage.js` 写缓存逻辑。

---

## 6. 已知限制 / 后续任务

1. `wb:cards-changed` 当前**没有缓存订阅**（注册统一监听只是为统计/未来缓存预留；review 的卡片列表刷新走自身流程）。若将来新增依赖卡片的缓存，只需 `registerCache(name, {events:[CACHE_EVENTS.CARDS_CHANGED], …})`，无需再挂监听。
2. `wb:review-due` 事件目前无监听者（历史遗留广播），未纳入 registry（不是缓存失效事件）。
3. `anchor.js` 的 `CHAR_CACHE` 是纯函数内部有界缓存（按字符形状缓存，与数据无关），不订阅数据事件，未纳入 registry。
4. 模块在 `import` 时登记；若某模块因懒加载尚未 import，其缓存自然尚未创建，无需失效（与原行为一致：原监听也在模块 import 时才挂）。
5. 浏览器探针未运行（本环境无 Edge）；接线测试已在 Node 以真实模块 + 假 window 验证。
6. 4.5 设置同步多标签脏写检测、4.6 SQLite 升级设计、4.7 完整性能基准仍待逐项确认。

---

## 7. Git

- 独立提交：`feat(phase-4.4): CacheRegistry 统一缓存失效入口（5 个缓存登记 + 静态扫描）`
