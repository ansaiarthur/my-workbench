#!/usr/bin/env node
/* 模块契约最小校验（阶段 0 · 任务 0.3）
   ────────────────────────────────────────────────────────────────
   用一条零依赖命令守住三件事，任何一条不满足就退出码 1：

     1. manifest 必备字段完整（图书馆 / 随手记 / 任务管理 + 首页），
        且 shell/registry.js 注册表与 manifest 清单一致。
     2. data.summary() 返回「首页通用卡片契约」：
          { primary: { label, value }, secondary: string, updatedAt: null | ISO 字符串 }
        空数据与非空数据各跑一次，都必须成立。
     3. 各模块 backup.export() 真正产出的备份信封含：
          __app / module / moduleVersion / schemaVersion / exportedAt / payload

   怎么做到不靠浏览器也能测真实代码：
     · manifest 与 data.js 是纯 ESM，Node 可直接 import；
     · data.js / backup 模块只依赖「存储门面」与 ui.download，
       用 node:module 的 registerHooks 把这几个叶子模块换成测试替身，
       其余代码（buildPayload、buildBackupEnvelope、makeZip、真实 export()）全部真跑；
     · 用 mock 的 download() 截获导出的 zip Blob，再用真实的 readZip() 解开、断言信封字段。
   这样检查的是真实导出链路，而不是正则扫源码的「看起来像」。

   已知缺口（阶段 0 基线，阶段 2 关闭）：
     · 随手记尚无统一备份门面：noteStore.exportAll('json') 仍是旧格式
       { __app:'my-workbench-notes', version:1, exportedAt, notes }，
       缺 module / moduleVersion / schemaVersion，也不含设置。
       这里记为 WARN（不算失败），阶段 2 接入 notesBackup 后改为强校验。

   用法：node tools/check-module-contracts.mjs [--verbose] */

import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERBOSE = process.argv.includes('--verbose');

/* 项目 package.json 没有 "type":"module"（为了 Electron 主进程用 CommonJS），
   动态 import .js 里的 ESM 时 Node 会打 MODULE_TYPELESS_PACKAGE_JSON 警告。
   这是预期噪声，不属于契约检查的失败项，这里静音它（其它 warning 照常打印）。 */
process.removeAllListeners('warning');
process.on('warning', w => {
  if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
  console.warn(w);
});

let passed = 0, failed = 0, warned = 0;
const failures = [];
const warnings = [];

function check(name, cond, detail) {
  if (cond) { passed++; if (VERBOSE) console.log('  ✓ ' + name); }
  else { failed++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
  return !!cond;
}
function warn(name, detail) {
  warned++;
  warnings.push(name + (detail ? ' — ' + detail : ''));
  console.log('  ⚠ ' + name + (detail ? ' — ' + detail : ''));
}

/* ---------- 存储边界替身（只替换叶子模块，其余真跑） ---------- */

const MOCK_UI = `
export const downloads = [];
export function download(name, content, mime) { downloads.push({ name, content, mime }); }
export const esc = s => String(s == null ? '' : s);
`;

const MOCK_STORAGE = `
const fx = () => globalThis.__MW_CONTRACT_FIXTURES;
export const storage = {
  async summaryStats() {
    const f = fx().library;
    return { books: f.books, annotations: f.annotations, bookmarks: f.bookmarks, cards: f.cards };
  },
  async exportAll() {
    const f = fx().library;
    return {
      __app: 'my-workbench', version: 1, exportedAt: '2026-12-24T00:00:00.000Z',
      tables: {
        books: f.bookRows.map(b => ({ id: b.id, title: b.title, file: b.file })),
        annotations: [], bookmarks: [], sessions: [], skills: [], cards: [], reviewLogs: [], studySessions: [], meta: [],
        chunks: [{ id: 'c1', bookId: 'b1', text: 'hello', vector: [0.1, 0.2] }]
      }
    };
  },
  async importAll() { return true; }
};
`;

const MOCK_NOTESTORE = `
const fx = () => globalThis.__MW_CONTRACT_FIXTURES;
export const noteStore = {
  async summaryCounts() { return fx().notes; },
  async listNotes() { return fx().noteRows; },
  async exportAll(format = 'md') {
    const f = fx();
    if (format === 'json') {
      return { fileName: '随手记备份.json', mime: 'application/json', content: JSON.stringify({ __app: 'my-workbench-notes', version: 1, exportedAt: '2026-12-24T00:00:00.000Z', notes: f.noteRows }) };
    }
    return { fileName: '随手记备份.md', mime: 'text/markdown', content: '# x' };
  },
  async importJSON() { return 0; }
};
`;

const MOCK_TASKSTORE = `
const fx = () => globalThis.__MW_CONTRACT_FIXTURES;
export const taskStore = {
  async summaryCounts() { return fx().tasks; },
  async listTasks() { return fx().taskRows; },
  async replaceAll(rows) { fx().taskRows = rows; return rows.length; }
};
`;

const MOCKS = new Map([
  ['assets/js/lib/ui.js', MOCK_UI],
  ['assets/js/lib/storage.js', MOCK_STORAGE],
  ['assets/js/lib/noteStore.js', MOCK_NOTESTORE],
  ['assets/js/views/tasks/taskStore.js', MOCK_TASKSTORE]
].map(([rel, src]) => [path.resolve(ROOT, rel).toLowerCase(), src]));

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) {
      let p;
      try { p = fileURLToPath(url).toLowerCase(); } catch { /* 非本地文件交给默认加载器 */ }
      if (p && MOCKS.has(p)) {
        return { format: 'module', source: MOCKS.get(p), shortCircuit: true };
      }
    }
    return nextLoad(url, context);
  }
});

/* localStorage 最小替身：settingsStore 只用到 getItem/setItem/removeItem */
const mem = new Map();
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: k => { mem.delete(k); }
};

globalThis.__MW_CONTRACT_FIXTURES = {
  library: {
    books: 3, annotations: 5, bookmarks: 2, cards: 4,
    bookRows: [{ id: 'b1', title: '示例书', file: new Blob(['epub-bytes']) }]
  },
  notes: { total: 6, pinned: 1, trash: 2, updatedAt: '2026-12-23T10:00:00.000Z' },
  tasks: { pending: 2, dueToday: 1, done: 3, updatedAt: null },
  noteRows: [{ id: 'n1', title: 't', content: 'c', tags: [], createdAt: '2026-12-23T10:00:00.000Z', updatedAt: '2026-12-23T10:00:00.000Z' }],
  taskRows: [{ id: 't1', title: '任务', done: false }]
};

const importRel = rel => import(pathToFileURL(path.join(ROOT, rel)).href);

/* ---------- 1. manifest 契约 ---------- */

const BUSINESS = ['library', 'notes', 'tasks'];
const ALL = ['home', ...BUSINESS];
const REQUIRED_MANIFEST_FIELDS = {
  key: v => typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v),
  title: v => typeof v === 'string' && v.trim().length > 0,
  sub: v => typeof v === 'string' && v.trim().length > 0,
  icon: v => typeof v === 'string' && v.length > 0,
  version: v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v),
  schemaVersion: v => Number.isInteger(v) && v >= 1,
  group: v => typeof v === 'string',
  order: v => Number.isFinite(v),
  status: v => ['ready', 'planned'].includes(v)
};

console.log('\n[1] manifest 必备字段');
const manifests = {};
for (const m of ALL) {
  const mod = await importRel(`assets/js/views/${m}/manifest.js`);
  const man = mod.default;
  manifests[m] = man;
  for (const [field, valid] of Object.entries(REQUIRED_MANIFEST_FIELDS)) {
    check(`${m}.manifest.${field}`, valid(man && man[field]), `实际 ${JSON.stringify(man && man[field])}`);
  }
  check(`${m}.manifest.key 与目录一致`, man && man.key === m, `实际 ${man && man.key}`);
  for (const b of ['hideTopbarTitle', 'globalSearch']) {
    if (man && man[b] !== undefined) check(`${m}.manifest.${b} 为布尔`, typeof man[b] === 'boolean');
  }
  /* 阶段 9：模块 CSS 声明（shell/registry.js 的 loadModule 按它按需加载） */
  check(`${m}.manifest.styles 为字符串数组`, !!man && Array.isArray(man.styles) && man.styles.every(s => typeof s === 'string'));
  if (man && man.tabStyles !== undefined) {
    check(`${m}.manifest.tabStyles 的每个值都是字符串数组`,
      !!man.tabStyles && typeof man.tabStyles === 'object' && Object.values(man.tabStyles).every(v => Array.isArray(v) && v.every(s => typeof s === 'string')));
  }
}

console.log('\n[2] 注册表与 manifest 一致');
const registry = await importRel('assets/js/shell/registry.js');
const entries = registry.modules();
const regKeys = entries.map(e => e.manifest.key);
check('registry.modules() 覆盖全部模块', ALL.every(k => regKeys.includes(k)), `实际 ${regKeys.join(',')}`);
check('registry 无未声明的模块', regKeys.every(k => ALL.includes(k)), `实际 ${regKeys.join(',')}`);
for (const e of entries) {
  const man = e.manifest;
  check(`registry.${man.key} 与 manifest.js 同源`, manifests[man.key] === man);
}
const orders = entries.map(e => e.manifest.order);
check('registry.modules() 按 order 升序', orders.every((v, i) => i === 0 || orders[i - 1] <= v), `实际 ${orders.join(',')}`);
for (const e of entries) {
  check(`registry.${e.manifest.key}.load 是函数`, typeof e.load === 'function');
}

/* ---------- 2. data.summary() 契约 ---------- */

console.log('\n[3] data.summary() 首页通用卡片契约');
function validSummary(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return '不是对象';
  const keys = Object.keys(s).sort().join(',');
  if (keys !== 'primary,secondary,updatedAt') return `顶层字段应为 primary/secondary/updatedAt，实际 ${keys}`;
  if (!s.primary || typeof s.primary !== 'object') return 'primary 不是对象';
  const pk = Object.keys(s.primary).sort().join(',');
  if (pk !== 'label,value') return `primary 字段应为 label/value，实际 ${pk}`;
  if (typeof s.primary.label !== 'string' || !s.primary.label.trim()) return 'primary.label 必须是非空字符串';
  if (!(typeof s.primary.value === 'string' ? s.primary.value.trim() : typeof s.primary.value === 'number')) return 'primary.value 必须是非空字符串或数字';
  if (typeof s.secondary !== 'string') return 'secondary 必须是字符串';
  if (s.updatedAt !== null && (typeof s.updatedAt !== 'string' || !Number.isFinite(Date.parse(s.updatedAt)))) return 'updatedAt 必须是 null 或可解析的时间字符串';
  return '';
}
const sampleFixture = JSON.parse(JSON.stringify(globalThis.__MW_CONTRACT_FIXTURES));
const emptyFixture = {
  library: { books: 0, annotations: 0, bookmarks: 0, cards: 0, bookRows: [] },
  notes: { total: 0, pinned: 0, trash: 0, updatedAt: null },
  tasks: { pending: 0, dueToday: 0, done: 0, updatedAt: null },
  noteRows: [], taskRows: []
};
for (const m of BUSINESS) {
  const mod = await importRel(`assets/js/views/${m}/data.js`);
  check(`${m}.data.summary 是函数`, mod.data && typeof mod.data.summary === 'function');
  for (const [label, fx] of [['有数据', sampleFixture], ['空数据', emptyFixture]]) {
    globalThis.__MW_CONTRACT_FIXTURES = { ...fx };
    const s = await mod.data.summary();
    const err = validSummary(s);
    check(`${m}.data.summary()（${label}）符合契约`, !err, err || JSON.stringify(s));
    if (!err && VERBOSE) console.log(`    ${label}: ${s.primary.label}=${s.primary.value} | ${s.secondary}`);
  }
}
globalThis.__MW_CONTRACT_FIXTURES = sampleFixture;

/* ---------- 3. backup.export() 信封契约 ---------- */

console.log('\n[4] backup.export() 信封字段');
const uiMock = await importRel('assets/js/lib/ui.js');   // 被 hook 替换成替身：只含 downloads + download
const { readZip } = await importRel('assets/js/lib/moduleBackup.js');

async function readEnvelopeFromDownload(dl) {
  /* zip 备份：download 收到 Blob；JSON 备份（随手记）：download 收到字符串 */
  const bytes = typeof dl.content === 'string'
    ? new TextEncoder().encode(dl.content)
    : new Uint8Array(await dl.content.arrayBuffer());
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  /* zip 备份里是一个 backup.json 条目；直接走真实的 readZip 解开 */
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const inner = isZip ? readZip(ab) : bytes;
  return JSON.parse(new TextDecoder().decode(inner));
}
function checkEnvelope(label, env, manifest) {
  check(`${label}.__app === 'my-workbench'`, env.__app === 'my-workbench', `实际 ${env.__app}`);
  check(`${label}.module === '${manifest.key}'`, env.module === manifest.key, `实际 ${env.module}`);
  check(`${label}.moduleVersion === manifest.version`, env.moduleVersion === manifest.version, `实际 ${env.moduleVersion}`);
  check(`${label}.schemaVersion 为正整数`, Number.isInteger(env.schemaVersion) && env.schemaVersion >= 1, `实际 ${env.schemaVersion}`);
  check(`${label}.exportedAt 为 ISO 时间`, typeof env.exportedAt === 'string' && Number.isFinite(Date.parse(env.exportedAt)), `实际 ${env.exportedAt}`);
  check(`${label}.payload 为对象`, !!env.payload && typeof env.payload === 'object');
}

/* 图书馆：真实 backupProvider.export() */
{
  const before = uiMock.downloads.length;
  const { backupProvider } = await importRel('assets/js/lib/backupProvider.js');
  const r = await backupProvider.export();
  check('library.backup.export() 返回 books/bytes/fileName', Number.isInteger(r.books) && Number.isFinite(r.bytes) && typeof r.fileName === 'string', JSON.stringify(r));
  check('library.backup.export() 触发下载', uiMock.downloads.length === before + 1);
  const dl = uiMock.downloads[uiMock.downloads.length - 1];
  check('library 备份文件名符合「标题-v版本-时间.zip」', /^图书馆-v\d+\.\d+\.\d+-\d{8}-\d{4}\.zip$/.test(dl.name), dl.name);
  const env = await readEnvelopeFromDownload(dl);
  checkEnvelope('library', env, manifests.library);
  check('library.payload.tables 存在', env.payload && env.payload.tables && typeof env.payload.tables === 'object');
  check('library.payload.settings 存在', env.payload && env.payload.settings && typeof env.payload.settings === 'object');
}

/* 任务管理：真实 taskBackup.export() */
{
  const before = uiMock.downloads.length;
  const { taskBackup } = await importRel('assets/js/views/tasks/backup.js');
  const r = await taskBackup.export();
  check('tasks.backup.export() 返回 tasks/bytes/fileName', Number.isInteger(r.tasks) && Number.isFinite(r.bytes) && typeof r.fileName === 'string', JSON.stringify(r));
  check('tasks.backup.export() 触发下载', uiMock.downloads.length === before + 1);
  const dl = uiMock.downloads[uiMock.downloads.length - 1];
  check('tasks 备份文件名符合「标题-v版本-时间.zip」', /^任务管理-v\d+\.\d+\.\d+-\d{8}-\d{4}\.zip$/.test(dl.name), dl.name);
  const env = await readEnvelopeFromDownload(dl);
  checkEnvelope('tasks', env, manifests.tasks);
  check('tasks.payload.tasks 是数组', Array.isArray(env.payload && env.payload.tasks));
  check('tasks.payload.settings 存在', env.payload && env.payload.settings && typeof env.payload.settings === 'object');
}

/* 随手记：阶段 2 任务 2.4 起接入统一信封（notesBackup），这里改为强校验 */
{
  const before = uiMock.downloads.length;
  const { notesBackup } = await importRel('assets/js/views/notes/backup.js');
  const r = await notesBackup.export();
  check('notes.backup.export() 返回 notes/bytes/fileName', Number.isInteger(r.notes) && Number.isFinite(r.bytes) && typeof r.fileName === 'string', JSON.stringify(r));
  check('notes.backup.export() 触发下载', uiMock.downloads.length === before + 1);
  const dl = uiMock.downloads[uiMock.downloads.length - 1];
  check('notes 备份文件名符合「标题-v版本-时间.json」', /^随手记-v\d+\.\d+\.\d+-\d{8}-\d{4}\.json$/.test(dl.name), dl.name);
  const env = await readEnvelopeFromDownload(dl);
  checkEnvelope('notes', env, manifests.notes);
  check('notes.payload.notes 是数组', Array.isArray(env.payload && env.payload.notes));
  check('notes.payload.settings 存在（含 mw.module.notes 设置）', env.payload && env.payload.settings && typeof env.payload.settings === 'object');
  check('notes.payload.settings 带 wallColumns / viewMode', env.payload && env.payload.settings && typeof env.payload.settings.wallColumns === 'number' && typeof env.payload.settings.viewMode === 'string');
}

/* ---------- 汇总 ---------- */

console.log('\n══════════════════════════════════════════════════════');
console.log(`模块契约：${passed} 通过 / ${failed} 失败 / ${warned} 已知缺口`);
if (failures.length) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
}
console.log(failed ? '结果：FAIL' : '结果：PASS');
process.exitCode = failed ? 1 : 0;
