/* 服务端数据底座 · 零依赖单测（Node 直接跑，不需要浏览器）
   node tools/dataStore.test.mjs
   覆盖 ensureDataDir / inDataRoot / atomicWrite / readJson：
   目录布局与幂等、路径越界（穿越 / 绝对路径 / 符号链接）拒绝、原子写入落盘与失败清理、JSON 三态读取。
   所有数据都写在 os.tmpdir() 下的随机目录里，跑完删除；不会碰项目根目录的真实 data/。 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

/* dataStore.js 是 CommonJS。用 createRequire 而不是 import 默认导出：
   不依赖 Node 对 CJS 命名导出的静态探测，导出多了少了都会在 require 这一步直接暴露。 */
const require = createRequire(import.meta.url);
const { ensureDataDir, inDataRoot, atomicWrite, readJson } = require('../dataStore.js');

let pass = 0, fail = 0, skipped = 0;
const isChinese = (s) => /[\u3400-\u9fff]/.test(s);
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const tmpFiles = (root) => fs.readdirSync(path.join(root, 'tmp'));

const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL[${name}]\n  got =${g}\n  want=${w}`); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log(`FAIL[${name}]` + (extra !== undefined ? ` =${extra}` : '')); }
};
const skip = (name) => { skipped++; console.log(`SKIP[${name}]`); };

/* 断言同步/异步函数抛错，并额外要求错误信息是中文（项目约定：给用户看的错误必须是中文）。 */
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

const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'mw-datastore-test-'));
const root = path.join(base, 'data');
const manifestPath = path.join(root, 'manifest.json');
console.log(`临时测试目录：${base}`);

try {
  /* ── 1. ensureDataDir：首次创建 + 幂等 ── */
  const m1 = await ensureDataDir(root);
  ok('ensure: root/tmp/backups 三个目录都建出来', isDir(root) && isDir(path.join(root, 'tmp')) && isDir(path.join(root, 'backups')));
  ok('ensure: dataVersion === 1', m1.dataVersion === 1, m1.dataVersion);
  ok('ensure: migrations 初始为空数组', Array.isArray(m1.migrations) && m1.migrations.length === 0);
  ok('ensure: createdAt 是合法 ISO 时间',
    typeof m1.createdAt === 'string' && !Number.isNaN(Date.parse(m1.createdAt)) && new Date(m1.createdAt).toISOString() === m1.createdAt,
    m1.createdAt);
  ok('ensure: manifest.json 已落盘', fs.existsSync(manifestPath));
  eq('ensure: 落盘内容与返回值一致', JSON.parse(fs.readFileSync(manifestPath, 'utf8')), m1);
  eq('ensure: tmp/ 初始为空', tmpFiles(root), []);

  /* 幂等：人工改过 manifest 后再调用，不能被初始内容抹掉（迁移记录是用户数据） */
  const touched = {
    ...m1,
    migrations: [{ at: new Date().toISOString(), module: 'tasks', collection: 'tasks', count: 3 }],
    extra: '人工改过'
  };
  fs.writeFileSync(manifestPath, JSON.stringify(touched));
  const m2 = await ensureDataDir(root);
  eq('ensure 幂等: 返回已有迁移记录', m2.migrations.length, 1);
  eq('ensure 幂等: 迁移条数保留', m2.migrations[0].count, 3);
  eq('ensure 幂等: 自定义字段保留', m2.extra, '人工改过');
  eq('ensure 幂等: createdAt 没被重新生成', m2.createdAt, m1.createdAt);
  eq('ensure 幂等: 磁盘上仍是人工改过的那份', JSON.parse(fs.readFileSync(manifestPath, 'utf8')), touched);

  /* manifest 损坏时拒绝自动重建：宁可启动失败让人处理，也不能悄悄抹掉迁移历史 */
  const corruptRoot = path.join(base, 'corrupt-data');
  await ensureDataDir(corruptRoot);
  fs.writeFileSync(path.join(corruptRoot, 'manifest.json'), '{ 这不是 JSON');
  await rejects('ensure: manifest 损坏时抛中文错', () => ensureDataDir(corruptRoot), /损坏|无法读取|拒绝/);
  eq('ensure: 损坏的 manifest 原样保留（没被覆盖重建）',
    fs.readFileSync(path.join(corruptRoot, 'manifest.json'), 'utf8'), '{ 这不是 JSON');

  /* data 目录整个被拷来、里面 tmp/ 已是指向根外的 junction 时，也不能继续写（否则原子写的临时文件落到根外） */
  const skeletonRoot = path.join(base, 'skeleton-data');
  const skeletonOutside = path.join(base, 'skeleton-outside');
  fs.mkdirSync(skeletonRoot, { recursive: true });
  fs.mkdirSync(skeletonOutside, { recursive: true });
  let skeletonLinkOk = true;
  try { fs.symlinkSync(skeletonOutside, path.join(skeletonRoot, 'tmp'), 'junction'); }
  catch (err) { skeletonLinkOk = false; skip(`ensure 拒绝根外 tmp/ 用例（本机无法创建 junction：${err.code}）`); }
  if (skeletonLinkOk) {
    await rejects('ensure: tmp/ 被换成根外 junction 时拒绝启动', () => ensureDataDir(skeletonRoot), /越界|符号链接|逃逸/);
  }

  /* ── 2. inDataRoot：合法路径 ── */
  eq('inDataRoot: 普通文件名', inDataRoot(root, 'manifest.json'), manifestPath);
  eq('inDataRoot: 多级子目录', inDataRoot(root, 'library/collections/books.json'),
    path.join(root, 'library', 'collections', 'books.json'));
  eq('inDataRoot: 返回绝对路径', path.isAbsolute(inDataRoot(root, 'notes/notes.json')), true);
  eq('inDataRoot: 根目录带结尾分隔符也接受', inDataRoot(root + path.sep, 'manifest.json'), manifestPath);
  ok('inDataRoot: 尚不存在的深层路径也接受（写入时再建目录）',
    inDataRoot(root, 'library/index/book-1.json') === path.join(root, 'library', 'index', 'book-1.json'));
  if (process.platform === 'win32') {
    eq('inDataRoot: Windows 反斜杠分隔符', inDataRoot(root, 'library\\collections\\books.json'),
      path.join(root, 'library', 'collections', 'books.json'));
    eq('inDataRoot: 根目录大小写不敏感', inDataRoot(root.toUpperCase(), 'library/collections/books.json'),
      path.join(root.toUpperCase(), 'library', 'collections', 'books.json'));
  }

  /* ── 3. inDataRoot：拒绝非法路径（攻击面逐类覆盖） ── */
  for (const bad of ['../x', 'a/../../b', '..', '..\\escape.json', 'library/../notes.json', 'a/..']) {
    await rejects(`inDataRoot: 拒绝 .. 穿越 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /\.\.|穿越|不允许/);
  }
  for (const bad of ['C:\\Windows\\win.ini', '/etc/passwd', '\\\\server\\share\\x', '//server/share/x', 'C:foo', '\\Windows\\x']) {
    await rejects(`inDataRoot: 拒绝绝对路径 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /绝对/);
  }
  for (const bad of ['', '   ', '\t']) {
    await rejects(`inDataRoot: 拒绝空路径 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /空/);
  }
  for (const [label, bad] of [[ 'null', null ], [ 'undefined', undefined ], [ '数字', 123 ], [ '对象', {} ], [ '数组', ['a'] ]]) {
    await rejects(`inDataRoot: 拒绝非字符串路径（${label}）`, () => inDataRoot(root, bad), /字符串/);
  }
  await rejects('inDataRoot: 拒绝 NUL 字符', () => inDataRoot(root, 'a\0b'), /NUL|空字符/);
  await rejects('inDataRoot: 拒绝 NTFS 备用数据流（段内冒号）', () => inDataRoot(root, 'library/books.json:hidden'), /冒号|备用数据流/);
  for (const bad of ['.', './']) {
    await rejects(`inDataRoot: 拒绝指向根目录本身 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /根目录/);
  }
  await rejects('inDataRoot: 拒绝非字符串根目录', () => inDataRoot(null, 'x.json'), /字符串/);
  await rejects('inDataRoot: 根目录不存在时抛中文错', () => inDataRoot(path.join(base, 'ghost-root'), 'x.json'), /根目录不存在/);
  if (process.platform === 'win32') {
    /* 反斜杠的「根目录本身」写法只有 Windows 有语义；Linux（CI 是 ubuntu-latest）上 '.\' 只是普通文件名 */
    for (const bad of ['.\\']) {
      await rejects(`inDataRoot: 拒绝指向根目录本身 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /根目录/);
    }
    for (const bad of ['CON', 'nul.json', 'COM1', 'LPT9.txt', 'con.']) {
      await rejects(`inDataRoot: 拒绝 Windows 保留设备名 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /保留|设备名/);
    }
    for (const bad of ['books.json.', 'settings/foo ', 'bar.']) {
      await rejects(`inDataRoot: 拒绝末尾点/空格段名 ${JSON.stringify(bad)}`, () => inDataRoot(root, bad), /点或空格|别名/);
    }
  }

  /* ── 4. inDataRoot：真实路径校验（junction / 悬空链接） ── */
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  let escapeLinkOk = true;
  try { fs.symlinkSync(outside, path.join(root, 'escape-link'), 'junction'); }
  catch (err) { escapeLinkOk = false; skip(`inDataRoot junction 逃逸用例（本机无法创建 junction：${err.code}）`); }
  if (escapeLinkOk) {
    await rejects('inDataRoot: 拒绝经 junction 逃逸出根目录', () => inDataRoot(root, 'escape-link/pwned.json'), /越界|符号链接|逃逸/);
    await rejects('inDataRoot: 拒绝 junction 本身', () => inDataRoot(root, 'escape-link'), /越界|符号链接|逃逸/);
  }

  let insideLinkOk = true;
  try { fs.symlinkSync(path.join(root, 'backups'), path.join(root, 'inside-link'), 'junction'); }
  catch (err) { insideLinkOk = false; skip(`inDataRoot junction 指向根内用例（本机无法创建 junction：${err.code}）`); }
  if (insideLinkOk) {
    eq('inDataRoot: 指向根内的 junction 允许（真实路径仍在根内）',
      inDataRoot(root, 'inside-link/x.json'), path.join(root, 'inside-link', 'x.json'));
  }

  let brokenLinkOk = true;
  try { fs.symlinkSync(path.join(base, 'not-there-dir'), path.join(root, 'broken-link'), 'junction'); }
  catch (err) { brokenLinkOk = false; skip(`inDataRoot 悬空 junction 用例（本机无法创建 junction：${err.code}）`); }
  if (brokenLinkOk) {
    await rejects('inDataRoot: 拒绝悬空 junction（真实位置无法确认）',
      () => inDataRoot(root, 'broken-link/x.json'), /悬空|越界/);
  }

  /* ── 5. atomicWrite：写入 / 覆盖 / 二进制 / 失败清理 ── */
  const shellPath = path.join(root, 'settings', 'shell.json');
  const returned = await atomicWrite(root, 'settings/shell.json', { theme: 'dark', fontSize: 18, 中文: '保留' });
  eq('atomicWrite: 返回目标绝对路径', returned, shellPath);
  eq('atomicWrite: 对象写成 JSON 且内容正确',
    JSON.parse(fs.readFileSync(shellPath, 'utf8')), { theme: 'dark', fontSize: 18, 中文: '保留' });
  ok('atomicWrite: 目标父目录按需创建', isDir(path.join(root, 'settings')));
  eq('atomicWrite: 成功后 tmp/ 无残留', tmpFiles(root), []);
  ok('atomicWrite: JSON 以 UTF-8 写入（中文不转义）', fs.readFileSync(shellPath, 'utf8').includes('保留'));

  await atomicWrite(root, 'settings/shell.json', { theme: 'light' });
  eq('atomicWrite: 覆盖已有文件后是新内容', JSON.parse(fs.readFileSync(shellPath, 'utf8')), { theme: 'light' });

  await atomicWrite(root, 'notes/raw.txt', '你好，工作台');
  eq('atomicWrite: string 原样写入', fs.readFileSync(path.join(root, 'notes', 'raw.txt'), 'utf8'), '你好，工作台');

  const bin = Buffer.from([0, 1, 2, 255]);
  await atomicWrite(root, 'library/books/b1.epub', bin);
  eq('atomicWrite: Buffer 原样写入', Buffer.compare(fs.readFileSync(path.join(root, 'library', 'books', 'b1.epub')), bin), 0);

  await atomicWrite(root, 'library/collections/books.json', [{ id: 'b1' }]);
  eq('atomicWrite: 多级新目录自动创建',
    JSON.parse(fs.readFileSync(path.join(root, 'library', 'collections', 'books.json'), 'utf8')), [{ id: 'b1' }]);
  eq('atomicWrite: 多次写入后 tmp/ 仍无残留', tmpFiles(root), []);

  /* 序列化失败：目标保持旧内容，临时文件为空（序列化在创建 tmp 之前完成） */
  await atomicWrite(root, 'settings/safe.json', { version: 1 });
  const circular = { a: 1 };
  circular.self = circular;
  await rejects('atomicWrite: 不可序列化数据抛中文错', () => atomicWrite(root, 'settings/safe.json', circular), /序列化|JSON/);
  eq('atomicWrite: 失败后目标文件保持旧内容',
    JSON.parse(fs.readFileSync(path.join(root, 'settings', 'safe.json'), 'utf8')), { version: 1 });
  eq('atomicWrite: 序列化失败不产生临时文件', tmpFiles(root), []);
  await rejects('atomicWrite: undefined 不可序列化', () => atomicWrite(root, 'notes/undefined.json', undefined), /序列化|JSON/);

  /* rename 失败（目标是已存在目录）：这一步会真的创建 tmp，验证 catch 里清得掉 */
  fs.mkdirSync(path.join(root, 'a-directory'));
  await rejects('atomicWrite: rename 失败时抛中文错', () => atomicWrite(root, 'a-directory', {}), /原子写入失败/);
  eq('atomicWrite: rename 失败后 tmp/ 被清理', tmpFiles(root), []);

  /* 阶段 7 补丁：Windows 并发 rename 偶发 EPERM/EBUSY → 有限退避重试（其它错误不重试） */
  {
    const realRename = fsp.rename;
    let calls = 0;
    fsp.rename = async function (from, to) {
      calls++;
      if (calls <= 2) { const e = new Error('EPERM: operation not permitted, rename'); e.code = 'EPERM'; throw e; }
      return realRename.call(this, from, to);
    };
    try {
      await atomicWrite(root, 'settings/retry-ok.json', { retried: true });
      eq('atomicWrite: rename EPERM 重试 2 次后成功（共 3 次）', calls, 3);
      eq('atomicWrite: 重试成功后内容正确',
        JSON.parse(fs.readFileSync(path.join(root, 'settings', 'retry-ok.json'), 'utf8')), { retried: true });
      eq('atomicWrite: 重试成功后 tmp/ 无残留', tmpFiles(root), []);
    } finally { fsp.rename = realRename; }
  }
  {
    const realRename = fsp.rename;
    let calls = 0;
    fsp.rename = async function () {
      calls++;
      const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e;
    };
    try {
      await rejects('atomicWrite: 非 EPERM 错误不重试（ENOSPC）',
        () => atomicWrite(root, 'settings/no-retry.json', { a: 1 }), /原子写入失败/);
      eq('atomicWrite: ENOSPC 只尝试 1 次', calls, 1);
      eq('atomicWrite: 非重试失败后 tmp/ 被清理', tmpFiles(root), []);
    } finally { fsp.rename = realRename; }
  }
  {
    const realRename = fsp.rename;
    let calls = 0;
    fsp.rename = async function () {
      calls++;
      const e = new Error('EBUSY: resource busy or locked, rename'); e.code = 'EBUSY'; throw e;
    };
    try {
      await rejects('atomicWrite: EPERM 重试耗尽后抛中文错',
        () => atomicWrite(root, 'settings/retry-fail.json', { a: 1 }), /原子写入失败/);
      eq('atomicWrite: 重试耗尽共尝试 5 次（1+4）', calls, 5);
      eq('atomicWrite: 重试耗尽后 tmp/ 被清理', tmpFiles(root), []);
      eq('atomicWrite: 重试耗尽后目标不存在', fs.existsSync(path.join(root, 'settings', 'retry-fail.json')), false);
    } finally { fsp.rename = realRename; }
  }

  /* 非法路径在写之前就被拦住，不会在根外产生任何文件 */
  await rejects('atomicWrite: 拒绝越界路径', () => atomicWrite(root, '../escape.json', { a: 1 }), /\.\.|不允许|绝对/);
  eq('atomicWrite: 越界路径没有在根外落盘', fs.existsSync(path.join(base, 'escape.json')), false);
  eq('atomicWrite: 非法路径不产生临时文件', tmpFiles(root), []);

  /* 新根目录：即使调用方忘了先 ensureDataDir，也不该写进没有骨架的半成品目录 */
  const freshRoot = path.join(base, 'fresh-data');
  const freshTarget = await atomicWrite(freshRoot, 'settings/shell.json', { a: 1 });
  ok('atomicWrite: 未先 ensureDataDir 也能补齐目录骨架',
    fs.existsSync(path.join(freshRoot, 'manifest.json')) && isDir(path.join(freshRoot, 'tmp')) && isDir(path.join(freshRoot, 'backups')));
  eq('atomicWrite: 新根目录写入内容正确', JSON.parse(fs.readFileSync(freshTarget, 'utf8')), { a: 1 });

  /* ── 6. readJson：三态 + 细节 ── */
  const manifestOnDisk = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  eq('readJson: 正常读取对象', await readJson(root, 'manifest.json', null), manifestOnDisk);
  const fallback = { missing: true, 中文: '默认值' };
  eq('readJson: 文件不存在返回 fallback', await readJson(root, 'settings/not-there.json', fallback), fallback);
  ok('readJson: 不存在时返回的是同一个 fallback 引用',
    (await readJson(root, 'settings/not-there.json', fallback)) === fallback);

  fs.writeFileSync(path.join(root, 'settings', 'bad.json'), '{ oops');
  await rejects('readJson: 损坏 JSON 抛中文错（不静默 fallback）',
    () => readJson(root, 'settings/bad.json', fallback), /损坏|解析/);

  fs.writeFileSync(path.join(root, 'settings', 'bom.json'), '\uFEFF{"bom": true}');
  eq('readJson: 兼容记事本 UTF-8 BOM', await readJson(root, 'settings/bom.json', null), { bom: true });

  fs.writeFileSync(path.join(root, 'settings', 'null.json'), 'null');
  eq('readJson: 文件内容是 JSON null 时返回 null 而不是 fallback',
    await readJson(root, 'settings/null.json', fallback), null);

  await rejects('readJson: 拒绝越界路径', () => readJson(root, '../manifest.json', null), /\.\.|绝对|越界|不允许/);
  await rejects('readJson: 根目录不存在时抛中文错',
    () => readJson(path.join(base, 'ghost-root'), 'a.json', null), /根目录不存在/);
} catch (err) {
  fail++;
  console.log(`FAIL[未捕获异常] ${(err && err.stack) || err}`);
} finally {
  /* 临时目录必须清掉：测试不能把垃圾留在系统 temp，更不能碰项目根的真实 data/ */
  await fsp.rm(base, { recursive: true, force: true });
}
ok('测试临时目录已清理', !fs.existsSync(base));

console.log(`\n${pass} 通过，${fail} 失败${skipped ? `，${skipped} 跳过` : ''}`);
process.exit(fail ? 1 : 0);
