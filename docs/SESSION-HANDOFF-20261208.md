# 会话交接 · 2026-12-08（数据迁移完成）

> **一句话现状**：项目已从「浏览器 IndexedDB 存数据」完整迁移到「本地 Node 服务托管 `data/` 目录」，
> 迁移 Stage 0–7 全部完成；随后补了「字体删除」「书架分组/标签」两个功能。
> **535 条单测 + 关键探针全绿，可日常使用。**
>
> 本文件是**唯一**需要读的交接。逐阶段的详细改动日志看 `变更说明.md`（按时间倒序搜日期即可）。

---

## 0. 三十秒上手

| 问题 | 答案 |
|---|---|
| 怎么启动 | 双击 `start.bat`（或终端 `node server.js`）→ http://127.0.0.1:8761 |
| 数据在哪 | **`data/` 目录**（已 gitignore）。备份 = 复制这个目录 |
| 换机器 | 拷 `data/` 过去即可；`data/` 在哪，数据就在哪 |
| 想回滚到浏览器存储 | `localStorage.setItem('mw.data.mode','idb')` 后刷新（旧 IndexedDB 还在） |
| 清理浏览器里的旧副本 | 左下角「外观设置」→「释放旧数据…」（三道闸 + 自动备份） |
| 服务启动参数 | `node server.js [端口]`；`start.ps1 -Port 8762 -DataDir "D:\数据"` |

---

## 1. 项目是什么

个人自用的本地优先工作台，三个完全独立的一级模块：

- **图书馆**：EPUB 阅读 + 标注 + 书签 + AI 对话 + 复习卡片 + 阅读统计 + 全书搜索
- **随手记**：便签墙（分列拖拽）/ 列表 / 标签 / 回收站
- **任务管理**：待办 / 到期 / 优先级 / 完成状态

技术栈：**原生 JS ESM + 零依赖 Node 静态服务**，无构建步骤，改完刷新即生效。
EPUB 引擎是 foliate-js（MIT，已裁剪 TTS）。

---

## 2. 已完成的功能

### 2.1 业务功能（P0–P3，迁移前完成）

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 图书馆/随手记/任务管理备份端到端 | `_probe75` |
| P1 | 阅读计时写 `studySessions`、`reviewLogs` 聚合统计 | `_probe76` |
| P2 | 章节结束判定用章内进度 `sectionFraction` + `progressDone`/`dwellTime` | `chapterEnd.test.mjs` |
| P3 | 统计页复习统计面板（次数/正确率/耗时/卡片状态/趋势/按书） | `_probe77` |

另有：任务管理模块（`_probe73`/`_probe74`）、模块壳与懒加载（`_probe68`）、设置分层（`_probe69`）、
首页汇总（`_probe71`）、左下角外观设置（`_probe72`）、三栏阅读布局（`_probe35`）等。

### 2.2 数据迁移 Stage 0–7（本次主体工作）

| Stage | 内容 | 关键产物 |
|---|---|---|
| 0 | `server.js` 导出化 + 数据底座 + `data/` 骨架 | `dataStore.js`（路径校验/原子写） |
| 1 | 全部 `/api/data/*` 接口 | `dataApi.js`、`zipStore.js` |
| 2 | 设置服务端化 | `settingsSync.js`（localStorage 缓存 + 写透） |
| 3 | 任务管理双适配器 | `taskStore.js` |
| 4 | 随手记双适配器 | `noteStore.js` |
| 5 | 图书馆 8 个小集合双适配器 | `storage.js` |
| 6 | 书籍元数据/文件/封面/索引/字体 + 备份补全 | `storage.js`、`fontProvider.js` |
| 7 | 释放旧数据 + 文档 | `legacyCleanup.js`、`settings/appearance.js` |

### 2.3 迁移后新增

- **字体删除**：字体下拉里悬停出现 `×`，确认框，**至少保留一个字体**；支持「恢复默认字体」
- **书架分组（文件夹）**：`book.group` 当组名；拖书到另一本书弹框起名建组、拖到文件夹卡片加入、拖到面包屑移出；文件夹可重命名/解散
- **标签筛选**：书架顶部标签 pill，点击筛选

---

## 3. 技术架构（当前）

### 3.1 分层

```
views/<module>/          视图层（只管渲染与交互）
  data.js                模块对外门面：只暴露 summary()/exportAll/importAll
  <store>.js             模块存储门面：双适配器（IDB / Server）
lib/                     抽象层：storage / noteStore / fileSource / llmClient /
                         fontProvider / backupProvider / settings / settingsSync / legacyCleanup
server.js                静态资源 + 本机令牌 + AI 转发 + /api/data/* 路由
dataApi.js               /api/data/* 的具体实现
dataStore.js             路径安全校验（inDataRoot）+ 原子写（tmp→fsync→rename）
zipStore.js              零依赖 ZIP（store 写 / store+deflate 读 / Zip Slip 防护）
```

### 3.2 数据目录

```
data/
├─ manifest.json                     dataVersion / migrations[] / lastMigration
├─ settings/{shell,library,notes,tasks}.json
├─ library/collections/*.json        books(元数据，file/cover 是 URL) / annotations /
│                                    bookmarks / sessions / skills / cards / reviewLogs /
│                                    studySessions / meta
├─ library/books/<id>.<ext>          书籍文件（流式，支持 Range）
├─ library/covers/<id>.<ext>
├─ library/index/<bookId>.json       全文索引（按书拆）
├─ library/fonts/<名字>.<ext>
├─ notes/notes.json
├─ tasks/tasks.json
├─ backups/                          自动备份 zip（保留最近 10 份）
└─ tmp/                              原子写入中转
```

### 3.3 双适配器选择规则（三个模块一致）

| 条件 | 用哪个 |
|---|---|
| `mw.data.mode === 'idb'` | IndexedDB（回滚） |
| 探针页 `/tools/probes/` | IndexedDB（测试隔离） |
| 连不上服务端 | 回退 IndexedDB + `console.warn` |
| 其余 | 服务端 |

### 3.4 接口速查

`GET /api/data/manifest` · `GET/PUT /api/data/settings/:scope` ·
`GET /api/data/:module/:collection`（`?ids= &since= &offset= &limit= &filter= &countOnly=1`）·
`PUT/DELETE /api/data/:module/:collection/:id` ·
`GET/PUT/DELETE .../library/books/:id/file|cover` · `.../library/index/:bookId` · `.../library/fonts/:name` ·
`POST /api/data/migration/import` / `verify` · `POST /api/data/backup` / `restore`

鉴权：本机令牌 `x-wb-token`；GET/HEAD 也接受 `?t=`（因为 `<img src>` 带不了自定义头）。

---

## 4. 测试

### 4.1 单测（535 条，全部 `node xxx.test.mjs` 直接跑）

```powershell
node assets/js/views/notes/columns.test.mjs              # 85
node assets/js/views/notes/markdown.test.mjs             # 68
node assets/js/views/library/study/scheduler.test.mjs    # 11
node assets/js/views/library/study/reviewStats.test.mjs  # 19
node assets/js/views/library/study/chapterEnd.test.mjs   # 14
node assets/js/views/tasks/taskStore.test.mjs            # 11
node assets/js/lib/lruCache.test.mjs                     # 56
node tools/dataStore.test.mjs                            # 91
node tools/zipStore.test.mjs                             # 69
node tools/dataApi.test.mjs                              # 111（真起服务走 HTTP）
```

### 4.2 关键探针（用 `node tools/cdp-run.js <url> [timeout]`）

| 探针 | 覆盖 |
|---|---|
| `_probe68` | 模块壳 / 懒加载 / unmount |
| `_probe71` | 首页汇总 |
| `_probe72` | 外观设置（15 主题） |
| `_probe77` | 复习统计 |
| `_probe78` | 设置服务端化（写透/回填/回滚/首屏主题） |
| `_probe79` | 任务服务端化 + 存量迁移 |
| `_probe80` | 随手记服务端化 + 排序语义 |
| `_probe81` | 图书馆 8 个小集合服务端化 |
| `_probe82` | 书籍/文件/索引/备份回环 + 合并迁移 |
| `_probe83` | 字体删除 / 至少保留一个 |
| `_probe84` | 释放旧数据（三道闸） |
| `_probe85` | 书架分组 / 标签 / 拖拽 / 导入遮罩不误弹 |

> **注意**：78–84 会改服务端数据，但都自带「开头快照、结尾恢复」。`_probe84` 还会生成一个
> 100–200MB 的完整备份 zip（含书籍与字体），跑完记得清理 `data/backups/`。

---

## 5. 踩过的坑（按类别，都是真踩过的）

### 5.1 数据迁移类

1. **IndexedDB 是三个库不是两个**：`my-workbench`（图书馆 10 个 store）、`my-workbench-notes`、
   `my-workbench-tasks`。随手记与任务各有自己的 `indexedDB.open`，不经过 `storage.js`。
   早期方案只写了「两个库」，会漏迁。
2. **`server.js` 原本不能 `require`**：`createServer`/`listen` 在模块顶层。
   必须整体搬进 `startServer()`，否则桌面壳与 `dataDir` 注入都无从谈起。
3. **设置层不能直接异步化**：`createSettingsStore` 是纯同步 localStorage 封装、19 处调用点、
   `theme.js` 在首屏渲染前就要值。改成 HTTP 必然闪主题。
   最终方案：**localStorage 同步缓存 + 服务端写透 + 冷启动回填 + 服务端注入首屏主题**。
4. **首次接管必须是「补差集」**：早期写成「服务端集合非空就整体跳过」，
   结果服务端先有示例书 1 本，用户浏览器里的书全被跳过 → 用户以为书丢了。
   正确做法：按 id 比对，只补缺失的。**整体覆盖会丢服务端数据，整体跳过会丢浏览器数据。**
5. **`getBook` 不能返回裸 `Blob`**：foliate 的 `view.open()` 会按文件名判断格式
   （`isCBZ({name})` 直接 `name.endsWith('.cbz')`）。裸 Blob 没有 `name` →
   `Cannot read properties of undefined (reading 'endsWith')`。
   正确做法：`new File([blob], fileName || '<id>.epub')`。
6. **启动期异步初始化竞态**：`ensureDataDir` 是 `startServer` 里的异步 fire-and-forget，
   而 `listen` 是同步的 → 紧随其后的 `/api/data/*` 可能在 `manifest.json` 落盘前到达。
   修法：保存 `dataReady` promise，数据接口前 `await`。
7. **`||` 给数字兜底会吞掉 0**：`Number(port) || 8761` 把合法端口 0 静默改成 8761，
   测试直接连到别的进程。数字兜底要用显式 `Number.isInteger` 判断。

### 5.2 拖拽类（本项目最坑的一块）

8. **不要在每张卡片上挂 `dragover`**：随手记早期的拖拽抖动就是因为每个卡片都监听，
   占位块与目标互相触发。正确做法：**监听挂在容器上**，用 `closest()` 找落点。
9. **EPUB 导入遮罩是全屏 `position:fixed; inset:0; z-index:700`**：
   它一旦显示就盖住整个书架，内部拖书的 `dragover`/`drop` 根本到不了书卡。
   必须只在「从系统拖文件」时显示。
10. **`dataTransfer.types` 不能用来区分内外拖拽**：书卡里有 `<img>` 封面，
    拖卡片时浏览器会把图片当文件塞进 drag data，`types` 里就出现 `'Files'`。
    症状是「有封面的书拖不动、没封面的示例书偶尔成功」。
    **可靠做法：用自己在 `dragstart` 里设的 `state.__dragId`。**
    另加 `.drop-hint { pointer-events: none }` 与 document 级 `dragend` 兜底清标记。
11. **合成拖拽事件测不出遮挡问题**：`dispatchEvent` 直接派发到目标元素，绕过真实命中测试，
    遮罩挡住落点这件事完全体现不出来。涉及遮挡/命中测试的交互，
    要用 CDP `Input.dispatchMouseEvent`（按下→移动→松开）真实拖一遍。

### 5.3 数据语义类

12. **`order` 不是随手记的排序键**（这条我在文档里写错过，已更正）：
    实际排序是 `sortNotes()` 的「置顶在前 → `updatedAt` 倒序 → id 兜底」，
    拖拽是在落点前后两条的 `updatedAt` 之间插一个中间时间戳。
    `order` 保留但**不参与排序**。别照着 `normalizeNote` 里那段旧注释理解。
13. **`setCardsState` 不能只 PUT `{id, state}`**：会把 `due/interval/ease/reps/lapses`
    等 SM-2 调度状态整条洗掉。必须先取回完整记录再改 state。
14. **回收站语义**：`recycledAt` 非空 = 在回收站，同时由写入侧自动补 `#已回收` 标签；
    恢复时只移除这一个标签，用户自己打的标签要保留。

### 5.4 工程类

15. **`npm run check` / `npm run selfcheck` 不存在**：`package.json` 只有 `dev`/`start`/`server`。
    回归靠「语法检查 + `tools/cdp-run.js` 跑探针 + 各 `*.test.mjs`」。
16. **全仓 0 处 `performance.mark`**：性能基线（M1）不能「跑一次就有」，得先埋点。
17. **探针页没有 hash 路由时 `inLibrary()` 恒 false**：这会让「只在图书馆生效」的监听
    在探针里空跑，断言形同虚设。测这类逻辑要先把 `location.hash` 设成 `#/library`。
18. **PowerShell 脚本要 UTF-8 BOM**：无 BOM 时 Windows PowerShell 5.1 按 ANSI 读，
    中文注释会导致语法解析失败。`.gitattributes` 也写明 `*.ps1` 用 CRLF。
19. **注意 Windows 路径与编码**：项目路径含中文与空格，Node 里拼路径要用
    `fileURLToPath(import.meta.url)` 而不是 `new URL(...).pathname`（后者会百分号编码）。

---

## 6. 已知限制 / 欠账

| 项 | 说明 |
|---|---|
| `fontProvider.add()` 无探针覆盖 | 需要真实可解析的字体文件，硬造字节 `FontFace.load()` 会失败 |
| `manifest.counts` 逐集合读文件 | C1「summary 不读全表」的已知例外；集合变大后要加 counts 缓存 |
| 备份/恢复整包读进内存 | 上限 512MB；几百 MB 书库时应改流式 |
| 没有并发写串行化 | 同一集合并发 PUT 会丢更新（多标签页同时改才会遇到） |
| `chunks` 不参与释放旧数据比对 | 索引是可重建的派生数据；删过书可能在 `data/library/index/` 留孤儿文件 |
| 触屏没有 HTML5 drag | 分组拖拽只能桌面鼠标用；兜底是「书籍管理」里的分组输入框 |
| 文件夹不支持嵌套 | 用户明确不做 |
| M1 性能基线未建立 | 埋点都没做 |
| Electron 薄壳未做 | `server.js` 已支持 `startServer({port,dataDir})`，可直接接 |

---

## 7. 下一步建议（按优先级）

1. **先观察几天再点「释放旧数据」** —— 那是不可恢复的删除（虽然有三道闸 + 自动备份）。
2. **Electron 薄壳**（`docs/PERF-CONTRACT.md` 阶段 2）：托盘、自启、单实例、`dataDir` 指向 userData。
   备份分支 `backup/pre-rollback-20261208-1438` 里有旧版 Electron 预览可参考，**但别整体 cherry-pick**
   （那个分支还带着已移除的 TXT/PDF）。
3. **M1 性能基线**：先在 `app.js` 路由、`registry.load()`、`search()` 埋 `performance.mark`，
   再写 `tools/perf-baseline.js` 输出 JSON，结果填 `SELF-TEST.md` 第三节。
4. **索引孤儿清理**：遍历 `data/library/index/*.json`，删掉 `books.json` 里不存在的 bookId。
5. （可选）给 `assets/` 放一个几 KB 的测试字体，补 `fontProvider.add()` 的探针。

---

## 8. 新会话开场清单

1. 读本文件（就这一份，别的不用先读）。
2. `git log --oneline -8` 确认 HEAD 是 `2c3a2e2` 或更新；`git status --short` 应只有
   `开发过程中的问题.xlsx`（用户个人文件，**不要提交**）。
3. 启动：`node server.js`（8761）或 `start.bat`。
4. 快速自检：
   - `node tools/dataApi.test.mjs`（111 条，最全的服务端回归）
   - `node tools/cdp-run.js "http://127.0.0.1:8761/tools/probes/_probe85.html" 180000`
5. **不要清空 `data/`** —— 里面是用户真实数据（当前：10 本书 / 2 个分组 / 6 条便签 / 1 个任务 / 16 张卡片）。
6. `过期文件/` 是不入库的历史文档归档，不要移回 `docs/`。
7. 改 UI/拖拽类功能后，除了探针，**最好用真实鼠标事件或让用户确认**（合成事件测不出遮挡）。

---

## 9. 附录：本日提交时间线

| 提交 | 内容 |
|---|---|
| `2c3a2e2` | 再修：拖带封面的书仍会弹 EPUB 导入遮罩（`dataTransfer.types` 不可靠） |
| `276e411` | 修复：拖书建组被 EPUB 导入遮罩挡住 |
| `58de2e3` | 新功能：书架分组（文件夹）+ 标签筛选 |
| `6cb5db3` | 启动脚本：显示数据目录 + `-DataDir` + 修控制台中文乱码 |
| `ddd0816` | 迁移 Stage 7：释放旧数据 + 文档更新 |
| `ccc0a59` | 新功能：字体删除 |
| `d73d36f` | 修复 Stage 6 两个线上 bug：书籍打不开 + 刷新后旧书丢失 |
| `3b0a67c` | 迁移 Stage 6：书籍/文件/封面/索引/字体 + 备份补全 |
| `f0bb6a5` | 迁移 Stage 5：图书馆 8 个小集合 |
| `fb36a4a` | 迁移 Stage 4：随手记 |
| `70a7cf2` | 迁移 Stage 3：任务管理 + 提前实现 migration/import |
| `67b805e` | 迁移 Stage 2：设置服务端化 |
| `74a521a` | 迁移 Stage 1：服务端数据层 |
| `27264cb` | 测试：修复 `_probe19` 选择器 |
| `466aea7` | 迁移 Stage 0：server.js 导出化 + 数据底座 |
| `d6d97cc` | 性能：C3 缓存 LRU 化 |
| `1f22a89` / `2ff6043` | 文档：过期文档归档 / 新增迁移与性能文档 |

> 更细的逐条改动（含每阶段的实现取舍、验证数据）看 `变更说明.md` 里对应日期的段落。

---

**最后更新：2026-12-08 22:35**
