/* ZIP 流式解压评估（阶段 6 · 任务书第 13 条）
   ────────────────────────────────────────────────────────────────
   用法：node --expose-gc tools/zipStreamEval.js [--mb=48]
   不读真实 data/：所有数据都在内存里合成，临时 zip 写在 os.tmpdir() 并删除。

   对比三种读法的内存峰值（每个模式在独立子进程里跑，互不影响）：
     · full      —— 现在的 readZip：一次解压全部条目并保留所有 Buffer（恢复流程在用）
     · perentry  —— 逐条 inflateRawSync，用完即弃（峰值 ≈ 最大单条目）
     · stream    —— zlib.createInflateRaw 分块（峰值 ≈ 64KB 块，不保留整条解压结果）
   同时测 inspectZip（只读中央目录，不解压）作为「只预检」基线。
   ──────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const zipStore = require('../zipStore.js');

const MB = 1024 * 1024;

/* 合成「像备份里的大书」的文本：可压缩但压缩比远低于 200× 上限。 */
function makeText(targetBytes) {
  const lines = [];
  let bytes = 0;
  let i = 0;
  while (bytes < targetBytes) {
    const line = JSON.stringify({
      id: i,
      chapter: `第${i % 500}节`,
      text: '这是一段用于评估解压内存占用的合成正文，内容会重复出现，因此 deflate 能把它压到原大小的几分之一。'
    }) + '\n';
    lines.push(line);
    bytes += Buffer.byteLength(line);
    i++;
  }
  return Buffer.from(lines.join(''), 'utf8').subarray(0, targetBytes);
}

/* 手拼一个单条目 deflate ZIP（不走 zipStore.createZip，因为它只写 store）。 */
function buildDeflatedZip(name, data) {
  const nameBytes = Buffer.from(name, 'utf8');
  const compressed = zlib.deflateRawSync(data, { level: 6 });
  const crc = zlib.crc32 ? zlib.crc32(data) >>> 0 : (() => {
    let c = 0xFFFFFFFF;
    for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; }
    return (c ^ 0xFFFFFFFF) >>> 0;
  })();
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + nameBytes.length, 12); eocd.writeUInt32LE(30 + nameBytes.length + compressed.length, 16);
  return Buffer.concat([local, nameBytes, compressed, central, nameBytes, eocd]);
}

function memSnapshot() {
  const m = process.memoryUsage();
  const ru = process.resourceUsage();
  return {
    rssMB: +(m.rss / MB).toFixed(1),
    heapUsedMB: +(m.heapUsed / MB).toFixed(1),
    arrayBuffersMB: +(m.arrayBuffers / MB).toFixed(1),
    maxRssMB: +(ru.maxRSS / 1024).toFixed(1)
  };
}

async function streamInflate(buf, dataStart, compressedSize) {
  const compressed = buf.subarray(dataStart, dataStart + compressedSize);
  return new Promise((resolve, reject) => {
    const inf = zlib.createInflateRaw();
    let total = 0;
    inf.on('data', (chunk) => { total += chunk.length; });
    inf.on('end', () => resolve(total));
    inf.on('error', reject);
    inf.end(compressed);
  });
}

async function worker(mode, zipPath) {
  const buf = fs.readFileSync(zipPath);
  const meta = zipStore.inspectZip(buf).entries[0];
  const baseline = memSnapshot();
  let extra = '';
  if (mode === 'inspect') {
    extra = `entryCount=1 totalUncompressed=${meta.uncompressedSize}`;
  } else if (mode === 'full') {
    const entries = zipStore.readZip(buf);
    extra = `entries=${entries.length} bytes=${entries[0].data.length}`;
    if (entries[0].data.length !== meta.uncompressedSize) throw new Error('readZip 长度不符');
  } else if (mode === 'perentry') {
    const data = zlib.inflateRawSync(buf.subarray(meta.dataStart, meta.dataStart + meta.compressedSize), {
      maxOutputLength: meta.uncompressedSize,
      chunkSize: Math.max(64, meta.uncompressedSize + 1)
    });
    extra = `bytes=${data.length}`;
  } else if (mode === 'stream') {
    const total = await streamInflate(buf, meta.dataStart, meta.compressedSize);
    extra = `bytes=${total}`;
  } else {
    throw new Error('unknown mode ' + mode);
  }
  const after = memSnapshot();
  process.stdout.write('ZIPSTREAM_RESULT ' + JSON.stringify({
    mode, zipBytes: buf.length, uncompressedBytes: meta.uncompressedSize, compressedBytes: meta.compressedSize,
    baseline, after,
    deltaRssMB: +(after.rssMB - baseline.rssMB).toFixed(1),
    deltaMaxRssMB: +(after.maxRssMB - baseline.maxRssMB).toFixed(1),
    deltaArrayBuffersMB: +(after.arrayBuffersMB - baseline.arrayBuffersMB).toFixed(1),
    extra
  }) + '\n');
}

function main() {
  const arg = process.argv.find((a) => a.startsWith('--mb='));
  const mb = arg ? Number(arg.slice(5)) : 48;
  if (process.argv.includes('--worker')) {
    const mode = process.argv[process.argv.indexOf('--worker') + 1];
    const zipPath = process.argv[process.argv.indexOf('--worker') + 2];
    worker(mode, zipPath).then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-zipstreameval-'));
  const zipPath = path.join(tmpDir, 'eval.zip');
  try {
    const text = makeText(mb * MB);
    const zipBuf = buildDeflatedZip('library/books/eval-book.txt', text);
    fs.writeFileSync(zipPath, zipBuf);
    console.log(`合成 zip：解压前 ${(text.length / MB).toFixed(1)}MB → 压缩后 ${(zipBuf.length / MB).toFixed(1)}MB（${(text.length / zipBuf.length).toFixed(1)}×）`);
    const modes = ['inspect', 'full', 'perentry', 'stream'];
    const results = [];
    for (const mode of modes) {
      const r = spawnSync(process.execPath, ['--expose-gc', __filename, '--worker', mode, zipPath], { encoding: 'utf8', timeout: 300000 });
      const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('ZIPSTREAM_RESULT '));
      if (!line) { console.error(`模式 ${mode} 失败：${r.stderr || r.stdout}`); process.exit(1); }
      const obj = JSON.parse(line.slice('ZIPSTREAM_RESULT '.length));
      results.push(obj);
      console.log(`${mode.padEnd(8)} 基线RSS=${obj.baseline.rssMB}MB → 后RSS=${obj.after.rssMB}MB  ΔRSS=${obj.deltaRssMB}MB  ΔmaxRSS=${obj.deltaMaxRssMB}MB  ΔarrayBuffers=${obj.deltaArrayBuffersMB}MB`);
    }
    const outPath = path.join(__dirname, '..', 'docs', 'perf-zip-stream-20261226.json');
    fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), mb, results }, null, 2));
    console.log(`\n结果 JSON：${outPath}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
