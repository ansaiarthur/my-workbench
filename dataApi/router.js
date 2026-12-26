/* 数据接口 · 路由分发（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   手写路由表、按「具体 → 通用」顺序匹配，不引入框架（接口只有十几条）。
   handle(req, res, pathname, ctx) 返回 true 表示已处理；false 交给 server.js 继续走 404；
   抛 HttpError 由 server.js 统一转 JSON 错误响应（e instanceof dataApi.HttpError）。
   路径：/api/data/<...>，先 decodeURIComponent（畸形转义 → 400），再分派：
     manifest / settings/* / backup / restore / migration/{import,verify} /
     migration/{begin,complete}（阶段 5.4 迁移完成标记，见 migrationMarker.js）/
     library/books/<id>/{file,cover} / library/index/<bookId> / library/fonts/<name> /
     <module>/<collection>[/<id>|/batch]（COLLECTIONS 白名单）。 */
'use strict';

const { HttpError } = require('./http.js');
const { COLLECTIONS } = require('./shared.js');
const { getManifest } = require('./manifest.js');
const { handleSettings } = require('./settings.js');
const { handleCollection } = require('./collections.js');
const { handleBackup } = require('./backup.js');
const { handleRestore } = require('./restore.js');
const { handleMigrationImport, handleMigrationVerify } = require('./migration.js');
const { handleMigrationBegin, handleMigrationComplete } = require('./migrationMarker.js');
const { handleBookBinary, handleIndex, handleFonts } = require('./binary.js');

/* 返回 true 表示这条请求已被数据接口处理；false 交给 server.js 继续走 404。
   抛 HttpError 时由 server.js 统一转成 JSON 错误响应。 */
async function handle(req, res, pathname, ctx) {
  const prefix = '/api/data/';
  if (!pathname.startsWith(prefix)) return false;
  const rest = pathname.slice(prefix.length);
  if (!rest) throw new HttpError(404, '数据接口根路径无内容');

  /* decodeURIComponent 对畸形转义（如 %ZZ）会抛 URIError，转成 400 比 500 准确 */
  let parts;
  try {
    parts = rest.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new HttpError(400, '请求路径含非法转义');
  }

  const query = ctx.query;
  const head = parts[0];

  if (head === 'manifest' && parts.length === 1) {
    if (req.method !== 'GET') throw new HttpError(405, 'manifest 只支持 GET');
    return await getManifest(res, ctx), true;
  }
  if (head === 'settings') {
    await handleSettings(req, res, parts, ctx);
    return true;
  }
  if (head === 'backup') {
    await handleBackup(req, res, ctx);
    return true;
  }
  if (head === 'migration') {
    if (parts[1] === 'import') { await handleMigrationImport(req, res, ctx); return true; }
    if (parts[1] === 'verify') { await handleMigrationVerify(req, res, ctx); return true; }
    if (parts[1] === 'begin') { await handleMigrationBegin(req, res, ctx); return true; }
    if (parts[1] === 'complete') { await handleMigrationComplete(req, res, ctx); return true; }
    throw new HttpError(404, `未知的迁移接口：${parts[1] || ''}`);
  }
  if (head === 'restore') {
    await handleRestore(req, res, ctx);
    return true;
  }
  if (head === 'library' && parts[1] === 'books' && parts.length === 4 && (parts[3] === 'file' || parts[3] === 'cover')) {
    await handleBookBinary(req, res, parts, ctx, query, parts[3]);
    return true;
  }
  if (head === 'library' && parts[1] === 'index' && parts.length === 3) {
    await handleIndex(req, res, parts, ctx);
    return true;
  }
  if (head === 'library' && parts[1] === 'fonts' && parts.length === 3) {
    await handleFonts(req, res, parts, ctx);
    return true;
  }
  if (COLLECTIONS[head]) {
    await handleCollection(req, res, parts, ctx, query);
    return true;
  }
  return false;
}

module.exports = { handle };
