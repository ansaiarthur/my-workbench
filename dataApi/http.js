/* 数据接口 · 通用 HTTP 工具与路径/参数校验（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   包含：HttpError、safeSegment/safeExt（URL 片段白名单校验）、fileStatOrNull、resolveBinary、
   unlinkFileAt / deleteFileIfExists / deleteBinaryAll（幂等删除）、parseRange / sendBinary（Range 流式响应）、
   readRawBody（备份恢复大请求体，512MB 上限）。
   设计约束（原 dataApi.js 头部）：
   · 所有来自 URL 的路径片段先过 safeSegment，再过 dataStore.inDataRoot（兜底防越界）。
   · 二进制走流式，不经过 JSON 的 8MB 上限；JSON 接口与二进制各设各的上限。
   · 删除要幂等（重试 / 并发 DELETE 时「文件已不在」是正常终态，不是 404/500）。 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const dataStore = require('../dataStore.js');

const MIME = {
  '.epub': 'application/epub+zip', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf'
};
const FONT_EXTS = new Set(['woff2', 'woff', 'ttf', 'otf']);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* URL 里的单段路径（bookId / 文件名 / 集合名）。
   为什么不用 encodeURIComponent 的逆运算就完事：恶意输入可能是
   `..%2F..%2Fetc%2Fpasswd`（解出来带分隔符）、`a:b`（NTFS 数据流）、
   `CON`（Windows 设备名）。这些在段名层面就该拒，不该留给下游。 */
function safeSegment(raw, label) {
  const s = String(raw == null ? '' : raw);
  if (!s) throw new HttpError(400, `缺少${label}`);
  if (s === '.' || s === '..') throw new HttpError(400, `${label}不合法：${s}`);
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(s)) throw new HttpError(400, `${label}含非法字符：${s}`);
  /* Windows 会忽略结尾的点和空格（`a.` 与 `a` 是同一个文件），用一个名字能写到另一个，
     后面若真出现重名会很难查，直接拒绝。 */
  if (/[. ]$/.test(s)) throw new HttpError(400, `${label}不能以点或空格结尾：${s}`);
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)) throw new HttpError(400, `${label}是系统保留名：${s}`);
  if (s.length > 180) throw new HttpError(400, `${label}过长`);
  return s;
}

function safeExt(raw, fallback) {
  const e = String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return e || fallback;
}

async function fileStatOrNull(abs) {
  try { return await fsp.stat(abs); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}

/* 找「<id>.<ext>」形式的实际文件：先试首选扩展名，再扫目录兜底其他扩展名。
   为什么要扫：前端上传时可能给的是 png 封面，而调用方不一定记得传 ?ext。
   每本书打开只走一次，代价可接受；不用缓存是为了避免又出现一个无上限 Map。 */
async function resolveBinary(dataDir, dirRel, id, preferredExt) {
  const first = dataStore.inDataRoot(dataDir, `${dirRel}/${id}.${preferredExt}`);
  const st = await fileStatOrNull(first);
  if (st && st.isFile()) return { abs: first, stat: st, ext: '.' + preferredExt };
  let names = [];
  try { names = await fsp.readdir(path.join(dataDir, dirRel)); } catch { return null; }
  const hit = names.find(n => n.startsWith(id + '.') && !n.endsWith('.tmp'));
  if (!hit) return null;
  const abs = dataStore.inDataRoot(dataDir, `${dirRel}/${hit}`);
  const stat = await fileStatOrNull(abs);
  return stat && stat.isFile() ? { abs, stat, ext: path.extname(hit).toLowerCase() } : null;
}

/* 删除一个已经过 dataStore.inDataRoot 校验的绝对路径。
   为什么删除要幂等：删除接口会被页面重试（网络抖动、用户连点「删除」），
   「文件已经不在了」是删除成功后的正常终态，不该报 404/500；
   所以目标不存在返回 false 而不是抛错，调用方可以安全地重复调用。 */
async function unlinkFileAt(abs) {
  const st = await fileStatOrNull(abs);
  if (!st || !st.isFile()) return false;
  try {
    await fsp.unlink(abs);
    return true;
  } catch (e) {
    /* stat 与 unlink 之间可能被另一个并发 DELETE 抢先删掉：ENOENT 视为目标状态已达成 */
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
    throw e;
  }
}

/* 按相对路径删除单个文件（索引、字体）。路径始终先过 dataStore.inDataRoot，
   与读取接口同一套校验，不因为新增删除能力就放宽。 */
async function deleteFileIfExists(dataDir, rel) {
  return unlinkFileAt(dataStore.inDataRoot(dataDir, rel));
}

/* 删除某本书/封面的所有「<id>.<任意扩展名>」文件。
   为什么必须扫扩展名：上传时实际文件名是 <id>.<ext>，扩展名由 ?ext 决定
   （封面可能是 .jpg 也可能是 .png），而 DELETE 的 URL 里只有 <id>。
   若像 GET 那样只按默认扩展名删，换了扩展名的文件就会继续留在磁盘上变成孤儿，
   所以这里扫目录、删掉所有匹配项，而不是只删一个。
   为什么不能直接复用 resolveBinary：它只返回「第一个命中」的文件，且优先返回默认扩展名；
   一本书同时存在 .epub 与 .png 时，用它只会删掉其中一个，另一个依旧是孤儿。
   为什么删除要幂等：前端删除书籍通常是「删记录 + 删文件」两步，重试可能重发 DELETE；
   目标不存在属于正常终态，返回 deleted:false 而不是 404/500，调用方可安全重试。 */
async function deleteBinaryAll(dataDir, dirRel, id) {
  const dirAbs = dataStore.inDataRoot(dataDir, dirRel);
  let names;
  try {
    names = await fsp.readdir(dirAbs);
  } catch (e) {
    /* 目录不存在 = 没有任何可删的文件，等价于「目标不存在」 */
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
    throw e;
  }
  const prefix = id + '.';
  let deleted = false;
  for (const name of names) {
    /* Windows 文件名不区分大小写：id 的大小写与磁盘上的实际文件名不一致时也要能删到。
       前缀带「.」且只比前缀：删 bk1 不会误伤 bk10.epub。 */
    const key = process.platform === 'win32' ? name.toLowerCase() : name;
    const want = process.platform === 'win32' ? prefix.toLowerCase() : prefix;
    if (!key.startsWith(want) || key.endsWith('.tmp')) continue;

    let abs;
    try {
      abs = dataStore.inDataRoot(dataDir, `${dirRel}/${name}`);
    } catch {
      /* 目录里若有当前平台不允许的文件名（如保留设备名），不把它当作可删除目标；
         跳过比让整个 DELETE 变成 500 更符合「尽力清理孤儿」的语义。 */
      continue;
    }
    if (await unlinkFileAt(abs)) deleted = true;
  }
  return deleted;
}

/* Range 只做单区间（bytes=start-end / bytes=start- / bytes=-suffix）。
   多区间（parts）在阅读器场景用不到，明确不支持比半吊子实现好。 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return { unsatisfiable: true };
  return { start, end };
}

/* 二进制响应：不用 dataStore 的原子写，纯读 + 流式回传。
   no-store 是必须的：开发期改书/换封面后浏览器不能拿旧缓存。 */
async function sendBinary(req, res, abs, stat, ext) {
  const type = MIME[ext] || 'application/octet-stream';
  const range = parseRange(req.headers.range, stat.size);
  if (range && range.unsatisfiable) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  if (!range) {
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    return fs.createReadStream(abs).pipe(res);
  }
  headers['Content-Length'] = range.end - range.start + 1;
  headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
  res.writeHead(206, headers);
  return fs.createReadStream(abs, { start: range.start, end: range.end }).pipe(res);
}

/* 读请求体上限：备份恢复要收整包 zip，比 JSON 的 8MB 大得多。
   仍然是「先读进内存」——个人数据规模下 zip 通常几十 MB，可接受；
   真正的大库应改成边收边解，那是后续优化，不在 Stage 1 假装已解决。 */
const MAX_RAW_BODY = 512 * 1024 * 1024;
function readRawBody(req, max = MAX_RAW_BODY) {
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > max) { no(new HttpError(413, `请求体超过上限 ${max} 字节`)); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', no);
  });
}

module.exports = {
  MIME, FONT_EXTS, HttpError, safeSegment, safeExt, fileStatOrNull, resolveBinary,
  unlinkFileAt, deleteFileIfExists, deleteBinaryAll, parseRange, sendBinary, MAX_RAW_BODY, readRawBody
};
