/* 阶段 2 备份恢复事务测试：覆盖式语义 / 校验失败零改动 / 回滚 / 崩溃恢复 / 写入闸门 / 脱敏
   ────────────────────────────────────────────────────────────────
   全部在 os.tmpdir() 临时目录里进行（绝不碰项目 data/）。
   · A 组：真实 HTTP 全流程（备份 → 改数据 → 恢复 → 验证覆盖式语义）
   · B 组：各种坏包/越界/超限 → 400，且当前数据目录逐字节不变、无快照、无 journal、无临时目录残留
   · C 组：直接调 restoreEngine.performRestore + 测试钩子注入故障（staging 失败 / 覆盖失败 /
           切换失败 / 切换后校验失败 / 各阶段模拟崩溃 + recoverInterruptedRestore）
   · D 组：恢复期间并发写入被 503 拒绝；已在处理的写入先完成；恢复后写入恢复
   · E 组：整库备份默认脱敏（apiKey/tavilyKey）、includeSecrets 才保留、备份不含 backups/ 与锁文件

   运行：node tools/restoreTransaction.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = require(path.join(WORK, 'server.js'));
const zipStore = require(path.join(WORK, 'zipStore.js'));
const dataApi = require(path.join(WORK, 'dataApi.js'));
const restoreEngine = require(path.join(WORK, 'restoreEngine.js'));
const dataStore = require(path.join(WORK, 'dataStore.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-restore-test-'));
const dataDir = path.join(tmpRoot, 'data');
let server = null, token = '', base = '';

function raw(method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const h = { ...headers };
    if (token) h['x-wb-token'] = token;
    let payload = null;
    if (body !== undefined) {
      if (Buffer.isBuffer(body)) payload = body;
      else { payload = Buffer.from(JSON.stringify(body), 'utf8'); if (!h['Content-Type']) h['Content-Type'] = 'application/json'; }
    }
    if (payload) h['Content-Length'] = payload.length;
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const putJson = (p, body) => raw('PUT', p, { body });
const getJson = async p => (await raw('GET', p)).json;
const restoreUpload = buf => raw('POST', '/api/data/restore', { body: buf, headers: { 'Content-Type': 'application/zip' } });
const backup = (body) => raw('POST', '/api/data/backup', body === undefined ? {} : { body });

/* 当前数据目录的「内容指纹」：跳过 tmp/、backups/、.server.lock（运行期/快照不参与比较） */
function treeDigest(dir) {
  const out = {};
  const walk = (abs, rel) => {
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (!rel && (ent.name === 'tmp' || ent.name === 'backups' || ent.name === '.server.lock')) continue;
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const p = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(p, r);
      else if (ent.isFile()) out[r] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir, '');
  /* 按 key 排序：对象键顺序不影响「内容一致」的比较（JSON.stringify 对键顺序敏感） */
  const sorted = {};
  for (const k of Object.keys(out).sort()) sorted[k] = out[k];
  return sorted;
}
function leftovers() {
  try { return fs.readdirSync(tmpRoot).filter(n => n.startsWith('.mw-restore-')); } catch { return []; }
}
function snapshotDirs() {
  try { return fs.readdirSync(path.join(dataDir, 'backups')).filter(n => n.startsWith('pre-restore-')); } catch { return []; }
}

/* 用 zipStore 造一个测试 zip。entries: [{name, data}] */
function makeZip(entries) {
  return zipStore.createZip(entries.map(e => ({
    name: e.name,
    data: Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data == null ? '' : String(e.data), 'utf8'),
    mtime: new Date(2026, 11, 24, 12, 0, 0)
  })));
}
function readZipEntries(fileRel) {
  return zipStore.readZip(fs.readFileSync(path.join(dataDir, fileRel)));
}
function entryMap(entries) {
  const m = new Map();
  for (const e of entries) m.set(e.name, e.data);
  return m;
}
function jsonOf(entries, name) {
  const e = entries.find(x => x.name === name);
  return e ? JSON.parse(e.data.toString('utf8')) : null;
}

/* 修改 zip 中央目录某条目的字段（构造超限/非法压缩方式等异常包，只改元数据，不真造大文件） */
function patchCentral(buf, entryIndex, fieldOffset, value) {
  const b = Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50 && i + 22 + b.readUInt16LE(i + 20) === b.length) { eocd = i; break; }
  }
  let ptr = b.readUInt32LE(eocd + 16);
  for (let i = 0; i < entryIndex; i++) {
    const nl = b.readUInt16LE(ptr + 28), el = b.readUInt16LE(ptr + 30), cl = b.readUInt16LE(ptr + 32);
    ptr += 46 + nl + el + cl;
  }
  b.writeUInt32LE(value, ptr + fieldOffset);
  return b;
}

/* 取中央目录第 entryIndex 个条目的起始偏移（用于读本地头偏移 / 改 16 位字段） */
function centralOffsetOf(buf, entryIndex) {
  const b = buf;
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50 && i + 22 + b.readUInt16LE(i + 20) === b.length) { eocd = i; break; }
  }
  let ptr = b.readUInt32LE(eocd + 16);
  for (let i = 0; i < entryIndex; i++) {
    const nl = b.readUInt16LE(ptr + 28), el = b.readUInt16LE(ptr + 30), cl = b.readUInt16LE(ptr + 32);
    ptr += 46 + nl + el + cl;
  }
  return ptr;
}
function patchLocal(buf, entryIndex, fieldOffset, value) {
  const b = Buffer.from(buf);
  const localOffset = b.readUInt32LE(centralOffsetOf(b, entryIndex) + 42);
  b.writeUInt32LE(value, localOffset + fieldOffset);
  return b;
}

const mainZip = () => {
  /* 一个内容合法的最小备份（用于构造各种变体） */
  return makeZip([
    { name: 'manifest.json', data: JSON.stringify({ dataVersion: 1, createdAt: '2026-12-24T00:00:00.000Z', migrations: [] }) },
    { name: 'settings/library.json', data: JSON.stringify({ layout: { fs: 17 } }) },
    { name: 'library/collections/cards.json', data: JSON.stringify([{ id: 'c1', question: '来自备份' }]) },
    { name: 'notes/notes.json', data: JSON.stringify([{ id: 'n1', title: '备份便签', content: 'x' }]) },
    { name: 'tasks/tasks.json', data: JSON.stringify([]) }
  ]);
};

async function main() {
  server = startServer({ port: 0, dataDir });
  await new Promise(r => server.once('listening', r));
  await server.dataReady;
  base = 'http://127.0.0.1:' + server.address().port;
  const home = await raw('GET', '/');
  token = (/name="wb-token" content="([0-9a-f]+)"/.exec(home.text) || [])[1] || '';
  ok('测试 server 启动并取得令牌', !!token);

  /* ══════════ A. 覆盖式恢复语义（真实 HTTP 全流程） ══════════ */
  await putJson('/api/data/settings/library', {
    chat: { apiKey: 'sk-SECRET-A', model: 'm1', baseUrl: 'http://x' },
    webSearch: { tavilyKey: 'tv-SECRET-B', enabled: true },
    layout: { fs: 17 }
  });
  await putJson('/api/data/library/cards/c1', { question: '旧问题', answer: '旧答案', ease: 2.5, due: 123 });
  await putJson('/api/data/library/cards/c2', { question: '第二张', answer: 'a2' });
  await putJson('/api/data/library/annotations/a1', { text: '旧标注', bookId: 'A' });
  await putJson('/api/data/notes/notes/n1', { title: '旧便签', content: '旧内容' });
  await putJson('/api/data/tasks/tasks/t1', { title: '旧任务', done: false });
  await raw('PUT', '/api/data/library/books/A/file?ext=epub', { body: Buffer.from('OLD-A-EPUB'), headers: { 'Content-Type': 'application/octet-stream' } });
  await raw('PUT', '/api/data/library/books/B/file?ext=epub', { body: Buffer.from('OLD-B-EPUB'), headers: { 'Content-Type': 'application/octet-stream' } });
  await raw('PUT', '/api/data/library/index/A', { body: [{ id: 'ch1', text: 'old chunk' }] });
  await raw('PUT', '/api/data/library/covers/A?ext=jpg', { body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), headers: { 'Content-Type': 'application/octet-stream' } });

  const bk1 = await backup();
  ok('默认整库备份成功', bk1.status === 200 && bk1.json.ok === true, bk1.text);
  ok('默认备份声明 includeSecrets=false', bk1.json.includeSecrets === false);
  ok('默认备份报告已脱敏字段', Array.isArray(bk1.json.redacted) && bk1.json.redacted.includes('library.chat.apiKey') && bk1.json.redacted.includes('library.webSearch.tavilyKey'), JSON.stringify(bk1.json.redacted));
  const bk1Entries = readZipEntries(bk1.json.file);
  const bk1Map = entryMap(bk1Entries);
  ok('备份包含用户数据（books/collections/notes/tasks/settings/manifest）',
    ['manifest.json', 'library/books/A.epub', 'library/books/B.epub', 'library/collections/cards.json', 'notes/notes.json', 'tasks/tasks.json', 'settings/library.json'].every(n => bk1Map.has(n)),
    [...bk1Map.keys()].join(','));
  ok('备份不含 backups/ 历史备份条目', !bk1Entries.some(e => e.name.startsWith('backups/')));
  ok('备份不含 .server.lock', !bk1Entries.some(e => e.name === '.server.lock'));
  {
    const lib = jsonOf(bk1Entries, 'settings/library.json');
    eq('默认备份：chat.apiKey 被清空', lib.chat.apiKey, '');
    eq('默认备份：webSearch.tavilyKey 被清空', lib.webSearch.tavilyKey, '');
    eq('默认备份：非敏感设置保留', lib.layout.fs, 17);
    ok('默认备份 zip 内不含明文密钥', !bk1Entries.some(e => e.data.includes(Buffer.from('sk-SECRET-A')) || e.data.includes(Buffer.from('tv-SECRET-B'))));
  }

  /* 备份之后继续改数据：同路径覆盖 + 备份缺失文件保留 + 新增文件写入 */
  await putJson('/api/data/settings/library', {
    chat: { apiKey: 'sk-SECRET-A', model: 'm1', baseUrl: 'http://x' },
    webSearch: { tavilyKey: 'tv-SECRET-B', enabled: true },
    layout: { fs: 20 }
  });
  await putJson('/api/data/library/cards/c1', { question: '备份后改的问题', answer: '新答案' });
  await putJson('/api/data/library/cards/c3', { question: '备份后新增的卡', answer: 'a3' });
  await putJson('/api/data/notes/notes/n1', { title: '备份后改的便签', content: '新内容' });
  await putJson('/api/data/tasks/tasks/t1', { title: '备份后改的任务', done: true });
  await raw('PUT', '/api/data/library/books/A/file?ext=epub', { body: Buffer.from('NEW-A-EPUB'), headers: { 'Content-Type': 'application/octet-stream' } });
  await raw('PUT', '/api/data/library/books/C/file?ext=epub', { body: Buffer.from('POST-BACKUP-C'), headers: { 'Content-Type': 'application/octet-stream' } });
  await raw('PUT', '/api/data/library/index/C', { body: [{ id: 'chC', text: 'post-backup chunk' }] });
  await putJson('/api/data/library/studySessions/s1', { kind: 'reading', durationMs: 60000 });
  const beforeRestore = treeDigest(dataDir);

  const rs1 = await raw('POST', '/api/data/restore', { body: { file: bk1.json.file } });
  eq('覆盖式恢复 → 200', rs1.status, 200, rs1.text);
  ok('恢复返回恢复前快照路径', /^backups\/pre-restore-/.test(rs1.json.snapshot || ''), rs1.json.snapshot);
  ok('恢复前快照目录真实存在且含备份前数据',
    fs.existsSync(path.join(dataDir, rs1.json.snapshot, 'library', 'collections', 'cards.json')) &&
    fs.existsSync(path.join(dataDir, rs1.json.snapshot, 'library', 'books', 'C.epub')));
  ok('恢复前快照不含 .server.lock', !fs.existsSync(path.join(dataDir, rs1.json.snapshot, '.server.lock')));
  ok('恢复前快照不含 tmp/', !fs.existsSync(path.join(dataDir, rs1.json.snapshot, 'tmp')));

  /* 同路径覆盖 */
  const aAfter = await raw('GET', '/api/data/library/books/A.epub/file', {});
  ok('同路径文件被备份覆盖：A.epub = OLD-A-EPUB', (await raw('GET', '/api/data/library/books/A.epub/file', {})).text === 'OLD-A-EPUB' || fs.readFileSync(path.join(dataDir, 'library/books/A.epub'), 'utf8') === 'OLD-A-EPUB');
  eq('同路径集合被备份覆盖：c1 回到旧问题', (await getJson('/api/data/library/cards?ids=c1')).items[0].question, '旧问题');
  ok('同路径集合被备份覆盖：备份后新增的 c3 不在（cards.json 整文件被覆盖）', !(await getJson('/api/data/library/cards?limit=100')).items.some(x => x.id === 'c3'));
  eq('notes.json 被备份覆盖', (await getJson('/api/data/notes/notes?ids=n1')).items[0].title, '旧便签');
  eq('tasks.json 被备份覆盖', (await getJson('/api/data/tasks/tasks?ids=t1')).items[0].title, '旧任务');
  eq('settings/library.json 被备份覆盖（layout.fs 回到 17）', (await getJson('/api/data/settings/library')).layout.fs, 17);
  eq('恢复脱敏备份后 apiKey 为空（默认备份不含密钥）', (await getJson('/api/data/settings/library')).chat.apiKey, '');

  /* 备份中缺失的文件保留 */
  ok('备份中缺失的文件保留：C.epub 仍在', fs.existsSync(path.join(dataDir, 'library/books/C.epub')) && fs.readFileSync(path.join(dataDir, 'library/books/C.epub'), 'utf8') === 'POST-BACKUP-C');
  ok('备份中缺失的索引保留：index/C.json 仍在', fs.existsSync(path.join(dataDir, 'library/index/C.json')));
  eq('备份中缺失的集合文件保留：studySessions.json 含备份后的 s1', (await getJson('/api/data/library/studySessions?limit=100')).items.some(x => x.id === 's1'), true);
  ok('备份中已有的 B.epub 未被删除', fs.existsSync(path.join(dataDir, 'library/books/B.epub')));
  ok('恢复后数据目录无 .mw-restore-* 临时目录残留', leftovers().length === 0, leftovers().join(','));

  /* 带密钥的备份：显式 includeSecrets:true 才保留 */
  await putJson('/api/data/settings/library', { chat: { apiKey: 'sk-SECRET-A', model: 'm1' }, webSearch: { tavilyKey: 'tv-SECRET-B', enabled: true }, layout: { fs: 17 } });
  const bkSecret = await backup({ includeSecrets: true });
  eq('includeSecrets:true 备份 → 200', bkSecret.status, 200);
  ok('includeSecrets:true 备份声明 includeSecrets', bkSecret.json.includeSecrets === true);
  eq('includeSecrets:true：apiKey 保留', jsonOf(readZipEntries(bkSecret.json.file), 'settings/library.json').chat.apiKey, 'sk-SECRET-A');
  eq('includeSecrets:true：tavilyKey 保留', jsonOf(readZipEntries(bkSecret.json.file), 'settings/library.json').webSearch.tavilyKey, 'tv-SECRET-B');
  const bkDefault2 = await backup();
  eq('再次默认备份：apiKey 仍为空', jsonOf(readZipEntries(bkDefault2.json.file), 'settings/library.json').chat.apiKey, '');
  ok('旧备份 zip 不进入新备份（backups/ 被排除）', !readZipEntries(bkDefault2.json.file).some(e => e.name.startsWith('backups/')));

  /* ══════════ B. 校验失败：当前数据零改动 ══════════ */
  const goodZip = mainZip();
  const goodEntries = zipStore.readZip(goodZip);
  const goodMap = entryMap(goodEntries);
  const mutatedZip = () => makeZip(goodEntries.map(e => ({ name: e.name, data: e.data })));
  function replaceEntry(entries, name, data) {
    const list = entries.map(e => ({ name: e.name, data: Buffer.from(e.data) }));
    const hit = list.find(e => e.name === name);
    if (hit) hit.data = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    else list.push({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(String(data)) });
    return zipStore.createZip(list.map(e => ({ ...e, mtime: new Date(2026, 11, 24) })));
  }
  const beforeBad = treeDigest(dataDir);
  const snapsBefore = snapshotDirs().length;

  const badCases = [
    ['非 ZIP 的随机字节', crypto.randomBytes(1024), /ZIP|备份/],
    ['截断的 ZIP', goodZip.subarray(0, Math.floor(goodZip.length / 2)), /ZIP|备份/],
    ['CRC 被篡改的 ZIP', (() => { const b = Buffer.from(goodZip); const i = b.indexOf(Buffer.from('"c1"')); b[i + 1] ^= 0x20; return b; })(), /CRC|ZIP|校验/],
    ['路径穿越 ../evil.txt', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: '../evil.txt', data: 'evil' }]), /越界|非法路径|穿越/],
    ['反斜杠路径穿越', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: 'library\\..\\..\\evil.txt', data: 'evil' }]), /越界|非法路径|穿越/],
    ['绝对路径 /etc/passwd', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: '/etc/passwd', data: 'x' }]), /绝对路径/],
    ['盘符绝对路径 C:/evil.txt', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: 'C:/evil.txt', data: 'x' }]), /绝对路径/],
    ['重复路径', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: 'library/collections/cards.json', data: '[]' }]), /重复路径/],
    ['目录与文件路径冲突', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: 'library/books/x.epub', data: 'i am a file' }, { name: 'library/books/x.epub/', data: '' }]), /冲突/],
    ['不支持的路径（根目录 evil.exe）', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: 'evil.exe', data: 'MZ' }]), /不支持/],
    ['不支持的路径（library/scripts/x.js）', makeZip([...goodEntries.map(e => ({ name: e.name, data: e.data })), { name: 'library/scripts/x.js', data: 'x' }]), /不支持/],
    ['JSON 损坏', replaceEntry(goodEntries, 'library/collections/cards.json', '{not json'), /JSON|损坏/],
    ['集合结构不是数组', replaceEntry(goodEntries, 'library/collections/cards.json', '{"not":"array"}'), /数组|结构|校验/],
    ['设置文件不是对象', replaceEntry(goodEntries, 'settings/library.json', '[1,2]'), /设置|对象|校验/],
    ['缺少 manifest.json', makeZip(goodEntries.filter(e => e.name !== 'manifest.json').map(e => ({ name: e.name, data: e.data }))), /manifest|版本/],
    ['dataVersion 高于程序支持', replaceEntry(goodEntries, 'manifest.json', JSON.stringify({ dataVersion: 999 })), /版本|dataVersion/],
    ['不支持的压缩方式（method=99）', patchCentral(goodZip, 0, 10, 99), /压缩方式|ZIP/],
    ['加密标志位被置位', patchCentral(goodZip, 0, 8, 1), /加密|ZIP/],
    ['ZIP64 条目数标记', (() => { const b = Buffer.from(goodZip); let eocd = -1; for (let i = b.length - 22; i >= 0; i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } b.writeUInt16LE(0xFFFF, eocd + 10); return b; })(), /ZIP64|ZIP/],
    ['单文件解压后超过 512MB（中央目录声明）', patchCentral(goodZip, 0, 24, 600 * 1024 * 1024), /上限|大小|超过/],
    ['累计解压后超过 1GB（中央目录声明）', (() => { let b = goodZip; b = patchCentral(b, 1, 24, 400 * 1024 * 1024); b = patchCentral(b, 2, 24, 400 * 1024 * 1024); b = patchCentral(b, 3, 24, 400 * 1024 * 1024); return b; })(), /上限|大小|超过/],
    ['压缩比异常（中央目录声明 100MB / 实际很小）', patchCentral(goodZip, 0, 24, 100 * 1024 * 1024), /压缩比|炸弹/],
    ['本地文件头 CRC 与中央目录不一致', patchLocal(goodZip, 0, 14, 12345), /本地文件头|CRC|ZIP/],
    ['本地文件头文件名与中央目录不一致', (() => { const b = Buffer.from(goodZip); const lo = b.readUInt32LE(centralOffsetOf(b, 0) + 42); b.writeUInt16LE(0x6c, lo + 30); return b; })(), /本地文件名|ZIP/],
    ['符号链接条目（Unix mode 0o120777）', (() => { const b = Buffer.from(goodZip); const c = centralOffsetOf(b, 0); b.writeUInt16LE((3 << 8) | 20, c + 4); b.writeUInt32LE((0o120777 << 16) >>> 0, c + 38); return b; })(), /符号链接|ZIP/],
    ['空 ZIP（只有目录条目）', makeZip([{ name: 'library/', data: '' }]), /没有任何|没有可恢复/]
  ];
  for (const [label, buf, re] of badCases) {
    const r = await restoreUpload(buf);
    const msg = (r.json && r.json.error) || r.text || '';
    ok(`坏包被拒（400）：${label}`, r.status === 400 && re.test(msg), `status=${r.status} msg=${String(msg).slice(0, 140)}`);
    eq(`坏包后数据不变：${label}`, treeDigest(dataDir), beforeBad);
  }
  eq('坏包不会创建恢复前快照', snapshotDirs().length, snapsBefore);
  eq('坏包不会留下 journal / staging', leftovers().length, 0);
  ok('坏包不会写到数据目录之外（../evil.txt 不存在）', !fs.existsSync(path.join(tmpRoot, 'evil.txt')));
  eq('坏包尝试后数据接口仍正常', (await raw('GET', '/api/data/library/cards?limit=1')).status, 200);

  /* ══════════ C. 事务 / 回滚 / 崩溃恢复（直接调 restoreEngine + 故障钩子） ══════════ */
  const txDir = path.join(tmpRoot, 'txdata');
  const txParent = path.dirname(txDir);
  fs.mkdirSync(path.join(txDir, 'library', 'collections'), { recursive: true });
  fs.mkdirSync(path.join(txDir, 'library', 'books'), { recursive: true });
  fs.mkdirSync(path.join(txDir, 'settings'), { recursive: true });
  fs.mkdirSync(path.join(txDir, 'tmp'), { recursive: true });
  const txManifestText = JSON.stringify({ dataVersion: 1, createdAt: '2026-12-01T00:00:00.000Z', migrations: [] });
  fs.writeFileSync(path.join(txDir, 'manifest.json'), txManifestText);
  fs.writeFileSync(path.join(txDir, 'settings', 'library.json'), JSON.stringify({ layout: { fs: 18 } }));
  fs.writeFileSync(path.join(txDir, 'library', 'collections', 'cards.json'), JSON.stringify([{ id: 'old1', question: '旧卡' }]));
  fs.writeFileSync(path.join(txDir, 'library', 'books', 'A.epub'), 'OLD-A');
  fs.writeFileSync(path.join(txDir, 'library', 'books', 'KEEP.epub'), 'KEEP-ME');
  const txPre = treeDigest(txDir);
  const txZip = makeZip([
    { name: 'manifest.json', data: JSON.stringify({ dataVersion: 1, createdAt: '2026-12-24T00:00:00.000Z', migrations: [] }) },
    { name: 'settings/library.json', data: JSON.stringify({ layout: { fs: 22 } }) },
    { name: 'library/collections/cards.json', data: JSON.stringify([{ id: 'new1', question: '新卡' }]) },
    { name: 'library/books/A.epub', data: 'NEW-A' },
    { name: 'library/books/NEW.epub', data: 'NEW-FILE' }
  ]);
  const txPost = { ...txPre };  // 计算恢复成功后的预期指纹：用一次真实恢复得出（下面 C0）
  const txSnapshotCount = () => {
    try { return fs.readdirSync(path.join(txDir, 'backups')).filter(n => n.startsWith('pre-restore-')).length; }
    catch { return 0; }
  };
  const txLeft = () => fs.readdirSync(txParent).filter(n => n.startsWith('.mw-restore-'));

  {
    /* C0：正常恢复 → 得到「覆盖 + 保留 + 新增」的预期结果 */
    const r = await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip });
    ok('C0 直接调用 performRestore 成功', r.ok === true && r.files === 5, JSON.stringify(r));
    const after = treeDigest(txDir);
    eq('C0 覆盖：A.epub = NEW-A', fs.readFileSync(path.join(txDir, 'library', 'books', 'A.epub'), 'utf8'), 'NEW-A');
    eq('C0 新增：NEW.epub 写入', fs.readFileSync(path.join(txDir, 'library', 'books', 'NEW.epub'), 'utf8'), 'NEW-FILE');
    eq('C0 保留：KEEP.epub 仍在', fs.readFileSync(path.join(txDir, 'library', 'books', 'KEEP.epub'), 'utf8'), 'KEEP-ME');
    eq('C0 覆盖：cards.json 换成备份内容', JSON.parse(fs.readFileSync(path.join(txDir, 'library', 'collections', 'cards.json'), 'utf8')), [{ id: 'new1', question: '新卡' }]);
    ok('C0 快照已保留（backups/pre-restore-*）', txSnapshotCount() === 1, String(txSnapshotCount()));
    eq('C0 无临时目录/日志残留', txLeft(), []);
    /* 记录恢复成功后的指纹（排除 backups 里新增的快照目录影响：treeDigest 已跳过 backups） */
    Object.assign(txPost, after);
  }
  const restoreTxPre = () => {
    /* 把 txDir 还原为恢复前状态（直接重建文件，供每个故障用例使用） */
    fs.rmSync(path.join(txDir, 'backups'), { recursive: true, force: true });
    fs.writeFileSync(path.join(txDir, 'manifest.json'), txManifestText);
    fs.writeFileSync(path.join(txDir, 'settings', 'library.json'), JSON.stringify({ layout: { fs: 18 } }));
    fs.writeFileSync(path.join(txDir, 'library', 'collections', 'cards.json'), JSON.stringify([{ id: 'old1', question: '旧卡' }]));
    fs.writeFileSync(path.join(txDir, 'library', 'books', 'A.epub'), 'OLD-A');
    fs.writeFileSync(path.join(txDir, 'library', 'books', 'KEEP.epub'), 'KEEP-ME');
    for (const f of ['NEW.epub']) { try { fs.rmSync(path.join(txDir, 'library', 'books', f)); } catch {} }
  };

  /* C1：staging 创建后失败（模拟临时目录构建失败 / 磁盘满） */
  restoreTxPre();
  {
    const r = await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterStagingCreated: async () => { throw new Error('simulated staging failure'); } } }).then(() => null, e => e);
    ok('C1 staging 失败 → 抛错', !!r && /恢复失败（当前数据未改动）/.test(r.message), r && r.message);
    eq('C1 staging 失败 → 原数据不变', treeDigest(txDir), txPre);
    eq('C1 无临时目录/日志残留', txLeft(), []);
  }

  /* C2：覆盖（应用条目）中途失败 → 原数据不变（staging 内失败，未切换） */
  restoreTxPre();
  {
    let n = 0;
    const r = await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { beforeApplyEntry: async () => { if (++n === 3) throw new Error('simulated overwrite failure'); } } }).then(() => null, e => e);
    ok('C2 覆盖失败 → 抛错', !!r && /恢复失败（当前数据未改动）/.test(r.message), r && r.message);
    eq('C2 覆盖失败 → 原数据不变（没有半覆盖）', treeDigest(txDir), txPre);
    eq('C2 无临时目录/日志残留', txLeft(), []);
  }

  /* C3：目录切换失败（rename old 成功、rename staging 失败）→ 回滚 */
  restoreTxPre();
  {
    const r = await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterRenameOld: async () => { throw new Error('simulated rename failure'); } } }).then(() => null, e => e);
    ok('C3 切换失败 → 抛错并说明已回滚', !!r && /已回滚到恢复前状态/.test(r.message), r && r.message);
    eq('C3 切换失败 → 数据回滚为恢复前状态', treeDigest(txDir), txPre);
    ok('C3 回滚后保留了恢复前快照', txSnapshotCount() === 1, String(txSnapshotCount()));
    eq('C3 回滚后无临时目录/日志残留', txLeft(), []);
  }

  /* C4：切换后校验失败（afterSwap 抛错）→ 回滚（新目录被撤掉、旧目录换回） */
  restoreTxPre();
  {
    const r = await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterSwap: async () => { throw new Error('simulated post-swap verify failure'); } } }).then(() => null, e => e);
    ok('C4 切换后失败 → 抛错并说明已回滚', !!r && /已回滚到恢复前状态/.test(r.message), r && r.message);
    eq('C4 切换后失败 → 数据回滚为恢复前状态', treeDigest(txDir), txPre);
    eq('C4 回滚后无临时目录/日志残留', txLeft(), []);
    ok('C4 回滚后快照仍在', txSnapshotCount() === 1);
  }

  /* C5：模拟崩溃在 rename old 之后（dataDir 缺失）→ 启动恢复回滚 */
  restoreTxPre();
  {
    const crash = Object.assign(new Error('simulated crash'), { simulateCrash: true });
    await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterRenameOld: async () => { throw crash; } } }).then(() => null, () => null);
    ok('C5 崩溃现场：dataDir 缺失、old/staging/journal 都在', !fs.existsSync(txDir) && txLeft().length >= 2 && fs.existsSync(restoreEngine.journalPathFor(txDir)));
    const rec = await restoreEngine.recoverInterruptedRestore(txDir);
    eq('C5 启动恢复 → rolled-back', rec.action, 'rolled-back');
    eq('C5 启动恢复后数据一致（=恢复前）', treeDigest(txDir), txPre);
    eq('C5 启动恢复后无临时目录/日志残留', txLeft(), []);
  }

  /* C6：模拟崩溃在切换完成之后（新数据已在 dataDir，old 还在）→ 启动恢复回滚（未提交） */
  restoreTxPre();
  {
    const crash = Object.assign(new Error('simulated crash'), { simulateCrash: true });
    await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterSwap: async () => { throw crash; } } }).then(() => null, () => null);
    ok('C6 崩溃现场：dataDir 已是新数据且 old 仍在', fs.existsSync(path.join(txDir, 'library', 'books', 'NEW.epub')) && txLeft().length >= 1);
    const rec = await restoreEngine.recoverInterruptedRestore(txDir);
    eq('C6 启动恢复 → rolled-back', rec.action, 'rolled-back');
    eq('C6 启动恢复后数据一致（=恢复前）', treeDigest(txDir), txPre);
    eq('C6 无临时目录/日志残留', txLeft(), []);
  }

  /* C7：模拟崩溃在 committed 之后 → 启动恢复保留新数据、清理 old */
  restoreTxPre();
  {
    const crash = Object.assign(new Error('simulated crash'), { simulateCrash: true });
    await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterCommitJournal: async () => { throw crash; } } }).then(() => null, () => null);
    const rec = await restoreEngine.recoverInterruptedRestore(txDir);
    eq('C7 启动恢复 → completed-cleanup（保留新数据）', rec.action, 'completed-cleanup');
    const sortTree = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
    eq('C7 恢复后数据 = 备份覆盖结果', treeDigest(txDir), sortTree(txPost));
    eq('C7 无临时目录/日志残留', txLeft(), []);
  }

  /* C8：模拟崩溃在 staging 阶段（还没切换）→ 启动恢复丢弃 staging，原数据不变 */
  restoreTxPre();
  {
    const crash = Object.assign(new Error('simulated crash'), { simulateCrash: true });
    await restoreEngine.performRestore({ dataDir: txDir, zipBuffer: txZip, hooks: { afterSnapshot: async () => { throw crash; } } }).then(() => null, () => null);
    ok('C8 崩溃现场：staging 与 journal 存在、dataDir 未动', txLeft().length >= 1 && fs.existsSync(restoreEngine.journalPathFor(txDir)) && Object.keys(treeDigest(txDir)).length === Object.keys(txPre).length);
    const rec = await restoreEngine.recoverInterruptedRestore(txDir);
    eq('C8 启动恢复 → discarded-staging', rec.action, 'discarded-staging');
    eq('C8 原数据不变', treeDigest(txDir), txPre);
    eq('C8 无临时目录/日志残留', txLeft(), []);
  }

  /* C9：真实「重启」路径：server 崩溃现场 → 关掉旧 server → startServer 启动时自动恢复 */
  {
    /* 先关掉主 dataDir 的 server（startServer 全局单实例） */
    await new Promise(r => server.close(r));
    server = null;
    const rd = path.join(tmpRoot, 'restartdata');
    const srvA = startServer({ port: 0, dataDir: rd });
    await new Promise(r => srvA.once('listening', r));
    await srvA.dataReady;
    const b = 'http://127.0.0.1:' + srvA.address().port;
    const h = { 'x-wb-token': (/name="wb-token" content="([0-9a-f]+)"/.exec(await (await fetch(b + '/')).text()) || [])[1], 'Content-Type': 'application/json' };
    await fetch(b + '/api/data/library/cards/r1', { method: 'PUT', headers: h, body: JSON.stringify({ question: '重启前' }) });
    await new Promise(r => srvA.close(r));
    const rzip = makeZip([
      { name: 'manifest.json', data: JSON.stringify({ dataVersion: 1, migrations: [] }) },
      { name: 'library/collections/cards.json', data: JSON.stringify([{ id: 'r1', question: '来自备份' }]) }
    ]);
    /* 模拟切换完成后崩溃（未写 committed） */
    await restoreEngine.performRestore({ dataDir: rd, zipBuffer: rzip, hooks: { afterSwap: async () => { throw Object.assign(new Error('crash'), { simulateCrash: true }); } } }).then(() => null, () => null);
    ok('C9 崩溃现场：dataDir 已切到新数据', fs.existsSync(path.join(rd, 'library', 'collections', 'cards.json')) && fs.readFileSync(path.join(rd, 'library', 'collections', 'cards.json'), 'utf8').includes('来自备份'));
    server = startServer({ port: 0, dataDir: rd });   // 「重启」：startServer 的 dataReady 会先跑 recoverInterruptedRestore
    await new Promise((res, rej) => { server.once('listening', res); server.once('error', rej); });
    await server.dataReady;
    base = 'http://127.0.0.1:' + server.address().port;
    token = (/name="wb-token" content="([0-9a-f]+)"/.exec((await raw('GET', '/')).text) || [])[1] || '';
    const cards = await getJson('/api/data/library/cards?limit=100');
    ok('C9 重启后自动回滚到恢复前数据', cards.items.length === 1 && cards.items[0].id === 'r1' && cards.items[0].question === '重启前', JSON.stringify(cards.items));
    ok('C9 重启后 journal/staging 清理干净', fs.readdirSync(tmpRoot).filter(n => n.startsWith('.mw-restore-')).length === 0);
    await new Promise(r => server.close(r));
    server = null;
  }

  /* 回到主 dataDir 的 server：前面的 C9 关掉了它，重新启动 */
  server = startServer({ port: 0, dataDir });
  await new Promise((res, rej) => { server.once('listening', res); server.once('error', rej); });
  await server.dataReady;
  base = 'http://127.0.0.1:' + server.address().port;
  token = (/name="wb-token" content="([0-9a-f]+)"/.exec((await raw('GET', '/')).text) || [])[1] || '';

  /* ══════════ D. 恢复期间并发写入被暂停 / 拒绝 ══════════ */
  await putJson('/api/data/library/cards/d1', { question: '恢复前-D1' });
  const dZip = makeZip([
    { name: 'manifest.json', data: JSON.stringify({ dataVersion: 1, migrations: [] }) },
    { name: 'library/collections/cards.json', data: JSON.stringify([{ id: 'd1', question: '来自备份-D1' }]) }
  ]);
  {
    let entered = false;
    dataApi._restoreHooks.afterStagingCreated = async () => { entered = true; await sleep(500); };
    try {
      const restoring = restoreUpload(dZip);
      for (let i = 0; i < 200 && !entered; i++) await sleep(10);
      ok('D1 恢复已进入执行阶段（钩子已触发）', entered);
      const w = await putJson('/api/data/library/cards/blocked-1', { question: '应被拒绝' });
      eq('D1 恢复期间 PUT → 503', w.status, 503);
      ok('D1 503 带 RESTORE_IN_PROGRESS 标记', w.json && w.json.code === 'RESTORE_IN_PROGRESS', w.text);
      const g = await raw('GET', '/api/data/library/cards?limit=1');
      eq('D1 恢复期间 GET → 503（读也锁定）', g.status, 503);
      const b = await backup();
      eq('D1 恢复期间备份请求 → 503', b.status, 503);
      const rs = await restoring;
      eq('D1 恢复请求本身成功', rs.status, 200, rs.text);
      const after = await putJson('/api/data/library/cards/after-restore', { question: '恢复后写入' });
      eq('D1 恢复结束后写入恢复 → 200', after.status, 200);
      ok('D1 被拒绝的写入没有落盘', !(await getJson('/api/data/library/cards?limit=100')).items.some(x => x.id === 'blocked-1'));
      eq('D1 恢复结果生效（d1 = 来自备份-D1）', (await getJson('/api/data/library/cards?ids=d1')).items[0].question, '来自备份-D1');
    } finally { delete dataApi._restoreHooks.afterStagingCreated; }
  }
  {
    /* D2：恢复前已在处理的写入先完成，恢复等它结束（不会与写入交错） */
    const realWrite = dataStore.atomicWrite;
    let slowDone = false;
    dataStore.atomicWrite = async (root, rel, data) => {
      if (rel === 'library/collections/cards.json') await sleep(250);
      const r = await realWrite(root, rel, data);
      if (rel === 'library/collections/cards.json') slowDone = true;
      return r;
    };
    try {
      const slowPut = putJson('/api/data/library/cards/slow-1', { question: '慢写入' });
      await sleep(40);
      const rs = restoreUpload(dZip);
      const [pr, rr] = await Promise.all([slowPut, rs]);
      eq('D2 已进入的慢写入完成 → 200', pr.status, 200);
      eq('D2 恢复等待慢写入后成功 → 200', rr.status, 200, rr.text);
      ok('D2 慢写入确实在恢复前完成', slowDone);
      const items = (await getJson('/api/data/library/cards?limit=100')).items;
      ok('D2 最终数据 = 恢复结果（慢写入的 slow-1 被恢复覆盖，不会在恢复后写回）', !items.some(x => x.id === 'slow-1') && items.some(x => x.id === 'd1' && x.question === '来自备份-D1'), JSON.stringify(items.map(x => x.id)));
    } finally { dataStore.atomicWrite = realWrite; }
  }

  /* 收尾：确认主 server 正常、数据完整、没有遗留 */
  eq('收尾：数据接口正常', (await raw('GET', '/api/data/manifest')).status, 200);
  ok('收尾：无 .mw-restore-* 残留', leftovers().length === 0, leftovers().join(','));
}

try {
  await main();
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
} finally {
  delete dataApi._restoreHooks.afterStagingCreated;
  delete dataApi._restoreHooks.afterSnapshot;
  if (server) await new Promise(r => server.close(r));
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
