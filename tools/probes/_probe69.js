/* 探针 69：设置分层与旧数据迁移（P0-2）
   ────────────────────────────────────────────────────────────────
   验证：
   ① 旧的单 key `mw.settings` 能拆成 mw.shell / mw.module.library / mw.module.notes
   ② 拆分后的值与原值一致（不能丢设置）
   ③ 旧 key 保留（可回滚）
   ④ 迁移幂等（重复调用不覆盖新值）
   ⑤ 三个 store 互相隔离：写一个不会动另一个
   ⑥ 兼容门面 `settings` 仍按旧形状可读可写，且按 key 路由到正确的 store */
import { settings, shellSettings, librarySettings, notesSettings, runSettingsMigration } from '../../assets/js/lib/settings.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

try {
  await wait(1600);   // 等 app.js 初始化（settings.js 在 import 阶段已完成迁移）

  /* ① 三个 key 都已生成 */
  check('shell-key-exists', !!localStorage.getItem('mw.shell'));
  check('library-key-exists', !!localStorage.getItem('mw.module.library'));
  check('notes-key-exists', !!localStorage.getItem('mw.module.notes'));
  check('migration-mark', localStorage.getItem('mw.settings.migrated') === '2', localStorage.getItem('mw.settings.migrated'));
  /* ③ 旧 key 保留，方便回滚 */
  check('legacy-key-kept', !!localStorage.getItem('mw.settings'));

  /* ② 拆分后的值正确 */
  check('shell-theme', shellSettings.get().theme === 'yehang', shellSettings.get().theme);
  check('shell-privacy', shellSettings.get().privacyNoticeShown === true, shellSettings.get().privacyNoticeShown);
  check('lib-linkmode', librarySettings.get().linkMode === 'direct', librarySettings.get().linkMode);
  check('lib-chat-model', librarySettings.get().chat?.model === 'old-model', j(librarySettings.get().chat));
  check('lib-layout-fs', librarySettings.get().layout?.fs === 19, j(librarySettings.get().layout));
  check('lib-layout-width', librarySettings.get().layout?.width === 800, j(librarySettings.get().layout));
  check('lib-ui-leftwidth', librarySettings.get().ui?.leftWidth === 300, j(librarySettings.get().ui));
  check('lib-websearch', librarySettings.get().webSearch?.enabled === false, j(librarySettings.get().webSearch));
  check('lib-study-strategy', librarySettings.get().study?.trigger?.strategy === 'progressDone', j(librarySettings.get().study));
  check('notes-cols', notesSettings.get().wallColumns === 6, notesSettings.get().wallColumns);
  check('notes-viewmode', notesSettings.get().viewMode === 'list', notesSettings.get().viewMode);

  /* 主题已应用到页面（app.js initTheme） */
  check('theme-applied', document.documentElement.getAttribute('data-theme') === 'yehang', document.documentElement.getAttribute('data-theme'));

  /* ⑥ 兼容门面仍按旧形状读取 */
  const merged = settings.get();
  check('compat-theme', merged.theme === 'yehang', merged.theme);
  check('compat-layout', merged.layout?.fs === 19, j(merged.layout));
  check('compat-notes', merged.notes?.wallColumns === 6, j(merged.notes));
  check('compat-raw-shape', settings.raw().layout?.fs === 19 && settings.raw().notes?.wallColumns === 6, j(settings.raw()).slice(0, 80));

  /* ④ 迁移幂等 */
  const again = runSettingsMigration();
  check('migration-idempotent', again.migrated === false, j(again));
  check('theme-not-reset', shellSettings.get().theme === 'yehang', shellSettings.get().theme);

  /* ⑤ 写隔离：改随手记的列数，不应碰图书馆与全局 */
  settings.save({ notes: { wallColumns: 7 } });
  check('write-notes-applied', notesSettings.get().wallColumns === 7, notesSettings.get().wallColumns);
  check('write-notes-not-touch-shell', !('wallColumns' in shellSettings.raw()), j(shellSettings.raw()));
  check('write-notes-not-touch-library', librarySettings.raw().layout?.fs === 19, j(librarySettings.raw().layout));

  /* 改全局主题，不应碰两个模块 */
  settings.save({ theme: 'moye' });
  check('write-theme-applied', shellSettings.get().theme === 'moye', shellSettings.get().theme);
  check('write-theme-not-touch-notes', notesSettings.get().wallColumns === 7, notesSettings.get().wallColumns);
  check('write-theme-not-touch-library', librarySettings.raw().layout?.fs === 19, j(librarySettings.raw().layout));

  /* 直接写图书馆 store，不应碰随手记 */
  librarySettings.save({ layout: { fs: 21 } });
  check('write-library-applied', librarySettings.get().layout.fs === 21, librarySettings.get().layout.fs);
  check('write-library-not-touch-notes', notesSettings.get().wallColumns === 7, notesSettings.get().wallColumns);
  check('write-library-not-touch-shell', shellSettings.get().theme === 'moye', shellSettings.get().theme);

  /* 兼容门面写入也要分派正确 */
  settings.save({ chat: { model: 'compat-model' }, webSearch: { enabled: true } });
  check('compat-write-routed', librarySettings.get().chat?.model === 'compat-model' && librarySettings.get().webSearch?.enabled === true,
    j(librarySettings.get().chat) + '/' + j(librarySettings.get().webSearch));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
