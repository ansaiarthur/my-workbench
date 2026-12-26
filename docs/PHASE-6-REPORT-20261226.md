# 阶段 6 报告：ZIP 处理安全性和可靠性增强

> 日期：2026-12-26
> 对应任务书：《my_workbench_agent-工程优化任务书-20261223.md》阶段 6（P2，14 条优化要求）
> 前置：阶段 0–5 全部完成（进入本轮前 HEAD `cb73851`，5.4 迁移完成标记）
> 数据安全：所有测试 / 探针只用 `os.tmpdir()` 临时目录（浏览器探针用 `MW_DATA_DIR=<tmp>/data`）并清理；**未触碰**项目 `data/` 与 `.desktop-userdata/`。没有新增运行时依赖。

---

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| 阈值唯一来源 | `zipStore.ZIP_LIMITS`（冻结对象）：`maxEntries: 10000`、`maxSingleUncompressed: 512MB`、`maxTotalUncompressed: 1GB`、`maxCompressionRatio: 200`。**`inspectZip` / `readZip` / `unzipToDirectory` 默认就执行**（不再只在 `restoreEngine.validateBackupZip` 里检查）；`restoreEngine.RESTORE_LIMITS` 直接指向同一对象（`===`，不再是第二套数字） |
| 本地头 vs 中央目录 | 逐字节比对文件名；比对标志位、压缩方式、解压所需版本；无 bit 3 时比对 CRC / 压缩大小 / 未压缩大小；有 bit 3 时本地头可写 0，并**校验数据描述符**（可选签名 + CRC + 两个大小）与中央目录一致；数据区不得越过中央目录起点、各条目数据区不得重叠 |
| 路径安全（下沉到 zipStore） | `safeEntryRelPath` 现在在中央目录解析阶段对**所有条目**生效：反斜杠归一、绝对路径 / 盘符 / UNC、`..`、`.` / 空段（不再静默过滤）、冒号（ADS）、控制字符、末尾点/空格、Windows 保留设备名——**全平台一致**（不再只在 win32 判断） |
| 重复 / 冲突 / 特殊条目 | 规范化 + 大小写不敏感查重（重复路径 → 拒）；文件与同名目录 / 隐含父目录冲突 → 拒；Unix `versionMadeBy` + 外部属性识别**符号链接 / FIFO / 字符设备 / 块设备 / socket** → 拒；Windows 重解析点属性（0x400）→ 拒；Unix 普通文件 / 目录允许 |
| 格式白名单 | method 只允许 0（store）/ 8（deflate）；加密（bit 0 / bit 6）、分卷、未支持的通用标志位、`versionNeeded > 20`、ZIP64（EOCD 全 1 标记 / ZIP64 定位器 / 中央目录或本地头的 ZIP64 扩展字段 id=1）全部**明确中文报错** |
| 流式解压 | 新增 `tools/zipStreamEval.js`（`npm run perf:zip`）+ `docs/perf-zip-stream-20261226.json`。48MB 单条目：`readZip` 峰值 arrayBuffers **96.1MB → 48.0MB**（顺手修掉 Node `inflateRawSync` 的「填满 chunkSize 再分配一块」2× 分配），`ΔRSS 100.2 → 48.8MB`；真流式 `createInflateRaw` 分块 ΔmaxRSS 16.1MB。**本轮不做「边解压边写 staging」的流程重写**（评估见 §4） |
| 测试 | 新增 `tools/zipSecurity.test.mjs` **113 条**（zip 套件 69 → 182）；`restoreTransaction.test.mjs` 138 → **144**（+3 个坏包 × 2 断言）；全量 **31 文件 / 2101 断言 / 0 失败**（原 30 / 1982）；lint **307**（原 305）；contracts 102；build:check 27 |
| 浏览器探针回归 | `_probe75`（备份端到端）**39/0**、`_probe86`（迁移完成标记）**33/0**，与阶段 5.4 已知输出一致 |
| 新增运行时依赖 | 无 |

---

## 2. 任务书 6 的 14 条逐项对照

| # | 要求 | 进入本轮前的现状（读代码） | 本轮落地 | 验证 |
|---|---|---|---|---|
| 1 | 限制 ZIP 最大条目数 | 只有 `restoreEngine.validateBackupZip` 检查 ≤10000；`zipStore.inspectZip/readZip` 不限；`zipDirectory` 可产出读不回来的大包 | 上限进 `ZIP_LIMITS.maxEntries`；`parseCentralDirectory` 在遍历前检查；`zipDirectory` 超过上限直接报错 | zipSecurity「maxEntries 3 条 + 上限 2」「默认 10000 → 10001 条被拒（inspectZip + readZip）」「2000 条通过」 |
| 2 | 限制单文件最大解压大小 | 只在 restoreEngine | 同上，`ZIP_LIMITS.maxSingleUncompressed`（512MB）；先看中央目录声明，`readZip` 再用 `maxOutputLength` 兜住实际输出 | 「上限 5 拒 / 等于 15 通过」；「默认 512MB+1 拒」 |
| 3 | 限制累计解压大小 | 只在 restoreEngine | `ZIP_LIMITS.maxTotalUncompressed`（1GB） | 「上限 20 拒 / 等于 30 通过」；「三条各 400MB → 拒」 |
| 4 | 限制异常压缩比（压缩炸弹） | 只在 restoreEngine；zipStore 无 | `ZIP_LIMITS.maxCompressionRatio`（200×）：总解压 / zip 长度，以及 >1MB 的单文件解压 / 压缩大小；**在解压前**判断 | 「2MB 全零 deflate → 总压缩比异常」「总比正常但单文件 1000× → 单个文件压缩比异常」 |
| 5 | 文件名规范化后的路径穿越 | `unzipToDirectory` 有 `safeEntryRelPath`，但 `inspectZip/readZip` 不查 | 解析阶段对所有条目调用 `safeEntryRelPath`（含反斜杠归一） | zipSecurity 20 个坏路径；`../`、`a\..\..\evil`、绝对路径、盘符、UNC 等 |
| 6 | 拒绝重复路径 | 只在 restoreEngine | 解析阶段 `assertUniqueEntryPaths`：规范化 + 小写比较（含大小写不同、`\` 归一后同名、目录条目重复） | 「重复路径」×4 + restoreTransaction 原有「重复路径」 |
| 7 | 目录与文件路径冲突 | 只在 restoreEngine | 同名文件+目录（先报冲突而不是重名）、文件被当作隐含父目录 | 「冲突」×2 + restoreTransaction 原有「目录与文件路径冲突」 |
| 8 | 拒绝不支持或不安全的文件类型 | 只有 restoreEngine 的**路径白名单**（按数据布局）；zipStore 完全忽略外部属性 | zipStore 新增 `assertSupportedEntryType`：Unix mode 的符号链接/FIFO/字符设备/块设备/socket、Windows 重解析点 → 拒；路径白名单原样保留（备份的 books/covers/fonts 文件名不按扩展名限制，见 §7） | 「符号链接 / FIFO / 字符设备 / socket / 重解析点 → 拒」「Unix 普通文件 / 目录允许」 |
| 9 | 本地文件头与中央目录一致性 | 只验本地头签名 + 边界；**没有**字段比对 | `validateLocalHeaders`：文件名逐字节、flags、method、versionNeeded、CRC/大小（无 bit 3）；bit 3 数据描述符校验；数据区越界 / 重叠 | 「本地头: 文件名/压缩方式/标志位/CRC/大小/versionNeeded」+ 描述符 3 条 + 重叠/越界 |
| 10 | 支持的压缩方式明确限制 | 已有 method 0 / 8 | 保留 + 回归 | 「method=12」「method=99 → 拒」 |
| 11 | 不支持的 ZIP64 或其他格式明确拒绝 | 只拒 EOCD 的 0xFFFF / 0xFFFFFFFF 标记 | 另加：ZIP64 定位器、中央目录 / 本地头 ZIP64 扩展字段（id=1）、`versionNeeded > 20`、未支持的通用标志位（0x2000 / 0x0020）、扩展字段 TLV 损坏 | 「ZIP64」×6、「version needed 45」、「未支持标志位」×2、扩展字段截断 |
| 12 | 保留 CRC32 校验 | 已有（`readZip` 解压后算 CRC） | 保留（未改） | 「数据被改 → CRC32 校验失败」+ 原有 CRC 用例 |
| 13 | 评估流式解压 | 整包 `readZip` 一次解压全部条目并保留（阶段 2 已知限制） | 评估脚本 + 实测数据 + 一个落地的小优化（`chunkSize = uncompressedSize+1`）；是否全流程流式化：**暂不做**，理由见 §4 | `npm run perf:zip`；`docs/perf-zip-stream-20261226.json` |
| 14 | 符号链接、绝对路径、盘符、UNC、点目录、跨平台分隔符 | 部分（win32 才查保留名；`.` 段被静默过滤；空段被过滤；控制字符没查；符号链接没查） | 全平台一律拒绝；`.` / 空段 / 控制字符新增；`\` 归一后查重与穿越；UNC / 盘符 / 绝对路径已有并回归 | zipSecurity「路径安全」20 条 + 「特殊字符文件名」合法用例 7 个 |

---

## 3. 技术方案（`zipStore.js`）

### 3.1 阈值唯一来源

```js
const ZIP_LIMITS = Object.freeze({
  maxEntries: 10000,
  maxSingleUncompressed: 512 * 1024 * 1024,
  maxTotalUncompressed: 1024 * 1024 * 1024,
  maxCompressionRatio: 200
});
```

- 取值依据仍沿用阶段 2 的注释（已在 `zipStore.js` 顶部写清）：1000 本书约 3000 条目 → 10000 留余量；单文件与上传上限一致 512MB；个人书库几十~几百 MB → 累计 1GB；JSON 5–20×、已压缩媒体 ≈1× → 200× 留足余量。
- `restoreEngine.js`：`const RESTORE_LIMITS = zipStore.ZIP_LIMITS;`（**同一冻结对象**，不再维护第二份数字）。原 `validateBackupZip` 里的同阈值检查保留（zipStore 先拦，恢复层可读报错兜底）。
- 测试 / 边界场景可传 `inspectZip(buf, { limits: { maxEntries: 2 } })` / `readZip(buf, { limits })` / `unzipToDirectory(buf, dest, { limits })`（只合并 4 个已知键，非负有限数字）；默认不传 = 强制 `ZIP_LIMITS`。
- `zipDirectory` 在 `walk` 结束后检查 `entries.length > ZIP_LIMITS.maxEntries` → 报「要备份的目录条目数超过上限…」（不再产出读不回来的备份）。

### 3.2 `parseCentralDirectory(buffer, options)` 的新顺序

1. `findEocd` → 分卷检查 → ZIP64 EOCD 标记 → ZIP64 定位器（EOCD 前 20 字节签名 `0x07064b50`）→ 本磁盘条目数 === 总条目数 → `entryCount > maxEntries` → 中央目录越界 → **中央目录必须紧邻 EOCD**（`cdOffset + cdSize === eocd`）。
2. 逐条：46 字节头、签名、边界 → `diskStart` → ZIP64 大小/偏移标记 → `versionNeeded ≤ 20` → 解码文件名 → 扩展字段 TLV 扫描（含 id=1 → ZIP64 明确拒绝）→ 加密标志（bit 0 / bit 6）→ **未支持标志位**（允许 bit 1–2 deflate 等级、bit 3 描述符、bit 11 UTF-8）→ method 0/8 → `assertSupportedEntryType`（符号链接 / 特殊文件 / 重解析点）。
3. 循环后 `ptr === cdOffset + cdSize`（否则「中央目录大小与条目数不一致」）。
4. `enforceZipLimits`：条目数 → 单文件 → 累计 → 总压缩比 → 单文件压缩比（顺序与原 restoreEngine 预检一致，已有测试的报错文案不受影响）。
5. `validateLocalHeaders`（见 3.3）。
6. `assertUniqueEntryPaths`（见 3.4）。

> 顺序说明：限制检查放在本地头校验**之前**——原 restoreTransaction 用「只改中央目录 uncompressedSize」构造超限包，必须先得到「超过上限」而不是「本地头不一致」。
> 兼容性：`inspectZip` 返回的条目元信息多了 `dataStart/dataEnd/isDirectory/versionMadeBy/externalAttributes`；原有字段不变。`readZip` 返回 `{ name, data, mtime }` 不变。

### 3.3 本地头一致性（`validateLocalHeaders`）

- 本地头必须完整、位于中央目录之前；签名 `0x04034b50`；`versionNeeded ≤ 20`。
- `localFlags === centralFlags`、`localMethod === centralMethod`、本地文件名与中央目录**逐字节相同**。
- 无 bit 3：本地 CRC / 压缩大小 / 未压缩大小必须与中央目录相同（否则「本地文件头 CRC/大小与中央目录不一致」）。
- 有 bit 3：本地头这三项允许为 0（流式写出的 zip），非 0 时必须一致；紧跟数据的**数据描述符**（可选 `0x08074b50` 签名 + CRC + 两个 4 字节大小）必须与中央目录一致。
- 本地扩展字段若含 ZIP64（id=1）→ 拒绝。
- 每个条目 `dataEnd ≤ cdOffset`；把所有 `[localOffset, dataEnd)` 排序后两两不得重叠 → 「ZIP 条目数据区重叠（异常中央目录）」。
- 校验通过后把 `dataStart` / `dataEnd` 写回条目，`readZip` 直接用。

### 3.4 路径与特殊条目（`safeEntryRelPath` + `assertUniqueEntryPaths`）

- `safeEntryRelPath`：`\` → `/`；`looksAbsolute`（含 `C:foo` 驱动器相对、`\\server\share` UNC）；`..`、`.`、空段直接拒绝（**不再静默过滤**）；段内 `:`（ADS）；控制字符 `\u0000-\u001f\u007f`；Windows 保留设备名；段末点/空格 —— **所有平台都查**（原来只在 win32 查保留名/尾点）。
- `assertUniqueEntryPaths`：按规范化后的相对路径 `toLowerCase()` 查重（Windows 语义）；同路径但一个是文件一个是目录 → 「目录/文件路径冲突」；文件路径若等于任何条目（显式或隐含）的目录 → 「冲突」。
- `assertSupportedEntryType`：`versionMadeBy >>> 8` 为 3（Unix）或 19（macOS）时，`externalAttributes >>> 16` 的 `st_mode & 0xF000` 为 `0xA000` → 符号链接；不是 `0x8000` 普通文件 / `0x4000` 目录 / `0` 未知 → 特殊文件；`externalAttributes & 0x400`（Windows `FILE_ATTRIBUTE_REPARSE_POINT`）→ 重解析点。
- `unzipToDirectory` 不再需要自己做重名检查（`readZip` 已在解析阶段拒绝），其余三道防线（`assertResolvedInside` / `assertExistingPathInside`）不变。

### 3.5 与 restoreEngine / 恢复事务的兼容

- 恢复流程**没有改**：`validateBackupZip` → journal → staging → 快照 → 覆盖 → 校验 → rename 切换 → 校验 → committed。新增的拒绝都发生在 `inspectZip` / `readZip`（纯内存）阶段，**在写 journal / staging 之前** → 失败仍是 400 且数据目录零改动。
- `restoreTransaction.test.mjs` 的坏包表从 24 条 → **27 条**（新增：本地头 CRC 不一致、本地头文件名不一致、符号链接条目），每条断言 400 + 目录指纹逐字节不变；原有断言未删未改。
- 报错文案变化：zipStore 抛的错被 `validateBackupZip` 包成「ZIP 结构校验失败：…」（如「ZIP 结构校验失败：ZIP 内含重复路径：…」）；原有测试正则均匹配（实际 `npm run check` 全绿）。

---

## 4. 流式解压评估（任务书第 13 条）

**工具**：`tools/zipStreamEval.js`（新增，`npm run perf:zip`），48MB 合成文本 / 1 个 deflate 条目（压缩后 1.5MB，32.6×），每个模式在**独立子进程**里跑，基线是「已读入 zip 之后」的 `process.memoryUsage()` / `resourceUsage().maxRSS`。结果落盘 `docs/perf-zip-stream-20261226.json`。

| 模式 | 做什么 | ΔRSS | ΔmaxRSS | ΔarrayBuffers |
|---|---|---:|---:|---:|
| `inspect` | 只读中央目录（`inspectZip`，不解压） | 0MB | 0MB | 0MB |
| `full`（现状 `readZip`，修 chunkSize 后） | 一次解压全部条目并保留 Buffer | 48.8MB | 48.8MB | 48.0MB |
| `perentry` | 逐条 `inflateRawSync`（同一 chunkSize 优化） | 48.1MB | 48.1MB | 48.0MB |
| `stream` | `zlib.createInflateRaw()` 分块，只累计长度不保留结果 | 7.4MB | 16.1MB | 4.8MB |

**顺手落地的小优化**：修之前 `full` 的 ΔarrayBuffers 是 **96.1MB（≈2× 解压量）**。原因在 Node 的 `processChunkSync`：输出**恰好填满** `chunkSize`（默认 16KB 的整数倍）时会再 `allocUnsafe(chunkSize)` 一块，最后 `Buffer.concat` 又分配一份。把 `chunkSize` 设成 `Math.max(64, uncompressedSize + 1)`（比输出大 1 字节，不触发二次分配）后，`full` 的 ΔarrayBuffers = **48.0MB（1×）**，ΔRSS 100.2 → 48.8MB。`maxOutputLength` 仍是硬上限（声明 1KB 实际想解 1GB → 报错）。**没有改 `readZip` 的同步 API / 返回值**。

**结论 / 决定：本轮不改「边解压边写 staging」的流式恢复流程**，理由：
1. 现有事务的前提是「先完整只读校验（CRC、JSON、manifest、结构）→ 任何失败磁盘零改动」。流式化要把 `validateBackupZip`（同步、返回 entries）拆成 metadata-only 预检 + 异步逐条解压 → 边校验边写 staging；`performRestore` / 138 条 restore 测试都要跟着改，收益与风险不成比例。
2. `ZIP_LIMITS` 已经用「解压前」的中央目录声明把最坏情况圈住：单文件 ≤512MB、累计 ≤1GB、压缩比 ≤200×、条目 ≤10000。修完 chunkSize 后最坏额外峰值 ≈1× 解压总量（≤1GB），zip 本体仍整包在内存（上传 512MB 上限，`readRawBody` 整包读入）。
3. `perentry` 数据说明：**单条大文件**场景逐条释放没有收益（就一条，仍是 48MB）；只有「很多中等条目」才会明显。
4. 若以后要放开上限或支持 GB 级书库：建议 `createInflateRaw()` 64KB 分块 → 边算 CRC / 写 staging 临时文件（`validateBackupZip` 只做元数据预检）→ 成功后切换；本次评估数据可作为设计输入（stream 模式 ΔmaxRSS 16.1MB vs full 48.8MB）。

---

## 5. 改动文件

| 文件 | 变化 |
|---|---|
| `zipStore.js` | +`ZIP_LIMITS` / `resolveZipLimits` / `extraFieldHasZip64` / `assertSupportedEntryType` / `assertUniqueEntryPaths` / `enforceZipLimits` / `validateDataDescriptor` / `validateLocalHeaders`；`parseCentralDirectory(buffer, options)` 重写校验顺序；`inspectZip/readZip` 接受 `options.limits`；`unzipToDirectory` 接受 `options`；`safeEntryRelPath` 收紧（`.` / 空段 / 控制字符 / 全平台保留名等）；`zipDirectory` 条目数上限；`readZip` 的 `chunkSize` 优化；导出 `ZIP_LIMITS` |
| `restoreEngine.js` | `RESTORE_LIMITS = zipStore.ZIP_LIMITS`（删掉本地 4 个数字，注释改为「唯一来源」）；其余未改 |
| `tools/zipSecurity.test.mjs`（新） | **113 条**：阈值唯一来源 / 条目数 / 单文件 / 累计 / 压缩比 / 20 个路径安全 / 特殊字符文件名 / 重复 / 冲突 / 本地头一致性 / 数据描述符 / 越界重叠 / 异常中央目录 / 截断 / 损坏 / method / flags / 加密 / 分卷 / ZIP64（6 种）/ 扩展字段 / 符号链接 / 特殊文件 / validateBackupZip 集成 / zipDirectory 往返 |
| `tools/zipStreamEval.js`（新） | 流式解压评估（`npm run perf:zip`）：inspect / full / perentry / stream 四个子进程 |
| `docs/perf-zip-stream-20261226.json`（新） | 48MB 评估结果 |
| `tools/restoreTransaction.test.mjs` | +`centralOffsetOf` / `patchLocal` helper；坏包表 +3（本地头 CRC、本地头文件名、符号链接）× 2 断言 = 138 → **144**；未删改原断言 |
| `tools/run-tests.mjs` | `zip` 套件加入 `tools/zipSecurity.test.mjs`（69 → 182 断言） |
| `package.json` | 新增脚本 `perf:zip` |
| `docs/PHASE-6-REPORT-20261226.md`（新） | 本报告 |
| `docs/HANDOFF-20261226.md` | 更新到「阶段 6 完成」+ 新基线/下一步 |
| `README.md` | 测试数（31 / 2101）、阶段 6 说明、ZIP 校验说明 |

未改：`dataApi/*`、`server.js`、`dataStore.js`、`collectionRepository.js`、`dataSecrets.js`、`dataDirLock.js`、所有前端 `assets/js/**`、`data/` 与 `.desktop-userdata/`。

---

## 6. 验证（实际执行）

### 6.1 `npm run check`（2026-12-26）

| 命令 | 结果 |
|---|---|
| `npm run lint` | 语法检查 **307** 个文件，0 失败（PASS；305 + `zipSecurity.test.mjs` + `zipStreamEval.js`） |
| `npm run test:contracts` | 102 通过 / 0 失败（PASS） |
| `npm run build:check` | 27 通过 / 0 失败（PASS） |
| `npm test` | **31 个测试文件 / 2101 通过 / 0 失败**（PASS；原 30 / 1982） |
| `npm run test:zip` | zipStore 69 + zipSecurity **113** = **182** 通过 / 0 失败 |
| `node tools/restoreTransaction.test.mjs` | **144 passed, 0 failed**（原 138） |
| `npm run perf:zip` | 4 个子进程均成功；见 §4 表 |
| 其它套件 | storage 760（754+6）· library 486 · notes 153 · tasks 11 · backup 40 · security 197 · client 70 · cache 96 · settings 106 — 全过 |

### 6.2 新增 / 调整的测试覆盖（任务书「测试要求」逐项）

- 损坏 ZIP（CRC 改 1 字节、deflate 流坏、随机字节、空 Buffer）✓
- 截断 ZIP（取一半、去掉 EOCD 尾部 5 字节、EOCD 后追加垃圾）✓
- 异常中央目录（签名、条目数不一致、cdSize ±1 / +1000、cdSize 与条目数不符、插入字节、数据区越界、两条目指向同一本地头、数据区重叠）✓
- 重复文件名（同名 / 大小写不同 / 反斜杠归一后相同 / 同名目录两次）✓
- 路径穿越（`../`、`a/../../`、`a\..\..\evil`、绝对路径、盘符、UNC、`.`、空段、ADS、控制字符、尾点、保留名）✓
- 超大文件（单文件 >512MB、累计 >1GB 的中央目录声明）✓
- 压缩炸弹（2MB 全零 deflate；单文件 1000× 但总比正常）✓
- 不支持的压缩方式（method 12 / 99）✓
- 文件名包含特殊字符（中文 / 空格 / 括号 / 方括号 / `+ & ' % #` / emoji；可读可解压）✓
- 大量小文件（2000 条允许、10001 条被默认上限拒）✓
- 超大备份（4MB 真实数据可读且逐字节一致；4MB 真实数据 + limits 声明超限拒绝）✓
- 目录与文件路径冲突（同名文件+目录、隐含父目录冲突）✓
- 符号链接或特殊文件条目（Unix symlink / FIFO / 字符设备 / socket / Windows reparse point）✓

### 6.3 浏览器探针（真实 Edge headless + 临时 `MW_DATA_DIR`）

| 探针 | 结果 |
|---|---|
| `_probe75`（备份端到端：图书馆 / 随手记 / 任务管理） | **39 passed / 0 failed**（与 5.4 已知输出一致） |
| `_probe86`（迁移完成标记，含 zipDirectory 快照） | **33 passed / 0 failed**（一致） |

- 跑完已清掉临时 `MW_DATA_DIR` 与 `_cdp_*` profile；无残留 server / Edge 进程。
- 本轮是服务端 ZIP 解析改动，未重跑其余 100+ 历史探针（与 5.x 同：改动面外）。

---

## 7. 行为变化 / 兼容性 / 已知限制

**行为变化（有意，均为收紧）**
- `inspectZip` / `readZip` 现在**默认**执行 4 个资源上限、路径安全、重复/冲突、特殊文件、本地头一致性校验（以前只在 `restoreEngine` 的恢复流程里做一部分）。直接调用 `zipStore.readZip` 的其它调用方（`dataApi/backup.js` 脱敏回读、测试等）也受同一套规则约束；`npm run check` 全绿。
- 拒绝范围比之前更宽：`./a`、`a//b`（以前静默过滤）、控制字符、非 win32 的保留设备名 / 尾点、未支持 flags、`versionNeeded > 20`、ZIP64 扩展字段 / 定位器、符号链接/特殊文件属性、数据区重叠、cd 与 EOCD 不邻接、`entryCountThisDisk !== entryCount`。
- `zipDirectory` 超过 10000 条目直接报错（不再产出无法恢复的备份）——极大书库（>约 3300 本，每本 3 个文件）会看到明确错误；调高阈值需要改 `ZIP_LIMITS` 并同步恢复端。
- 部分报错前缀变为「ZIP 结构校验失败：…」（来自 `validateBackupZip` 的包装）；原有测试正则全部通过。

**兼容性边界（有意拒绝，不静默处理）**
- 不支持：ZIP64（任何形态）、分卷、加密、method 0/8 以外、`versionNeeded > 20`、未支持通用标志位。
- 要求中央目录紧邻 EOCD：带数字签名记录 / 自解压前缀（cdOffset 相对文件头有偏移）的 zip 会被拒——本应用自己的备份（`createZip`）与常见工具（Windows 资源管理器、7-Zip、macOS）的正常包不受影响；这是「不支持就明确拒绝」。
- 路径白名单仍是 `restoreEngine.isAllowedRestorePath`（按数据布局，不是扩展名）。任务书「不安全文件类型」在 zipStore 层体现为**特殊文件属性**（符号链接 / 设备 / socket / 重解析点）拒绝；没有加扩展名白名单（books / covers / fonts 的文件名本来不限制扩展名，加会破坏既有兼容）。
- 查重始终大小写不敏感（即便在 Linux）——按 Windows 语义，与 `restoreEngine` 原实现一致。

**已知限制**
- **流式解压未落地**：仍整包读入 + `readZip` 解压全部条目并保留（峰值 ≈ zip + 1×解压总量，chunkSize 修复后不再 2×）；`validateBackupZip` 仍是同步返回 entries。评估数据与后续方案见 §4。
- `readZip` 仍按 1GB 上限整包解压；512MB 单文件声明 → 会分配 ~512MB 的 chunkSize 缓冲（1×，不超限）。
- `unzipToDirectory` 的 `assertExistingPathInside` 不防 TOCTOU（既有说明，威胁模型是恶意 zip 不是本机提权）。
- 未跑全部历史浏览器探针（仅 75 / 86）；未做真实公网、electron-builder 安装包验证（与阶段 5 相同）。
- `_probe81` 的 3 个既有 FAIL 等历史探针问题未动。

---

## 8. 阶段 6 验收标准

| 验收标准 | 结论 |
|---|---|
| 备份导入失败时不修改现有数据 | ✅ `restoreTransaction.test.mjs` 27 个坏包（含新增本地头不一致 ×2、符号链接）× 每条断言「400 + `treeDigest` 逐字节不变 + 无快照 + 无 journal/staging」；校验全部发生在写 journal/staging 之前 |
| ZIP 解析器能够明确拒绝不支持或违反安全限制的压缩文件 | ✅ `zipSecurity.test.mjs` 113 条（14 条要求逐条覆盖，全部中文错误） |
| ZIP 限制与恢复事务机制兼容 | ✅ 恢复流程未改；`RESTORE_LIMITS === ZIP_LIMITS` 同一对象；`npm run check` 全绿；`_probe75` 39/0、`_probe86` 33/0 |

**下一步**：阶段 6 完成，可进入阶段 7（AI 能力边界 / 上下文徽标 / 隐私提示）或其它指定任务。

---

## 9. Git

- 独立提交：`feat(phase-6): ZIP 安全/可靠性增强（zipStore 统一限制 + 本地头一致性 + 路径/特殊条目 + 流式评估）`
- 提交范围：`zipStore.js`、`restoreEngine.js`、`tools/zipSecurity.test.mjs`（新）、`tools/zipStreamEval.js`（新）、`tools/restoreTransaction.test.mjs`、`tools/run-tests.mjs`、`package.json`、`docs/perf-zip-stream-20261226.json`（新）、`docs/PHASE-6-REPORT-20261226.md`（新）、`docs/HANDOFF-20261226.md`、`README.md`。
