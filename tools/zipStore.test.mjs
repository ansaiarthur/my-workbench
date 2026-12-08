/* ZIP 存储模块 · 零依赖单测（Node 直接跑，不需要浏览器）
   node tools/zipStore.test.mjs
   覆盖：createZip → readZip 往返（单/多文件、中文名、二进制、空文件）、CRC32、
   deflate 读取（手工按 ZIP 格式造包，不依赖系统命令）、Zip Slip 拒绝、
   zipDirectory → unzipToDirectory 往返（多级目录、空目录、rootName）、跳过 tmp/ 与 *.tmp、
   空 zip、1MB 大文件、加密/不支持压缩方式/ZIP64/CRC 损坏等错误分支。
   所有文件都写在 os.tmpdir() 下的随机目录里，跑完删除；不会碰项目里的任何真实数据。 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

/* zipStore.js 是 CommonJS。用 createRequire 而不是 import 默认导出：
   不依赖 Node 对 CJS 命名导出的静态探测，导出多了少了都会在 require 这一步直接暴露。 */
const require = createRequire(import.meta.url);
const { createZip, readZip, zipDirectory, unzipToDirectory } = require('../zipStore.js');

let pass = 0, fail = 0;
const isChinese = (s) => /[\u3400-\u9fff]/.test(s);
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
  let got;
  try {
    got = await fn();
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (!isChinese(msg)) { fail++; console.log(`FAIL[${name}] 错误信息不是中文：${msg}`); return; }
    if (pattern && !pattern.test(msg)) { fail++; console.log(`FAIL[${name}] 错误信息不符合预期（${pattern}）：${msg}`); return; }
    pass++;
    return;
  }
  fail++;
  console.log(`FAIL[${name}] 期望抛错，实际正常返回：${JSON.stringify(got)}`);
}

/* ---------- 测试用的独立实现（故意不复用 zipStore 的内部函数） ---------- */

/* 逐位计算 CRC32，与 zipStore.js 的查表实现互相独立；用来对照已知值 0xCBF43926。 */
function crc32Reference(bytes) {
  let c = 0xFFFFFFFF;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function findEocdInTest(buf) {
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) return i;
  }
  throw new Error('测试辅助函数找不到 EOCD');
}

function inspectFirstEntry(zip) {
  const eocd = findEocdInTest(zip);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const localOffset = zip.readUInt32LE(cdOffset + 42);
  return {
    localCrc: zip.readUInt32LE(localOffset + 14),
    centralCrc: zip.readUInt32LE(cdOffset + 16),
    localMethod: zip.readUInt16LE(localOffset + 8),
    centralMethod: zip.readUInt16LE(cdOffset + 10),
    flags: zip.readUInt16LE(localOffset + 6)
  };
}

/* 手工按 ZIP 格式拼一个单条目包，用来模拟「外部工具生成的 deflate zip」。
   这里独立于 zipStore 的写入逻辑，避免「自己写、自己读」互相掩盖格式错误。 */
function makeRawZip({ name = 'test.txt', data = Buffer.alloc(0), method = 0, flags = 0x0800 }) {
  const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const compressed = method === 8 ? zlib.deflateRawSync(raw) : raw;
  const crc = crc32Reference(raw);
  const nameBytes = Buffer.from(name, 'utf8');

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(0, 10); // DOS 时间
  local.writeUInt16LE(0, 12); // DOS 日期
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  local.writeUInt16LE(0, 28);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42); // 本地头偏移恒为 0（单条目）

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBytes.length, 12);
  eocd.writeUInt32LE(local.length + nameBytes.length + compressed.length, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([local, nameBytes, compressed, central, nameBytes, eocd]);
}

const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'mw-zipstore-test-'));
console.log(`临时测试目录：${base}`);

try {
  /* ── 1. createZip → readZip：单文件往返 ── */
  const singleZip = createZip([{ name: 'single.txt', data: '单文件内容' }]);
  const singleItems = readZip(singleZip);
  eq('单文件: 条目数', singleItems.length, 1);
  eq('单文件: 文件名', singleItems[0].name, 'single.txt');
  ok('单文件: 内容逐字节一致', singleItems[0].data.equals(Buffer.from('单文件内容', 'utf8')));
  ok('单文件: mtime 是合法 Date', singleItems[0].mtime instanceof Date && !Number.isNaN(singleItems[0].mtime.getTime()));

  /* 写出的格式位必须正确：store 方法 + UTF-8 标志 */
  const singleInfo = inspectFirstEntry(singleZip);
  eq('格式: 本地头 method=0', singleInfo.localMethod, 0);
  eq('格式: 中央目录 method=0', singleInfo.centralMethod, 0);
  ok('格式: 通用标志位 bit 11（UTF-8）已置位', (singleInfo.flags & 0x0800) !== 0, singleInfo.flags);

  /* ── 2. createZip → readZip：多文件、中文名、二进制、空文件 ── */
  const binary = Buffer.from([0x00, 0xff, 0x10, 0x00, 0xff, 0x7f, 0x80]);
  const files = [
    { name: 'plain.txt', data: '第一行\n第二行' },
    { name: '中文目录/说明 文档.txt', data: '中文文件名与中文内容' },
    { name: 'bin/raw.bin', data: binary },
    { name: 'empty.dat', data: Buffer.alloc(0) }
  ];
  const multiItems = readZip(createZip(files));
  eq('多文件: 条目数', multiItems.length, files.length);
  eq('多文件: 名称与顺序保持', multiItems.map((item) => item.name),
    ['plain.txt', '中文目录/说明 文档.txt', 'bin/raw.bin', 'empty.dat']);
  for (const file of files) {
    const item = multiItems.find((entry) => entry.name === file.name);
    ok(`多文件: 「${file.name}」内容逐字节一致`,
      item && item.data.equals(Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8')));
  }
  eq('多文件: 空文件长度为 0', multiItems[3].data.length, 0);

  /* 目录条目：名字以 / 结尾、数据为空 */
  const dirItem = readZip(createZip([{ name: '空目录/', data: Buffer.alloc(0) }]))[0];
  eq('目录条目: 名字以 / 结尾', dirItem.name, '空目录/');
  eq('目录条目: 数据长度为 0', dirItem.data.length, 0);
  eq('目录条目: 省略 data 也按空目录处理', readZip(createZip([{ name: '省略data/' }]))[0].data.length, 0);

  /* ── 3. CRC32：与独立实现和已知值对照 ── */
  const crcZip = createZip([{ name: 'crc.txt', data: '123456789' }]);
  const crcInfo = inspectFirstEntry(crcZip);
  eq('CRC32: 参考实现计算 "123456789"', crc32Reference(Buffer.from('123456789')), 0xCBF43926);
  eq('CRC32: 本地文件头写入已知值', crcInfo.localCrc, 0xCBF43926);
  eq('CRC32: 中央目录写入已知值', crcInfo.centralCrc, 0xCBF43926);
  eq('CRC32: 空数据为 0', crc32Reference(Buffer.alloc(0)), 0);

  /* ── 4. readZip 读 deflate（手工造 method=8 的包） ── */
  const deflateText = 'deflate 压缩的 ZIP 内容，中文也要能正确读出。'.repeat(200);
  const deflateZip = makeRawZip({
    name: '外部/压缩文件.txt',
    data: Buffer.from(deflateText, 'utf8'),
    method: 8
  });
  const deflateItems = readZip(deflateZip);
  eq('deflate: 条目数', deflateItems.length, 1);
  eq('deflate: 文件名（UTF-8）', deflateItems[0].name, '外部/压缩文件.txt');
  ok('deflate: 解压内容逐字节一致', deflateItems[0].data.equals(Buffer.from(deflateText, 'utf8')));
  ok('deflate: 手工包的 method 确实是 8', makeRawZip({ name: 'x', data: 'x', method: 8 }).readUInt16LE(8) === 8);

  /* deflate 二进制内容（含 0x00 / 0xFF） */
  const deflateBinary = crypto.randomBytes(2048);
  const deflateBinItems = readZip(makeRawZip({ name: 'bin.dat', data: deflateBinary, method: 8 }));
  ok('deflate: 二进制内容逐字节一致', deflateBinItems[0].data.equals(deflateBinary));

  /* ── 5. mtime：DOS 时间往返（2 秒精度） ── */
  const when = new Date(2024, 4, 6, 7, 8, 10); // 本地时间 2024-05-06 07:08:10
  const timed = readZip(createZip([{ name: 'time.txt', data: 'x', mtime: when }]))[0];
  eq('mtime: 年月日时分秒往返',
    [timed.mtime.getFullYear(), timed.mtime.getMonth() + 1, timed.mtime.getDate(), timed.mtime.getHours(), timed.mtime.getMinutes(), timed.mtime.getSeconds()],
    [2024, 5, 6, 7, 8, 10]);

  /* ── 6. Zip Slip：越界条目必须拒绝，且不能真的写出文件 ── */
  const slipDest = path.join(base, 'slip-dest');
  for (const bad of ['../evil.txt', 'a/../../evil.txt', 'C:\\evil.txt', '/etc/passwd']) {
    const evilZip = createZip([{ name: bad, data: 'pwned' }]);
    await rejects(`Zip Slip: 拒绝条目 ${JSON.stringify(bad)}`,
      () => unzipToDirectory(evilZip, slipDest), /\.\.|绝对|穿越|越界/);
  }
  eq('Zip Slip: 目标目录外没有生成 evil.txt', fs.existsSync(path.join(base, 'evil.txt')), false);
  eq('Zip Slip: 目标目录本身没有被写入 pwned 文件', fs.existsSync(path.join(slipDest, 'evil.txt')), false);

  /* 反斜杠形式的穿越也要拦（Windows 上 \ 同样是分隔符） */
  await rejects('Zip Slip: 拒绝反斜杠穿越 a\\..\\..\\evil.txt',
    () => unzipToDirectory(createZip([{ name: 'a\\..\\..\\evil.txt', data: 'pwned' }]), slipDest), /\.\.|穿越|越界/);

  /* 正常解压不受影响 */
  const normalDest = path.join(base, 'normal-dest');
  const normalWritten = await unzipToDirectory(createZip([{ name: 'ok/正常.txt', data: '正常内容' }]), normalDest);
  eq('normal: 解压返回相对路径', normalWritten, ['ok/正常.txt']);
  eq('normal: 文件内容正确', fs.readFileSync(path.join(normalDest, 'ok', '正常.txt'), 'utf8'), '正常内容');

  /* ── 7. zipDirectory → unzipToDirectory：多级目录、中文名、二进制 ── */
  const src = path.join(base, 'src');
  await fsp.mkdir(path.join(src, 'books', '小说'), { recursive: true });
  await fsp.mkdir(path.join(src, '空目录'), { recursive: true });
  await fsp.mkdir(path.join(src, 'raw'), { recursive: true });
  const bookBin = crypto.randomBytes(4096);
  await fsp.writeFile(path.join(src, 'root.txt'), '根目录文本');
  await fsp.writeFile(path.join(src, 'books', '小说', '第一章.txt'), '第一章内容：你好，世界。');
  await fsp.writeFile(path.join(src, 'books', '小说', '第二章.txt'), '第二章内容。');
  await fsp.writeFile(path.join(src, 'raw', 'payload.bin'), bookBin);

  const dirZip = await zipDirectory(src);
  const dirItems = readZip(dirZip);
  const dirNames = dirItems.map((item) => item.name);
  ok('zipDirectory: 含多级目录条目（以 / 结尾、长度 0）',
    dirNames.includes('books/') && dirNames.includes('books/小说/') && dirNames.includes('空目录/')
    && dirItems.find((item) => item.name === 'books/').data.length === 0);
  ok('zipDirectory: 含中文文件条目', dirNames.includes('books/小说/第一章.txt'));

  const restore = path.join(base, 'restore');
  const written = await unzipToDirectory(dirZip, restore);
  eq('unzipToDirectory: 返回全部文件相对路径',
    written.sort(),
    ['books/小说/第一章.txt', 'books/小说/第二章.txt', 'raw/payload.bin', 'root.txt'].sort());
  eq('往返: 文本内容一致', fs.readFileSync(path.join(restore, 'books', '小说', '第一章.txt'), 'utf8'), '第一章内容：你好，世界。');
  ok('往返: 二进制逐字节一致', fs.readFileSync(path.join(restore, 'raw', 'payload.bin')).equals(bookBin));
  ok('往返: 空目录被还原', fs.statSync(path.join(restore, '空目录')).isDirectory());

  /* rootName：把整个 data/ 装进名为 data 的顶层目录 */
  const namedZip = await zipDirectory(src, { rootName: 'data' });
  const namedItems = readZip(namedZip);
  ok('rootName: 所有条目以 data/ 开头', namedItems.every((item) => item.name.startsWith('data/')));
  ok('rootName: 有顶层 data/ 目录条目', namedItems.some((item) => item.name === 'data/' && item.data.length === 0));
  const namedRestore = path.join(base, 'restore-named');
  await unzipToDirectory(namedZip, namedRestore);
  ok('rootName: 解压后文件落在 data/ 下', fs.existsSync(path.join(namedRestore, 'data', 'root.txt')));
  ok('rootName: 解压后中文文件在 data/ 下', fs.existsSync(path.join(namedRestore, 'data', 'books', '小说', '第一章.txt')));

  /* ── 8. zipDirectory 跳过 tmp/ 与 *.tmp ── */
  const skipSrc = path.join(base, 'skip-src');
  await fsp.mkdir(path.join(skipSrc, 'tmp'), { recursive: true });
  await fsp.mkdir(path.join(skipSrc, 'sub', 'tmp'), { recursive: true });
  await fsp.writeFile(path.join(skipSrc, 'keep.txt'), '保留');
  await fsp.writeFile(path.join(skipSrc, 'draft.tmp'), '临时文件');
  await fsp.writeFile(path.join(skipSrc, 'tmp', 'junk.txt'), '临时目录里的文件');
  await fsp.writeFile(path.join(skipSrc, 'sub', 'keep2.txt'), '子目录保留');
  await fsp.writeFile(path.join(skipSrc, 'sub', 'note.tmp'), '子目录临时文件');
  await fsp.writeFile(path.join(skipSrc, 'sub', 'tmp', 'nested.txt'), '嵌套临时目录');
  const skipNames = readZip(await zipDirectory(skipSrc)).map((item) => item.name);
  ok('zipDirectory: 跳过 tmp/ 目录', !skipNames.some((name) => name.split('/').includes('tmp')));
  ok('zipDirectory: 跳过 *.tmp 文件', !skipNames.some((name) => name.toLowerCase().endsWith('.tmp')));
  ok('zipDirectory: 正常文件仍保留', skipNames.includes('keep.txt') && skipNames.includes('sub/keep2.txt'));

  /* ── 9. 空目录 / 空 zip 边界 ── */
  const emptyZip = createZip([]);
  eq('空 zip: 长度 22（只有 EOCD）', emptyZip.length, 22);
  eq('空 zip: 签名是 EOCD', emptyZip.readUInt32LE(0), 0x06054b50);
  eq('空 zip: readZip 返回空数组', readZip(emptyZip), []);

  const emptySrc = path.join(base, 'empty-src');
  await fsp.mkdir(emptySrc, { recursive: true });
  const emptyDirZip = await zipDirectory(emptySrc);
  eq('空目录: zipDirectory 生成 0 个条目', readZip(emptyDirZip).length, 0);
  const emptyDest = path.join(base, 'empty-restore');
  eq('空目录: unzipToDirectory 返回空数组', await unzipToDirectory(emptyDirZip, emptyDest), []);
  ok('空目录: 目标目录已被创建', fs.statSync(emptyDest).isDirectory());

  const emptyNamedZip = await zipDirectory(emptySrc, { rootName: 'data' });
  eq('空目录 + rootName: 保留顶层目录条目', readZip(emptyNamedZip).map((item) => item.name), ['data/']);

  /* ── 10. 1MB 大文件往返 ── */
  const large = crypto.randomBytes(1024 * 1024);
  const largeItems = readZip(createZip([{ name: 'large.bin', data: large }]));
  eq('1MB: 条目数', largeItems.length, 1);
  ok('1MB: 内容逐字节一致', largeItems[0].data.equals(large));

  const largeSrc = path.join(base, 'large-src');
  await fsp.mkdir(largeSrc, { recursive: true });
  await fsp.writeFile(path.join(largeSrc, 'large.bin'), large);
  const largeRestore = path.join(base, 'large-restore');
  await unzipToDirectory(await zipDirectory(largeSrc), largeRestore);
  ok('1MB: 经过 zipDirectory/unzipToDirectory 也逐字节一致', fs.readFileSync(path.join(largeRestore, 'large.bin')).equals(large));

  /* ── 11. 错误分支：加密 / 不支持的 method / ZIP64 / CRC 损坏 / 非 zip ── */
  await rejects('readZip: 拒绝加密条目',
    () => readZip(makeRawZip({ name: 'secret.txt', data: 'secret', flags: 0x0801 })), /加密/);
  await rejects('readZip: 拒绝不支持的压缩方式（method=99）',
    () => readZip(makeRawZip({ name: 'bad.bin', data: 'x', method: 99 })), /不支持|压缩方式/);

  const zip64Fake = Buffer.from(createZip([{ name: 'a.txt', data: 'x' }]));
  zip64Fake.writeUInt16LE(0xFFFF, zip64Fake.length - 22 + 10); // EOCD 的「总条目数」写成 ZIP64 标记
  await rejects('readZip: 明确拒绝 ZIP64', () => readZip(zip64Fake), /ZIP64/);

  const corrupt = Buffer.from(createZip([{ name: 'crc.txt', data: 'hello' }]));
  const corruptNameLen = corrupt.readUInt16LE(26);
  corrupt[30 + corruptNameLen] ^= 0xFF; // 破坏数据区第一个字节，CRC 必然对不上
  await rejects('readZip: 数据损坏时 CRC 校验报错', () => readZip(corrupt), /CRC|损坏/);

  await rejects('readZip: 非 zip 数据抛中文错', () => readZip(Buffer.from('这不是 zip')), /ZIP|有效/);

  /* ── 12. 参数防御 ── */
  await rejects('createZip: 非数组参数抛中文错', () => createZip('not-array'), /数组/);
  await rejects('createZip: 条目 data 类型错误抛中文错', () => createZip([{ name: 'x', data: 123 }]), /Buffer|字符串/);
  await rejects('zipDirectory: 目录不存在抛中文错', () => zipDirectory(path.join(base, 'ghost')), /不存在/);
  await rejects('unzipToDirectory: 目标目录为空抛中文错', () => unzipToDirectory(createZip([]), ''), /非空|字符串/);
} catch (err) {
  fail++;
  console.log(`FAIL[未捕获异常] ${(err && err.stack) || err}`);
} finally {
  /* 临时目录必须清掉：测试不能把垃圾留在系统 temp，更不能碰项目根的真实 data/ */
  await fsp.rm(base, { recursive: true, force: true });
}
ok('测试临时目录已清理', !fs.existsSync(base));

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
