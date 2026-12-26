/* ZIP 安全 / 可靠性（阶段 6）零依赖单测 —— node tools/zipSecurity.test.mjs
   ────────────────────────────────────────────────────────────────
   覆盖任务书阶段 6 的 14 条要求：
     1 条目数上限 · 2 单文件解压上限 · 3 累计解压上限 · 4 压缩比上限（总 / 单文件）
     5 路径穿越（规范化后）· 6 重复路径 · 7 目录/文件冲突 · 8 不安全文件类型
     9 本地文件头 vs 中央目录一致性 · 10 压缩方式白名单 · 11 ZIP64 / 其他格式明确拒绝
     12 CRC32 · 13 流式评估（见 docs/PHASE-6-REPORT-20261226.md）· 14 绝对/盘符/UNC/点目录/分隔符
   另外覆盖：损坏 ZIP、截断 ZIP、异常中央目录、超大文件、压缩炸弹、特殊字符文件名、
   大量小文件、超大备份、符号链接 / 特殊文件条目、数据描述符（bit 3）。

   所有 ZIP 都在内存里手工拼装（不依赖 zipStore 的写入端），数据只落 os.tmpdir() 随机目录，跑完清理。 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const zipStore = require('../zipStore.js');
const restoreEngine = require('../restoreEngine.js');
const { createZip, readZip, inspectZip, unzipToDirectory, ZIP_LIMITS } = zipStore;

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL[${name}]\n  got =${g}\n  want=${w}`); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log(`FAIL[${name}]` + (extra !== undefined ? ` =${extra}` : '')); }
};
async function rejects(name, fn, pattern) {
  try {
    const got = await fn();
    fail++;
    console.log(`FAIL[${name}] 期望抛错，实际正常返回：${JSON.stringify(got && got.length !== undefined ? got.length : got)}`);
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (!/[\u3400-\u9fff]/.test(msg)) { fail++; console.log(`FAIL[${name}] 错误信息不是中文：${msg}`); return; }
    if (pattern && !pattern.test(msg)) { fail++; console.log(`FAIL[${name}] 错误信息不符合预期（${pattern}）：${msg}`); return; }
    pass++;
  }
}

/* ---------- 独立 CRC32（逐位） ---------- */
function crc32Ref(bytes) {
  let c = 0xFFFFFFFF;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ---------- 独立 ZIP 构造器（可控制本地头/中央目录的每个字段） ----------
   list: [{ name, data, method=0, flags=0x0800, versionNeeded=20, versionMadeBy=20,
            externalAttributes, descriptor=false, localExtra, centralExtra }]
   返回 { buf, entries:[{centralOffset, localOffset, dataStart, compressedSize, ...}], eocdOffset, cdOffset, cdSize } */
function buildZip(list) {
  const parts = [];
  const metas = [];
  let offset = 0;
  for (const item of list) {
    const nameBytes = Buffer.from(item.name, 'utf8');
    const data = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data == null ? '' : String(item.data), 'utf8');
    const method = item.method === undefined ? 0 : item.method;
    const compressed = item.compressed !== undefined ? item.compressed : (method === 8 ? zlib.deflateRawSync(data) : data);
    const crc = item.crc !== undefined ? item.crc : crc32Ref(data);
    const descriptor = !!item.descriptor;
    const flags = (item.flags === undefined ? 0x0800 : item.flags) | (descriptor ? 0x0008 : 0);
    const versionNeeded = item.versionNeeded === undefined ? 20 : item.versionNeeded;
    const versionMadeBy = item.versionMadeBy === undefined ? 20 : item.versionMadeBy;
    const localExtra = item.localExtra || Buffer.alloc(0);
    const centralExtra = item.centralExtra || Buffer.alloc(0);
    const isDir = /[\\/]$/.test(item.name);
    const externalAttributes = item.externalAttributes === undefined ? (isDir ? 0x10 : 0) : (item.externalAttributes >>> 0);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(versionNeeded, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(descriptor ? 0 : crc, 14);
    local.writeUInt32LE(descriptor ? 0 : compressed.length, 18);
    local.writeUInt32LE(descriptor ? 0 : data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(localExtra.length, 28);

    parts.push(local, nameBytes, localExtra, compressed);
    let localLen = 30 + nameBytes.length + localExtra.length + compressed.length;
    if (descriptor) {
      const desc = Buffer.alloc(16);
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(crc, 4);
      desc.writeUInt32LE(compressed.length, 8);
      desc.writeUInt32LE(data.length, 12);
      parts.push(desc);
      localLen += 16;
    }
    metas.push({
      name: item.name, nameBytes, data, compressed, crc, method, flags, versionNeeded, versionMadeBy,
      externalAttributes, localExtra, centralExtra,
      localOffset: offset, dataStart: offset + 30 + nameBytes.length + localExtra.length
    });
    offset += localLen;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const m of metas) {
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(m.versionMadeBy, 4);
    central.writeUInt16LE(m.versionNeeded, 6);
    central.writeUInt16LE(m.flags, 8);
    central.writeUInt16LE(m.method, 10);
    central.writeUInt32LE(m.crc, 16);
    central.writeUInt32LE(m.compressed.length, 20);
    central.writeUInt32LE(m.data.length, 24);
    central.writeUInt16LE(m.nameBytes.length, 28);
    central.writeUInt16LE(m.centralExtra.length, 30);
    central.writeUInt32LE(m.externalAttributes, 38);
    central.writeUInt32LE(m.localOffset, 42);
    m.centralOffset = cdOffset + cdSize;
    parts.push(central, m.nameBytes, m.centralExtra);
    cdSize += 46 + m.nameBytes.length + m.centralExtra.length;
  }
  const eocdOffset = cdOffset + cdSize;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(metas.length, 8);
  eocd.writeUInt16LE(metas.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);
  parts.push(eocd);

  return { buf: Buffer.concat(parts), entries: metas, eocdOffset, cdOffset, cdSize };
}

function patchU16(buf, off, v) { const b = Buffer.from(buf); b.writeUInt16LE(v, off); return b; }
function patchU32(buf, off, v) { const b = Buffer.from(buf); b.writeUInt32LE(v >>> 0, off); return b; }

const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'mw-zipsecurity-test-'));
console.log(`临时测试目录：${base}`);

try {
  /* ══════════ A. 阈值唯一来源（与 restoreEngine 统一） ══════════ */
  eq('ZIP_LIMITS: maxEntries', ZIP_LIMITS.maxEntries, 10000);
  eq('ZIP_LIMITS: maxSingleUncompressed', ZIP_LIMITS.maxSingleUncompressed, 512 * 1024 * 1024);
  eq('ZIP_LIMITS: maxTotalUncompressed', ZIP_LIMITS.maxTotalUncompressed, 1024 * 1024 * 1024);
  eq('ZIP_LIMITS: maxCompressionRatio', ZIP_LIMITS.maxCompressionRatio, 200);
  ok('ZIP_LIMITS 已冻结（不可被调用方篡改）', Object.isFrozen(ZIP_LIMITS));
  ok('restoreEngine.RESTORE_LIMITS === zipStore.ZIP_LIMITS（同一对象，非两套数字）',
    restoreEngine.RESTORE_LIMITS === ZIP_LIMITS);

  /* ══════════ B. 条目数上限（默认 10000 + 可覆盖） ══════════ */
  const three = buildZip([
    { name: 'a.txt', data: '0123456789' },
    { name: 'b.txt', data: '01234' },
    { name: 'c.txt', data: '012345678901234' }
  ]);
  await rejects('maxEntries: 3 条 + 上限 2 → 拒', () => inspectZip(three.buf, { limits: { maxEntries: 2 } }), /条目数超过上限 2（实际 3）/);
  eq('maxEntries: 3 条 + 上限 3 → 通过', inspectZip(three.buf, { limits: { maxEntries: 3 } }).entryCount, 3);

  const manyList = [];
  for (let i = 0; i < 10001; i++) manyList.push({ name: `f${i}.txt`, data: Buffer.alloc(0) });
  const manyZip = buildZip(manyList).buf;
  await rejects('maxEntries: 默认上限 10000 → 10001 条被拒', () => inspectZip(manyZip), /条目数超过上限 10000（实际 10001）/);
  await rejects('maxEntries: readZip 同样默认执行', () => readZip(manyZip), /条目数超过上限 10000/);

  const twoThousand = buildZip(Array.from({ length: 2000 }, (_, i) => ({ name: `many/${i}.txt`, data: 'x' }))).buf;
  eq('大量小文件: 2000 条允许（inspectZip）', inspectZip(twoThousand).entryCount, 2000);
  eq('大量小文件: 2000 条可读（readZip）', readZip(twoThousand).length, 2000);
  ok('大量小文件: 单条数据仍正确', readZip(twoThousand)[1999].name === 'many/1999.txt' && readZip(twoThousand)[1999].data.toString() === 'x');

  const fourMb = crypto.randomBytes(4 * 1024 * 1024);
  const bigBackup = buildZip([{ name: 'library/books/big.bin', data: fourMb }]).buf;
  eq('超大备份: 4MB 真实数据可读且逐字节一致', readZip(bigBackup)[0].data.equals(fourMb), true);

  /* ══════════ C. 单文件 / 累计大小 / 压缩比 ══════════ */
  await rejects('单文件上限: 10 字节条目 + 上限 5 → 拒',
    () => inspectZip(three.buf, { limits: { maxSingleUncompressed: 5 } }), /单个文件解压后超过上限 5/);
  eq('单文件上限: 等于上限允许（15）',
    inspectZip(three.buf, { limits: { maxSingleUncompressed: 15 } }).entryCount, 3);
  await rejects('累计上限: 总 30 字节 + 上限 20 → 拒',
    () => inspectZip(three.buf, { limits: { maxTotalUncompressed: 20 } }), /总大小超过上限 20/);
  eq('累计上限: 等于上限允许（30）',
    inspectZip(three.buf, { limits: { maxTotalUncompressed: 30 } }).entryCount, 3);

  const bigSingle = patchU32(three.buf, three.entries[0].centralOffset + 24, 512 * 1024 * 1024 + 1);
  await rejects('单文件默认上限 512MB: 中央目录声明 512MB+1 → 拒', () => inspectZip(bigSingle), /单个文件解压后超过上限/);
  let bigTotal = patchU32(three.buf, three.entries[0].centralOffset + 24, 400 * 1024 * 1024);
  bigTotal = patchU32(bigTotal, three.entries[1].centralOffset + 24, 400 * 1024 * 1024);
  bigTotal = patchU32(bigTotal, three.entries[2].centralOffset + 24, 400 * 1024 * 1024);
  await rejects('累计默认上限 1GB: 三条各 400MB → 拒', () => inspectZip(bigTotal), /总大小超过上限/);

  const zeroBomb = buildZip([{ name: 'bomb.bin', data: Buffer.alloc(2 * 1024 * 1024), method: 8 }]).buf;
  ok('压缩炸弹: 2MB 全零 deflate 体积很小（前提成立）', zeroBomb.length < 20000, zeroBomb.length);
  await rejects('压缩比: 2MB 全零 deflate → 总压缩比异常', () => inspectZip(zeroBomb), /压缩比/);

  const randomPad = crypto.randomBytes(2 * 1024 * 1024);
  const singleRatio = buildZip([
    { name: 'bomb.bin', data: Buffer.alloc(2 * 1024 * 1024), method: 8 },
    { name: 'rand.bin', data: randomPad }
  ]).buf;
  await rejects('压缩比: 总比正常但单文件 1000× → 单个文件压缩比异常', () => inspectZip(singleRatio), /单个文件压缩比异常/);
  eq('压缩比: 覆盖阈值后可读（测试用）', readZip(singleRatio, { limits: { maxCompressionRatio: 1e9 } }).length, 2);

  /* ══════════ D. 路径安全：穿越 / 绝对 / 盘符 / UNC / 点目录 / 分隔符 / 特殊字符 ══════════ */
  const badPaths = [
    ['../evil.txt', /穿越|\.\./],
    ['a/../../evil.txt', /穿越|\.\./],
    ['a\\..\\..\\evil.txt', /穿越|\.\./],
    ['/etc/passwd', /绝对路径/],
    ['C:/evil.txt', /绝对路径/],
    ['C:\\evil.txt', /绝对路径/],
    ['C:evil.txt', /绝对路径/],
    ['\\\\server\\share\\evil.txt', /绝对路径/],
    ['//server/share/evil.txt', /绝对路径/],
    ['./a.txt', /空段|"\."/],
    ['a/./b.txt', /空段|"\."/],
    ['a//b.txt', /空段/],
    ['a.txt:stream', /冒号/],
    ['a\u0001b.txt', /控制字符/],
    ['a./b.txt', /点或空格/],
    ['a /b.txt', /点或空格/],
    ['CON', /保留设备名/],
    ['dir/aux.txt', /保留设备名/],
    ['com1', /保留设备名/],
    ['/', /绝对路径|没有有效的文件路径/]
  ];
  for (const [bad, re] of badPaths) {
    const z = buildZip([{ name: bad, data: 'x' }]).buf;
    await rejects(`路径安全: 拒绝 ${JSON.stringify(bad)}`, () => inspectZip(z), re);
  }
  /* 跨平台分隔符：反斜杠归一后正常相对路径仍可读 */
  const bs = readZip(buildZip([{ name: 'dir\\sub\\file.txt', data: 'ok' }]).buf);
  eq('路径: 反斜杠归一为 /（名字保留原样，写入用规范化路径）', bs[0].name, 'dir\\sub\\file.txt');
  const bsDest = path.join(base, 'bs-dest');
  eq('路径: 反斜杠条目可解压', await unzipToDirectory(buildZip([{ name: 'dir\\sub\\file.txt', data: 'ok' }]).buf, bsDest), ['dir/sub/file.txt']);
  ok('路径: 反斜杠条目落在目标内', fs.readFileSync(path.join(bsDest, 'dir', 'sub', 'file.txt'), 'utf8') === 'ok');

  const specialNames = ['中文 文件(1).txt', 'a+b&c.txt', "quote'name.txt", 'dir/名字 [x].txt', 'emoji-😀.txt', '100%.txt', '#hash.txt'];
  const spZip = buildZip(specialNames.map((n) => ({ name: n, data: 'ok' }))).buf;
  eq('特殊字符文件名: 全部可读', readZip(spZip).map((e) => e.name), specialNames);
  const spDest = path.join(base, 'special-dest');
  eq('特殊字符文件名: 全部可解压', (await unzipToDirectory(spZip, spDest)).length, specialNames.length);

  /* Zip Slip 真实不落盘：拒绝且目标目录外没有 evil */
  const slipDest = path.join(base, 'slip-dest');
  await rejects('Zip Slip: unzipToDirectory 拒绝 ../evil.txt',
    () => unzipToDirectory(buildZip([{ name: '../evil.txt', data: 'pwned' }]).buf, slipDest), /穿越|\.\./);
  eq('Zip Slip: 没有创建目标目录', fs.existsSync(slipDest), false);
  eq('Zip Slip: 目录外没有 evil.txt', fs.existsSync(path.join(base, 'evil.txt')), false);

  /* ══════════ E. 重复路径 / 目录文件冲突（规范化 + 大小写不敏感） ══════════ */
  await rejects('重复路径: 同名两次', () => readZip(buildZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }]).buf), /重复路径/);
  await rejects('重复路径: 大小写不同（Windows 语义）', () => readZip(buildZip([{ name: 'A.txt', data: '1' }, { name: 'a.txt', data: '2' }]).buf), /重复路径/);
  await rejects('重复路径: 反斜杠归一后相同', () => readZip(buildZip([{ name: 'd/a.txt', data: '1' }, { name: 'd\\a.txt', data: '2' }]).buf), /重复路径/);
  await rejects('重复路径: 同名目录两次', () => readZip(buildZip([{ name: 'd/', data: '' }, { name: 'd/', data: '' }]).buf), /重复路径/);
  await rejects('冲突: 文件 + 同名目录条目', () => readZip(buildZip([{ name: 'x', data: '1' }, { name: 'x/', data: '' }]).buf), /冲突/);
  await rejects('冲突: 文件被当作父目录（隐含目录冲突）', () => readZip(buildZip([{ name: 'a/b', data: '1' }, { name: 'a/b/c', data: '2' }]).buf), /冲突/);
  eq('正常目录 + 子文件允许', readZip(buildZip([{ name: 'a/', data: '' }, { name: 'a/b.txt', data: 'ok' }]).buf).length, 2);

  const dupDest = path.join(base, 'dup-dest');
  await rejects('unzipToDirectory: 重复路径同样拒绝',
    () => unzipToDirectory(buildZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }]).buf, dupDest), /重复路径/);
  eq('unzipToDirectory: 拒绝时尚未创建目标目录', fs.existsSync(dupDest), false);

  /* ══════════ F. 本地文件头 vs 中央目录一致性 ══════════ */
  const one = buildZip([{ name: 'aaaa.txt', data: 'hello' }]);
  await rejects('本地头: 文件名不一致',
    () => readZip(patchU16(one.buf, one.entries[0].localOffset + 30, 0x62)), /本地文件名.*不一致/);
  await rejects('本地头: 压缩方式不一致',
    () => readZip(patchU16(one.buf, one.entries[0].localOffset + 8, 8)), /本地文件头压缩方式.*不一致/);
  await rejects('本地头: 标志位不一致',
    () => readZip(patchU16(one.buf, one.entries[0].localOffset + 6, 0x0000)), /本地文件头标志位.*不一致/);
  await rejects('本地头: CRC 不一致',
    () => readZip(patchU32(one.buf, one.entries[0].localOffset + 14, 12345)), /本地文件头 CRC/);
  await rejects('本地头: 压缩大小不一致',
    () => readZip(patchU32(one.buf, one.entries[0].localOffset + 18, 99)), /本地文件头 CRC\/大小/);
  await rejects('本地头: 未压缩大小不一致',
    () => readZip(patchU32(one.buf, one.entries[0].localOffset + 22, 99)), /本地文件头 CRC\/大小/);
  await rejects('本地头: version needed = 45 → 明确拒绝',
    () => readZip(patchU16(one.buf, one.entries[0].localOffset + 4, 45)), /ZIP 2\.0/);
  await rejects('中央目录: version needed = 45 → 明确拒绝',
    () => readZip(patchU16(one.buf, one.entries[0].centralOffset + 6, 45)), /ZIP 2\.0/);

  /* 数据描述符（bit 3）：本地头 CRC/大小写 0 是合法的，但描述符必须与中央目录一致 */
  const desc = buildZip([{ name: 'desc.txt', data: 'descriptor-ok', descriptor: true }]);
  eq('数据描述符: bit 3 合法包可读', readZip(desc.buf)[0].data.toString(), 'descriptor-ok');
  await rejects('数据描述符: 描述符 CRC 不一致 → 拒',
    () => readZip(patchU32(desc.buf, desc.entries[0].dataStart + desc.entries[0].compressed.length + 4, 1)), /数据描述符.*不一致/);
  await rejects('数据描述符: 本地头 CRC 非 0 且不一致 → 拒',
    () => readZip(patchU32(desc.buf, desc.entries[0].localOffset + 14, 999)), /本地文件头 CRC/);

  /* 本地条目互相重叠 / 数据越过中央目录 */
  const two = buildZip([{ name: 'one.txt', data: 'one' }, { name: 'two.txt', data: 'two' }]);
  await rejects('异常中央目录: 两条目指向同一本地头 → 拒',
    () => readZip(patchU32(two.buf, two.entries[1].centralOffset + 42, two.entries[0].localOffset)), /本地文件名.*不一致|重叠/);
  const overrun = (() => {
    let b = patchU32(two.buf, two.entries[0].localOffset + 18, 999999);
    b = patchU32(b, two.entries[0].centralOffset + 20, 999999);
    return b;
  })();
  await rejects('异常中央目录: 数据区越过中央目录起点 → 拒', () => readZip(overrun), /越过中央目录起点/);

  /* ══════════ G. 异常中央目录 / 截断 / 损坏 ══════════ */
  await rejects('中央目录: 签名损坏', () => readZip(patchU32(three.buf, three.cdOffset, 0)), /签名不正确/);
  await rejects('中央目录: 条目数与本磁盘数不一致',
    () => readZip(patchU16(three.buf, three.eocdOffset + 8, 2)), /条目数不一致/);
  await rejects('中央目录: cdSize 少 1（与 EOCD 不邻接）',
    () => readZip(patchU32(three.buf, three.eocdOffset + 12, three.cdSize - 1)), /中央目录与结束记录之间/);
  await rejects('中央目录: cdSize 多 1（与 EOCD 不邻接）',
    () => readZip(patchU32(three.buf, three.eocdOffset + 12, three.cdSize + 1)), /中央目录与结束记录之间/);
  await rejects('中央目录: cdSize 大幅超出文件长度（越界）',
    () => readZip(patchU32(three.buf, three.eocdOffset + 12, three.cdSize + 1000)), /中央目录越界/);
  await rejects('中央目录: 总条目数改成 0（cdSize 不符）', () => {
    let b = patchU16(three.buf, three.eocdOffset + 8, 0);
    b = patchU16(b, three.eocdOffset + 10, 0);
    return readZip(b);
  }, /中央目录大小与条目数不一致/);
  await rejects('中央目录: 与 EOCD 之间插入 1 字节', () => {
    const b = Buffer.concat([three.buf.subarray(0, three.eocdOffset), Buffer.from('X'), three.buf.subarray(three.eocdOffset)]);
    return readZip(b);
  }, /中央目录与结束记录之间|找不到结束记录/);
  await rejects('截断: 取一半', () => readZip(three.buf.subarray(0, Math.floor(three.buf.length / 2))), /ZIP|有效/);
  await rejects('截断: 去掉 EOCD 尾部 5 字节', () => readZip(three.buf.subarray(0, three.buf.length - 5)), /ZIP|有效/);
  await rejects('尾部垃圾: EOCD 后追加字节', () => readZip(Buffer.concat([three.buf, Buffer.from('junk')])), /ZIP|有效/);
  await rejects('损坏: 随机字节', () => readZip(crypto.randomBytes(1024)), /ZIP|有效/);
  await rejects('损坏: 空 Buffer', () => readZip(Buffer.alloc(0)), /ZIP|有效/);

  /* 数据区字节被改：CRC32 必须报错；deflate 流坏：解压失败 */
  const crcZip = buildZip([{ name: 'crc.txt', data: 'hello' }]);
  const crcBroken = Buffer.from(crcZip.buf);
  crcBroken[crcZip.entries[0].dataStart] ^= 0xff;
  await rejects('CRC32: 数据被改 → 校验失败', () => readZip(crcBroken), /CRC32 校验失败/);

  const defZip = buildZip([{ name: 'd.txt', data: 'deflate-content-'.repeat(100), method: 8 }]);
  const defBroken = Buffer.from(defZip.buf);
  defBroken[defZip.entries[0].dataStart + 3] ^= 0xff;
  await rejects('deflate: 压缩流损坏 → 解压失败', () => readZip(defBroken), /deflate 解压失败|CRC32/);

  /* ══════════ H. 压缩方式 / 标志位 / 加密 / 分卷 / ZIP64 ══════════ */
  await rejects('压缩方式: method=12（bzip2）拒绝',
    () => readZip(buildZip([{ name: 'b.txt', data: 'x', method: 12 }]).buf), /不支持的 ZIP 压缩方式/);
  await rejects('压缩方式: method=99 拒绝',
    () => readZip(buildZip([{ name: 'b.txt', data: 'x', method: 99 }]).buf), /不支持的 ZIP 压缩方式/);
  await rejects('标志位: 未支持的 bit 13（0x2000）→ 拒',
    () => readZip(buildZip([{ name: 'f.txt', data: 'x', flags: 0x2800 }]).buf), /不支持的通用标志位/);
  await rejects('标志位: 未支持的 bit 5（0x0020）→ 拒',
    () => readZip(buildZip([{ name: 'f.txt', data: 'x', flags: 0x0820 }]).buf), /不支持的通用标志位/);
  await rejects('加密: 传统加密标志 → 拒',
    () => readZip(buildZip([{ name: 'f.txt', data: 'x', flags: 0x0801 }]).buf), /加密/);
  await rejects('分卷: EOCD 当前磁盘号 = 1 → 拒',
    () => readZip(patchU16(three.buf, three.eocdOffset + 4, 1)), /分卷/);

  await rejects('ZIP64: EOCD 条目数全 1 标记',
    () => readZip(patchU16(three.buf, three.eocdOffset + 10, 0xFFFF)), /ZIP64/);
  await rejects('ZIP64: EOCD 偏移全 1 标记',
    () => readZip(patchU32(three.buf, three.eocdOffset + 16, 0xFFFFFFFF)), /ZIP64/);
  await rejects('ZIP64: 存在 ZIP64 定位器（EOCD 前 20 字节签名）', () => {
    const b = Buffer.from(three.buf);
    b.writeUInt32LE(0x07064b50, three.eocdOffset - 20);
    return readZip(b);
  }, /ZIP64/);
  await rejects('ZIP64: 中央目录扩展字段 id=1 → 拒', () => readZip(buildZip([
    { name: 'z.txt', data: 'x', centralExtra: Buffer.from([1, 0, 0, 0]) }
  ]).buf), /ZIP64/);
  await rejects('ZIP64: 本地文件头扩展字段 id=1 → 拒', () => readZip(buildZip([
    { name: 'z.txt', data: 'x', localExtra: Buffer.from([1, 0, 0, 0]) }
  ]).buf), /ZIP64/);
  await rejects('扩展字段: 截断的 TLV 结构 → 拒', () => readZip(buildZip([
    { name: 'z.txt', data: 'x', centralExtra: Buffer.from([0x55, 0x54, 5, 0]) }
  ]).buf), /扩展字段损坏/);

  /* ══════════ I. 符号链接 / 特殊文件条目 ══════════ */
  const unixHost = (3 << 8) | 20;
  await rejects('符号链接: Unix mode 0o120777 → 拒', () => readZip(buildZip([
    { name: 'link', data: '/etc/passwd', versionMadeBy: unixHost, externalAttributes: (0o120777 << 16) >>> 0 }
  ]).buf), /符号链接/);
  await rejects('特殊文件: FIFO（0o010644）→ 拒', () => readZip(buildZip([
    { name: 'fifo', data: '', versionMadeBy: unixHost, externalAttributes: (0o010644 << 16) >>> 0 }
  ]).buf), /特殊文件/);
  await rejects('特殊文件: 字符设备（0o020644）→ 拒', () => readZip(buildZip([
    { name: 'chr', data: '', versionMadeBy: unixHost, externalAttributes: (0o020644 << 16) >>> 0 }
  ]).buf), /特殊文件/);
  await rejects('特殊文件: socket（0o140644）→ 拒', () => readZip(buildZip([
    { name: 'sock', data: '', versionMadeBy: unixHost, externalAttributes: (0o140644 << 16) >>> 0 }
  ]).buf), /特殊文件/);
  await rejects('特殊文件: Windows 重解析点属性 0x400 → 拒', () => readZip(buildZip([
    { name: 'rp.txt', data: 'x', externalAttributes: 0x400 }
  ]).buf), /重解析点|符号链接/);
  eq('符号链接: Unix 普通文件 0o100644 允许', readZip(buildZip([
    { name: 'ok.txt', data: 'x', versionMadeBy: unixHost, externalAttributes: (0o100644 << 16) >>> 0 }
  ]).buf).length, 1);
  eq('符号链接: Unix 目录 0o040755 允许', readZip(buildZip([
    { name: 'okdir/', data: '', versionMadeBy: unixHost, externalAttributes: (0o040755 << 16) >>> 0 }
  ]).buf).length, 1);

  /* ══════════ J. 与 restoreEngine 的集成（validateBackupZip 走同一套 zipStore 校验） ══════════ */
  const manifestEntry = { name: 'manifest.json', data: JSON.stringify({ dataVersion: 1 }) };
  const minimal = buildZip([manifestEntry]).buf;
  let validOk = false;
  try { validOk = restoreEngine.validateBackupZip(minimal).entries.length === 1; } catch (err) { console.log('validBackup error:', err.message); }
  ok('validateBackupZip: 最小合法备份通过', validOk);
  await rejects('validateBackupZip: 符号链接条目 → 拒绝',
    () => restoreEngine.validateBackupZip(buildZip([
      manifestEntry,
      { name: 'library/books/x.epub', data: 'x', versionMadeBy: unixHost, externalAttributes: (0o120777 << 16) >>> 0 }
    ]).buf), /符号链接/);
  await rejects('validateBackupZip: 本地头文件名不一致 → 拒绝', () => {
    const b = buildZip([manifestEntry]).buf;
    const pos = b.indexOf(Buffer.from('manifest.json'));
    const changed = Buffer.from(b); changed[pos] = 0x4d; // M → 同一长度的另一字符
    return restoreEngine.validateBackupZip(changed);
  }, /ZIP 结构校验失败|不一致/);
  await rejects('validateBackupZip: 重复路径 → 拒绝', () => restoreEngine.validateBackupZip(buildZip([
    manifestEntry, manifestEntry
  ]).buf), /重复路径/);

  /* ══════════ K. zipDirectory 的写入端保护 ══════════ */
  const dirSrc = path.join(base, 'dir-src');
  await fsp.mkdir(path.join(dirSrc, 'sub'), { recursive: true });
  await fsp.writeFile(path.join(dirSrc, 'a.txt'), 'A');
  await fsp.writeFile(path.join(dirSrc, 'sub', 'b.txt'), 'B');
  const packed = await zipStore.zipDirectory(dirSrc);
  eq('zipDirectory → readZip 往返仍正常', readZip(packed).map((e) => e.name).sort(), ['a.txt', 'sub/', 'sub/b.txt']);
} catch (err) {
  fail++;
  console.log(`FAIL[未捕获异常] ${(err && err.stack) || err}`);
} finally {
  await fsp.rm(base, { recursive: true, force: true });
}
ok('测试临时目录已清理', !fs.existsSync(base));

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
