/* 阶段 2 · 任务 2.4 测试：模块备份脱敏 + 随手记设置随备份导出/导入
   ────────────────────────────────────────────────────────────────
   用 node:module 的 registerHooks 只替换叶子依赖（storage / noteStore / ui.download），
   真实运行 backupProvider.buildPayload/export、notesBackup.export/import/importObject、
   真实 librarySettings / notesSettings（localStorage 用内存替身）。

   覆盖：
     · 服务端 dataSecrets.js 与浏览器 lib/secrets.js 脱敏规则一致
     · 图书馆备份默认剔除 chat.apiKey 与 webSearch.tavilyKey；includeSecrets:true 才保留
     · 导出的 zip 信封 payload.settings 确实不含明文密钥（走真实 export() + 真实 readZip）
     · 随手记备份：统一信封（module/moduleVersion/schemaVersion/exportedAt/payload）
     · 随手记备份导出带 mw.module.notes 设置；导入到「空设置」环境能还原
     · 旧格式 __app='my-workbench-notes' 仍可导入；其它模块的备份仍被拒

   运行：node tools/backupRedaction.test.mjs */

import { registerHooks, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataSecrets = require(path.join(WORK, 'dataSecrets.js'));

/* 项目 package.json 无 "type":"module"（Electron 主进程需要 CJS），动态 import .js 里的 ESM
   会打 MODULE_TYPELESS_PACKAGE_JSON 警告——预期噪声，静音（其它 warning 照常）。 */
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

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

/* ---------- 叶子依赖替身 ---------- */

const MOCK_UI = `
export const downloads = [];
export function download(name, content, mime) { downloads.push({ name, content, mime }); }
export const esc = s => String(s == null ? '' : s);
`;
const MOCK_STORAGE = `
const fx = () => globalThis.__MW_BR;
export const storage = {
  async summaryStats() { return { books: 1, annotations: 0, bookmarks: 0, cards: 0 }; },
  async exportAll() {
    return { __app: 'my-workbench', version: 1, exportedAt: '2026-12-24T00:00:00.000Z',
      tables: { books: [{ id: 'b1', title: '书', file: 'books/b1.epub' }], chunks: [], annotations: [], bookmarks: [], sessions: [], skills: [], cards: [], reviewLogs: [], studySessions: [], meta: [] } };
  },
  async importAll(data) { fx().imported = data; return true; }
};
`;
const MOCK_NOTESTORE = `
const fx = () => globalThis.__MW_BR;
export const noteStore = {
  async summaryCounts() { return { total: fx().noteRows.length, pinned: 0, trash: 0, updatedAt: null }; },
  async listNotes() { return fx().noteRows; },
  async importJSON(text) {
    const obj = JSON.parse(text);
    if (!obj || obj.__app !== 'my-workbench-notes' || !Array.isArray(obj.notes)) throw new Error('not notes');
    fx().lastImported = obj.notes;
    for (const r of obj.notes) { if (!fx().noteRows.some(x => x.id === r.id)) fx().noteRows.push(r); }
    return obj.notes.length;
  }
};
`;
const MOCKS = new Map([
  ['assets/js/lib/ui.js', MOCK_UI],
  ['assets/js/lib/storage.js', MOCK_STORAGE],
  ['assets/js/lib/noteStore.js', MOCK_NOTESTORE]
].map(([rel, src]) => [path.resolve(WORK, rel).toLowerCase(), src]));

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) {
      let p;
      try { p = fileURLToPath(url).toLowerCase(); } catch { /* ignore */ }
      if (p && MOCKS.has(p)) return { format: 'module', source: MOCKS.get(p), shortCircuit: true };
    }
    return nextLoad(url, context);
  }
});

/* localStorage 内存替身（真实 settingsStore 用它读写） */
const mem = new Map();
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: k => { mem.delete(k); }
};
globalThis.window = { dispatchEvent: () => true };
if (typeof globalThis.CustomEvent !== 'function') globalThis.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

globalThis.__MW_BR = {
  noteRows: [
    { id: 'n1', title: '第一条', content: '内容1', tags: [], createdAt: '2026-12-23T10:00:00.000Z', updatedAt: '2026-12-23T10:00:00.000Z' },
    { id: 'n2', title: '第二条', content: '内容2', tags: [], createdAt: '2026-12-23T11:00:00.000Z', updatedAt: '2026-12-23T11:00:00.000Z' }
  ]
};

const importRel = rel => import(pathToFileURL(path.join(WORK, rel)).href);

try {
  const uiMock = await importRel('assets/js/lib/ui.js');
  const { librarySettings } = await importRel('assets/js/views/library/settings.js');
  const { notesSettings } = await importRel('assets/js/views/notes/settings.js');
  const { backupProvider } = await importRel('assets/js/lib/backupProvider.js');
  const { notesBackup } = await importRel('assets/js/views/notes/backup.js');
  const { readZip } = await importRel('assets/js/lib/moduleBackup.js');

  /* ── 1. 脱敏规则两端一致 ── */
  console.log('\n[1] 脱敏规则（CJS 服务端 vs ESM 浏览器）');
  const esmSecrets = await importRel('assets/js/lib/secrets.js');
  const sample = {
    chat: { apiKey: 'sk-1', model: 'm', baseUrl: 'http://x' },
    webSearch: { tavilyKey: 'tv-1', enabled: true },
    layout: { fs: 17, apiKeyHint: 'not-a-secret-key-name' },
    nested: { list: [{ secret: 's', accessToken: 't', password: 'p', passwordHint: 'keep', keyPoints: ['k'] }] }
  };
  const cjs = dataSecrets.redactSecretsWithReport(sample);
  const esm = esmSecrets.redactSecretsWithReport(sample);
  eq('两端脱敏结果一致', esm, cjs);
  eq('脱敏：chat.apiKey 清空', cjs.value.chat.apiKey, '');
  eq('脱敏：webSearch.tavilyKey 清空', cjs.value.webSearch.tavilyKey, '');
  eq('脱敏：非敏感字段保留', cjs.value.chat.model, 'm');
  eq('脱敏：近似名不误伤（apiKeyHint / passwordHint / keyPoints）', [cjs.value.layout.apiKeyHint, cjs.value.nested.list[0].passwordHint, cjs.value.nested.list[0].keyPoints], ['not-a-secret-key-name', 'keep', ['k']]);
  ok('脱敏报告列出字段路径', cjs.redacted.includes('chat.apiKey') && cjs.redacted.includes('webSearch.tavilyKey') && cjs.redacted.includes('nested.list[0].accessToken'), JSON.stringify(cjs.redacted));
  eq('原对象未被修改', sample.chat.apiKey, 'sk-1');

  /* ── 2. 图书馆备份：默认脱敏 / 显式包含 ── */
  console.log('\n[2] 图书馆模块备份脱敏');
  librarySettings.replace({
    chat: { apiKey: 'sk-REAL-KEY', model: 'gpt-x', baseUrl: 'http://localhost:1234/v1' },
    webSearch: { enabled: true, tavilyKey: 'tv-REAL-KEY', count: 5 },
    layout: { fs: 19 }
  });
  const payloadDefault = await backupProvider.buildPayload();
  eq('默认 buildPayload：apiKey 清空', payloadDefault.settings.chat.apiKey, '');
  eq('默认 buildPayload：tavilyKey 清空', payloadDefault.settings.webSearch.tavilyKey, '');
  eq('默认 buildPayload：模型名等非敏感项保留', [payloadDefault.settings.chat.model, payloadDefault.settings.layout.fs, payloadDefault.settings.webSearch.enabled], ['gpt-x', 19, true]);
  ok('默认 buildPayload：payload 不含明文密钥', !JSON.stringify(payloadDefault).includes('sk-REAL-KEY') && !JSON.stringify(payloadDefault).includes('tv-REAL-KEY'));

  const payloadSecret = await backupProvider.buildPayload({ includeSecrets: true });
  eq('includeSecrets:true buildPayload：apiKey 保留', payloadSecret.settings.chat.apiKey, 'sk-REAL-KEY');
  eq('includeSecrets:true buildPayload：tavilyKey 保留', payloadSecret.settings.webSearch.tavilyKey, 'tv-REAL-KEY');

  const dlBefore = uiMock.downloads.length;
  const rDefault = await backupProvider.export();
  ok('export() 默认返回 includeSecrets:false', rDefault.includeSecrets === false);
  const dl = uiMock.downloads[uiMock.downloads.length - 1];
  ok('export() 触发 zip 下载', uiMock.downloads.length === dlBefore + 1 && dl.mime === 'application/zip');
  {
    const ab = await dl.content.arrayBuffer();
    /* moduleBackup.readZip 是「单文件 zip」读取器：直接返回 backup.json 的字节 */
    const innerText = new TextDecoder().decode(readZip(ab));
    const lib = JSON.parse(innerText);
    eq('导出 zip 信封 module=library', lib.module, 'library');
    eq('导出 zip 的 settings.chat.apiKey 为空', lib.payload.settings.chat.apiKey, '');
    eq('导出 zip 的 settings.webSearch.tavilyKey 为空', lib.payload.settings.webSearch.tavilyKey, '');
    ok('导出 zip 全文不含明文密钥', !innerText.includes('sk-REAL-KEY') && !innerText.includes('tv-REAL-KEY'));
    eq('导出 zip 保留非敏感设置', lib.payload.settings.layout.fs, 19);
  }
  {
    const rSecret = await backupProvider.export({ includeSecrets: true });
    ok('includeSecrets:true export() 标记 includeSecrets', rSecret.includeSecrets === true);
    const dl2 = uiMock.downloads[uiMock.downloads.length - 1];
    const ab2 = await dl2.content.arrayBuffer();
    const lib = JSON.parse(new TextDecoder().decode(readZip(ab2)));
    eq('includeSecrets:true 导出：apiKey 写入备份', lib.payload.settings.chat.apiKey, 'sk-REAL-KEY');
    eq('includeSecrets:true 导出：tavilyKey 写入备份', lib.payload.settings.webSearch.tavilyKey, 'tv-REAL-KEY');
  }

  /* ── 3. 随手记备份：统一信封 + 设置导出/导入 ── */
  console.log('\n[3] 随手记备份：mw.module.notes 设置随备份导出/导入');
  notesSettings.replace({ wallColumns: 6, viewMode: 'list' });
  const np = await notesBackup.buildPayload();
  eq('notes buildPayload：带 notes 与 settings', [np.notes.length, np.settings.wallColumns, np.settings.viewMode], [2, 6, 'list']);
  const nr = await notesBackup.export();
  eq('notes export 返回数量', nr.notes, 2);
  ok('notes 文件名符合「随手记-v版本-时间.json」', /^随手记-v\d+\.\d+\.\d+-\d{8}-\d{4}\.json$/.test(nr.fileName), nr.fileName);
  const ndl = uiMock.downloads[uiMock.downloads.length - 1];
  ok('notes 导出为 JSON 下载', ndl.mime.includes('application/json') && typeof ndl.content === 'string');
  const env = JSON.parse(ndl.content);
  eq('notes 信封字段齐全', [env.__app, env.module, env.moduleVersion, env.schemaVersion, typeof env.exportedAt], ['my-workbench', 'notes', '1.0.0', 1, 'string']);
  eq('notes 信封 payload.settings 含列数/视图', [env.payload.settings.wallColumns, env.payload.settings.viewMode], [6, 'list']);
  eq('notes 信封 payload.notes 是数组', Array.isArray(env.payload.notes), true);

  /* 模拟「换机 / 清缓存」：设置回到默认，便签清空 → 用备份导入 */
  notesSettings.clear();
  eq('清空后 notes 设置回到默认', [notesSettings.get().wallColumns, notesSettings.get().viewMode], [4, 'wall']);
  globalThis.__MW_BR.noteRows = [];
  const fileObj = (name, text) => ({ name, text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
  const imported = await notesBackup.import(fileObj(nr.fileName, ndl.content));
  eq('notes 导入：恢复 2 条便签', imported.notes, 2);
  eq('notes 导入：settings 标记为已恢复', imported.settings, true);
  eq('notes 导入：mw.module.notes 设置还原（列数 6 / 列表视图）', [notesSettings.get().wallColumns, notesSettings.get().viewMode], [6, 'list']);
  eq('notes 导入：localStorage 里的设置也写回了', JSON.parse(globalThis.localStorage.getItem('mw.module.notes')).wallColumns, 6);
  eq('notes 导入：便签数据已写入（经 noteStore.importJSON 归一化通道）', globalThis.__MW_BR.noteRows.map(n => n.id).sort(), ['n1', 'n2']);

  /* 旧格式兼容：__app='my-workbench-notes'，没有 settings → 只导入便签，不改设置 */
  notesSettings.replace({ wallColumns: 5, viewMode: 'wall' });
  globalThis.__MW_BR.noteRows = [];
  const legacy = JSON.stringify({ __app: 'my-workbench-notes', version: 1, exportedAt: '2026-12-20T00:00:00.000Z', notes: [{ id: 'old-1', title: '旧格式便签', content: '旧', tags: [] }] });
  const impLegacy = await notesBackup.import(fileObj('随手记备份-2026-12-20.json', legacy));
  eq('旧格式随手记备份仍可导入：便签数', impLegacy.notes, 1);
  eq('旧格式没有 settings → 不改当前设置', [impLegacy.settings, notesSettings.get().wallColumns], [false, 5]);
  eq('旧格式便签已导入', globalThis.__MW_BR.noteRows.map(n => n.id), ['old-1']);

  /* 其它模块的备份被拒绝 */
  let wrongErr = null;
  const tasksEnv = JSON.stringify({ __app: 'my-workbench', module: 'tasks', moduleVersion: '0.1.0', schemaVersion: 1, exportedAt: new Date().toISOString(), payload: { tasks: [] } });
  try { await notesBackup.import(fileObj('任务管理-v0.1.0-20261224-1200.json', tasksEnv)); } catch (e) { wrongErr = e; }
  ok('其它模块的备份导入随手记被拒绝', !!wrongErr && /属于/.test(wrongErr.message), wrongErr && wrongErr.message);
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
