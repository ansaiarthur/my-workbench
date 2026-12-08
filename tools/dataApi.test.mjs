/* dataApi 用例（数据迁移 Stage 1）
   ────────────────────────────────────────────────────────────────
   为什么用「起一个真实 server + fetch」而不是 mock req/res：
   这层代码的坑几乎都在 HTTP 边界上（令牌、同源、Range、流式上传、状态码），
   mock 掉请求对象等于把这些坑全部跳过，测了个寂寞。

   为什么必须用临时 dataDir：Stage 1 会真的往磁盘写 JSON 与二进制。
   写进项目里的 data/ 会污染开发环境，也可能被 git 误提交。

   运行：node tools/dataApi.test.mjs */

import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const require = createRequire(import.meta.url);
/* 路径里有中文和空格，不能直接用 URL.pathname（会被百分号编码）；必须走 fileURLToPath */
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = require(path.join(WORK, 'server.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; } else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-dataapi-test-'));
const dataDir = path.join(tmpRoot, 'data');
let server = null;
let token = '';
let base = '';

/* 用原生 http 发请求：需要能自由设置 Origin（fetch 会忽略受禁改的头），
   也为了在 Range / 二进制场景下拿到原始 Buffer 而不是被 fetch 包装过的东西。 */
function raw(method, p, { body, headers = {}, asBuffer = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const h = { ...headers };
    if (token) h['x-wb-token'] = token;
    if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const payload = body === undefined ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8'));
    if (payload) h['Content-Length'] = payload.length;
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (asBuffer) return resolve({ status: res.statusCode, headers: res.headers, buf });
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch { /* 非 JSON 保持 null */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  server = startServer({ port: 0, dataDir });
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;

  /* 令牌从 index.html 注入的 meta 里拿，和真实页面同一条路径 */
  const home = await raw('GET', '/');
  const m = /name="wb-token" content="([0-9a-f]+)"/.exec(home.text || '');
  ok('首页注入 wb-token', !!m);
  token = m ? m[1] : '';

  /* ---------- 安全边界 ---------- */
  const savedToken = token;
  token = '';
  eq('无令牌访问数据接口 → 401', (await raw('GET', '/api/data/manifest')).status, 401);
  token = savedToken;
  eq('带令牌 → 200', (await raw('GET', '/api/data/manifest')).status, 200);
  eq('伪造 Origin 的 PUT → 403',
    (await raw('PUT', '/api/data/settings/shell', { body: {}, headers: { Origin: 'http://evil.example' } })).status, 403);
  eq('伪造 Host → 403', (await raw('GET', '/api/data/manifest', { headers: { Host: 'evil.example' } })).status, 403);

  /* ---------- manifest ---------- */
  const man = await raw('GET', '/api/data/manifest');
  eq('manifest dataVersion', man.json.dataVersion, 1);
  ok('manifest 有 counts', man.json.counts && man.json.counts.library && man.json.counts.library.books === 0);

  /* ---------- settings ---------- */
  eq('settings 不存在时返回 {}', (await raw('GET', '/api/data/settings/shell')).json, {});
  eq('settings PUT', (await raw('PUT', '/api/data/settings/shell', { body: { theme: 'chenwu', n: 1 } })).status, 200);
  eq('settings 读回', (await raw('GET', '/api/data/settings/shell')).json, { theme: 'chenwu', n: 1 });
  eq('settings 拒绝数组', (await raw('PUT', '/api/data/settings/shell', { body: [1, 2] })).status, 400);
  eq('settings 未知 scope → 404', (await raw('GET', '/api/data/settings/nope')).status, 404);

  /* ---------- 集合 CRUD ---------- */
  eq('空集合', (await raw('GET', '/api/data/library/annotations')).json, { items: [], total: 0, offset: 0, limit: 200 });
  const put1 = await raw('PUT', '/api/data/library/annotations/a1', { body: { id: 'IGNORED', bookId: 'b1', text: '标注一', updatedAt: '2026-12-01T00:00:00Z' } });
  eq('PUT 单条 200', put1.status, 200);
  eq('id 以 URL 为准', put1.json.item.id, 'a1');
  eq('PUT 后计数 1', (await raw('GET', '/api/data/library/annotations')).json.total, 1);
  await raw('PUT', '/api/data/library/annotations/a1', { body: { text: '改过了' } });
  const one = (await raw('GET', '/api/data/library/annotations')).json;
  eq('同 id 是覆盖不是追加', one.total, 1);
  eq('覆盖后字段更新', one.items[0].text, '改过了');
  eq('DELETE 已存在', (await raw('DELETE', '/api/data/library/annotations/a1')).json.deleted, true);
  eq('DELETE 不存在', (await raw('DELETE', '/api/data/library/annotations/a1')).json.deleted, false);
  eq('删除后为空', (await raw('GET', '/api/data/library/annotations')).json.total, 0);

  /* ---------- 分页 / 过滤 ---------- */
  for (let i = 0; i < 5; i++) {
    await raw('PUT', `/api/data/library/annotations/p${i}`, { body: { text: 'n' + i, updatedAt: `2026-12-0${i + 1}T00:00:00Z` } });
  }
  const page = (await raw('GET', '/api/data/library/annotations?limit=2&offset=2')).json;
  eq('分页 total', page.total, 5);
  eq('分页条数', page.items.length, 2);
  eq('分页 offset 生效', page.items[0].id, 'p2');
  const byIds = (await raw('GET', '/api/data/library/annotations?ids=p1,p3')).json;
  eq('ids 过滤', byIds.items.map(x => x.id).sort(), ['p1', 'p3']);
  const bySince = (await raw('GET', '/api/data/library/annotations?since=2026-12-04T00:00:00Z')).json;
  eq('since 过滤', bySince.items.map(x => x.id).sort(), ['p3', 'p4']);

  /* ---------- 路径与参数校验 ---------- */
  eq('未知集合 → 404', (await raw('GET', '/api/data/library/nope')).status, 404);
  eq('未知模块 → 404', (await raw('GET', '/api/data/nope/x')).status, 404);
  /* 字面量 `..` 到不了路由层：WHATWG URL 解析时就把路径规范化掉了（/a/.. → /）。
     所以这里验证的不是「返回 400」，而是「无论怎么绕都不会越界拿到外部文件」。 */
  fs.writeFileSync(path.join(tmpRoot, 'secret.txt'), 'TOP-SECRET');
  const dotdot = await raw('GET', '/api/data/library/annotations/..');
  ok('id 为 .. 时不会越界', dotdot.status === 400 || dotdot.status === 404, String(dotdot.status));
  const escaped = await raw('GET', '/api/data/library/fonts/..%2F..%2Fsecret.txt');
  ok('编码后的 ../ 不会被当成路径', escaped.status === 400 || escaped.status === 404, String(escaped.status));
  ok('编码后的 ../ 拿不到外部文件', !String(escaped.text || '').includes('TOP-SECRET'));
  eq('id 含 %2F → 400', (await raw('PUT', '/api/data/library/annotations/a%2Fb', { body: {} })).status, 400);
  eq('id 是 CON → 400', (await raw('PUT', '/api/data/library/annotations/CON', { body: {} })).status, 400);

  /* ---------- countOnly / filter ---------- */
  eq('countOnly 只回总数', (await raw('GET', '/api/data/library/annotations?countOnly=1')).json, { total: 5 });
  eq('filter 单字段', (await raw('GET', '/api/data/library/annotations?filter=text:n1')).json.total, 1);
  eq('filter 多条件 AND', (await raw('GET', '/api/data/library/annotations?filter=text:n1,updatedAt:2026-12-02T00:00:00Z')).json.total, 1);
  eq('filter 值不存在 → 0', (await raw('GET', '/api/data/library/annotations?filter=text:不存在')).json.total, 0);
  eq('filter 格式错误 → 400', (await raw('GET', '/api/data/library/annotations?filter=bad')).status, 400);
  /* 数值范围比较：卡片到期队列依赖 due <= now */
  await raw('PUT', '/api/data/library/cards/c1', { body: { due: 100 } });
  await raw('PUT', '/api/data/library/cards/c2', { body: { due: 200 } });
  await raw('PUT', '/api/data/library/cards/c3', { body: { due: 300 } });
  eq('filter <= 数值', (await raw('GET', '/api/data/library/cards?filter=due:%3C%3D200')).json.total, 2);
  eq('filter > 数值', (await raw('GET', '/api/data/library/cards?filter=due:%3E150')).json.total, 2);
  eq('filter >= 数值', (await raw('GET', '/api/data/library/cards?filter=due:%3E%3D200')).json.total, 2);
  for (const id of ['c1', 'c2', 'c3']) await raw('DELETE', '/api/data/library/cards/' + id);

  /* ---------- 迁移导入（分批 + 替换语义 + 幂等） ---------- */
  const batch = (records, i, n) => raw('POST', '/api/data/migration/import', {
    body: { module: 'tasks', collection: 'tasks', records, batchIndex: i, totalBatches: n }
  });
  const b0 = await batch([{ id: 't1', title: 'A' }, { id: 't2', title: 'B' }], 0, 2);
  eq('第 1 批未完成', b0.json.done, false);
  eq('中途批次 target 未写入', (await raw('GET', '/api/data/tasks/tasks?countOnly=1')).json.total, 0);
  const b1 = await batch([{ id: 't3', title: 'C' }], 1, 2);
  eq('最后一批完成', b1.json, { ok: true, done: true, count: 3 });
  eq('导入后条数', (await raw('GET', '/api/data/tasks/tasks?countOnly=1')).json.total, 3);
  eq('导入后顺序保持', (await raw('GET', '/api/data/tasks/tasks')).json.items.map(x => x.id), ['t1', 't2', 't3']);
  eq('verify 计数', (await raw('POST', '/api/data/migration/verify')).json.counts.tasks.tasks, 3);
  const man2 = (await raw('GET', '/api/data/manifest')).json;
  ok('manifest 记录了迁移', Array.isArray(man2.migrations) && man2.migrations.length >= 1);
  eq('manifest.lastMigration', man2.lastMigration?.collection, 'tasks');
  /* 替换语义：重跑单批应当整体覆盖，而不是追加 */
  await batch([{ id: 'only', title: '只剩一条' }], 0, 1);
  eq('重跑是替换不是追加', (await raw('GET', '/api/data/tasks/tasks?countOnly=1')).json.total, 1);
  /* 中途批次没有起始批次 → 409 */
  eq('缺少起始批 → 409', (await batch([{ id: 'x' }], 1, 2)).status, 409);
  eq('记录缺 id → 400', (await batch([{ title: '无 id' }], 0, 1)).status, 400);
  eq('未知集合 → 400', (await raw('POST', '/api/data/migration/import', {
    body: { module: 'tasks', collection: 'nope', records: [], batchIndex: 0, totalBatches: 1 }
  })).status, 400);
  /* 清理，避免影响后面的备份/恢复断言 */
  await batch([], 0, 1);

  /* ---------- 书籍二进制 + Range ---------- */
  const epub = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10, 0x20, 0x30, 0x40]);
  eq('上传书籍文件', (await raw('PUT', '/api/data/library/books/bk1/file', { body: epub, headers: { 'Content-Type': 'application/octet-stream' } })).status, 200);
  const got = await raw('GET', '/api/data/library/books/bk1/file', { asBuffer: true });
  eq('下载书籍文件状态', got.status, 200);
  ok('下载内容逐字节一致', got.buf.equals(epub));
  eq('Content-Type 是 epub', got.headers['content-type'], 'application/epub+zip');
  const ranged = await raw('GET', '/api/data/library/books/bk1/file', { headers: { Range: 'bytes=2-4' }, asBuffer: true });
  eq('Range 状态 206', ranged.status, 206);
  ok('Range 内容正确', ranged.buf.equals(epub.subarray(2, 5)));
  eq('Content-Range', ranged.headers['content-range'], `bytes 2-4/${epub.length}`);
  eq('不存在的书 → 404', (await raw('GET', '/api/data/library/books/nope/file')).status, 404);
  const cover = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  eq('上传封面', (await raw('PUT', '/api/data/library/books/bk1/cover', { body: cover, headers: { 'Content-Type': 'image/jpeg' } })).status, 200);
  const c = await raw('GET', '/api/data/library/books/bk1/cover', { asBuffer: true });
  ok('封面内容一致', c.buf.equals(cover));

  /* ---------- 全文索引 ---------- */
  eq('写索引', (await raw('PUT', '/api/data/library/index/bk1', { body: [{ index: 0, text: 'x' }] })).json.count, 1);
  eq('读索引', (await raw('GET', '/api/data/library/index/bk1')).json, [{ index: 0, text: 'x' }]);
  eq('索引不存在 → 404', (await raw('GET', '/api/data/library/index/nope')).status, 404);
  eq('索引拒绝对象', (await raw('PUT', '/api/data/library/index/bk1', { body: { a: 1 } })).status, 400);

  /* ---------- 字体 ---------- */
  const font = Buffer.from([0x77, 0x4f, 0x46, 0x32]);
  eq('上传字体', (await raw('PUT', '/api/data/library/fonts/思源.woff2', { body: font, headers: { 'Content-Type': 'font/woff2' } })).status, 200);
  ok('字体下载一致', (await raw('GET', '/api/data/library/fonts/思源.woff2', { asBuffer: true })).buf.equals(font));
  eq('非法字体扩展名 → 400', (await raw('PUT', '/api/data/library/fonts/x.exe', { body: font })).status, 400);

  /* ---------- 二进制删除：孤儿清理 + 幂等 ---------- */
  /* 为什么要专门测多扩展名：磁盘上的实际文件名是 <id>.<扩展名>，URL 里却只有 id。
     只删默认扩展名的实现能通过「传 .epub 再删」的用例，却会把 .png 版继续留在磁盘上。 */
  const delBookEpub = Buffer.from('BOOK-EPUB');
  const delBookPng = Buffer.from('BOOK-PNG');
  eq('上传待删书籍（epub）', (await raw('PUT', '/api/data/library/books/del-book/file', { body: delBookEpub, headers: { 'Content-Type': 'application/octet-stream' } })).status, 200);
  eq('同书再上传 png', (await raw('PUT', '/api/data/library/books/del-book/file?ext=png', { body: delBookPng, headers: { 'Content-Type': 'image/png' } })).status, 200);
  const delBook = await raw('DELETE', '/api/data/library/books/del-book/file');
  eq('DELETE 书籍文件 → 200', delBook.status, 200);
  eq('DELETE 书籍文件 → deleted:true', delBook.json, { ok: true, deleted: true });
  eq('删除后 GET 书籍文件 → 404', (await raw('GET', '/api/data/library/books/del-book/file')).status, 404);
  ok('删除后 .epub 已从磁盘移除', !fs.existsSync(path.join(dataDir, 'library', 'books', 'del-book.epub')));
  ok('删除后 .png 也已移除（不是只删默认扩展名）', !fs.existsSync(path.join(dataDir, 'library', 'books', 'del-book.png')));
  eq('重复 DELETE 书籍文件 → deleted:false（幂等）', (await raw('DELETE', '/api/data/library/books/del-book/file')).json, { ok: true, deleted: false });

  const delCover = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  eq('上传待删封面（png）', (await raw('PUT', '/api/data/library/books/del-cover/cover?ext=png', { body: delCover, headers: { 'Content-Type': 'image/png' } })).status, 200);
  eq('DELETE 封面 → deleted:true', (await raw('DELETE', '/api/data/library/books/del-cover/cover')).json, { ok: true, deleted: true });
  eq('删除后 GET 封面 → 404', (await raw('GET', '/api/data/library/books/del-cover/cover')).status, 404);
  eq('重复 DELETE 封面 → deleted:false', (await raw('DELETE', '/api/data/library/books/del-cover/cover')).json, { ok: true, deleted: false });

  /* 索引只删 <bookId>.json；同目录下别的书的索引必须原样保留 */
  eq('写待删索引', (await raw('PUT', '/api/data/library/index/del-index', { body: [{ index: 0, text: 'x' }] })).json.count, 1);
  eq('写另一个索引（用于验证不误删）', (await raw('PUT', '/api/data/library/index/keep-index', { body: [{ index: 0, text: 'keep' }] })).status, 200);
  eq('DELETE 索引 → deleted:true', (await raw('DELETE', '/api/data/library/index/del-index')).json, { ok: true, deleted: true });
  eq('删除后 GET 索引 → 404', (await raw('GET', '/api/data/library/index/del-index')).status, 404);
  eq('别的书的索引未被误删', (await raw('GET', '/api/data/library/index/keep-index')).status, 200);
  eq('重复 DELETE 索引 → deleted:false', (await raw('DELETE', '/api/data/library/index/del-index')).json, { ok: true, deleted: false });

  /* 字体名自带扩展名，按完整文件名删；同时验证中文名能通过 safeSegment */
  const delFont = Buffer.from([0x77, 0x4f, 0x46, 0x32]);
  eq('上传待删字体', (await raw('PUT', '/api/data/library/fonts/待删字体.woff2', { body: delFont, headers: { 'Content-Type': 'font/woff2' } })).status, 200);
  eq('DELETE 字体 → deleted:true', (await raw('DELETE', '/api/data/library/fonts/待删字体.woff2')).json, { ok: true, deleted: true });
  eq('删除后 GET 字体 → 404', (await raw('GET', '/api/data/library/fonts/待删字体.woff2')).status, 404);
  eq('重复 DELETE 字体 → deleted:false', (await raw('DELETE', '/api/data/library/fonts/待删字体.woff2')).json, { ok: true, deleted: false });

  /* 目标不存在时四条 DELETE 都应是 200 + deleted:false，而不是 404/500 */
  eq('删除不存在的书籍文件 → deleted:false', (await raw('DELETE', '/api/data/library/books/no-such-book/file')).json, { ok: true, deleted: false });
  eq('删除不存在的封面 → deleted:false', (await raw('DELETE', '/api/data/library/books/no-such-book/cover')).json, { ok: true, deleted: false });
  eq('删除不存在的索引 → deleted:false', (await raw('DELETE', '/api/data/library/index/no-such-book')).json, { ok: true, deleted: false });
  eq('删除不存在的字体 → deleted:false', (await raw('DELETE', '/api/data/library/fonts/no-such-font.woff2')).json, { ok: true, deleted: false });

  /* 路径攻击：编码后的 ../ 不能被当成路径，更不能删到 data 目录之外 */
  const victim = path.join(tmpRoot, 'delete-victim.txt');
  fs.writeFileSync(victim, 'DO-NOT-DELETE');
  const attack = await raw('DELETE', '/api/data/library/books/..%2F..%2Fdelete-victim.txt/file');
  ok('DELETE 路径攻击被拒（400/404）', attack.status === 400 || attack.status === 404, String(attack.status));
  ok('路径攻击没有删到 data 之外的文件', fs.existsSync(victim) && fs.readFileSync(victim, 'utf8') === 'DO-NOT-DELETE');

  /* ---------- 备份 / 恢复 ---------- */
  const bk = await raw('POST', '/api/data/backup');
  eq('备份 200', bk.status, 200, bk.text);
  ok('备份返回文件名', /^backups\/backup-.*\.zip$/.test(bk.json.file || ''), bk.json.file);
  ok('备份有大小', bk.json.size > 0);
  const beforeRestore = (await raw('GET', '/api/data/library/annotations')).json.total;
  /* 备份后再改数据，然后恢复，应当回到备份时的状态 */
  await raw('PUT', '/api/data/library/annotations/after-backup', { body: { text: '备份之后新增' } });
  eq('备份后集合变多', (await raw('GET', '/api/data/library/annotations')).json.total, beforeRestore + 1);
  const rs = await raw('POST', '/api/data/restore', { body: { file: bk.json.file } });
  eq('恢复 200', rs.status, 200, rs.text);
  ok('恢复前有快照', /^backups\/pre-restore-/.test(rs.json.snapshot || ''), rs.json.snapshot);
  eq('恢复后条数回到备份时', (await raw('GET', '/api/data/library/annotations')).json.total, beforeRestore);
  eq('恢复后书籍文件仍在', (await raw('GET', '/api/data/library/books/bk1/file', { asBuffer: true })).status, 200);
  eq('恢复拒绝任意路径', (await raw('POST', '/api/data/restore', { body: { file: '../../../etc/passwd' } })).status, 400);

  /* ---------- 落盘布局抽查 ---------- */
  ok('settings 落在 settings/shell.json', fs.existsSync(path.join(dataDir, 'settings', 'shell.json')));
  ok('library 集合落在 library/collections/', fs.existsSync(path.join(dataDir, 'library', 'collections', 'annotations.json')));
  ok('书籍落在 library/books/', fs.existsSync(path.join(dataDir, 'library', 'books', 'bk1.epub')));
  ok('tmp 里没有残留临时文件', fs.readdirSync(path.join(dataDir, 'tmp')).length === 0, fs.readdirSync(path.join(dataDir, 'tmp')).join(','));
}

try {
  await main();
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
} finally {
  if (server) await new Promise(r => server.close(r));
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
