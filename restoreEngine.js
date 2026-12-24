/* 备份恢复事务引擎（工程优化阶段 2）
   ────────────────────────────────────────────────────────────────
   目标：**保留覆盖式恢复语义**，同时把「逐条覆盖当前目录」升级为可校验、可回滚、崩溃可恢复的事务。

   覆盖式语义（成功时）：
     · 备份里有的文件 → 覆盖当前同路径文件；
     · 备份里没有的文件 → 保留当前原文件（**不删除**）；
     · 备份里的新文件 → 写入；
     · 不整体清空数据目录。
   实现方式：先把「当前完整数据目录」复制进 staging，再把备份条目覆盖进 staging；
   所以 staging 天然满足「备份覆盖 + 其余保留」，最后整目录切换。

   恢复流程（对应任务书 2.1–2.3）：
     1. 读 zip 到内存 → **只读校验**（ZIP 结构/中央目录、条目数、单文件与累计解压大小、
        压缩比、路径合法性、重名、目录/文件冲突、允许路径白名单、CRC32、JSON 格式、
        manifest 版本、集合/设置结构）。任何一步失败 → 直接抛错，**磁盘一个字节都没改**。
     2. 写恢复日志（journal，位于 dataDir 的父目录，崩溃后仍能读到）。
     3. 建 staging（与 dataDir 同父目录 → 同卷）：复制当前数据（含 backups/，不含 tmp/ 与锁文件）；
        再把当前数据复制一份到 `staging/backups/pre-restore-<时间>/` 作为恢复前快照。
     4. 把备份条目写入 staging（覆盖同路径 / 写入新增 / 目录条目建目录）。
     5. 校验 staging 最终状态（manifest、所有 JSON、集合结构）——等价于校验「恢复后的数据」。
     6. 切换（同一父目录内 rename，同卷原子）：
          dataDir → .mw-restore-<scope>-old-<id>
          staging → dataDir
        任何一步失败 → 回滚：把 old 改回 dataDir，并尽量把快照放回 dataDir/backups/。
     7. 切换后再校验一次 dataDir；写 journal phase=committed；删除 old 目录与 journal。

   崩溃恢复（startup）：
     `recoverInterruptedRestore(dataDir)` 在 server 启动时、ensureDataDir 之前调用：
       · journal 不存在 → 清理本 dataDir 作用域遗留的 staging/old 临时目录；
       · phase=committed → 新数据已提交：删 old/staging/journal；
       · 其它 phase（未提交）：
           - old 存在：回滚（若 dataDir 是新目录先删，再把 old 改回 dataDir；尽量恢复快照）；
           - old 不存在且 dataDir 存在：还没切换，丢弃 staging 即可（原数据未动）；
           - dataDir 与 old 都不存在、staging 存在：尝试把 staging 切过去并校验（最后兜底）。
     崩溃可能发生在任何一步；判断以「磁盘上目录的实际存在状态」为准，不单靠 phase 字段。

   跨卷/非原子性说明：
     staging 与 old 都放在 dataDir 的**父目录**，与 dataDir 同一卷（除非 dataDir 自身是挂载点）。
     同卷 rename 是原子替换；若因跨卷（EXDEV）或占用导致 rename 失败 → 走上面的回滚分支。
     不把「写进 staging」当成已提交：只有 rename 切换成功且切换后校验通过才算提交。
   并发：恢复期间的数据写入隔离由 dataGate（dataApi/server）负责；本模块假定调用方已排空写入。

   测试钩子（仅测试用，生产不传）：
     hooks.afterStagingCreated / afterSnapshot / beforeApplyEntry / beforeSwap /
     afterRenameOld / afterSwap / afterCommitJournal
     钩子抛错 → 走真实失败回滚路径；抛 `{simulateCrash:true}` 的错误 → 不清理现场，模拟进程崩溃，
     留给 recoverInterruptedRestore 处理。 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zipStore = require('./zipStore.js');
const { SERVER_LOCK_NAME } = require('./dataDirLock.js');

const DATA_VERSION = 1;

/* 恢复/导入的资源上限（阶段 2 的「最小校验」，阶段 6 会在 zipStore 层进一步统一）。
   取值依据（个人本地应用的真实备份）：
     · 条目数：一本书 = 1 文件 + 1 封面 + 1 索引 + 若干集合；1000 本书约 3000 条目，10000 留余量；
     · 单文件解压：与流式上传上限一致（512MB）——一本书不可能更大；
     · 累计解压：1GB —— 个人书库（几十到几百 MB）足够，超过视为异常包；
     · 压缩比：JSON 文本通常 5–20 倍，EPUB/图片/字体本身已压缩约 1 倍；200 倍留足余量，
       能挡住「1MB → 1GB」这类典型压缩炸弹。 */
const RESTORE_LIMITS = {
  maxEntries: 10000,
  maxSingleUncompressed: 512 * 1024 * 1024,
  maxTotalUncompressed: 1024 * 1024 * 1024,
  maxCompressionRatio: 200
};

const JOURNAL_PREFIX = '.mw-restore-journal-';
const SIDE_PREFIX = '.mw-restore-';

class RestoreError extends Error {
  constructor(message, { status = 500, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'RestoreError';
    this.status = status;
    this.isRestoreError = true;
  }
}
function invalid(message, cause) {
  return new RestoreError(message, { status: 400, cause });
}

/* ---------- 路径工具 ---------- */

function scopeOf(dataDir) {
  return crypto.createHash('sha1').update(path.resolve(dataDir).toLowerCase()).digest('hex').slice(0, 10);
}
function journalPathFor(dataDir) {
  return path.join(path.dirname(path.resolve(dataDir)), `${JOURNAL_PREFIX}${scopeOf(dataDir)}.json`);
}
function sideDirFor(dataDir, kind, id) {
  return path.join(path.dirname(path.resolve(dataDir)), `${SIDE_PREFIX}${scopeOf(dataDir)}-${kind}-${id}`);
}
function isInsideOrEqual(rootAbs, targetAbs) {
  const rel = path.relative(rootAbs, targetAbs);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel.split(path.sep)[0] !== '..';
}
function formatStamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------- journal ---------- */

async function writeJournal(dataDir, journal) {
  const jp = journalPathFor(dataDir);
  const tmp = `${jp}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(journal, null, 2), 'utf8');
  await fsp.rename(tmp, jp);
}
async function removeJournal(dataDir) {
  try { await fsp.rm(journalPathFor(dataDir), { force: true }); } catch { /* 清理失败不致命 */ }
}
async function readJournal(dataDir) {
  try {
    const text = await fsp.readFile(journalPathFor(dataDir), 'utf8');
    const obj = JSON.parse(text);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

/* ---------- 备份校验（纯内存，不写盘） ---------- */

const LIB_SUBDIRS = new Set(['collections', 'books', 'covers', 'index', 'fonts']);
const TOP_DIRS = new Set(['library', 'settings', 'notes', 'tasks']);

/* 判断规范化后的相对路径是否属于「允许恢复的数据布局」。
   为什么要有白名单：恢复会往数据目录写文件；不能让一个伪造的备份把任意脚本/可执行文件
   写进 data/ 之外或不该有的位置。允许范围 = 当前应用自己产生的数据布局：
     manifest.json
     settings/<scope>.json
     library/{collections,index}/*.json  library/{books,covers,fonts}/*
     notes/notes.json   tasks/tasks.json
   （backups/、tmp/、.server.lock 在前一步已按「跳过」处理，不在此列。） */
function isAllowedRestorePath(segs, isDir) {
  if (segs.length === 1) {
    if (isDir) return TOP_DIRS.has(segs[0]);
    return segs[0] === 'manifest.json';
  }
  const top = segs[0];
  if (top === 'settings') {
    return segs.length === 2 && !isDir && /^[a-z0-9_-]+\.json$/i.test(segs[1]);
  }
  if (top === 'notes') return segs.length === 2 && !isDir && segs[1] === 'notes.json';
  if (top === 'tasks') return segs.length === 2 && !isDir && segs[1] === 'tasks.json';
  if (top === 'library') {
    const second = segs[1];
    if (segs.length === 2) return isDir && LIB_SUBDIRS.has(second);
    if (!LIB_SUBDIRS.has(second)) return false;
    if (segs.length === 3) {
      const leaf = segs[2];
      if (!leaf || leaf.endsWith('.tmp')) return false;
      /* 允许目录条目（正常备份不会出现 books/ 下的子目录；若出现，由后面的「目录/文件冲突」检查兜底） */
      if (isDir) return true;
      if (second === 'collections' || second === 'index') return /\.json$/i.test(leaf);
      return true; // books / covers / fonts：文件名不限制扩展名（上传时可由 ?ext= 决定）
    }
    return false;
  }
  return false;
}

/* 规范化 + 安全校验单个 ZIP 条目名。返回 { skip } 或 { skip:false, name, isDir }。 */
function classifyEntryName(rawName) {
  let name = String(rawName == null ? '' : rawName).replace(/\\/g, '/');
  if (!name) throw invalid('ZIP 内含空文件名条目，拒绝恢复');
  if (name.includes('\0')) throw invalid('ZIP 内含 NUL 字符路径，拒绝恢复');
  if (/^\/|^[a-zA-Z]:/.test(name)) throw invalid(`备份内含绝对路径，拒绝恢复：${rawName}`);
  const isDir = name.endsWith('/');
  if (isDir) name = name.slice(0, -1);
  if (!name) throw invalid(`备份内含非法路径：${rawName}`);
  const segs = name.split('/');
  if (segs.some(s => s === '' || s === '.' || s === '..')) {
    throw invalid(`备份内含越界或非法路径（空段 / . / ..），拒绝恢复：${rawName}`);
  }
  for (const seg of segs) {
    if (seg.includes(':')) throw invalid(`备份路径的段名不能包含冒号（NTFS 数据流 / 盘符）：${rawName}`);
    if (/[\u0000-\u001f]/.test(seg)) throw invalid(`备份路径含控制字符，拒绝恢复：${rawName}`);
    if (/[ .]$/.test(seg)) throw invalid(`备份路径的段名不能以点或空格结尾（Windows 会忽略）：${rawName}`);
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(seg)) throw invalid(`备份路径含 Windows 保留设备名，拒绝恢复：${rawName}`);
  }
  /* 运行期目录/文件：旧备份里可能带着 backups/（旧版 zipDirectory 未排除），跳过不算错误；
     tmp/、锁文件、*.tmp 一律跳过，不写入恢复结果。 */
  if (segs[0] === 'tmp' || segs[0] === 'backups') return { skip: true };
  if (name === SERVER_LOCK_NAME || name.startsWith(SERVER_LOCK_NAME + '.')) return { skip: true };
  if (name.toLowerCase().endsWith('.tmp')) return { skip: true };
  if (!isAllowedRestorePath(segs, isDir)) throw invalid(`备份内含不支持的数据路径，拒绝恢复：${rawName}`);
  return { skip: false, name, isDir };
}

function parseJsonText(text, label) {
  let s = String(text);
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  try { return JSON.parse(s); } catch (err) { throw invalid(`备份内 JSON 文件损坏：${label}（${err.message}）`); }
}
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/* 对一个 JSON 文件的内容按路径规则做「结构 / 版本兼容」校验。 */
function validateJsonValue(rel, value) {
  const name = rel.replace(/\\/g, '/');
  if (name === 'manifest.json') {
    if (!isPlainObject(value)) throw invalid('manifest.json 不是对象，拒绝恢复');
    if (!Number.isInteger(value.dataVersion) || value.dataVersion < 1) throw invalid('manifest.json 缺少合法的 dataVersion，拒绝恢复');
    if (value.dataVersion > DATA_VERSION) {
      throw invalid(`备份数据版本（dataVersion=${value.dataVersion}）高于当前程序支持的版本（${DATA_VERSION}），请先升级程序再恢复`);
    }
    return;
  }
  if (name.startsWith('settings/')) {
    if (!isPlainObject(value)) throw invalid(`设置文件不是 JSON 对象：${name}`);
    return;
  }
  if (name.startsWith('library/collections/') || name === 'notes/notes.json' || name === 'tasks/tasks.json') {
    if (!Array.isArray(value)) throw invalid(`集合文件不是数组：${name}`);
    if (value.some(r => !isPlainObject(r))) throw invalid(`集合文件内含非对象记录：${name}`);
    return;
  }
  if (name.startsWith('library/index/')) {
    if (!Array.isArray(value) && !(isPlainObject(value) && Array.isArray(value.chunks))) throw invalid(`索引文件不是数组：${name}`);
    return;
  }
}

/**
 * 校验备份 zip 是否可恢复。**只读内存**，不写任何文件。
 * @returns {{ entries: Array<{name, isDir, data}>, manifest: object, skipped: number, entryCount: number }}
 * @throws {RestoreError} status=400
 */
function validateBackupZip(zipBuffer) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length === 0) throw invalid('备份文件为空或无法读取');
  let info;
  try { info = zipStore.inspectZip(zipBuffer); }
  catch (err) { throw invalid(`ZIP 结构校验失败：${err.message}`, err); }
  if (info.entryCount === 0) throw invalid('备份 zip 里没有任何文件');
  if (info.entryCount > RESTORE_LIMITS.maxEntries) {
    throw invalid(`备份条目数超过上限 ${RESTORE_LIMITS.maxEntries}（实际 ${info.entryCount}）`);
  }
  /* 先看单文件上限（只看中央目录声明，不解压） */
  for (const e of info.entries) {
    if (e.uncompressedSize > RESTORE_LIMITS.maxSingleUncompressed) {
      throw invalid(`备份内单个文件解压后超过上限 ${RESTORE_LIMITS.maxSingleUncompressed} 字节：${e.name}`);
    }
  }
  if (info.totalUncompressed > RESTORE_LIMITS.maxTotalUncompressed) {
    throw invalid(`备份解压后的总大小超过上限 ${RESTORE_LIMITS.maxTotalUncompressed} 字节（实际 ${info.totalUncompressed}）`);
  }
  if (info.totalUncompressed > 0 && info.totalUncompressed / zipBuffer.length > RESTORE_LIMITS.maxCompressionRatio) {
    throw invalid(`备份压缩比异常（${(info.totalUncompressed / zipBuffer.length).toFixed(0)} 倍，上限 ${RESTORE_LIMITS.maxCompressionRatio} 倍），疑似压缩炸弹，拒绝恢复`);
  }

  /* 先只凭中央目录做「条目数/大小/路径/重名/冲突」检查（解压前） */
  const seenEntries = [];      // [{ lower, name, isDir }]（重名检测用）
  const files = new Map();     // 小写文件路径 → 原始名
  const dirs = new Set();      // 小写目录路径（显式目录条目 + 由文件路径隐含的父目录）
  const classified = [];
  for (const e of info.entries) {
    if (e.uncompressedSize > 1024 * 1024 && e.compressedSize > 0 && e.uncompressedSize / e.compressedSize > RESTORE_LIMITS.maxCompressionRatio) {
      throw invalid(`备份内单个文件压缩比异常（${(e.uncompressedSize / e.compressedSize).toFixed(0)} 倍）：${e.name}`);
    }
    const c = classifyEntryName(e.name);
    if (c.skip) { classified.push({ skip: true }); continue; }
    const lower = c.name.toLowerCase();
    seenEntries.push({ lower, name: c.name, isDir: c.isDir });
    if (c.isDir) {
      dirs.add(lower);
    } else {
      if (!files.has(lower)) files.set(lower, c.name);
      /* 文件路径隐含的父目录 */
      const parts = lower.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    classified.push(c);
  }
  /* 目录 / 文件路径冲突：同一个路径既是文件又是目录（含「文件 A 的父路径被另一文件占用」）。
     先查冲突再查重复：`x.epub` 文件 + `x.epub/` 目录条目按冲突报（而不是「重名」）。 */
  for (const f of files.keys()) {
    if (dirs.has(f)) throw invalid(`备份内路径冲突：${f} 同时是文件与目录，拒绝恢复`);
  }
  /* 重复路径：同一路径出现多次（Windows 下大小写不敏感，按小写比较） */
  const seen = new Set();
  for (const e of seenEntries) {
    if (seen.has(e.lower)) throw invalid(`备份内含重复路径：${e.name}，拒绝恢复`);
    seen.add(e.lower);
  }
  /* 至少要有一个非跳过文件 */
  if (files.size === 0) throw invalid('备份 zip 里没有可恢复的数据文件');

  /* 解压 + CRC32 校验（zipStore.readZip 内部逐条校验 CRC 与解压后大小） */
  let rawEntries;
  try { rawEntries = zipStore.readZip(zipBuffer); }
  catch (err) { throw invalid(`ZIP 校验失败：${err.message}`, err); }

  /* 解压结果与预检结果逐条对应（同序） */
  const entries = [];
  let manifest = null;
  let skipped = 0;
  for (let i = 0; i < rawEntries.length; i++) {
    const re = rawEntries[i];
    const c = classified[i];
    if (!c || c.skip) { skipped++; continue; }
    const entry = { name: c.name, isDir: c.isDir, data: re.data };
    if (!c.isDir && c.name.toLowerCase().endsWith('.json')) {
      const parsed = parseJsonText(re.data.toString('utf8'), c.name);
      validateJsonValue(c.name, parsed);
      if (c.name === 'manifest.json') manifest = parsed;
    }
    entries.push(entry);
  }
  if (!manifest) throw invalid('备份缺少 manifest.json，无法确认数据版本，拒绝恢复');
  return { entries, manifest, skipped, entryCount: info.entryCount };
}

/* ---------- 目录状态校验（用于 staging 与切换后的最终校验） ---------- */

async function walkRelativeFiles(dir, relDir = '', out = []) {
  let ents;
  try { ents = await fsp.readdir(path.join(dir, relDir), { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return out; throw err; }
  for (const ent of ents) {
    const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
    if (!relDir && (ent.name === 'tmp' || ent.name === 'backups' || ent.name === SERVER_LOCK_NAME)) continue;
    if (ent.isDirectory()) await walkRelativeFiles(dir, rel, out);
    else if (ent.isFile()) out.push(rel);
  }
  return out;
}

/**
 * 校验一个数据目录的最终状态是否结构合法（staging 校验 / 切换后校验 / 崩溃恢复后的确认）。
 * 不通过 → 抛 RestoreError(400)。
 * @returns {Promise<{ files: number, jsonFiles: number }>}
 */
async function validateDataDirState(dir) {
  const files = await walkRelativeFiles(dir);
  let manifest = null;
  let jsonFiles = 0;
  for (const rel of files) {
    if (!rel.toLowerCase().endsWith('.json')) continue;
    let text;
    try { text = await fsp.readFile(path.join(dir, rel), 'utf8'); }
    catch (err) { throw invalid(`最终数据校验失败：无法读取 ${rel}（${err.code || err.message}）`); }
    let parsed;
    try { parsed = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text); }
    catch (err) { throw invalid(`最终数据校验失败：${rel} 不是合法 JSON（${err.message}）`); }
    try { validateJsonValue(rel, parsed); }
    catch (err) { throw invalid(`最终数据校验失败：${err.message}`); }
    jsonFiles++;
    if (rel === 'manifest.json') manifest = parsed;
  }
  if (!manifest) throw invalid('最终数据校验失败：缺少 manifest.json');
  return { files: files.length, jsonFiles };
}

/* ---------- 复制辅助 ---------- */

/* 把当前数据目录内容复制到 staging：跳过 tmp/（临时文件），其余含 backups/、manifest、各模块数据，
   **以及 .server.lock**——新数据目录必须继续带着当前进程的单写者锁（否则切换完成后锁凭空消失，
   第二个进程就能趁虚而入了）。锁文件由 dataDirLock 在启动时创建，内容是当前 PID，原样复制即可。
   覆盖式语义的基础：备份里没有的现有文件必须保留下来。 */
async function copyCurrentIntoStaging(root, stagingDir) {
  let ents;
  try { ents = await fsp.readdir(root, { withFileTypes: true }); }
  catch (err) {
    if (err.code === 'ENOENT') return; // 极端：数据目录尚不存在 → staging 从空白开始
    throw err;
  }
  for (const ent of ents) {
    if (ent.name === 'tmp') continue;
    await fsp.cp(path.join(root, ent.name), path.join(stagingDir, ent.name), { recursive: true, force: true });
  }
}

/* 恢复前快照：当前数据完整副本（不含 tmp/backups/锁），写到 staging/backups/pre-restore-.../ */
async function copySnapshot(root, snapDest) {
  await fsp.mkdir(snapDest, { recursive: true });
  let ents;
  try { ents = await fsp.readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return; throw err; }
  for (const ent of ents) {
    if (ent.name === 'tmp' || ent.name === 'backups' || ent.name === SERVER_LOCK_NAME) continue;
    await fsp.cp(path.join(root, ent.name), path.join(snapDest, ent.name), { recursive: true, force: true });
  }
}

function existsSync(p) { try { return fs.existsSync(p); } catch { return false; } }

/* 把快照从 staging 复制回「已回滚的 dataDir/backups/」——回滚后用户仍有一份恢复前快照可查。 */
async function rescueSnapshot(stagingDir, snapshotRel, targetDataDir) {
  try {
    const src = path.join(stagingDir, snapshotRel);
    if (!existsSync(src)) return false;
    const dst = path.join(targetDataDir, snapshotRel);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    await fsp.cp(src, dst, { recursive: true, force: true });
    return true;
  } catch { return false; }
}

/* 回滚：把 old 目录换回 dataDir，并尽量保留「恢复前快照」。
   · 新目录已就位（rename staging→dataDir 成功过）：快照在**新 dataDir** 的 backups/ 下，
     删除新目录前先把它搬到父目录临时位置，换回 old 后再放回去；
   · 还没切完（dataDir 缺失）：快照仍在 staging 的 backups/ 下。
   最后删掉 staging 与临时快照。返回快照是否保留成功（失败不影响回滚本身）。 */
async function rollbackDirectories({ root, oldDir, stagingDir, snapshotRel, id }) {
  const parent = path.dirname(root);
  const scope = scopeOf(root);
  let snapshotSource = null;
  if (snapshotRel) {
    if (existsSync(path.join(root, snapshotRel))) snapshotSource = root;
    else if (existsSync(path.join(stagingDir, snapshotRel))) snapshotSource = stagingDir;
  }
  let rescueTmp = null;
  if (snapshotSource === root) {
    rescueTmp = path.join(parent, `${SIDE_PREFIX}${scope}-rescue-${id || 'x'}`);
    await fsp.cp(path.join(root, snapshotRel), rescueTmp, { recursive: true, force: true });
  }
  if (existsSync(root)) await fsp.rm(root, { recursive: true, force: true });
  if (existsSync(oldDir)) await fsp.rename(oldDir, root);
  let snapshotKept = false;
  try {
    if (rescueTmp) {
      await fsp.mkdir(path.dirname(path.join(root, snapshotRel)), { recursive: true });
      await fsp.cp(rescueTmp, path.join(root, snapshotRel), { recursive: true, force: true });
      snapshotKept = true;
    } else if (snapshotSource === stagingDir) {
      snapshotKept = await rescueSnapshot(stagingDir, snapshotRel, root);
    }
  } finally {
    if (rescueTmp) await fsp.rm(rescueTmp, { recursive: true, force: true }).catch(() => {});
  }
  if (existsSync(stagingDir)) await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  return snapshotKept;
}

/* ---------- 恢复主流程 ---------- */

/**
 * 执行一次事务化恢复。**调用方必须先关闸并排空写入**（dataGate.runExclusive + writeQueue.waitForIdle）。
 * @param {{ dataDir: string, zipBuffer: Buffer, hooks?: object, now?: Date }} opts
 * @returns {Promise<{ok:true, files:number, snapshot:string, entries:number, restoreId:string, skipped:number}>}
 */
async function performRestore({ dataDir, zipBuffer, hooks = {}, now = new Date() } = {}) {
  const root = path.resolve(dataDir);
  const parent = path.dirname(root);
  const id = `${now.getTime().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const stagingDir = sideDirFor(root, 'staging', id);
  const oldDir = sideDirFor(root, 'old', id);
  const snapshotRel = `backups/pre-restore-${formatStamp(now)}-${id.slice(-4)}`;

  /* 1) 纯内存校验：失败时磁盘完全未动 */
  const validated = validateBackupZip(zipBuffer);
  const entries = validated.entries;

  const journal = {
    app: 'my-workbench',
    id,
    dataDir: root,
    stagingDir,
    oldDir,
    snapshotRel,
    phase: 'staging',
    startedAt: now.toISOString(),
    entryCount: entries.length
  };

  let swapStarted = false;
  let oldRenamed = false;
  let newRenamed = false;

  try {
    await writeJournal(root, journal);
    await fsp.mkdir(stagingDir, { recursive: false });
    await hooks.afterStagingCreated?.({ stagingDir, oldDir, journal });

    /* 2) staging = 当前数据完整副本（保留备份中不存在的文件） */
    await copyCurrentIntoStaging(root, stagingDir);
    /* tmp/ 是原子写中转目录：复制时跳过（里面是临时文件），但新数据目录仍要保留这个空目录，
       否则恢复后第一次 atomicWrite 之前 readdir(tmp) 会 ENOENT（原 dataApi.test 也断言它存在）。 */
    await fsp.mkdir(path.join(stagingDir, 'tmp'), { recursive: true });
    /* 3) 恢复前快照（放 staging/backups/ 下，切换成功后自然成为新 dataDir 的一部分） */
    await copySnapshot(root, path.join(stagingDir, snapshotRel));
    await hooks.afterSnapshot?.({ stagingDir, oldDir, journal });

    /* 4) 备份条目覆盖进 staging */
    let applied = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      await hooks.beforeApplyEntry?.({ name: e.name, index: i });
      const target = path.resolve(stagingDir, e.name);
      if (!isInsideOrEqual(stagingDir, target) || target === stagingDir) throw invalid(`备份条目路径越界：${e.name}`);
      if (e.isDir) {
        await fsp.mkdir(target, { recursive: true });
        continue;
      }
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, e.data);
      applied++;
    }
    await hooks.afterApply?.({ stagingDir, oldDir, journal });

    /* 5) 校验「恢复后的最终数据」（staging） */
    await validateDataDirState(stagingDir);
    await hooks.beforeSwap?.({ stagingDir, oldDir, journal });

    /* 6) 切换：同父目录 rename（同卷原子）。先 old、再 staging→dataDir */
    await writeJournal(root, { ...journal, phase: 'swapping' });
    swapStarted = true;
    await fsp.rename(root, oldDir);
    oldRenamed = true;
    await hooks.afterRenameOld?.({ dataDir: root, oldDir, stagingDir, journal });
    await fsp.rename(stagingDir, root);
    newRenamed = true;
    await hooks.afterSwap?.({ dataDir: root, oldDir, stagingDir, journal });

    /* 7) 切换后再校验 dataDir；然后写 committed，清理 old 与 journal */
    await validateDataDirState(root);
    await writeJournal(root, { ...journal, phase: 'committed', committedAt: new Date().toISOString() });
    await hooks.afterCommitJournal?.({ dataDir: root, oldDir, stagingDir, journal });
    try { await fsp.rm(oldDir, { recursive: true, force: true }); } catch { /* 清理失败留待下次启动清理 */ }
    await removeJournal(root);
    return { ok: true, files: applied, snapshot: snapshotRel, entries: entries.length, skipped: validated.skipped, restoreId: id };
  } catch (err) {
    /* 测试模拟「进程崩溃」：不清理、不回滚，留下现场给 recoverInterruptedRestore */
    if (err && err.simulateCrash === true) throw err;

    if (swapStarted && oldRenamed) {
      /* 已开始切换 → 回滚：删掉新目录（若已切过去），把 old 改回 dataDir，尽量救回快照 */
      try {
        await writeJournal(root, { ...journal, phase: 'rolling-back' }).catch(() => {});
        await rollbackDirectories({ root, oldDir, stagingDir, snapshotRel, id });
        await removeJournal(root);
      } catch (rbErr) {
        throw new RestoreError(`恢复失败且自动回滚未完成（下次启动会继续恢复）：${err.message}；回滚错误：${rbErr.message}`, { status: 500, cause: err });
      }
      throw new RestoreError(`恢复失败，已回滚到恢复前状态：${err.message}`, { status: 500, cause: err });
    }

    /* 尚未开始切换：当前数据完全未动，清掉 staging 与 journal 即可 */
    try { await fsp.rm(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
    await removeJournal(root);
    if (err && err.isRestoreError) throw err;
    throw new RestoreError(`恢复失败（当前数据未改动）：${err && err.message ? err.message : String(err)}`, { status: 500, cause: err });
  }
}

/* ---------- 启动恢复（崩溃后的未完成恢复） ---------- */

async function cleanupOrphans(root) {
  const parent = path.dirname(root);
  const scope = scopeOf(root);
  const prefixes = [`${SIDE_PREFIX}${scope}-staging-`, `${SIDE_PREFIX}${scope}-old-`, `${SIDE_PREFIX}${scope}-rescue-`];
  let names = [];
  try { names = await fsp.readdir(parent); } catch { return 0; }
  let removed = 0;
  for (const n of names) {
    if (!prefixes.some(p => n.startsWith(p))) continue;
    try { await fsp.rm(path.join(parent, n), { recursive: true, force: true }); removed++; } catch { /* ignore */ }
  }
  return removed;
}

function isSafeSidePath(p, parent, scope) {
  if (typeof p !== 'string') return false;
  const abs = path.resolve(p);
  if (path.dirname(abs) !== parent) return false;
  const base = path.basename(abs);
  return base.startsWith(`${SIDE_PREFIX}${scope}-`) && !base.includes('..');
}

/**
 * 启动时调用（在 ensureDataDir 之前、已持有单写者锁）：检测并处理未完成的恢复。
 * @returns {Promise<{recovered:boolean, action?:string}>}
 */
async function recoverInterruptedRestore(dataDir) {
  const root = path.resolve(dataDir);
  const parent = path.dirname(root);
  const scope = scopeOf(root);
  const journal = await readJournal(root);

  if (!journal) {
    const removed = await cleanupOrphans(root);
    return { recovered: removed > 0, action: removed ? 'cleaned-orphans' : 'none' };
  }

  const stagingDir = journal.stagingDir;
  const oldDir = journal.oldDir;
  if (!isSafeSidePath(stagingDir, parent, scope) || !isSafeSidePath(oldDir, parent, scope)) {
    await removeJournal(root);
    return { recovered: true, action: 'invalid-journal-removed' };
  }
  const snapshotRel = typeof journal.snapshotRel === 'string' && /^backups\/pre-restore-[A-Za-z0-9-]+$/.test(journal.snapshotRel)
    ? journal.snapshotRel : null;

  /* 已提交：保留新数据，清理 old / staging / journal */
  if (journal.phase === 'committed') {
    if (existsSync(oldDir)) await fsp.rm(oldDir, { recursive: true, force: true }).catch(() => {});
    if (existsSync(stagingDir)) await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    await removeJournal(root);
    return { recovered: true, action: 'completed-cleanup' };
  }

  /* 未提交 + old 存在 → 回滚到 old（数据一致回到恢复前） */
  if (existsSync(oldDir)) {
    await rollbackDirectories({ root, oldDir, stagingDir, snapshotRel, id: journal.id || 'x' });
    await removeJournal(root);
    return { recovered: true, action: 'rolled-back' };
  }

  /* old 不存在、root 存在：还没开始切换（root 是原始数据）→ 丢弃 staging */
  if (existsSync(root)) {
    if (existsSync(stagingDir)) await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    await removeJournal(root);
    return { recovered: true, action: 'discarded-staging' };
  }

  /* root 与 old 都不存在：若 staging 完整，尝试完成切换并校验；否则交给 ensureDataDir 重建空目录 */
  if (existsSync(stagingDir)) {
    try {
      await fsp.rename(stagingDir, root);
      await validateDataDirState(root);
      await removeJournal(root);
      return { recovered: true, action: 'completed-switch' };
    } catch {
      /* 校验不过：保留现场日志，抛出让启动失败而不是静默带着坏数据继续 */
      throw new RestoreError('检测到未完成的恢复，但无法恢复到一致状态；请从 backups/pre-restore-* 快照手工恢复', { status: 500 });
    }
  }
  await removeJournal(root);
  return { recovered: true, action: 'nothing-to-recover' };
}

module.exports = {
  performRestore,
  recoverInterruptedRestore,
  validateBackupZip,
  validateDataDirState,
  journalPathFor,
  scopeOf,
  RESTORE_LIMITS,
  RestoreError
};
