# 阶段 2 报告：备份恢复事务机制 + 备份脱敏

> 日期：2026-12-24
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 2（P1）
> 前置：阶段 0 `ce98fbf`、阶段 1 `dbe061f`
> 数据安全：所有测试使用 `os.tmpdir()` 临时数据目录（`mw-restore-test-*` / `mw-backup-*`），**未触碰**项目 `data/` 真实数据。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 覆盖式恢复语义 | **保留**：备份中有的文件覆盖、没有的文件保留、新增写入；不清空目录。测试 A 组全流程固定 |
| 恢复前完整校验 | ZIP 结构/ZIP64/加密/压缩方式、条目数、单文件/累计解压大小、压缩比、路径穿越/绝对路径/盘符/ADS/保留名、重复路径、目录文件冲突、路径白名单、CRC32、JSON 语法、manifest `dataVersion`、集合/设置结构 → 任何失败 400 且**数据零改动** |
| 临时目录 staging | 与 dataDir 同父目录、同卷；先复制当前完整数据（含 backups），再把备份覆盖进 staging，并写入恢复前快照 |
| 切换 | 同卷目录 `rename`：`dataDir→old`、`staging→dataDir`；切换后再次校验；非单次原子（两次 rename），由 journal + 启动恢复兜底 |
| 失败自动回滚 | staging/覆盖失败 → 原数据未动、清理现场；切换失败 / 切换后校验失败 → 回滚（新目录撤掉、old 换回、快照尽量保留） |
| 崩溃恢复 | `journal`（`<dataDir 父目录>/.mw-restore-journal-<scope>.json`）记录阶段；启动时 `recoverInterruptedRestore` 按磁盘实际状态回滚 / 清理 / 完成已提交的清理；**真实重启路径**测试通过 |
| 恢复期间写入隔离 | `dataGate`：恢复请求独占；其它 `/api/data/*` 请求 **503**（`RESTORE_IN_PROGRESS`）；已进入的请求先完成、写队列清空后才开始恢复；恢复结束放行 |
| 备份脱敏 | 整库备份默认剔除 `chat.apiKey` / `webSearch.tavilyKey`；`includeSecrets:true` 才保留；图书馆模块备份默认脱敏 + UI 勾选「包含 API Key」；响应 `redacted` 列出被清空字段 |
| 随手记设置 | 新增 `views/notes/backup.js`（统一信封 + `payload.settings`）；随手记设置弹窗导出/导入改用它；旧格式 `__app='my-workbench-notes'` 仍可导入；设置可随备份还原 |
| 顺手修复 | ① 旧 `zipDirectory` 未排除 `backups/` → 每次备份把历史备份再打进去（体积滚雪球）；现排除；② 恢复时 `tmp/` 目录缺失；③ 脱敏后快照/恢复/备份均不包含 `.server.lock` |
| 新增测试 | `tools/restoreTransaction.test.mjs` **138 条** + `tools/backupRedaction.test.mjs` **40 条** |
| 全量回归 | 14 个文件 / **795 通过 / 0 失败**（阶段 1 为 12 文件 / 617 条） |
| 契约校验 | 102 通过 / 0 失败 / **0 已知缺口**（随手记统一信封已补齐，阶段 0 的缺口关闭） |

---

## 2. 修改前的问题（证据）

| 问题 | 修改前代码 |
|---|---|
| 无完整校验 | `handleRestore` 直接 `readZip(buf)` 后逐条 `atomicWrite`；只检查 `../`、绝对路径、`tmp/backups` 前缀（旧 `dataApi.js:602-638`） |
| 逐条写当前目录 | 中途失败（磁盘满/校验错）→ 当前数据半恢复；快照只是复制，失败**不会**自动回滚 |
| 无崩溃恢复 | 无 journal；恢复中途崩溃后不知道数据处于哪个状态 |
| 无写入隔离 | 恢复期间并发 PUT 直接写同一 dataDir；旧代码没有锁/闸门 |
| 无版本/结构校验 | manifest `dataVersion` 未检查；JSON 损坏/集合不是数组要等下一次读取才炸 |
| 备份泄露密钥 | `backupProvider.buildPayload()` 返回 `settings: librarySettings.get()` → 含 `chat.apiKey`、`webSearch.tavilyKey`；整库 `handleBackup` 原样打包 `data/settings/library.json` |
| 随手记备份缺设置 | `noteStore.exportAll('json')` 旧格式：`{__app:'my-workbench-notes', version:1, exportedAt, notes}`，无统一信封、无 `mw.module.notes` 设置 |
| 备份把历史备份也打进去 | `zipDirectory` 只跳过 `tmp/` 与 `*.tmp`，**没跳过 `backups/`**（真实 data/ 里已有 107MB 旧备份，会被再次打包） |

---

## 3. 技术方案

### 3.1 校验（`restoreEngine.validateBackupZip`，纯内存只读）

先 `zipStore.inspectZip(buffer)` **只读中央目录**（不解压）→ 再 `readZip`（解压 + CRC）：

| 校验 | 规则 |
|---|---|
| ZIP 结构 | `inspectZip`：EOCD、中央目录、本地头签名/越界、截断；拒绝 ZIP64、加密条目、分卷、method≠0/8 |
| 条目数 | ≤ 10000 |
| 单文件解压 | ≤ 512MB（与流式上传上限一致） |
| 累计解压 | ≤ 1GB |
| 压缩比 | 总解压 / zip 体积 ≤ 200×；单文件 >1MB 时同阈值（JSON 通常 5–20×，已压缩二进制 ≈1×；200× 挡 1MB→1GB 类炸弹） |
| 路径 | 反斜杠归一；拒绝绝对路径、盘符、UNC、`..`/`.`/空段、冒号（ADS）、控制字符、末尾点/空格、Windows 保留设备名 |
| 允许范围（白名单） | `manifest.json`；`settings/<scope>.json`；`library/collections/*.json`、`library/index/*.json`、`library/{books,covers,fonts}/*`；`notes/notes.json`；`tasks/tasks.json`；目录条目 |
| 跳过（不算错） | `backups/`（兼容旧备份）、`tmp/`、`.server.lock`、`*.tmp` |
| 重名/冲突 | 大小写不敏感重复路径 → 拒；同一路径既是文件又是目录（含隐含父目录）→ 拒 |
| CRC32 | `readZip` 逐条校验（解压后大小 + CRC） |
| JSON 语法 | 所有 `.json` 条目 `JSON.parse`（去 BOM）；损坏 → 拒 |
| 版本 | `manifest.json` 必须存在；`dataVersion` 正整数且 ≤ 当前支持（1）；高于程序支持 → 拒（提示先升级） |
| 结构 | 集合文件必须为「对象数组」；`settings/*.json` 必须为对象；`library/index/*.json` 为数组或 `{chunks:[]}` |

> 为什么用白名单：恢复会往数据目录写文件，不能让伪造包把任意可执行/脚本文件写进 `data/`。白名单 = 当前应用自己产生的布局。
> 上限依据与调参位置集中在 `RESTORE_LIMITS`（`restoreEngine.js` 顶部注释）。

**最终数据校验**（`validateDataDirState`）：对 staging 与切换后的 dataDir 再走一遍 manifest/JSON/结构校验 —— 等价于「验证恢复后的数据可用」。

### 3.2 事务流程（`restoreEngine.performRestore`）

```
（dataGate 已关闸 + 写队列已清空）
 ① 纯内存校验 zip            ← 失败：直接 400，磁盘 0 改动
 ② 写 journal（phase=staging，位于 dataDir 父目录）
 ③ mkdir staging（与 dataDir 同父目录，同卷）
 ④ 复制当前 dataDir → staging（跳过 tmp/；含 backups/ 与 .server.lock）
 ⑤ 复制当前数据 → staging/backups/pre-restore-<stamp>-<id>/   （恢复前快照）
 ⑥ 备份条目覆盖写入 staging（覆盖同路径 / 新增 / 目录）
 ⑦ 校验 staging 最终状态
 ⑧ journal phase=swapping
 ⑨ rename(dataDir → .mw-restore-<scope>-old-<id>)
 ⑩ rename(staging → dataDir)
 ⑪ 再次校验 dataDir；journal phase=committed
 ⑫ 删除 old 目录、删除 journal
失败处理：
 · ⑨ 之前失败 → 删 staging + journal，当前数据未动（「当前数据未改动」）
 · ⑨ 之后失败 → rollbackDirectories：删新目录（若已切）→ rename old→dataDir → 把快照放回 dataDir/backups/ → 清 staging/journal（「已回滚到恢复前状态」）
 · 回滚本身失败 → 保留 journal 与现场，抛错提示「下次启动会继续恢复」
```

- `staging` 天然实现覆盖式语义：它是「当前数据的完整副本」再被备份覆盖，所以备份里没有的文件自动保留。
- 快照在 staging 内 → 成功切换后自然位于新 `dataDir/backups/pre-restore-.../`（与旧行为路径一致）。
- 目录 rename 同卷原子；跨卷（dataDir 本身是挂载点）或占用导致 rename 失败 → 走回滚分支（不假装原子）。
- 回滚时若新目录已就位，先把快照临时搬到父目录，换回 old 后再放回 → 失败恢复也留快照。

### 3.3 崩溃恢复（`recoverInterruptedRestore`，`startServer` 的 `dataReady` 第一步）

在 `ensureDataDir` 之前、已持有单写者锁之后执行。**以磁盘实际状态为准**（不只信 phase）：

| 现场 | 处理 |
|---|---|
| 无 journal | 清理本 dataDir 作用域的遗留 staging/old/rescue 目录 |
| phase=committed | 新数据已提交：删 old/staging/journal |
| 未提交 + old 存在（无论 dataDir 是否存在） | **回滚**：删 dataDir（若是新目录）→ old 改名回 dataDir → 快照放回 → 清 staging/journal |
| 未提交 + old 不存在 + dataDir 存在 | 尚未切换：丢弃 staging，原数据不动 |
| old 与 dataDir 都不存在 + staging 存在 | 尝试把 staging 切过去并校验；校验不过则抛错（不静默带坏数据启动） |

- 启动恢复若用旧目录替换了 dataDir，旧目录没有当前进程的锁文件 → `startServer` 检测到锁缺失会立即重新获取（单写者保证不丢）。
- 测试覆盖：崩溃在 staging 阶段 / rename old 之后 / 切换完成之后（未提交）/ committed 之后，以及**真实重启**（关掉 server → `startServer` → `dataReady` 自动恢复）。

### 3.4 恢复期间写入隔离（`dataGate.js` + `server.js` + `dataApi.js`）

- `createDataGate()`：`tryEnter()`（闸门关 → null；否则返回幂等 release）、`runExclusive(fn)`（关闸 → 等 active 归零 → 执行 → 开闸；已有独占 → `GATE_BUSY`）。
- `server.js`：`/api/data/*`（除 `/api/data/restore` 自身）进入前 `tryEnter()`；失败 → **503** `{error:'数据恢复进行中，读写已暂时锁定，请稍后重试', code:'RESTORE_IN_PROGRESS'}`。
  计数覆盖整个响应周期：流式二进制响应在 `finish`/`close` 才释放。
- `handleRestore`：`runExclusive(async () => { await writeQueue.waitForIdle(); return performRestore(...) })`。
- **拒绝而不是排队**：排队到恢复后执行的旧 PUT 可能覆盖刚恢复的数据，所以新请求直接 503。
- 已在处理的请求（例如慢写）会先完成；恢复等它结束 → 测试 D2 验证「慢写入 200、恢复 200、最终数据 = 恢复结果」。
- 恢复结束后自动开闸；测试 D1 验证后续 PUT 200。
- 第二个并发恢复请求：`GATE_BUSY` → 409（正常时第二个请求在闸门关闭期间会先被 503 拦掉）。

### 3.5 备份脱敏

- **服务端** `dataSecrets.js`（CJS）与**浏览器** `assets/js/lib/secrets.js`（ESM）同一套规则（测试比对两端输出一致）：
  - 敏感键：`apiKey` / `tavilyKey` / `clientSecret` / `secret` / `accessToken` / `refreshToken` / `password` / `passwd` / `authorization`（含 `*ApiKey` / `*APIKey` / `*TavilyKey` / `*SecretKey` 后缀）；不误伤 `apiKeyHint` / `passwordHint` / `keyPoints`。
  - 清空为 `''`（保留字段形状）；返回 `redacted` 路径列表。
- **整库备份** `POST /api/data/backup`：
  - body 可选 `{includeSecrets:true}`（默认 false）；默认读 zip → 改写 `settings/*.json` → `createZip`；响应 `{ok,file,size,includeSecrets,redacted}`。
  - `zipDirectory(..., {skipRootNames:['.server.lock','backups']})`：**不再把历史备份打进新备份**。
- **图书馆模块备份** `backupProvider.buildPayload({includeSecrets})` / `export({includeSecrets})`：
  - 默认 `settings.chat.apiKey=''`、`settings.webSearch.tavilyKey=''`；其余设置保留。
  - UI（`views/library/ai.js` 设置 → 备份与恢复）：新增勾选框「备份中包含 API Key（默认不包含）」+ 说明；导出提示区分「含 / 不含 API Key」。
  - 含密钥导出返回 `includeSecrets:true`。
- **随手记模块备份** `views/notes/backup.js`：
  - 信封 `{__app:'my-workbench', module:'notes', moduleVersion:'1.0.0', schemaVersion:1, exportedAt, payload:{notes, settings}}`，JSON 文件 `随手记-v1.0.0-YYYYMMDD-HHmm.json`；
  - `payload.settings` = `notesSettings.get()`（`wallColumns` / `viewMode`）；导入时 `notesSettings.replace(...)`；
  - 旧格式仍可导入（无 settings → 只导便签，不动当前设置）；其它模块备份仍拒绝；
  - 设置弹窗「导出 JSON / 导入 JSON」改用 `notesBackup`；导入带设置后刷新页面使列数/视图生效；Markdown 导出与 `noteStore.exportAll/importJSON` 原样保留（历史探针仍可用）。
- **恢复脱敏备份的后果（如实说明）**：默认备份不含密钥 → 用它恢复后 `settings/library.json` 的 `chat.apiKey` 为空（整库恢复为严格文件覆盖语义），需要重新填写。界面提示已写明「用不含密钥的备份恢复后，需要重新填写 API Key」。

### 3.6 顺带修复

- `zipDirectory` 新增 `options.skipRootNames`（仅根级），整库备份排除 `backups/` 与 `.server.lock`。
- staging 内重建空 `tmp/` 目录（否则恢复后首次 `atomicWrite` 前 `readdir(tmp)` 会 ENOENT）。
- 恢复前快照、staging 复制均不含 `.server.lock`；staging 保留当前锁文件使切换后单写者锁不丢。

---

## 4. 新增测试（全部真实执行）

### 4.1 `tools/restoreTransaction.test.mjs`（138 条）

| 组 | 覆盖 |
|---|---|
| **A 覆盖式语义**（真实 HTTP） | 默认备份成功 & 脱敏字段报告；备份内容/排除项；默认备份不含明文密钥；备份后修改数据 → 恢复：同路径覆盖（A.epub、cards.json、notes.json、tasks.json、settings）；**备份缺失的 C.epub / index/C.json / studySessions.json 保留**；备份已有 B.epub 不删；快照存在且含恢复前数据；无临时残留；`includeSecrets:true` 备份保留密钥；再次默认备份仍脱敏 |
| **B 校验失败零改动**（24 种坏包） | 非 ZIP、截断、CRC 篡改、`../` 穿越、反斜杠穿越、绝对路径、盘符路径、重复路径、目录/文件冲突、不支持路径（根 exe / library/scripts）、JSON 损坏、集合非数组、设置非对象、缺 manifest、dataVersion=999、method=99、加密标志、ZIP64 标记、单文件>512MB、累计>1GB、压缩比异常、空 ZIP。每种都断言：**400 + 数据目录指纹逐字节一致 + 无快照 + 无 journal/staging + 不写到目录外** |
| **C 事务 / 回滚 / 崩溃** | C0 正常恢复基线；C1 staging 后失败（原数据不变）；C2 覆盖中途失败（无半覆盖）；C3 rename 切换失败（回滚 + 快照保留）；C4 切换后校验失败（回滚 + 快照保留）；C5 崩溃在 rename old 之后 → 启动恢复 rolled-back；C6 崩溃在切换后未提交 → rolled-back；C7 崩溃在 committed 后 → completed-cleanup 保留新数据；C8 崩溃在 staging 阶段 → discarded-staging；**C9 真实重启**：关 server → 模拟崩溃现场 → `startServer` → 自动回滚 + 接口读到恢复前数据 |
| **D 写入闸门** | 恢复中 PUT/GET/备份请求 → 503 + `RESTORE_IN_PROGRESS`；恢复请求本身 200；恢复后写入 200；被拒写入未落盘；已进入的慢写入先完成（200），恢复等它结束后成功，最终数据 = 恢复结果 |
| **收尾** | 数据接口正常、无 `.mw-restore-*` 残留 |

### 4.2 `tools/backupRedaction.test.mjs`（40 条）

- CJS / ESM 脱敏规则输出一致；敏感键清空、非敏感键保留、近似名不误伤、原对象不改、`redacted` 路径列表。
- 图书馆 `buildPayload()` 默认清空 `chat.apiKey` / `webSearch.tavilyKey`，`includeSecrets:true` 保留；`export()` 默认 zip 内信封确无明文密钥，`includeSecrets:true` 写入。
- 随手记：统一信封字段齐全；`payload.settings` 带 `wallColumns/viewMode`；清空设置与便签后 `import()` 恢复 2 条便签并还原 `mw.module.notes`（内存 store + localStorage）；旧格式可导入且不改设置；异模块备份被拒。

### 4.3 全量回归

```
npm run lint            → 232 个文件，0 失败
npm run test:contracts  → 102 通过 / 0 失败 / 0 已知缺口（随手记信封强校验）
npm run build:check     → 27 通过 / 0 失败
npm test                → 14 文件 / 795 通过 / 0 失败（storage / zip / library / notes / tasks / backup / tools）
npm run test:storage    → 4 文件 422 通过（91 + 111 + 56 + 26 + 138 = 422）
npm run test:zip        → 69 通过
npm run test:backup     → 40 通过
npm run check           → 全部 PASS
```

> 原有 `dataApi.test.mjs` 的备份→改数据→恢复往返（111 条）未改动，在新事务引擎下通过。
> `dataDirLock.test.mjs` 验证恢复后当前锁仍属于本进程、备份/快照不含锁。

---

## 5. 修改文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `restoreEngine.js` | 新 | 校验 + staging + 快照 + journal + 切换 + 回滚 + 启动恢复 |
| `dataGate.js` | 新 | 恢复期间读写闸门（tryEnter / runExclusive） |
| `dataSecrets.js` | 新 | 服务端脱敏（CJS） |
| `assets/js/lib/secrets.js` | 新 | 浏览器脱敏（ESM，与 CJS 镜像） |
| `assets/js/views/notes/backup.js` | 新 | 随手记统一信封备份 + 设置 |
| `zipStore.js` | 改 | 抽出 `parseCentralDirectory`；新增 `inspectZip`；`zipDirectory` 支持 `skipRootNames`；`readZip` 复用同一解析 |
| `dataApi.js` | 改 | `handleBackup` 排除 backups/锁 + 脱敏 + `includeSecrets`；`handleRestore` 改走 `dataGate.runExclusive` + `writeQueue.waitForIdle` + `restoreEngine.performRestore`；导出 `gate` / `_restoreHooks` |
| `server.js` | 改 | `dataReady` 先 `recoverInterruptedRestore`；恢复后锁缺失则重取；`/api/data/*` 接入闸门（503） |
| `assets/js/lib/backupProvider.js` | 改 | `buildPayload/export` 支持 `includeSecrets`，默认脱敏 |
| `assets/js/views/library/ai.js` | 改 | 设置页「包含 API Key」勾选 + 提示 + 导出传参/提示 |
| `assets/js/views/notes/index.js` | 改 | 导出 JSON / 导入 JSON 改走 `notesBackup`（带设置；兼容旧格式） |
| `.gitignore` | 改 | 忽略 `.mw-restore-*`（dev 下 dataDir 父目录 = 仓库根） |
| `tools/restoreTransaction.test.mjs`、`tools/backupRedaction.test.mjs` | 新 | 138 + 40 条 |
| `tools/check-module-contracts.mjs` | 改 | 随手记备份改为强校验（不再记 WARN） |
| `tools/run-tests.mjs`、`package.json` | 改 | storage 加恢复事务测试；新增 backup 套件 / `test:backup` |
| `README.md`、`tools/README.md` | 改 | 备份脱敏、恢复事务、测试命令 |
| `docs/PHASE-2-REPORT-20261224.md` | 新 | 本报告 |

---

## 6. 验收对照

| 任务书要求 | 结果 | 证据 |
|---|---|---|
| 2.1 恢复前完整校验（ZIP/版本/路径/数量/大小/CRC/JSON/结构） | ✅ | §3.1；B 组 24 种坏包 |
| 2.2 临时目录恢复 + 快照 + 状态记录 + 切换 + 验证 | ✅ | §3.2；A 组 + C0 |
| 2.3 失败回滚（staging/解压/校验/覆盖/切换/崩溃/重启） | ✅ | C1–C9 |
| 恢复期间并发写入暂停/拒绝，等已有写入完成 | ✅ | D1/D2 |
| 2.4 默认备份不含 apiKey（勾选包含时才写入） | ✅ | A 组 + backupRedaction 40 条 |
| 2.4 随手记设置纳入 JSON 备份导出/导入 | ✅ | backupRedaction 第 3 节 + 契约 102 条 |
| 测试：同路径覆盖 / 缺失保留 / 新增写入 / 非法路径 / 坏 ZIP / staging 失败 / 覆盖失败 / 切换失败 / 中断重启 / 并发写入 / 默认脱敏 / 笔记设置往返 | ✅ | 全部有对应断言（见 §4） |
| 原有测试不删不弱化 | ✅ | 14 文件 795 通过；原 10 个文件未改 |

---

## 7. 已知限制 / 未解决问题

1. **整库恢复暂无独立 UI 入口**：`POST /api/data/restore` 目前只由 API / 测试调用（原有仓库即如此，`legacyCleanup` 只用 backup）。事务化后接口可直接接入；建议在阶段 8 设置页重组时加「整库备份/恢复」入口，并在恢复成功后强制刷新页面（模块级恢复已有 `location.reload()`）。
2. **恢复期间「已打开的旧标签页」**：恢复中所有 `/api/data/*` 请求 503（含读）；恢复结束后旧标签页的后续写请求会被当作正常写入。要彻底避免「旧内存状态回写」需要前端在恢复完成后强制 reload（无 UI 入口前不适用）。
3. **恢复是整包读入内存**（zip ≤ 512MB 请求体上限；解压上限 1GB）。大书库（GB 级）仍需改为流式解压（阶段 6 评估）。
4. **回滚使用整目录 rename**：同卷原子；若 dataDir 本身是挂载点（staging 跨卷）rename 会失败 → 自动回滚并报错（不会静默半恢复）；未实现跨卷复制切换。
5. **脱敏备份恢复后 API Key 为空**（严格覆盖式语义）；界面提示已写明。若希望「恢复脱敏备份保留本机 key」是产品决策，可后续加。
6. **随手记 Markdown 导出不含设置**（人读格式；JSON 备份才含设置，符合任务书「随手记 JSON 备份」）。
7. 恢复校验白名单会拒绝未来新增顶层数据目录的旧包——新增集合/目录时需同步更新 `restoreEngine.isAllowedRestorePath`（已注释提醒）。
8. 整库备份 zip 内仍是 `data/` 根结构（无顶层 `data/` 前缀），与旧格式一致；恢复兼容旧备份（含 `backups/` 条目的会被跳过）。
9. 本轮未跑浏览器探针（需 Edge + server）；改动了 `ai.js` / `notes/index.js` / `backupProvider.js` 的 UI 与导出流程，建议后续在 Windows 本地跑一次 `_probe70` / `_probe75` / `_probe80` 及随手记设置导出截图确认。

---

## 8. Git

- 独立提交：`feat(phase-2): 备份恢复事务 + 崩溃恢复 + 写入闸门 + 备份脱敏 + 随手记设置备份`（紧随阶段 1 `dbe061f`）。
