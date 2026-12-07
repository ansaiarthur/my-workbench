/* 探针 70：备份下沉（P0-3）
   ────────────────────────────────────────────────────────────────
   ① 全局侧栏「备份与导出」必须消失
   ② 图书馆设置里出现「备份与恢复」，且说明只备份图书馆
   ③ 文件名规则：模块名-v模块版本-YYYYMMDD-HHmm.扩展名
   ④ 备份外壳带 module / moduleVersion / schemaVersion
   ⑤ 跨模块导入必须被拒绝（随手记备份不能导进图书馆） */
import { backupFileName, buildBackupEnvelope, readBackupFile } from '../../assets/js/lib/moduleBackup.js';
import { backupProvider } from '../../assets/js/lib/backupProvider.js';
import libraryManifest from '../../assets/js/views/library/manifest.js';
import notesManifest from '../../assets/js/views/notes/manifest.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  await wait(1600);

  /* ① 全局备份按钮已移除 */
  check('global-backup-removed', !document.getElementById('backupBtn'), !!document.getElementById('backupBtn'));

  /* ② 图书馆设置里有备份卡片 */
  location.hash = '#/library';
  await wait(1200);
  const tab = $('[data-tab="settings"]');
  check('library-settings-tab', !!tab);
  tab?.click();
  await wait(600);
  check('library-backup-export-btn', !!$('[data-act="bk-export"]'));
  check('library-backup-import-btn', !!$('[data-act="bk-import"]'));
  const cardText = $('[data-act="bk-export"]')?.closest('.card')?.textContent || '';
  check('library-backup-card-scope', /图书馆/.test(cardText) && /不包含随手记/.test(cardText), cardText.slice(0, 60));

  /* ③ 文件名规则 */
  const when = new Date(2026, 11, 7, 17, 21);   // 2026-12-07 17:21
  check('filename-library', backupFileName(libraryManifest, 'zip', when) === '图书馆-v1.0.0-20261207-1721.zip',
    backupFileName(libraryManifest, 'zip', when));
  check('filename-notes-json', backupFileName(notesManifest, 'json', when) === '随手记-v1.0.0-20261207-1721.json',
    backupFileName(notesManifest, 'json', when));

  /* ④ 备份外壳字段 */
  const env = buildBackupEnvelope({ manifest: libraryManifest, payload: { x: 1 }, when });
  check('envelope-app', env.__app === 'my-workbench', env.__app);
  check('envelope-module', env.module === 'library', env.module);
  check('envelope-module-version', env.moduleVersion === '1.0.0', env.moduleVersion);
  check('envelope-schema-version', env.schemaVersion === 2, env.schemaVersion);
  check('envelope-exported-at', typeof env.exportedAt === 'string' && env.exportedAt.length > 10, env.exportedAt);

  /* ⑤ 跨模块导入被拒绝 */
  const wrong = new File([JSON.stringify({ __app: 'my-workbench', module: 'notes', payload: {} })], 'x.json', { type: 'application/json' });
  let rejected = false, msg = '';
  try { await readBackupFile(wrong, libraryManifest); } catch (e) { rejected = true; msg = e.message; }
  check('cross-module-rejected', rejected, msg);
  check('cross-module-message', /随手记/.test(msg), msg);

  /* 图书馆自己的备份能被识别 */
  const right = new File([JSON.stringify({ __app: 'my-workbench', module: 'library', payload: { tables: {} } })], 'y.json', { type: 'application/json' });
  const obj = await readBackupFile(right, libraryManifest);
  check('own-module-accepted', obj.module === 'library', obj.module);

  /* ⑥ buildPayload 真的含 tables 与 settings（不下载，直接验证内容） */
  const payload = await backupProvider.buildPayload();
  check('payload-tables', !!payload.tables && typeof payload.tables === 'object', Object.keys(payload.tables || {}).length);
  check('payload-settings', !!payload.settings && 'layout' in payload.settings, Object.keys(payload.settings || {}).length);
  check('payload-no-vector', (payload.tables.chunks || []).every(c => !('vector' in c)), (payload.tables.chunks || []).length);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
