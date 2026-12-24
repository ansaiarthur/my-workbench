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

const VERSION_NEEDED = 20;      // ZIP 2.0：store 和 deflate 都够用
const FLAG_ENCRYPTED = 0x0001;  // bit 0：条目已加密
const FLAG_STRONG_ENCRYPTION = 0x0040; // bit 6：强加密（部分工具只置这一位）
const FLAG_UTF8 = 0x0800;       // bit 11：文件名是 UTF-8（中文不乱码的关键）
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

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

/* 只解析 ZIP 中央目录（不读文件数据、不解压）。返回每个条目的元信息：
     { name, flags, method, dosTime, dosDate, expectedCrc, compressedSize, uncompressedSize, localOffset }
   为什么单独拆出来：恢复/导入前要**先**校验条目数、累计解压大小、压缩比、重名/冲突等，
   这些只需中央目录就能判断；如果等 readZip 解压完再看，压缩炸弹已经在内核里分配内存了。
   readZip 与 inspectZip 共用本函数，保证「预检通过」与「真正解压」的判定标准一致。
   明确不支持：ZIP64、加密条目、分卷/多磁盘、method 0/8 以外的压缩方式（都会抛中文错误）。 */
function parseCentralDirectory(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    if (buffer instanceof Uint8Array) buffer = Buffer.from(buffer);
    else throw new Error('readZip 的参数必须是 Buffer');
  }
  const buf = buffer;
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
  if (cdOffset + cdSize > buf.length) {
    throw new Error('ZIP 中央目录越界：文件可能被截断或损坏');
  }

  let ptr = cdOffset;
  const entries = [];

  for (let index = 0; index < entryCount; index++) {
    if (ptr + 46 > buf.length) {
      throw new Error(`ZIP 中央目录损坏：第 ${index + 1} 个条目头不完整`);
    }
    if (buf.readUInt32LE(ptr) !== SIG_CENTRAL) {
      throw new Error(`ZIP 中央目录损坏：第 ${index + 1} 个条目签名不正确`);
    }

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

    const nameBytes = buf.subarray(ptr + 46, ptr + 46 + nameLen);
    const name = decodeZipName(nameBytes, flags, index);

    /* 加密条目不能静默跳过或当普通数据读：加密标志置位时字节是加密后的密文，
       强行 inflate 会得到乱码/报错。明确告诉用户「不支持加密 zip」。
       bit 0 是传统加密，bit 6 是强加密；两者任一置位都拒绝。 */
    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) {
      throw new Error(`不支持加密的 ZIP 文件：条目「${name}」已加密`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`不支持的 ZIP 压缩方式（method=${method}），只支持 store（0）和 deflate（8）：条目「${name}」`);
    }

    /* 用中央目录里的本地头偏移定位数据。不能信任本地头的 size/CRC：
       带 bit 3（数据描述符）的 zip 会把它们写成 0。 */
    if (localOffset + 30 > buf.length) {
      throw new Error(`ZIP 条目「${name}」的本地文件头越界`);
    }
    if (buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new Error(`ZIP 条目「${name}」的本地文件头签名不正确`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buf.length) {
      throw new Error(`ZIP 条目「${name}」的数据被截断`);
    }

    entries.push({ name, flags, method, dosTime, dosDate, expectedCrc, compressedSize, uncompressedSize, localOffset, dataStart });
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return { eocd, entries };
}

/* 只读中央目录的安全预检视图：不解压、不分配条目数据。
   返回 { entryCount, totalCompressed, totalUncompressed, entries:[元信息] }。
   恢复/导入前的条目数、单文件/累计大小、压缩比限制都基于这里的数值判断。 */
function inspectZip(buffer) {
  const { entries } = parseCentralDirectory(buffer);
  let totalCompressed = 0;
  let totalUncompressed = 0;
  for (const e of entries) {
    totalCompressed += e.compressedSize;
    totalUncompressed += e.uncompressedSize;
  }
  return { entryCount: entries.length, totalCompressed, totalUncompressed, entries };
}

/* 解析 ZIP Buffer，返回 [{ name, data: Buffer, mtime: Date }]。
    支持 method 0（store）和 method 8（deflate）；目录条目也会返回（name 以 / 结尾、data 为空），
    这样 zipDirectory → unzipToDirectory 的往返能保留空目录。
    会校验本地头、解压后大小与 CRC32。 */
function readZip(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    if (buffer instanceof Uint8Array) buffer = Buffer.from(buffer);
    else throw new Error('readZip 的参数必须是 Buffer');
  }
  const buf = buffer;
  const { entries: meta } = parseCentralDirectory(buf);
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
        /* maxOutputLength 是防「压缩炸弹」的硬上限：声明解压后 1KB、实际想解 1GB 时直接报错。 */
        data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, uncompressedSize) });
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
  return createZip(entries);
}

/* ---------- 解压 ---------- */

/* 校验 ZIP 条目名的安全性，返回规范化的相对路径（/ 分隔）。
   这是 Zip Slip 的第一道防线（第二道是路径解析后的包含检查）：
   - 绝对路径（/etc/passwd、C:\evil.txt、C:foo、\\server\share）直接拒绝；
   - 任何 ".." 段直接拒绝——不尝试「解析后看是否还在根内」，因为恢复备份永远不需要 ".."；
   - 反斜杠按 Windows 分隔符处理，防止 `a\..\..\evil` 绕过只检查 / 的实现；
   - 段内冒号拒绝（NTFS 备用数据流），Windows 保留设备名也拒绝（写到 CON 会丢数据）。 */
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
  const segments = name.split('/');
  if (segments.includes('..')) {
    throw new Error(`ZIP 条目路径包含 ".." 段，拒绝解压（防止 Zip Slip 目录穿越）：${rawName}`);
  }
  const cleanSegments = segments.filter((seg) => seg !== '' && seg !== '.');
  if (cleanSegments.length === 0) {
    throw new Error(`ZIP 条目名没有有效的文件路径：${rawName}`);
  }
  for (const seg of cleanSegments) {
    if (seg.includes(':')) {
      throw new Error(`ZIP 条目路径的段名包含冒号（可能是 NTFS 备用数据流），拒绝解压：${rawName}`);
    }
    if (process.platform === 'win32' && isReservedWinName(seg)) {
      throw new Error(`ZIP 条目路径包含 Windows 保留设备名，拒绝解压：${seg}`);
    }
    /* Windows 会忽略段名末尾的点和空格：`.. ` 实际会被当成 `..`，是绕过 ".." 检查的常见手法。 */
    if (process.platform === 'win32' && /[ .]$/.test(seg)) {
      throw new Error(`ZIP 条目路径的段名不能以点或空格结尾（Windows 会忽略它们）：${rawName}`);
    }
  }
  return cleanSegments.join('/');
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
async function unzipToDirectory(buffer, destDir) {
  if (typeof destDir !== 'string' || destDir.trim() === '') {
    throw new Error('解压目标目录必须是非空字符串');
  }
  const entries = readZip(buffer); // 先完整解析：加密/ZIP64/坏 CRC 都会在这里被拦住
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

module.exports = { createZip, readZip, inspectZip, zipDirectory, unzipToDirectory };
