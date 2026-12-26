/* 我的工作台 · 最小 ZIP 读写模块（服务端 CommonJS 版）
   ────────────────────────────────────────────────────────────────
   为什么自己写而不是装包：
   项目硬约束是零依赖（没有 npm install 这一步），而备份/恢复只需要 ZIP 的一个很小子集：
   store（不压缩）写入、store/deflate 读取。引入 archiver / jszip 会破坏「拷贝目录就能跑」的部署方式。

   从哪里来：
   浏览器端 assets/js/lib/moduleBackup.js 已经有一份 store 模式 ZIP 写入实现（makeZip）。
   本文件把那套「本地文件头 + 中央目录 + 结束记录」的拼装逻辑移植到服务端，并补上：
     - 真正的多条目解析器（浏览器版 readZip 只会取第一个条目）；
     - deflate 解压（Windows 资源管理器「发送到 → 压缩文件夹」默认就是 deflate）；
     - UTF-8 文件名标志位、mtime、CRC 校验、ZIP64/加密检测；
     - 目录递归打包与带 Zip Slip 防护的解压。

   ZIP 格式的坑（按重要程度）：
   1. 三个签名必须逐字节正确：本地文件头 0x04034b50、中央目录 0x02014b50、结束记录 0x06054b50。
      少写一个字段（比如中央目录里的本地头偏移）时，Windows 资源管理器可能「能列出文件但解不开」。
   2. CRC32 是解压工具的校验依据，必须与实际数据一致；写成 0 在部分工具里会被当成「空文件/损坏」。
   3. 文件名是字节串而不是 Unicode。含中文时必须置通用标志位 bit 11（0x0800），告诉解压工具
      「这是 UTF-8」；否则 Windows 会按本地代码页解释，出现乱码，甚至解压失败。
   4. 路径分隔符在 ZIP 里固定是 /，不能写 Windows 的 \；目录条目用结尾的 / 表示、数据长度为 0。
   5. 时间用 DOS 格式（本地时间、2 秒精度、1980–2107 年），格式里没有时区信息。
   6. 读取不能只信本地文件头：流式生成的 zip 本地头里的 size/CRC 可能是 0（bit 3 数据描述符），
      真实值在中央目录里；所以解析以中央目录为准，再用本地头定位数据起点。 */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const { TextDecoder } = require('util');

/* ---------- ZIP 常量 ---------- */

const SIG_LOCAL = 0x04034b50;   // 本地文件头
const SIG_CENTRAL = 0x02014b50; // 中央目录文件头
const SIG_EOCD = 0x06054b50;    // 结束记录（End Of Central Directory）
const SIG_DATA_DESCRIPTOR = 0x08074b50; // 可选的数据描述符签名（bit 3）
const SIG_ZIP64_LOCATOR = 0x07064b50;   // ZIP64 结束记录定位器（只用于明确拒绝）

const VERSION_NEEDED = 20;      // ZIP 2.0：store 和 deflate 都够用
const MAX_VERSION_NEEDED = 20;  // 解压所需版本高于 2.0 → 用到本模块不支持的特性
const FLAG_ENCRYPTED = 0x0001;  // bit 0：条目已加密
const FLAG_STRONG_ENCRYPTION = 0x0040; // bit 6：强加密（部分工具只置这一位）
const FLAG_UTF8 = 0x0800;       // bit 11：文件名是 UTF-8（中文不乱码的关键）
const FLAG_DATA_DESCRIPTOR = 0x0008; // bit 3：数据描述符（本地头的 CRC/大小可为 0，以中央目录为准）
const FLAG_DEFLATE_OPTIONS = 0x0006; // bit 1–2：deflate 压缩等级提示（不影响解码）
const ALLOWED_FLAGS = FLAG_DEFLATE_OPTIONS | FLAG_DATA_DESCRIPTOR | FLAG_UTF8;
const ZIP64_EXTRA_ID = 0x0001;  // 扩展字段 id=1 即 ZIP64
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

/* ---------- 安全限制（阶段 6；与 restoreEngine 共用同一份阈值） ---------- */

/* 取值依据（个人本地应用的真实备份）：
     · 条目数：一本书 = 1 文件 + 1 封面 + 1 索引 + 集合；1000 本书约 3000 条目 → 10000 留余量；
     · 单文件解压：与流式上传上限一致（512MB）——一本书不可能更大；
     · 累计解压：1GB —— 个人书库（几十到几百 MB）足够，超过视为异常包；
     · 压缩比：JSON 文本通常 5–20 倍，EPUB/图片/字体本身已压缩 ≈1 倍；200 倍留足余量，
       能挡住「1MB → 1GB」这类典型压缩炸弹。
   这组阈值在 zipStore 层强制（inspectZip / readZip 默认生效），restoreEngine 直接复用同一对象，
   避免「预检一套、解压另一套」的漂移。需要覆盖（例如测试边界）时传 { limits: { ... } }。 */
const ZIP_LIMITS = Object.freeze({
  maxEntries: 10000,
  maxSingleUncompressed: 512 * 1024 * 1024,
  maxTotalUncompressed: 1024 * 1024 * 1024,
  maxCompressionRatio: 200
});

/* 把调用方传入的 limits 覆盖合并到默认阈值上（只接受非负有限数字）。 */
function resolveZipLimits(overrides) {
  const out = { ...ZIP_LIMITS };
  if (overrides && typeof overrides === 'object') {
    for (const key of Object.keys(ZIP_LIMITS)) {
      const v = overrides[key];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[key] = v;
    }
  }
  return out;
}

/* 扫描 ZIP 扩展字段（TLV：id 2B + size 2B + data），返回是否含 ZIP64 扩展字段（id=1）。
   ZIP64 的任何形态都不支持，必须明确拒绝，不能静默当成普通字段跳过。
   顺便校验 TLV 结构：长度越界/尾部残片 → 「扩展字段损坏」。 */
function extraFieldHasZip64(buf, start, length, label) {
  let off = 0;
  while (off < length) {
    if (off + 4 > length) throw new Error(`${label} 的扩展字段损坏（不足 4 字节）`);
    const id = buf.readUInt16LE(start + off);
    const size = buf.readUInt16LE(start + off + 2);
    if (off + 4 + size > length) throw new Error(`${label} 的扩展字段损坏（长度越界）`);
    if (id === ZIP64_EXTRA_ID) return true;
    off += 4 + size;
  }
  return false;
}

/* ---------- CRC32 ---------- */

/* 与 moduleBackup.js 完全相同的查表实现。
   查表而不是逐位算：备份可能包含几 MB 的书籍文件，逐位算会明显拖慢打包。 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ---------- 小工具 ---------- */

function writeU16(buf, offset, n) {
  buf.writeUInt16LE(n & MAX_U16, offset);
}

function writeU32(buf, offset, n) {
  buf.writeUInt32LE(n >>> 0, offset);
}

/* 判断是不是绝对路径。四种形态都要拦：
   - path.isAbsolute：当前平台绝对路径
   - win32 / posix：跨平台兜底（在 Windows 上跑测试时也能识别 /etc/passwd）
   - /^[a-zA-Z]:/：驱动器相对路径（C:foo），path.isAbsolute 认不出，但 resolve 后会落到 C 盘当前目录。 */
function looksAbsolute(p) {
  return path.isAbsolute(p) || path.win32.isAbsolute(p) || path.posix.isAbsolute(p) || /^[a-zA-Z]:/.test(p);
}

/* Windows 保留设备名：往 CON / NUL 写会「成功」但内容消失，恢复备份时必须在路径层拒绝。 */
const WIN_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function isReservedWinName(segment) {
  const bare = segment.replace(/[ .]+$/, '');
  return WIN_RESERVED_NAME.test(bare);
}

/* Windows 大小写不敏感，比较路径时统一折成小写；只用比较，不用于实际文件操作。 */
function normalizeKey(absPath) {
  return process.platform === 'win32' ? absPath.toLowerCase() : absPath;
}

/* target 是否在 root 内（含等于 root）。不能用字符串前缀判断：
   C:\data 与 C:\data-evil 前缀相同，但后者在根外。 */
function isInsideOrEqual(rootAbs, targetAbs) {
  const rel = path.relative(normalizeKey(rootAbs), normalizeKey(targetAbs));
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel.split(path.sep)[0] !== '..';
}

/* 把调用方给的数据统一成 Buffer。支援 Buffer / string / ArrayBuffer / TypedArray：
   浏览器端有 Blob，服务端没有，读文件拿到的就是 Buffer，JSON 内容则是 string。 */
function toBuffer(data, entryName) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  throw new Error(`ZIP 条目「${entryName}」的 data 必须是 Buffer 或字符串（收到 ${data === null ? 'null' : typeof data}）`);
}

/* ---------- DOS 时间 ---------- */

/* ZIP 的时间字段是 DOS 时间：日期 2 字节、时间 2 字节，只精确到 2 秒，且从 1980 年开始。
   超出范围就夹到边界（太老的 mtime 很常见：解压工具会把 0 当成 1980-01-01）。 */
function toDosDateTime(value) {
  const date = value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date();
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const dosTime = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >>> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/* DOS 时间还原成本地 Date。秒按 2 秒粒度还原，所以往返后最多差 1.999 秒。 */
function fromDosDateTime(dosTime, dosDate) {
  const year = 1980 + ((dosDate >>> 9) & 0x7f);
  const month = ((dosDate >>> 5) & 0x0f) || 1;
  const day = (dosDate & 0x1f) || 1;
  const hour = (dosTime >>> 11) & 0x1f;
  const minute = (dosTime >>> 5) & 0x3f;
  const second = (dosTime & 0x1f) * 2;
  return new Date(year, month - 1, day, hour, minute, second);
}

/* ---------- 文件名编码 ---------- */

/* 解压外部 zip 时的文件名解码。
   bit 11 置位：按 UTF-8 解，坏字节直接报错（不能静默替换成 �，否则恢复出来的文件名不可用）。
   没置位：ZIP 老规范默认 CP437，但 Node 自带 ICU 不保证有 cp437；先试严格 UTF-8（很多国产工具
   不置 bit 11 但实际写的是 UTF-8），再试 GB18030（中文 Windows 的 ANSI 代码页兼容 GBK），
   最后退回 latin1 保证「至少不丢字节」。这段兜底只影响显示名，不影响数据本体。 */
function decodeZipName(bytes, flags, entryIndex) {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  if (flags & FLAG_UTF8) {
    try {
      return utf8.decode(bytes);
    } catch {
      throw new Error(`ZIP 第 ${entryIndex + 1} 个条目的文件名标记为 UTF-8，但字节不是合法 UTF-8`);
    }
  }
  try {
    return utf8.decode(bytes);
  } catch {
    /* 不是 UTF-8，继续试中文 Windows 常见编码 */
  }
  try {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString('latin1');
  }
}

/* ---------- 创建 ZIP ---------- */

/* 把一组「内存里的文件」打成一个 ZIP Buffer。
   entries: [{ name, data: Buffer|string, mtime?: Date }]
   说明：本函数是底层构造器，信任调用方给的名字（zipDirectory 产生的名字都是安全的）；
   真正的安全边界在 unzipToDirectory：它必须拒绝一切越界条目。 */
function createZip(entries) {
  if (!Array.isArray(entries)) {
    throw new Error('createZip 的参数必须是条目数组');
  }
  if (entries.length > MAX_U16 - 1) {
    /* EOCD 的条目数字段是 2 字节；0xFFFF 同时是 ZIP64 的标记，非 ZIP64 最多安全写 65534 条。 */
    throw new Error(`ZIP 条目数超过 ${MAX_U16 - 1}，超出非 ZIP64 格式上限`);
  }

  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  let centralSize = 0;

  entries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`createZip 的第 ${index + 1} 个条目不是对象`);
    }
    const rawName = entry.name;
    if (typeof rawName !== 'string' || rawName.length === 0) {
      throw new Error(`ZIP 条目名必须是非空字符串（第 ${index + 1} 个）`);
    }
    if (rawName.includes('\0')) {
      throw new Error(`ZIP 条目名不能包含 NUL 空字符：${JSON.stringify(rawName)}`);
    }

    /* ZIP 规范只认 /。调用方若传 Windows 反斜杠，这里统一转换，避免解压工具把它当成文件名的一部分。 */
    const name = rawName.replace(/\\/g, '/');
    const isDirectory = name.endsWith('/');
    /* 目录条目天然没有内容：允许调用方省略 data，统一按 0 字节处理。 */
    const data = isDirectory && entry.data === undefined ? Buffer.alloc(0) : toBuffer(entry.data, name);
    if (isDirectory && data.length !== 0) {
      throw new Error(`ZIP 目录条目「${name}」的数据必须为空（实际 ${data.length} 字节）`);
    }

    const nameBytes = Buffer.from(name, 'utf8');
    if (nameBytes.length > MAX_U16) {
      throw new Error(`ZIP 条目名过长（UTF-8 编码后 ${nameBytes.length} 字节，上限 ${MAX_U16}）：${name}`);
    }
    if (data.length > MAX_U32) {
      throw new Error(`ZIP 条目「${name}」超过 4GB，非 ZIP64 格式不支持`);
    }

    const crc = crc32(data);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime);

    /* 本地文件头：30 字节固定部分 + 文件名 + 数据。
       这里直接把数据接在后面（store 模式），压缩方式为 0，压缩前后大小相同。 */
    const local = Buffer.alloc(30);
    writeU32(local, 0, SIG_LOCAL);
    writeU16(local, 4, VERSION_NEEDED);
    writeU16(local, 6, FLAG_UTF8);   // 关键：bit 11，让中文文件名按 UTF-8 解释
    writeU16(local, 8, 0);           // 压缩方式 0 = store（不压缩）
    writeU16(local, 10, dosTime);
    writeU16(local, 12, dosDate);
    writeU32(local, 14, crc);
    writeU32(local, 18, data.length); // 压缩后大小（store 就是原大小）
    writeU32(local, 22, data.length); // 未压缩大小
    writeU16(local, 26, nameBytes.length);
    writeU16(local, 28, 0);           // 扩展字段长度，本模块不写

    const entryOffset = localOffset;
    localParts.push(local, nameBytes, data);
    localOffset += local.length + nameBytes.length + data.length;
    if (localOffset > MAX_U32) {
      throw new Error('ZIP 总大小超过 4GB，非 ZIP64 格式不支持');
    }

    /* 中央目录：46 字节固定部分 + 文件名。
       解压工具主要靠这里找每个条目的本地头，所以 relative offset 必须精确。 */
    const central = Buffer.alloc(46);
    writeU32(central, 0, SIG_CENTRAL);
    writeU16(central, 4, VERSION_NEEDED); // 生成此包的版本（这里不区分宿主系统，统一 2.0）
    writeU16(central, 6, VERSION_NEEDED); // 解压所需的最低版本
    writeU16(central, 8, FLAG_UTF8);
    writeU16(central, 10, 0);             // 压缩方式 0 = store
    writeU16(central, 12, dosTime);
    writeU16(central, 14, dosDate);
    writeU32(central, 16, crc);
    writeU32(central, 20, data.length);
    writeU32(central, 24, data.length);
    writeU16(central, 28, nameBytes.length);
    writeU16(central, 30, 0);             // 扩展字段长度
    writeU16(central, 32, 0);             // 文件注释长度
    writeU16(central, 34, 0);             // 起始磁盘号（单卷恒为 0）
    writeU16(central, 36, 0);             // 内部属性
    writeU32(central, 38, isDirectory ? 0x10 : 0); // 外部属性：目录置 MS-DOS directory 位
    writeU32(central, 42, entryOffset);

    centralParts.push(central, nameBytes);
    centralSize += central.length + nameBytes.length;
  });

  /* 结束记录：必须放在最后，字段是「本磁盘条目数 / 总条目数 / 中央目录大小与偏移」。
     中央目录偏移 = 所有本地条目（头 + 名 + 数据）的总长度。 */
  if (centralSize > MAX_U32) {
    throw new Error('ZIP 中央目录超过 4GB，非 ZIP64 格式不支持');
  }
  const eocd = Buffer.alloc(22);
  writeU32(eocd, 0, SIG_EOCD);
  writeU16(eocd, 4, 0); // 当前磁盘号
  writeU16(eocd, 6, 0); // 中央目录起始磁盘号
  writeU16(eocd, 8, entries.length);
  writeU16(eocd, 10, entries.length);
  writeU32(eocd, 12, centralSize);
  writeU32(eocd, 16, localOffset);
  writeU16(eocd, 20, 0); // 注释长度

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/* ---------- 读取 ZIP ---------- */

/* 从尾部往前找 EOCD。不能只找第一个 0x06054b50：
   ZIP 注释里完全可能出现同样的四字节，所以还要校验「注释长度 + 22 == 文件末尾」。
   最大扫描范围 = 22 字节固定结构 + 65535 字节注释。 */
function findEocd(buf) {
  if (buf.length < 22) {
    throw new Error('不是有效的 ZIP 文件：文件长度不足 22 字节');
  }
  const min = Math.max(0, buf.length - 22 - MAX_U16);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  throw new Error('不是有效的 ZIP 文件：找不到结束记录（EOCD）');
}

/* 检查 ZIP 条目的「外部属性」是否声明了符号链接/特殊文件。
   ZIP 没有单独的 POSIX mode 字段：版本制作者（versionMadeBy）的高字节是宿主系统
   （3=Unix，19=macOS），外部属性的高 16 位是 st_mode（0xA000=符号链接、0x1000=FIFO、
   0x2000=字符设备、0x6000=块设备、0xC000=socket）。恢复/解压只接受普通文件与目录，
   其余一律拒绝；Windows 的 FILE_ATTRIBUTE_REPARSE_POINT（0x400）也按链接/junction 拒绝。 */
function assertSupportedEntryType(versionMadeBy, externalAttributes, name) {
  const hostOs = versionMadeBy >>> 8;
  const fileType = ((externalAttributes >>> 16) & 0xffff) & 0xf000;
  if (hostOs === 3 || hostOs === 19) {
    if (fileType === 0xa000) throw new Error(`ZIP 条目「${name}」是符号链接，拒绝解压`);
    if (fileType !== 0 && fileType !== 0x8000 && fileType !== 0x4000) {
      throw new Error(`ZIP 条目「${name}」是特殊文件（Unix mode 0o${fileType.toString(8)}），拒绝解压`);
    }
  }
  if ((externalAttributes & 0x400) !== 0) {
    throw new Error(`ZIP 条目「${name}」带重解析点属性（符号链接/junction），拒绝解压`);
  }
}

/* 对整包做「规范化后」的路径唯一性检查：重复路径、目录/文件冲突（大小写不敏感）。
   必须在解压前拒绝：否则同名条目后者覆盖前者，或先写文件再被同名目录顶掉（反之亦然）。 */
function assertUniqueEntryPaths(entries) {
  const seen = new Map();
  const files = new Set();
  const dirs = new Set();
  for (const e of entries) {
    const rel = safeEntryRelPath(e.name);
    const lower = rel.toLowerCase();
    if (seen.has(lower)) {
      const prev = seen.get(lower);
      if (prev.isDirectory !== e.isDirectory) {
        throw new Error(`ZIP 内含目录/文件路径冲突：「${rel}」同时被当作文件与目录，拒绝解压`);
      }
      throw new Error(`ZIP 内含重复路径：${e.name}（与「${prev.name}」重复），拒绝解压`);
    }
    seen.set(lower, e);
    if (e.isDirectory) dirs.add(lower);
    else files.add(lower);
    const parts = lower.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  for (const f of files) {
    if (dirs.has(f)) throw new Error(`ZIP 内含目录/文件路径冲突：「${f}」同时被当作文件与目录，拒绝解压`);
  }
}

/* 资源限制（阶段 6 统一到 zipStore 层）：条目数 → 单文件 → 累计 → 总压缩比 → 单文件压缩比。
   顺序与 restoreEngine 原来的预检一致（已有测试依赖这些报错文案）。 */
function enforceZipLimits(entries, totalUncompressed, zipLength, limits) {
  if (entries.length > limits.maxEntries) {
    throw new Error(`ZIP 条目数超过上限 ${limits.maxEntries}（实际 ${entries.length}）`);
  }
  for (const e of entries) {
    if (e.uncompressedSize > limits.maxSingleUncompressed) {
      throw new Error(`ZIP 内单个文件解压后超过上限 ${limits.maxSingleUncompressed} 字节（实际 ${e.uncompressedSize}）：${e.name}`);
    }
  }
  if (totalUncompressed > limits.maxTotalUncompressed) {
    throw new Error(`ZIP 解压后的总大小超过上限 ${limits.maxTotalUncompressed} 字节（实际 ${totalUncompressed}）`);
  }
  if (totalUncompressed > 0 && totalUncompressed / zipLength > limits.maxCompressionRatio) {
    throw new Error(`ZIP 解压后总压缩比异常（${(totalUncompressed / zipLength).toFixed(0)} 倍，上限 ${limits.maxCompressionRatio} 倍），疑似压缩炸弹，拒绝解压`);
  }
  for (const e of entries) {
    const ratio = e.uncompressedSize / Math.max(1, e.compressedSize);
    if (e.uncompressedSize > 1024 * 1024 && ratio > limits.maxCompressionRatio) {
      throw new Error(`ZIP 内单个文件压缩比异常（${ratio.toFixed(0)} 倍，上限 ${limits.maxCompressionRatio} 倍）：${e.name}`);
    }
  }
}

/* 校验数据描述符（bit 3）：紧跟在压缩数据后，可选 4 字节签名 + CRC32 + 压缩大小 + 原始大小。
   流式写出的 zip 本地头 CRC/大小常写 0，真实值在中央目录；描述符必须与中央目录一致。 */
function validateDataDescriptor(buf, e, start) {
  let p = start;
  if (p + 12 > buf.length) throw new Error(`ZIP 条目「${e.name}」的数据描述符被截断`);
  if (buf.readUInt32LE(p) === SIG_DATA_DESCRIPTOR) p += 4;
  if (p + 12 > buf.length) throw new Error(`ZIP 条目「${e.name}」的数据描述符被截断`);
  const crc = buf.readUInt32LE(p);
  const compressed = buf.readUInt32LE(p + 4);
  const uncompressed = buf.readUInt32LE(p + 8);
  if (crc !== e.expectedCrc || compressed !== e.compressedSize || uncompressed !== e.uncompressedSize) {
    throw new Error(`ZIP 条目「${e.name}」的数据描述符与中央目录不一致`);
  }
  return p + 12;
}

/* 本地文件头 vs 中央目录一致性（阶段 6）：
     · 签名、解压所需版本、标志位、压缩方式、文件名（逐字节）必须一致；
     · 无 bit 3 时 CRC / 压缩大小 / 未压缩大小必须一致；有 bit 3 时本地头可写 0，并校验数据描述符；
     · 本地扩展字段若含 ZIP64（id=1）→ 明确拒绝；
     · 每个条目数据区必须在中央目录之前且互不重叠（异常中央目录）。
   同时把 dataStart / dataEnd 写回条目（readZip 直接用）。 */
function validateLocalHeaders(buf, entries, nameBytesList, cdOffset) {
  const ranges = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const off = e.localOffset;
    if (off + 30 > buf.length || off + 30 > cdOffset) {
      throw new Error(`ZIP 条目「${e.name}」的本地文件头越界（位于中央目录内或文件之外）`);
    }
    if (buf.readUInt32LE(off) !== SIG_LOCAL) {
      throw new Error(`ZIP 条目「${e.name}」的本地文件头签名不正确`);
    }
    const localVersionNeeded = buf.readUInt16LE(off + 4);
    if (localVersionNeeded > MAX_VERSION_NEEDED) {
      throw new Error(`ZIP 条目「${e.name}」的本地文件头要求 ZIP ${localVersionNeeded / 10}，只支持 ZIP 2.0`);
    }
    const localFlags = buf.readUInt16LE(off + 6);
    if (localFlags !== e.flags) throw new Error(`ZIP 条目「${e.name}」的本地文件头标志位与中央目录不一致`);
    const localMethod = buf.readUInt16LE(off + 8);
    if (localMethod !== e.method) throw new Error(`ZIP 条目「${e.name}」的本地文件头压缩方式与中央目录不一致`);
    const localCrc = buf.readUInt32LE(off + 14);
    const localCompressedSize = buf.readUInt32LE(off + 18);
    const localUncompressedSize = buf.readUInt32LE(off + 22);
    const localNameLen = buf.readUInt16LE(off + 26);
    const localExtraLen = buf.readUInt16LE(off + 28);
    const nameStart = off + 30;
    if (nameStart + localNameLen + localExtraLen > buf.length) {
      throw new Error(`ZIP 条目「${e.name}」的本地文件头越界`);
    }
    if (!buf.subarray(nameStart, nameStart + localNameLen).equals(nameBytesList[i])) {
      throw new Error(`ZIP 条目「${e.name}」的本地文件名与中央目录不一致`);
    }
    const extraStart = nameStart + localNameLen;
    if (extraFieldHasZip64(buf, extraStart, localExtraLen, `ZIP 条目「${e.name}」的本地文件头`)) {
      throw new Error(`不支持 ZIP64 格式的 ZIP 文件（条目「${e.name}」的本地扩展字段含 ZIP64 信息）`);
    }
    e.dataStart = extraStart + localExtraLen;
    const hasDescriptor = (e.flags & FLAG_DATA_DESCRIPTOR) !== 0;
    if (hasDescriptor) {
      if (localCrc !== 0 && localCrc !== e.expectedCrc) throw new Error(`ZIP 条目「${e.name}」的本地文件头 CRC 与中央目录不一致`);
      if (localCompressedSize !== 0 && localCompressedSize !== e.compressedSize) throw new Error(`ZIP 条目「${e.name}」的本地文件头压缩大小与中央目录不一致`);
      if (localUncompressedSize !== 0 && localUncompressedSize !== e.uncompressedSize) throw new Error(`ZIP 条目「${e.name}」的本地文件头未压缩大小与中央目录不一致`);
    } else if (localCrc !== e.expectedCrc || localCompressedSize !== e.compressedSize || localUncompressedSize !== e.uncompressedSize) {
      throw new Error(`ZIP 条目「${e.name}」的本地文件头 CRC/大小与中央目录不一致`);
    }
    let end = e.dataStart + e.compressedSize;
    if (hasDescriptor) end = validateDataDescriptor(buf, e, end);
    if (end > cdOffset) {
      throw new Error(`ZIP 条目「${e.name}」的数据越过中央目录起点（数据区重叠或越界）`);
    }
    e.dataEnd = end;
    ranges.push({ start: off, end, name: e.name });
  }
  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) {
      throw new Error(`ZIP 条目数据区重叠（异常中央目录）：「${ranges[i - 1].name}」与「${ranges[i].name}」`);
    }
  }
}

/* 只解析 ZIP 中央目录（不读文件数据、不解压）。返回每个条目的元信息：
     { name, flags, method, dosTime, dosDate, expectedCrc, compressedSize, uncompressedSize,
       localOffset, dataStart, dataEnd, isDirectory, versionMadeBy, externalAttributes }
   为什么单独拆出来：恢复/导入前要**先**校验条目数、累计解压大小、压缩比、重名/冲突等，
   这些只需中央目录就能判断；如果等 readZip 解压完再看，压缩炸弹已经在内核里分配内存了。
   readZip 与 inspectZip 共用本函数，保证「预检通过」与「真正解压」的判定标准一致。
   阶段 6 起本函数（inspectZip / readZip 同样）默认执行 ZIP_LIMITS 的全部限制 +
   本地头一致性 + 路径安全 + 特殊条目拒绝。明确不支持：ZIP64、加密条目、分卷/多磁盘、
   method 0/8 以外的压缩方式、ZIP 2.0 以上版本特性（都会抛中文错误）。 */
function parseCentralDirectory(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) {
    if (buffer instanceof Uint8Array) buffer = Buffer.from(buffer);
    else throw new Error('readZip 的参数必须是 Buffer');
  }
  const buf = buffer;
  const limits = resolveZipLimits(options && options.limits);
  const eocd = findEocd(buf);

  const diskNumber = buf.readUInt16LE(eocd + 4);
  const cdStartDisk = buf.readUInt16LE(eocd + 6);
  const entryCountThisDisk = buf.readUInt16LE(eocd + 8);
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  if (diskNumber !== 0 || cdStartDisk !== 0) {
    throw new Error('不支持分卷（多磁盘）ZIP 文件');
  }
  /* ZIP64 的标记：EOCD 里条目数 / 大小 / 偏移被写成全 1（0xFFFF / 0xFFFFFFFF），
     真实值在 ZIP64 扩展记录里。本模块按 Buffer 一次性处理，不实现 ZIP64。 */
  if (entryCount === MAX_U16 || entryCountThisDisk === MAX_U16 || cdSize === MAX_U32 || cdOffset === MAX_U32) {
    throw new Error('不支持 ZIP64 格式的 ZIP 文件（条目数或大小超过 4GB / 65535 条）');
  }
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) {
    throw new Error('不支持 ZIP64 格式的 ZIP 文件（存在 ZIP64 结束记录定位器）');
  }
  if (entryCount !== entryCountThisDisk) {
    throw new Error(`ZIP 中央目录条目数不一致（本磁盘 ${entryCountThisDisk}，总计 ${entryCount}）`);
  }
  if (entryCount > limits.maxEntries) {
    throw new Error(`ZIP 条目数超过上限 ${limits.maxEntries}（实际 ${entryCount}）`);
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error('ZIP 中央目录越界：文件可能被截断或损坏');
  }
  if (cdOffset + cdSize !== eocd) {
    throw new Error('ZIP 中央目录与结束记录之间有多余数据或偏移不一致（文件可能被截断或篡改）');
  }

  let ptr = cdOffset;
  const entries = [];
  const nameBytesList = [];
  let totalUncompressed = 0;

  for (let index = 0; index < entryCount; index++) {
    if (ptr + 46 > buf.length) {
      throw new Error(`ZIP 中央目录损坏：第 ${index + 1} 个条目头不完整`);
    }
    if (buf.readUInt32LE(ptr) !== SIG_CENTRAL) {
      throw new Error(`ZIP 中央目录损坏：第 ${index + 1} 个条目签名不正确`);
    }

    const versionMadeBy = buf.readUInt16LE(ptr + 4);
    const versionNeeded = buf.readUInt16LE(ptr + 6);
    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const dosTime = buf.readUInt16LE(ptr + 12);
    const dosDate = buf.readUInt16LE(ptr + 14);
    const expectedCrc = buf.readUInt32LE(ptr + 16);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const diskStart = buf.readUInt16LE(ptr + 34);
    const externalAttributes = buf.readUInt32LE(ptr + 38);
    const localOffset = buf.readUInt32LE(ptr + 42);

    if (ptr + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error(`ZIP 中央目录损坏：第 ${index + 1} 个条目内容越界`);
    }
    if (diskStart !== 0 && diskStart !== MAX_U16) {
      throw new Error('不支持分卷（多磁盘）ZIP 文件');
    }
    if (compressedSize === MAX_U32 || uncompressedSize === MAX_U32 || localOffset === MAX_U32) {
      throw new Error('不支持 ZIP64 格式的 ZIP 文件（存在 4GB 以上的条目或偏移）');
    }
    if (versionNeeded > MAX_VERSION_NEEDED) {
      throw new Error(`ZIP 条目需要 ZIP ${versionNeeded / 10} 的特性，只支持 ZIP 2.0（store / deflate）`);
    }

    const nameBytes = buf.subarray(ptr + 46, ptr + 46 + nameLen);
    const name = decodeZipName(nameBytes, flags, index);
    const extraStart = ptr + 46 + nameLen;
    if (extraFieldHasZip64(buf, extraStart, extraLen, `ZIP 条目「${name}」`)) {
      throw new Error(`不支持 ZIP64 格式的 ZIP 文件（条目「${name}」的扩展字段含 ZIP64 信息）`);
    }

    /* 加密条目不能静默跳过或当普通数据读：加密标志置位时字节是加密后的密文，
       强行 inflate 会得到乱码/报错。明确告诉用户「不支持加密 zip」。
       bit 0 是传统加密，bit 6 是强加密；两者任一置位都拒绝。 */
    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) {
      throw new Error(`不支持加密的 ZIP 文件：条目「${name}」已加密`);
    }
    if (flags & ~ALLOWED_FLAGS) {
      throw new Error(`ZIP 条目「${name}」使用了不支持的通用标志位（0x${(flags & ~ALLOWED_FLAGS).toString(16)}），拒绝解压`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`不支持的 ZIP 压缩方式（method=${method}），只支持 store（0）和 deflate（8）：条目「${name}」`);
    }

    const isDirectory = /[\\/]$/.test(name);
    assertSupportedEntryType(versionMadeBy, externalAttributes, name);

    entries.push({
      name, flags, method, dosTime, dosDate, expectedCrc, compressedSize, uncompressedSize,
      localOffset, isDirectory, versionMadeBy, externalAttributes
    });
    nameBytesList.push(nameBytes);
    totalUncompressed += uncompressedSize;
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  if (ptr !== cdOffset + cdSize) {
    throw new Error(`ZIP 中央目录大小与条目数不一致（读完 ${entryCount} 个条目后还差 ${cdOffset + cdSize - ptr} 字节）`);
  }

  enforceZipLimits(entries, totalUncompressed, buf.length, limits);
  validateLocalHeaders(buf, entries, nameBytesList, cdOffset);
  assertUniqueEntryPaths(entries);

  return { eocd, entries, totalUncompressed };
}

/* 只读中央目录的安全预检视图：不解压、不分配条目数据。
   返回 { entryCount, totalCompressed, totalUncompressed, entries:[元信息] }。
   恢复/导入前的条目数、单文件/累计大小、压缩比限制都基于这里的数值判断。 */
function inspectZip(buffer, options = {}) {
  const { entries, totalUncompressed } = parseCentralDirectory(buffer, options);
  let totalCompressed = 0;
  for (const e of entries) totalCompressed += e.compressedSize;
  return { entryCount: entries.length, totalCompressed, totalUncompressed, entries };
}

/* 解析 ZIP Buffer，返回 [{ name, data: Buffer, mtime: Date }]。
    支持 method 0（store）和 method 8（deflate）；目录条目也会返回（name 以 / 结尾、data 为空），
    这样 zipDirectory → unzipToDirectory 的往返能保留空目录。
    会校验本地头、解压后大小与 CRC32。options.limits 可覆盖 ZIP_LIMITS（测试用）。 */
function readZip(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) {
    if (buffer instanceof Uint8Array) buffer = Buffer.from(buffer);
    else throw new Error('readZip 的参数必须是 Buffer');
  }
  const buf = buffer;
  const { entries: meta } = parseCentralDirectory(buf, options);
  const result = [];

  for (const m of meta) {
    const { name, method, dosTime, dosDate, expectedCrc, compressedSize, uncompressedSize, dataStart } = m;
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        throw new Error(`ZIP 条目「${name}」是 store 模式，但压缩前后大小不一致`);
      }
      /* 必须复制：subarray 与整个 ZIP Buffer 共享内存，调用方只保留 data 时不希望拖住整个备份。 */
      data = Buffer.from(compressed);
    } else {
      try {
        /* maxOutputLength 是防「压缩炸弹」的硬上限：声明解压后 1KB、实际想解 1GB 时直接报错。
           chunkSize = 声明大小 + 1（阶段 6 流式评估的副产品）：Node 的 inflateRawSync 在输出
           恰好填满 chunkSize 时会再分配一块同尺寸缓冲；大一点就不会触发「分配 2× 解压大小」。
           实测 48MB 条目：arrayBuffers 峰值 96MB → 48MB（见 docs/PHASE-6-REPORT-20261226.md §4）。 */
        data = zlib.inflateRawSync(compressed, {
          maxOutputLength: Math.max(1, uncompressedSize),
          chunkSize: Math.max(64, uncompressedSize + 1)
        });
      } catch (err) {
        throw new Error(`ZIP 条目「${name}」deflate 解压失败：${err.code || err.message}`, { cause: err });
      }
      if (data.length !== uncompressedSize) {
        throw new Error(`ZIP 条目「${name}」解压后大小与目录记录不一致（${data.length} != ${uncompressedSize}）`);
      }
    }

    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP 条目「${name}」CRC32 校验失败：文件内容已损坏`);
    }

    result.push({ name, data, mtime: fromDosDateTime(dosTime, dosDate) });
  }

  return result;
}

/* ---------- 目录打包 ---------- */

/* 校验并规范化 zipDirectory 的 rootName（zip 内顶层目录名）。
   只允许相对路径，且不能出现 . / .. / 空段——它最终会拼进每个条目名。 */
function normalizeRootName(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') {
    throw new Error(`rootName 必须是字符串（收到 ${typeof value}）`);
  }
  const raw = value.replace(/\\/g, '/');
  if (looksAbsolute(raw)) {
    throw new Error(`rootName 不能是绝对路径：${value}`);
  }
  const trimmed = raw.replace(/\/+$/, '');
  if (trimmed === '' || trimmed === '.') return '';
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`rootName 不能包含空段、"." 或 ".."：${value}`);
  }
  return trimmed;
}

/* 递归把目录打成 ZIP（用于 data/ 整体备份）。
   - 跳过名为 tmp 的目录：data/tmp 是 atomicWrite 的中转区，备份不应该包含写到一半的临时文件；
   - 跳过 *.tmp 文件（同一原因：崩溃残留的临时文件没有恢复价值）；
   - 跳过符号链接/junction：避免顺着链接备份到 data/ 之外，也避免目录环导致无限递归；
   - 目录条目以 / 结尾、长度 0，这样空目录也能在恢复时还原。 */
async function zipDirectory(dirPath, options = {}) {
  if (typeof dirPath !== 'string' || dirPath.trim() === '') {
    throw new Error('zipDirectory 的目录路径必须是非空字符串');
  }
  const rootAbs = path.resolve(dirPath);
  let rootStat;
  try {
    rootStat = await fsp.stat(rootAbs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`要备份的目录不存在：${rootAbs}`, { cause: err });
    throw new Error(`无法访问要备份的目录：${rootAbs}（${err.code || err.message}）`, { cause: err });
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`要备份的路径不是目录：${rootAbs}`);
  }

  const rootName = normalizeRootName(options && options.rootName !== undefined ? options.rootName : '');
  const prefix = rootName ? `${rootName}/` : '';
  /* 仅位于根目录的排除名单（例如数据目录的单写者锁 .server.lock）：
     只跳过根级同名条目，不影响用户数据里恰好同名的文件。 */
  const skipRootNames = new Set(
    Array.isArray(options && options.skipRootNames) ? options.skipRootNames.map(n => String(n).toLowerCase()) : []
  );
  const entries = [];

  /* rootName 非空时补一个顶层目录条目，保证空 data 目录（或只有被跳过内容）也能还原出 rootName 目录。 */
  if (prefix) {
    entries.push({ name: prefix, data: Buffer.alloc(0), mtime: rootStat.mtime });
  }

  async function walk(absDir, relDir) {
    let items;
    try {
      items = await fsp.readdir(absDir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`读取备份目录失败：${absDir}（${err.code || err.message}）`, { cause: err });
    }
    /* 按名字排序，保证同一份数据每次打包出来的条目顺序一致（空目录条目也一样）。 */
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const item of items) {
      const rel = relDir ? `${relDir}/${item.name}` : item.name;
      const abs = path.join(absDir, item.name);

      if (!relDir && skipRootNames.has(item.name.toLowerCase())) continue;

      /* Dirent 的 isSymbolicLink 不跟随链接；junction 在 Windows 上通常也表现为符号链接目录。 */
      if (item.isSymbolicLink()) continue;

      if (item.isDirectory()) {
        if (item.name.toLowerCase() === 'tmp') continue; // data/tmp 是原子写中转目录，不进备份
        let st;
        try {
          st = await fsp.stat(abs);
        } catch (err) {
          throw new Error(`读取备份目录信息失败：${abs}（${err.code || err.message}）`, { cause: err });
        }
        entries.push({ name: `${prefix}${rel}/`, data: Buffer.alloc(0), mtime: st.mtime });
        await walk(abs, rel);
        continue;
      }

      if (item.isFile()) {
        if (item.name.toLowerCase().endsWith('.tmp')) continue; // 原子写残留的临时文件
        let st;
        let content;
        try {
          st = await fsp.stat(abs);
          content = await fsp.readFile(abs);
        } catch (err) {
          throw new Error(`读取备份文件失败：${abs}（${err.code || err.message}）`, { cause: err });
        }
        entries.push({ name: `${prefix}${rel}`, data: content, mtime: st.mtime });
        continue;
      }

      /* 其它类型（设备、管道、socket）不读：读它们可能卡死，也不属于用户数据。 */
    }
  }

  await walk(rootAbs, '');
  if (entries.length > ZIP_LIMITS.maxEntries) {
    throw new Error(`要备份的目录条目数超过上限 ${ZIP_LIMITS.maxEntries}（实际 ${entries.length}），无法生成可恢复的备份`);
  }
  return createZip(entries);
}

/* ---------- 解压 ---------- */

/* 校验 ZIP 条目名的安全性，返回规范化的相对路径（/ 分隔）。
   这是 Zip Slip 的第一道防线（第二道是路径解析后的包含检查）：
   - 绝对路径（/etc/passwd、C:\evil.txt、C:foo、\\server\share）直接拒绝；
   - 任何 ".." 段直接拒绝——不尝试「解析后看是否还在根内」，因为恢复备份永远不需要 ".."；
   - 反斜杠按 Windows 分隔符处理，防止 `a\..\..\evil` 绕过只检查 / 的实现；
   - 段内冒号拒绝（NTFS 备用数据流），Windows 保留设备名也拒绝（写到 CON 会丢数据）。
   阶段 6 收紧：空段 / "." 段不再静默过滤（a//b、./a 直接拒绝），控制字符、末尾点/空格、
   保留设备名在所有平台都拒绝（不再只在 win32 判断）——跨平台一致，也不让路径规范化产生歧义。 */
function safeEntryRelPath(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    throw new Error('ZIP 条目名为空，拒绝解压');
  }
  if (rawName.includes('\0')) {
    throw new Error(`ZIP 条目名包含 NUL 空字符，拒绝解压：${JSON.stringify(rawName)}`);
  }
  const name = rawName.replace(/\\/g, '/');
  if (looksAbsolute(name)) {
    throw new Error(`ZIP 条目路径是绝对路径，拒绝解压（防止写到目标目录外）：${rawName}`);
  }
  const isDir = name.endsWith('/');
  const body = isDir ? name.slice(0, -1) : name;
  if (body === '') {
    throw new Error(`ZIP 条目名没有有效的文件路径：${rawName}`);
  }
  const segments = body.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`ZIP 条目路径包含 ".." 段，拒绝解压（防止 Zip Slip 目录穿越）：${rawName}`);
    }
    if (seg === '' || seg === '.') {
      throw new Error(`ZIP 条目路径包含空段或 "." 段，拒绝解压：${rawName}`);
    }
    if (seg.includes(':')) {
      throw new Error(`ZIP 条目路径的段名包含冒号（可能是 NTFS 备用数据流），拒绝解压：${rawName}`);
    }
    if (/[\u0000-\u001f\u007f]/.test(seg)) {
      throw new Error(`ZIP 条目路径含控制字符，拒绝解压：${JSON.stringify(rawName)}`);
    }
    if (isReservedWinName(seg)) {
      throw new Error(`ZIP 条目路径包含 Windows 保留设备名，拒绝解压：${seg}`);
    }
    /* Windows 会忽略段名末尾的点和空格：`.. ` 实际会被当成 `..`，是绕过 ".." 检查的常见手法。 */
    if (/[ .]$/.test(seg)) {
      throw new Error(`ZIP 条目路径的段名不能以点或空格结尾（Windows 会忽略它们）：${rawName}`);
    }
  }
  return segments.join('/');
}

/* 第二道防线：把相对路径拼到目标目录后，确认解析结果仍在目标目录内。
   即使 safeEntryRelPath 有漏网之鱼（比如将来放宽规则），这一层也能兜住。 */
function assertResolvedInside(destAbs, targetAbs, entryName) {
  const rel = path.relative(normalizeKey(destAbs), normalizeKey(targetAbs));
  if (rel === '') {
    throw new Error(`ZIP 条目「${entryName}」指向目标目录本身，拒绝解压`);
  }
  if (path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') {
    throw new Error(`ZIP 条目「${entryName}」解析后越出目标目录，拒绝解压`);
  }
}

/* 第三道防线：目标目录里可能预先存在指向外面的 junction/符号链接。
   ZIP 本身不能创建链接（本模块把链接属性当普通文件写），但恢复前目标目录若被人塞了链接，
   writeFile 会顺着链接写到根外。这里逐段检查「已存在」的路径，真实路径必须仍在目标目录内。
   说明：不防 TOCTOU——校验完到写入之间链接仍可能被替换；威胁模型是恶意 zip，不是本机提权。 */
async function assertExistingPathInside(destAbs, destReal, targetAbs, entryName) {
  const rel = path.relative(destAbs, targetAbs);
  if (rel === '') return;
  let cursor = destAbs;
  for (const seg of rel.split(path.sep)) {
    cursor = path.join(cursor, seg);
    let exists = true;
    try {
      await fsp.lstat(cursor);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        exists = false;
      } else {
        throw new Error(`解压时无法检查目标路径（${entryName}）：${err.code || err.message}`, { cause: err });
      }
    }
    if (!exists) return; // 从这里往后都还没创建，不可能已经是链接
    let real;
    try {
      real = await fsp.realpath(cursor);
    } catch (err) {
      throw new Error(`解压时无法解析目标路径的真实位置（${entryName}）：${err.code || err.message}`, { cause: err });
    }
    if (!isInsideOrEqual(destReal, real)) {
      throw new Error(`解压目标路径越界（目标目录内存在指向外部的符号链接/junction）：${entryName}`);
    }
  }
}

/* 把 ZIP Buffer 解到目标目录（用于恢复），返回写出的文件相对路径数组（/ 分隔，不含目录条目）。
   安全红线：条目名含 ".." 或绝对路径时必须拒绝并抛中文错误，绝不能写到目标目录外。 */
async function unzipToDirectory(buffer, destDir, options = {}) {
  if (typeof destDir !== 'string' || destDir.trim() === '') {
    throw new Error('解压目标目录必须是非空字符串');
  }
  const entries = readZip(buffer, options); // 先完整解析：加密/ZIP64/坏 CRC/重复路径 都会在这里被拦住
  const destAbs = path.resolve(destDir);
  try {
    await fsp.mkdir(destAbs, { recursive: true });
  } catch (err) {
    throw new Error(`创建解压目标目录失败：${destAbs}（${err.code || err.message}）`, { cause: err });
  }
  const destStat = await fsp.stat(destAbs);
  if (!destStat.isDirectory()) {
    throw new Error(`解压目标路径已存在但不是目录：${destAbs}`);
  }
  const destReal = await fsp.realpath(destAbs);

  const written = [];
  for (const entry of entries) {
    const rel = safeEntryRelPath(entry.name);
    const targetAbs = path.resolve(destAbs, rel);
    assertResolvedInside(destAbs, targetAbs, entry.name);
    await assertExistingPathInside(destAbs, destReal, targetAbs, entry.name);

    const isDirectory = /[\\/]$/.test(entry.name);
    if (isDirectory) {
      await fsp.mkdir(targetAbs, { recursive: true });
      continue;
    }
    await fsp.mkdir(path.dirname(targetAbs), { recursive: true });
    try {
      await fsp.writeFile(targetAbs, entry.data);
    } catch (err) {
      throw new Error(`解压写入失败（${entry.name}）：${err.code || err.message}`, { cause: err });
    }
    written.push(rel);
  }
  return written;
}

module.exports = { createZip, readZip, inspectZip, zipDirectory, unzipToDirectory, ZIP_LIMITS };
