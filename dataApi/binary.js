/* 数据接口 · 二进制与索引/字体（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   GET/PUT/DELETE /api/data/library/books/<id>/file|cover  → 书籍文件 / 封面（流式上传/下载，支持 Range）
   GET/PUT/DELETE /api/data/library/index/<bookId>         → 全文索引 JSON（一本书一个文件 library/index/<bookId>.json）
   GET/PUT/DELETE /api/data/library/fonts/<name>           → 自定义字体（library/fonts/<name>，扩展名白名单）
   路径片段先过 safeSegment，再 dataStore.inDataRoot；删除幂等（不存在返回 deleted:false）。 */
'use strict';

const path = require('path');
const dataStore = require('../dataStore.js');
const {
  HttpError, safeSegment, safeExt, resolveBinary, sendBinary,
  deleteBinaryAll, deleteFileIfExists, fileStatOrNull, FONT_EXTS
} = require('./http.js');

async function handleBookBinary(req, res, parts, ctx, query, kind) {
  /* /api/data/library/books/<id>/file 或 /cover */
  const id = safeSegment(parts[2], '书籍 id');
  const dirRel = kind === 'file' ? 'library/books' : 'library/covers';
  const defaultExt = kind === 'file' ? 'epub' : 'jpg';

  if (req.method === 'GET') {
    const hit = await resolveBinary(ctx.dataDir, dirRel, id, defaultExt);
    if (!hit) throw new HttpError(404, `${kind === 'file' ? '书籍文件' : '封面'}不存在：${id}`);
    return sendBinary(req, res, hit.abs, hit.stat, hit.ext);
  }
  if (req.method === 'PUT') {
    const ext = safeExt(query.get('ext'), defaultExt);
    const target = `${dirRel}/${id}.${ext}`;
    const r = await dataStore.atomicWriteStream(ctx.dataDir, target, req);
    return ctx.send(res, 200, { ok: true, path: target, size: r.size });
  }
  if (req.method === 'DELETE') {
    /* 不能只删默认扩展名：同一本书可能先后以不同扩展名上传过，全部清掉才算真删除 */
    const deleted = await deleteBinaryAll(ctx.dataDir, dirRel, id);
    return ctx.send(res, 200, { ok: true, deleted });
  }
  throw new HttpError(405, '二进制接口只支持 GET / PUT / DELETE');
}

async function handleIndex(req, res, parts, ctx) {
  const bookId = safeSegment(parts[2], 'bookId');
  const rel = `library/index/${bookId}.json`;
  if (req.method === 'GET') {
    const v = await dataStore.readJson(ctx.dataDir, rel, null);
    if (v === null) throw new HttpError(404, `索引不存在：${bookId}`);
    return ctx.send(res, 200, v);
  }
  if (req.method === 'PUT') {
    const body = await ctx.readBody(req);
    /* 允许直接传数组（chunks）或 {chunks:[...]}；两种都收，调用方不必迁就形状 */
    const chunks = Array.isArray(body) ? body : (body && Array.isArray(body.chunks) ? body.chunks : null);
    if (!chunks) throw new HttpError(400, '索引必须是数组，或 { chunks: [...] }');
    await dataStore.atomicWrite(ctx.dataDir, rel, chunks);
    return ctx.send(res, 200, { ok: true, count: chunks.length });
  }
  if (req.method === 'DELETE') {
    /* 只删 <bookId>.json 这一个文件：不能扫目录按前缀删，否则会误伤别的书的索引 */
    const deleted = await deleteFileIfExists(ctx.dataDir, rel);
    return ctx.send(res, 200, { ok: true, deleted });
  }
  throw new HttpError(405, '索引接口只支持 GET / PUT / DELETE');
}

async function handleFonts(req, res, parts, ctx) {
  const name = safeSegment(parts[2], '字体文件名');
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!FONT_EXTS.has(ext)) throw new HttpError(400, `字体扩展名只支持 ${[...FONT_EXTS].join(' / ')}`);
  const rel = `library/fonts/${name}`;
  if (req.method === 'GET') {
    const abs = dataStore.inDataRoot(ctx.dataDir, rel);
    const st = await fileStatOrNull(abs);
    if (!st || !st.isFile()) throw new HttpError(404, `字体不存在：${name}`);
    return sendBinary(req, res, abs, st, '.' + ext);
  }
  if (req.method === 'PUT') {
    const r = await dataStore.atomicWriteStream(ctx.dataDir, rel, req);
    return ctx.send(res, 200, { ok: true, path: rel, size: r.size });
  }
  if (req.method === 'DELETE') {
    /* 字体名自带扩展名，按完整文件名直接删；rel 只来自 safeSegment + inDataRoot */
    const deleted = await deleteFileIfExists(ctx.dataDir, rel);
    return ctx.send(res, 200, { ok: true, deleted });
  }
  throw new HttpError(405, '字体接口只支持 GET / PUT / DELETE');
}

module.exports = { handleBookBinary, handleIndex, handleFonts };
