/* 图书馆存储层 · 服务端 HTTP 客户端与集合读写小工具（阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   服务端模式（默认）下的数据布局：
     · 8 个普通集合 → data/library/collections/<col>.json（GET/PUT/DELETE /api/data/library/<col>）
     · books 元数据 → data/library/collections/books.json（books 单独处理，见 serverAdapter.js）
     · 书籍文件 / 封面 → data/library/books/<id>.<ext>、data/library/covers/<id>.<ext>（二进制 PUT）
     · 全文索引 → data/library/index/<bookId>.json（一本书一个文件）
   这里只放最底层的 fetch 封装、URL 拼装、分页读全量、按 id 批量取、migration/import 分批；
   ServerAdapter 的业务方法在 serverAdapter.js，旧库接管在 migrateFromIdb.js。 */

/* 搬到服务端的普通集合清单（8 个）。
   必须与 dataApi.js 的 COLLECTIONS.library 对得上——但 books 不在此列：
   books 单独处理（元数据走集合，file/cover 二进制先上传再写 URL，见 serverAdapter.js）。
   dataApi COLLECTIONS.library = { books, annotations, bookmarks, sessions, skills, cards, reviewLogs, studySessions, meta }。 */
export const SERVER_COLLECTIONS = ['annotations', 'bookmarks', 'sessions', 'skills', 'cards', 'reviewLogs', 'studySessions', 'meta'];

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';

export async function request(method, url, body) {
  const headers = { 'x-wb-token': token() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `图书馆数据服务返回 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON 用状态码 */ }
    throw new Error(msg);
  }
  return r.json();
}
export const colUrl = (col, q) => `/api/data/library/${col}${q || ''}`;

/* 书籍二进制与索引的 URL。记录里存不带令牌的干净路径，读的时候再补令牌：
   这样数据库里不会因为令牌轮换而存下一堆失效 URL。 */
export const assetUrl = (id, kind) => `/api/data/library/books/${encodeURIComponent(id)}/${kind}`;
export function withToken(url) {
  if (typeof url !== 'string' || !url.startsWith('/api/')) return url;
  if (!token()) return url;
  return url + (url.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(token());
}
export function stripToken(url) {
  if (typeof url !== 'string') return url;
  return url.replace(/([?&])t=[^&]*&?/, '$1').replace(/[?&]$/, '');
}
/* 从文件名取扩展名；没有就返回空串，由调用方给默认值。
   只留字母数字，防止文件名里带奇怪字符拼进查询参数。 */
export function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/* 二进制上传：不能走 request()——那边会 JSON.stringify 把 Blob 变成 {} */
export async function requestRaw(method, url, blob) {
  const r = await fetch(url, {
    method,
    headers: { 'x-wb-token': token() },
    body: blob,
    cache: 'no-store'
  });
  if (!r.ok) {
    let msg = `二进制上传失败 ${r.status}`;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* 非 JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

export async function fetchBlob(url) {
  const r = await fetch(withToken(url), { headers: { 'x-wb-token': token() }, cache: 'no-store' });
  if (!r.ok) throw new Error(`读取文件失败 ${r.status}`);
  return r.blob();
}

/* 分批导入一个集合。空数组也要发一次空批——迁移导入是「替换」语义，
   不发就清不掉服务端原有的数据。 */
export async function importInBatches(col, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    await request('POST', '/api/data/migration/import', {
      module: 'library', collection: col, records: [], batchIndex: 0, totalBatches: 1
    });
    return;
  }
  const BATCH = 1000;
  const totalBatches = Math.ceil(list.length / BATCH);
  for (let i = 0; i < totalBatches; i++) {
    await request('POST', '/api/data/migration/import', {
      module: 'library', collection: col,
      records: list.slice(i * BATCH, (i + 1) * BATCH),
      batchIndex: i, totalBatches
    });
  }
}

/* 分页读全量。不能只发一次 limit=1000——卡片/复习日志可能上万，
   只取第一页会让「按书聚合」「导出」这类操作静默漏数据。 */
export async function listAll(col, filter) {
  const out = [];
  let offset = 0;
  for (;;) {
    const q = `?limit=1000&offset=${offset}` + (filter ? '&filter=' + encodeURIComponent(filter) : '');
    const r = await request('GET', colUrl(col, q));
    const items = r.items || [];
    out.push(...items);
    if (!items.length || out.length >= (r.total || 0)) break;
    offset += items.length;
    /* 防御：total 异常时不至于无限循环 */
    if (offset > 200000) break;
  }
  return out;
}
export const countCol = async (col, filter) => (await request('GET', colUrl(col, '?countOnly=1' + (filter ? '&filter=' + encodeURIComponent(filter) : '')))).total;

export async function putCol(col, rec) {
  if (!rec || rec.id == null) throw new Error('记录缺少 id');
  const r = await request('PUT', colUrl(col, '/' + encodeURIComponent(rec.id)), rec);
  return r.item || rec;
}
export async function delCol(col, id) {
  await request('DELETE', colUrl(col, '/' + encodeURIComponent(id)));
  return true;
}
export async function byIds(col, ids) {
  const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
  const out = [];
  /* 分块：URL 太长会被中间层截断，40 个 id 一段约几百字符，安全 */
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40);
    const r = await request('GET', colUrl(col, '?ids=' + chunk.map(encodeURIComponent).join(',')));
    out.push(...(r.items || []));
  }
  return out;
}
