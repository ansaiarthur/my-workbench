/* 我的工作台 · 服务端数据底座（数据迁移 Stage 0）
   把「数据目录布局 + 路径安全校验 + 原子写入」收在一个零依赖模块里，供 server.js 与测试复用。
   本阶段不接 HTTP 路由（Stage 1 才做），所以这里只关心文件系统语义，不关心请求/响应。

   设计约定（为什么这么定）：
   1. 全部 I/O 用异步：Stage 1 的路由 handler 里直接 await 即可，写几 MB 的 JSON 不会阻塞
      事件循环（server.js 还要同时服务静态资源与 AI 转发）。
      唯一同步的是 inDataRoot：它只做校验并返回路径，必须能「拿到结果就能用」，不该是 Promise。
   2. 数据目录 = 配置项，不是本项目目录。开发期是 <项目>/data/，打包后是 userData/data/，
      都能被 MW_DATA_DIR 覆盖，所以所有函数都显式接收 root，模块内不写死路径。
   3. 安全模型：所有来自 HTTP 参数的相对路径都必须过 inDataRoot。它同时做三层校验——
      词法（绝对路径 / .. / 冒号 / 设备名）、解析后包含关系、以及真实路径（符号链接/junction）校验。
   4. 写入唯一入口是 atomicWrite：先写 tmp/ 再 rename。这个函数存在的唯一理由就是
      断电/崩溃时目标文件要么是旧的要么是新的，绝不能是半截——因此写前 fsync，写失败必清临时文件。
   5. 本模块不打印日志：数据层只抛错，由调用方决定怎么记，避免用户数据路径散落到 stdout/日志里。 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

/* Windows 上并发 rename 偶发 EPERM/EBUSY（索引器 / 杀毒短暂占用目标文件）：
   有限次退避重试，其它错误（ENOSPC 等）立刻抛，不掩盖真问题。 */
const RENAME_RETRY_DELAYS = [20, 50, 100, 200];
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function renameWithRetry(from, to) {
  let lastErr;
  for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS.length; attempt++) {
    try { await fsp.rename(from, to); return; }
    catch (err) {
      lastErr = err;
      if (!RETRYABLE_RENAME_CODES.has(err && err.code) || attempt === RENAME_RETRY_DELAYS.length) throw err;
      await sleep(RENAME_RETRY_DELAYS[attempt]);
    }
  }
  throw lastErr;
}

/* 初始数据版本。将来结构变化时递增，迁移代码按版本号分支，不靠猜。 */
const DATA_VERSION = 1;
const MANIFEST_NAME = 'manifest.json';

/* 单个流式上传的字节上限（512MB）。
    书籍 EPUB 常见几十 MB，512MB 留足余量又不至于让人一个请求写满磁盘。
    注意这是「单文件」上限，不是总量上限——总量由用户自己掌握（个人本地应用）。 */
const MAX_STREAM_BYTES = 512 * 1024 * 1024;

/* readJson 的「文件不存在」哨兵。
   不用 null：null 是合法 JSON 值，用它当 fallback 会把「文件里真的写了 null」误判成「没有文件」。 */
const MISSING = Symbol('文件不存在');

/* ---------- 小工具 ---------- */

/* 错误信息里要告诉用户「收到的是什么」，但对象/数组直接插值会变成 [object Object] */
function describeValue(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return '数组';
  return typeof value;
}

/* Windows 文件系统大小写不敏感，但盘符/真实路径的大小写不一定与调用方传入的一致
   （例如用户配 MW_DATA_DIR=e:\...，realpath 返回 E:\...）。
   这里统一折成小写只用于比较，绝不用于返回路径或做实际文件操作。 */
function normalizeKey(absPath) {
  return process.platform === 'win32' ? absPath.toLowerCase() : absPath;
}

/* 判断 target 是否落在 root 内（或等于 root），只看词法路径，不碰文件系统。
   不能用 root.startsWith(target) 那种字符串前缀判断：root=C:\data 时 C:\data-evil 也会「前缀命中」。
   用 path.relative 的「.. 段」判断，分隔符与 Windows 大小写都由 path 模块处理（已实测 Node v26：win32 下不敏感）。 */
function isInsideOrEqual(rootAbs, targetAbs) {
  const rel = path.relative(normalizeKey(rootAbs), normalizeKey(targetAbs));
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel.split(path.sep)[0] !== '..';
}

function samePath(a, b) {
  return normalizeKey(path.resolve(a)) === normalizeKey(path.resolve(b));
}

/* 绝对路径的三种形态都要拦：
   - path.isAbsolute：当前平台的绝对路径（Windows 下含 C:\、\\server\share、/etc/passwd）
   - path.win32 / path.posix：跨平台兜底，避免以后在 Linux 上跑测试时漏判
   - /^[a-z]:/：Windows 的「驱动器相对路径」C:foo —— isAbsolute 返回 false，
     path.resolve 却会解析到 C 盘当前目录，是最容易被忽略的一种逃逸入口。 */
function looksAbsolute(p) {
  return path.isAbsolute(p) || path.win32.isAbsolute(p) || path.posix.isAbsolute(p) || /^[a-zA-Z]:/.test(p);
}

/* Windows 保留设备名。实测向 data/CON 写入会「成功」但内容进了控制台设备而不是文件，
   属于写成功却丢数据的坑，直接在路径层拒绝。结尾的点和空格 Windows 会忽略，所以先去干净再匹配。 */
const WIN_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
function isReservedWinName(segment) {
  const bare = segment.replace(/[ .]+$/, '');
  return WIN_RESERVED_NAME.test(bare);
}

function normalizeRoot(root) {
  if (typeof root !== 'string' || root.length === 0) {
    throw new Error(`数据根目录必须是字符串且不能为空（收到 ${describeValue(root)}）`);
  }
  return path.resolve(root);
}

/* 校验相对路径的「格式」，不碰文件系统。供 inDataRoot 与 atomicWrite 共用：
   atomicWrite 先做这一步，非法路径就不会触发建目录等副作用。 */
function checkRelPath(relPath) {
  if (typeof relPath !== 'string') {
    throw new Error(`数据路径必须是字符串（收到 ${describeValue(relPath)}）`);
  }
  if (relPath.length === 0 || relPath.trim() === '') {
    throw new Error('数据路径不能为空字符串');
  }
  if (relPath.includes('\0')) {
    throw new Error(`数据路径不能包含 NUL 空字符：${JSON.stringify(relPath)}`);
  }
  if (looksAbsolute(relPath)) {
    throw new Error(`数据路径必须是相对路径，不能是绝对路径（也不接受盘符路径）：${relPath}`);
  }

  /* 分隔符统一按 / 和 \ 切段：Windows 两种都认。
     这里直接拒绝所有 ".." 段，而不是「解析后检查是否还在根内」——
     数据目录里的规范路径永远不需要 ".."，全面禁止后就不存在「a/../b 到底算不算逃逸」的歧义。 */
  const segments = relPath.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new Error(`数据路径不允许包含 ".." 段（防止目录穿越）：${relPath}`);
  }
  for (const seg of segments) {
    /* 段内冒号 = NTFS 备用数据流（books.json:hidden 写的是另一个流）或非法文件名，一并拒绝。 */
    if (seg.includes(':')) {
      throw new Error(`数据路径的段名不能包含冒号（会形成 NTFS 备用数据流或非法文件名）：${relPath}`);
    }
    if (process.platform === 'win32' && isReservedWinName(seg)) {
      throw new Error(`数据路径包含 Windows 保留设备名，拒绝写入：${seg}`);
    }
    /* Windows 会忽略段名末尾的点和空格：`books.json.` 实际写到 books.json，
       可能被拿来别名覆盖同目录的另一个文件（不会越出根，但会写错对象），直接拒绝。
       单独的 "." 段是「当前目录」语义（最终会被根目录本身那条规则拦下），不在此列。 */
    if (process.platform === 'win32' && seg !== '.' && /[ .]$/.test(seg)) {
      throw new Error(`数据路径的段名不能以点或空格结尾（Windows 会忽略它们，可能别名到另一个文件）：${relPath}`);
    }
  }
  return relPath;
}

/* 读取并确认数据根目录可用，返回 realpath。
   inDataRoot 要求根目录已存在：不存在时没有「真实路径」可比，且调用方本应先 ensureDataDir。 */
function resolveRootReal(rootAbs) {
  let st;
  try {
    st = fs.statSync(rootAbs);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`数据根目录不存在：${rootAbs}（请先调用 ensureDataDir 创建）`, { cause: err });
    }
    throw new Error(`无法访问数据根目录：${rootAbs}（${err.code || err.message}）`, { cause: err });
  }
  if (!st.isDirectory()) {
    throw new Error(`数据根目录不是目录：${rootAbs}`);
  }
  try {
    return fs.realpathSync(rootAbs);
  } catch (err) {
    throw new Error(`无法解析数据根目录的真实路径：${rootAbs}（${err.code || err.message}）`, { cause: err });
  }
}

/* 真实路径校验：从 root 开始逐段往下走，遇到「已存在」的段就 realpath 一次，确认仍在 root 内。
   为什么不直接 realpathSync(目标)：写入的目标通常还不存在，realpath 会直接 ENOENT。
   为什么逐段而不是只对「最深已存在祖先」realpath 一次：
   如果祖先链里有一个悬空符号链接（lstat 看得到、realpath 解析不到），
   只找「最深的已存在祖先」会把它当成「不存在」而放行；逐段 lstat 能把它揪出来。
   注意：这里没有防 TOCTOU——校验完到真正写入之间，攻击者仍可能把目录换成 junction。
   威胁模型是「HTTP 参数不能越界」，不是防本机已拿到写权限的进程；真要防需要 openat/O_NOFOLLOW，
   Node 没有，详见交付说明。 */
function assertRealPathInside(rootAbs, rootReal, abs, relPath) {
  const rel = path.relative(rootAbs, abs);
  if (rel === '') return; // 指向根目录本身的情况已在外层拒绝
  let cursor = rootAbs;
  for (const seg of rel.split(path.sep)) {
    cursor = path.join(cursor, seg);
    try {
      fs.lstatSync(cursor);
    } catch (err) {
      /* 这一段不存在（或上级是文件）：从这里往后都还没被创建，不可能通过符号链接逃逸，停止即可。 */
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return;
      throw new Error(`数据路径无法校验真实位置（${relPath}）：${err.code || err.message}`, { cause: err });
    }
    let real;
    try {
      real = fs.realpathSync(cursor);
    } catch (err) {
      throw new Error(`数据路径越界：路径中有悬空符号链接，无法确认真实位置：${relPath}`, { cause: err });
    }
    if (!isInsideOrEqual(rootReal, real)) {
      throw new Error(`数据路径越界：真实路径（可能经符号链接/junction）不在数据根目录内：${relPath}`);
    }
  }
}

/* ---------- 对外 API ---------- */

/* 确保数据目录骨架存在：root、root/tmp、root/backups，以及 root/manifest.json。
   幂等：manifest 已存在就原样返回，绝不覆盖——里面可能有用户的迁移记录。
   manifest 已存在但读不出来时抛错而不是重建：宁可启动失败让人来看，也不能悄悄抹掉迁移历史。 */
async function ensureDataDir(root) {
  const rootAbs = normalizeRoot(root);
  const dirs = [
    ['数据根目录', rootAbs],
    ['tmp 目录', path.join(rootAbs, 'tmp')],
    ['backups 目录', path.join(rootAbs, 'backups')]
  ];
  for (const [label, dir] of dirs) {
    try {
      await fsp.mkdir(dir, { recursive: true });
    } catch (err) {
      throw new Error(`创建${label}失败：${dir}（${err.code || err.message}）`, { cause: err });
    }
  }
  /* 目录可能整个是从别处拷来的，里面也许已经存在指向根外的 junction。
     建完再按与对外路径相同的安全口径确认一次，避免「tmp/ 被换成 junction 后原子写把数据写到根外」。
     注意这是本地防呆，不是防 TOCTOU：真正写入前仍可能被替换，见 assertRealPathInside 的说明。 */
  inDataRoot(rootAbs, 'tmp');
  inDataRoot(rootAbs, 'backups');

  let existing;
  try {
    existing = await readJson(rootAbs, MANIFEST_NAME, MISSING);
  } catch (err) {
    throw new Error(`数据目录里的 ${MANIFEST_NAME} 读取失败，为避免覆盖已有迁移记录，拒绝自动重建：${err.message}`, { cause: err });
  }
  if (existing !== MISSING) {
    if (existing === null || typeof existing !== 'object' || Array.isArray(existing)) {
      throw new Error(`${MANIFEST_NAME} 内容不是 JSON 对象，为避免覆盖已有数据，拒绝自动重建：${path.join(rootAbs, MANIFEST_NAME)}`);
    }
    return existing;
  }

  const manifest = { dataVersion: DATA_VERSION, createdAt: new Date().toISOString(), migrations: [] };
  await writeAtomicRaw(rootAbs, path.join(rootAbs, MANIFEST_NAME), manifest);
  return manifest;
}

/* 核心安全函数：把「相对 data/ 的路径」映射成绝对路径，不合法就抛中文错误。
   调用方（Stage 1 的路由）必须把用户给的路径参数先过这里，再接 fs 操作。
   返回的是按配置根目录拼出的绝对路径（不是 realpath 结果）：根目录本身是 junction 时，
   用它做后续 I/O 也仍然落在同一位置，且不会把真实路径泄露到响应里。 */
function inDataRoot(root, relPath) {
  const rootAbs = normalizeRoot(root);
  checkRelPath(relPath);
  const rootReal = resolveRootReal(rootAbs);
  const abs = path.resolve(rootAbs, relPath);

  if (samePath(rootAbs, abs)) {
    throw new Error(`数据路径不能指向数据根目录本身：${relPath}`);
  }
  /* 词法校验放在真实路径校验之前：先在字符串层面确认不出根，再去碰文件系统。 */
  if (!isInsideOrEqual(rootAbs, abs)) {
    throw new Error(`数据路径越界：解析后不在数据根目录内：${relPath}`);
  }
  assertRealPathInside(rootAbs, rootReal, abs, relPath);
  return abs;
}

/* 原子写入：tmp 写 → fsync → rename 覆盖目标。
   data 支持三种：string（按 UTF-8 原样写）、Buffer/TypedArray/ArrayBuffer（二进制原样写）、
   其它可 JSON 序列化的值（写 JSON，UTF-8）。
   调用前不要求先 ensureDataDir：本函数会幂等补齐目录骨架，避免「忘初始化 → 写进没有 manifest 的半成品目录」。
   失败时一定清掉临时文件；目标文件保持旧内容。 */
async function atomicWrite(root, relPath, data) {
  const rootAbs = normalizeRoot(root);
  checkRelPath(relPath);            // 先做纯格式校验，恶意路径不会触发建目录
  await ensureDataDir(rootAbs);     // 幂等；保证 tmp/ 可用
  const targetAbs = inDataRoot(rootAbs, relPath);
  return writeAtomicRaw(rootAbs, targetAbs, data);
}

/* 读 JSON：文件不存在返回 fallback；文件损坏抛错（带中文说明）。
   「损坏」和「不存在」必须分开：把损坏当成没数据，下一次写就会覆盖掉还能手工抢救的内容。 */
async function readJson(root, relPath, fallback) {
  const targetAbs = inDataRoot(root, relPath);
  let text;
  try {
    text = await fsp.readFile(targetAbs, 'utf8');
  } catch (err) {
    /* ENOTDIR：上级目录是个文件，等价于「目标文件不存在」，交给 fallback。 */
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return fallback;
    throw new Error(`读取 ${relPath} 失败：${err.code || err.message}`, { cause: err });
  }
  /* 兼容记事本另存的 UTF-8 BOM：JSON.parse 见到 BOM 会直接报错，看起来像「文件损坏」，实际不是。 */
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`JSON 文件损坏，无法解析（${relPath}）：${err.message}`, { cause: err });
  }
}

/* 流式原子写入：给大二进制（书籍文件、封面、字体）用，避免把整个文件读进内存。
   与 atomicWrite 的区别只在「数据从哪来」——这里从一个可读流边读边写临时文件，
   其余流程（fsync → rename、失败清理）完全一致，仍是「要么旧要么新，不会半截」。
   必须限制字节数：请求体上限只管 JSON，流式上传绕过了那层，不设上限等于允许写满磁盘。 */
async function atomicWriteStream(root, relPath, readable, { maxBytes = MAX_STREAM_BYTES } = {}) {
  const rootAbs = normalizeRoot(root);
  checkRelPath(relPath);
  await ensureDataDir(rootAbs);
  const targetAbs = inDataRoot(rootAbs, relPath);
  const tmpDir = path.join(rootAbs, 'tmp');
  const tmpFile = path.join(tmpDir, `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.tmp`);
  let written = 0;
  try {
    await fsp.mkdir(path.dirname(targetAbs), { recursive: true });
    await fsp.mkdir(tmpDir, { recursive: true });
    /* 用一个计数包装流：超限立刻销毁，既停止接收也停止落盘。
       在流层计数而不是信任 Content-Length——后者是客户端声明的，可以撒谎。 */
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        written += chunk.length;
        if (written > maxBytes) return cb(new Error(`上传超过上限 ${maxBytes} 字节`));
        cb(null, chunk);
      }
    });
    await pipeline(readable, counter, fs.createWriteStream(tmpFile, { flags: 'wx' }));
    const fh = await fsp.open(tmpFile, 'r+');
    try { await fh.sync(); } finally { await fh.close(); }
    await renameWithRetry(tmpFile, targetAbs);
    return { path: targetAbs, size: written };
  } catch (err) {
    try { await fsp.rm(tmpFile, { force: true }); } catch { /* 清理失败不掩盖原始错误 */ }
    throw new Error(`流式写入失败（${path.basename(targetAbs)}）：${err.code || err.message}`, { cause: err });
  }
}

/* ---------- 内部实现（不导出） ---------- */

/* 把用户数据转成要落盘的字节。JSON 序列化失败（循环引用、BigInt、undefined 等）必须在
   创建临时文件之前就抛错，这样连 tmp 残留都不会有。 */
function toBuffer(data, targetAbs) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);

  let json;
  try {
    json = JSON.stringify(data);
  } catch (err) {
    throw new Error(`数据无法序列化为 JSON，拒绝写入（${targetAbs}）：${err.message}`, { cause: err });
  }
  if (json === undefined) {
    throw new Error(`数据无法序列化为 JSON（${describeValue(data)}），拒绝写入：${targetAbs}`);
  }
  return Buffer.from(json, 'utf8');
}

/* 不做路径校验的底层写入：targetAbs 必须已经过 inDataRoot（或由 ensureDataDir 内部拼出）。
   单独抽出来是为了让 ensureDataDir 写 manifest 时不必再递归调用 atomicWrite（会自我循环）。 */
async function writeAtomicRaw(rootAbs, targetAbs, data) {
  const tmpDir = path.join(rootAbs, 'tmp');
  const buf = toBuffer(data, targetAbs);
  /* 随机名：避免同一进程并发写同一目标时互相踩临时文件；'.tmp' 后缀方便备份/清理逻辑识别残留。 */
  const tmpFile = path.join(tmpDir, `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.tmp`);
  let handle = null;
  try {
    await fsp.mkdir(path.dirname(targetAbs), { recursive: true });
    await fsp.mkdir(tmpDir, { recursive: true }); // 防御：root 可能是从别处拷来的半成品
    /* 'wx' = 文件已存在就失败，避免随机名（极小概率）碰撞时覆盖别人的临时文件。 */
    handle = await fsp.open(tmpFile, 'wx');
    await handle.writeFile(buf);
    /* 关键一步：内容先刷盘，再 rename。少了 fsync，极端断电时可能出现
       「rename 已生效但数据还在页缓存」→ 目标文件 0 字节，正是本函数要杜绝的半截状态。 */
    await handle.sync();
    await handle.close();
    handle = null;
    await renameWithRetry(tmpFile, targetAbs);
    /* rename 之后目标已经是新内容；tmp 目录不需要 fsync（目标文件本身已 fsync）。
       POSIX 上严格说还要 fsync 父目录才能保证 rename 本身持久化，
       Windows（本项目目标平台）不支持目录 fsync（实测 open 成功、sync 报 EPERM），这里只做平台兜底。 */
    if (process.platform !== 'win32') {
      let dirHandle = null;
      try {
        dirHandle = await fsp.open(path.dirname(targetAbs), 'r');
        await dirHandle.sync();
      } catch {
        /* 尽力而为：目录 fsync 失败不应把一次已经成功的写入判成失败 */
      } finally {
        if (dirHandle) { try { await dirHandle.close(); } catch { /* 同上 */ } }
      }
    }
    return targetAbs;
  } catch (err) {
    if (handle) { try { await handle.close(); } catch { /* 关闭失败也要继续清临时文件 */ } }
    try { await fsp.rm(tmpFile, { force: true }); } catch { /* 清理失败不掩盖原始错误 */ }
    throw new Error(`原子写入失败（${path.basename(targetAbs)}）：${err.code || err.message}`, { cause: err });
  }
}

module.exports = { ensureDataDir, inDataRoot, atomicWrite, atomicWriteStream, readJson };
