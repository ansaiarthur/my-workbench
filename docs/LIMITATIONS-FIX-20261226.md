# 已知限制收尾修复报告（2026-12-26）——只做「建议优先做」的 4 项

> 用户指令：「只做你建议优先做的」。
> 依据：`docs/HANDOFF-20261226.md` §8「已知限制 / 遗留问题」+ 上一轮建议的优先级表。
> 范围：只做 4 项优先修复（真 bug 级 / 低成本）；**没做**「可做可不做」和「不用动」的条目（也没做顺手的两个小项）。
> 数据安全：全部测试用 `os.tmpdir()` 临时目录并清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增依赖。

---

## 1. 4 项修复一览

| # | 项 | 提交 | 结果 |
|---|---|---|---|
| 1 | Windows 并发 rename 偶发 EPERM → 有限退避重试 | `cf999fb` | `dataStore.js` `renameWithRetry`（EPERM/EBUSY/EACCES，20/50/100/200ms，最多 5 次尝试；其它错误不重试）；`atomicWrite` 与 `atomicWriteStream` 两处 rename 都走它；`dataStore.test` 91→**101** |
| 2 | `enterReader` 重复挂 `resize` / `root click` / `root wheel` 监听 | `e61e2c3` | `reader/events.js` 改模块级命名 handler + 先 `removeEventListener` 再 `addEventListener`；新 `_probe97` **5/0**（3 次 enter 后活跃监听数不增长） |
| 3 | 过时探针 `_probe23` / `_probe81` | `18ad17f` | `_probe23` 用 `mine-old` 替代已移除的 `guide` 预设技能 → 不再 ERR；`_probe81` 37/3 → **42/0**（books/chunks 走服务端、exportAll 完整导出） |
| 4 | 「薄弱点」信号接上阶段 4 数据 | `8872448` | `chapterGuide.buildWeakPointSignals`（cards 的 lapses/partialCount/lastOutcome → 最多 5 条）+ `buildGuideSignals` / `buildGuideMessages` / `guideSignalCounts` 加 `weakPoints`；`guideUI` 读本书卡片传入 + 上下文徽标「薄弱点 N」；`chapterGuide.test` 83→**90**；新 `_probe98` **7/0** |

**最终基线**：`npm run check` 全绿 —— lint **348** 文件 / contracts **107** / build:check **53** / **42 文件 · 2486 断言**（2469 → +17：dataStore +10、chapterGuide +7）。

---

## 2. 各项细节

### 2.1 dataStore：rename 有限重试（`cf999fb`）

- `dataStore.js` 顶部新增：
  - `RENAME_RETRY_DELAYS = [20, 50, 100, 200]`（4 次退避 → 最多 5 次尝试）
  - `RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])`
  - `renameWithRetry(from, to)`：只对这些 code 重试，其它错误（ENOSPC 等）立即抛，不掩盖真问题。
- `writeAtomicRaw`（`atomicWrite`）与 `atomicWriteStream` 两处 `fsp.rename(tmpFile, targetAbs)` → `renameWithRetry`。
- 失败语义不变：重试耗尽仍抛中文「原子写入失败…」，catch 仍清理 tmp、目标保持旧内容。
- 测试（`tools/dataStore.test.mjs`，+10）：
  - EPERM 前 2 次 → 第 3 次成功；内容正确、tmp 无残留；
  - ENOSPC 不重试（只 1 次）；
  - EBUSY 持续 → 共 5 次尝试后抛中文错、tmp 清理、目标不存在。
- 说明：Windows 上偶发 EPERM 的典型场景（seeding 与首轮 migration/complete 并发）现在会自动重试而不是直接 500。

### 2.2 reader：监听不再重复挂（`e61e2c3`）

- 根因：`bindEvents(root, …)` 每次 `enterReader` 都会调用一次；原来 3 个匿名监听只 add 不 remove：
  - `window.addEventListener('resize', () => reflowWidth())`
  - `root.addEventListener('click', e => …关闭 tbMenu…)`
  - `root.addEventListener('wheel', maybeWheelTurn, { passive: false })`
- 修复：
  - 新增模块级 `onWindowResize()` / `onRootClick(e)`；每次 `bindEvents` 里 `removeEventListener` 后再 `addEventListener`（wheel 同理）。
  - `onThemeChange` / `readerKeys` 原来已有 remove 先于 add，未动。
- 验证：新 `_probe97`（20 条 → 实际 **5** 条）—— 包一层 `addEventListener/removeEventListener` 计数，连续 `enterReader`/`leaveReader` 3 次：resize / root click / root wheel 的活跃监听数 3 次都是 1（修复前会是 1→2→3）。
- 其它监听：`pointermove/pointerup` 在拖动结束的 `up()` 里 remove（`{once:true}`），未改。

### 2.3 过时探针（`18ad17f`）

- **`_probe23`**：阶段 1 已把 `guide` 预设技能从 `PRESET_SKILLS` 移除（`LEGACY_PRESETS` 会清掉旧 guide），探针还在点 `#skillQuick .chip[data-id="guide"]` → `lastLog()` 为空 → `g.messages` TypeError（ERR）。
  - 改用仍存在的旧自定义技能 `mine-old`（user 模板只有 `{{question}}`，无 `{{context}}` → 空输入仍会 toast；填问题后仍会发请求）。
  - 输出：`emptyWarn=true | skill sys0=x sysCount=2 userHasQ=true | mmChip=true … | mind … userOK=true | vars title=true chapter=true q=true ctx=false`（`ctx=false` 与历史已知输出一致，未改）。
  - 探针不再 ERR，跑完整个流程（含思维导图 / 变量替换）。
- **`_probe81`**（37/3 → **42/0**）：
  - `server-books-untouched` → `server-books-received`（`colCount('books') === 1`，books 自数据迁移 Stage 6 起走服务端）；
  - `server-index-untouched` → `server-index-written`（`GET /library/index/idbBook` 200）；
  - `exportAll-partial-flag` → `exportAll-full-no-partial`（`__partial === undefined`）+ `exportAll-books-included` + `exportAll-chunks-included`。
  - 头部注释同步（⑥⑦ 语义更新）。
- 只改探针，不改业务行为。

### 2.4 薄弱点信号（`8872448`）

- 阶段 1 时 `guideState.signals` 只有 highlights / notes / materials / questions，「薄弱点」写「暂无数据来源」；阶段 4 的 `cards.lapses` / `partialCount` / `lastOutcome` 已有失败证据。
- `study/chapterGuide.js`：
  - 新 `buildWeakPointSignals(cards, {chapterTitle, limit=5})`：筛 `lapses+partialCount > 0 || lastOutcome in [partial, again]`，同章优先 → 失败次数多优先 → lastReviewedAt 新优先，问题截 120，最多 5 条。
  - `buildGuideSignals({…, weakPoints})` → 返回加 `weakPoints[]`（≤5）；`guideSignalCounts` 加 `weakPoints`。
  - `buildGuideMessages`：【读者关注】新增「最近回忆薄弱（复习答错 / 只想起一部分）：…」；system 提示「优先选与【读者关注】相关的内容（… / 最近回忆薄弱的知识点）」；空占位文案补「回忆薄弱」。
  - `startChapterGuide({…, weakPoints})` 透传。
- `guideUI.runChapterGuide`：`storage.listCards(state.bookId)` → `buildWeakPointSignals(cards,{chapterTitle})` → 传入；上下文徽标加「· 薄弱点 N」。
- 测试：`chapterGuide.test.mjs` 83→**90**（counts 形状更新 + 新 weakPoints 7 条）；新 `_probe98` **7/0**（seeded 2 张失败卡 → signals.weakPoints 2 条、上下文徽标「薄弱点 2」、mock-llm `/__log` 的 prompt 含「最近回忆薄弱」+ 两个问题；没失败过的卡不进）。

---

## 3. 验证（实际执行）

| 命令 | 结果 |
|---|---|
| `npm run lint` | **348** 个文件，0 失败（346 → +`_probe97.js` +`_probe98.js`） |
| `npm run test:contracts` | 107 通过 / 0 失败 |
| `npm run build:check` | 53 通过 / 0 失败 |
| `npm test` | **42 个测试文件 / 2486 通过 / 0 失败**（2469 → 2486：dataStore 91→101、chapterGuide 83→90） |
| `node tools/dataStore.test.mjs` | 101 通过 / 0 失败 |
| `_probe97` | **5/0**（监听数不增长） |
| `_probe98` | **7/0**（薄弱点信号 → prompt） |
| `_probe81` | **42/0**（原 37/3） |
| `_probe23` | 不再 ERR（输出见 §2.3；`ctx=false` 既有） |
| 回归 | `_probe90` 50/0 · `_probe91` 45/0 · `_probe94` 48/0 · `_probe95` 19/0 · `_probe88` 44/0 · `_probe93` 84/0 |

- 清理：临时 `MW_DATA_DIR`、`_cdp_*` profile 已删。
- 未跑：全量 90 屏矩阵 / 其它历史探针 / Electron（本轮改动范围小，按对应探针 + 全量 check 验证）。

---

## 4. 改动文件

| 文件 | 变化 |
|---|---|
| `dataStore.js` | `renameWithRetry` + 两处 rename 调用 |
| `tools/dataStore.test.mjs` | +10 条 retry 测试 |
| `assets/js/views/library/reader/events.js` | 命名 handler + remove 后 add（resize / click / wheel） |
| `tools/probes/_probe97.html` / `_probe97.js`（新） | 监听泄漏回归 |
| `tools/probes/_probe23.js` | guide → mine-old（过时探针更新） |
| `tools/probes/_probe81.js` | 3 个 Stage 5 旧断言 → 当前语义（42/0） |
| `assets/js/views/library/study/chapterGuide.js` | `buildWeakPointSignals` + signals/计数/prompt/参数加 weakPoints |
| `assets/js/views/library/study/chapterGuide.test.mjs` | counts 形状 + 7 条 weakPoints 测试（83→90） |
| `assets/js/views/library/guideUI.js` | 载入卡片 → weakPoints 传入；上下文徽标「薄弱点 N」 |
| `tools/probes/_probe98.html` / `_probe98.js`（新） | 薄弱点信号端到端 |
| `docs/LIMITATIONS-FIX-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 基线更新 + 收尾修复记录 |
| `README.md` | 收尾修复摘要 |

未动：其余「可做可不做」/「不用动」条目；未做顺手小项（pre-migration 快照淘汰、guide studySessions 聚合）。

---

## 5. 提交

- `cf999fb` `fix(dataStore): Windows 并发 rename 偶发 EPERM 有限退避重试（EPERM/EBUSY/EACCES，最多 4 次）`
- `e61e2c3` `fix(reader): enterReader 重复挂载 resize/click/wheel 监听（改命名 handler + 先 remove 再 add）`
- `18ad17f` `test(probes): 更新过时的 _probe23（guide 预设已移除 → 用 mine-old）与 _probe81（books/chunks 已走服务端 + 完整导出）`
- `8872448` `feat(guide): 薄弱点信号接上阶段 4 数据（cards lapses/partialCount/lastOutcome → chapterGuide signals → prompt）`
- 文档：本报告 + HANDOFF + README
