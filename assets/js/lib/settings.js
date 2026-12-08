/* 设置总入口（全局外壳设置 + 兼容门面 + 旧数据迁移）
   ────────────────────────────────────────────────────────────────
   分层之后的位置：
     · 全局设置：shellSettings（mw.shell）—— 主题、隐私提示等
     · 图书馆：views/library/settings.js（mw.module.library）
     · 随手记：views/notes/settings.js（mw.module.notes）

   为什么还保留一个 `settings` 兼容门面：
   项目里有大量既有调用点（阅读器、AI 设置、探针）按旧形状 `settings.get().layout`
   使用。一次性全改风险高，先把存储拆开、让门面按 key 路由到正确的 store；
   新代码应直接 import 对应模块的 settings。等所有调用点迁移完可删除门面。

   迁移：旧版本把一切塞在 localStorage['mw.settings']。
   这里做一次性拆分，旧 key 保留一个版本以便回滚（不删除）。 */
import { createSettingsStore } from './settingsStore.js';
import { librarySettings, LIBRARY_SETTINGS_KEY } from '../views/library/settings.js';
import { notesSettings, NOTES_SETTINGS_KEY } from '../views/notes/settings.js';
import { tasksSettings, TASKS_SETTINGS_KEY } from '../views/tasks/settings.js';

export const SHELL_SETTINGS_KEY = 'mw.shell';
export const SHELL_SETTINGS_DEFAULTS = {
  theme: 'chenwu',
  privacyNoticeShown: false
};
export const shellSettings = createSettingsStore(SHELL_SETTINGS_KEY, SHELL_SETTINGS_DEFAULTS);

/* 旧 settings 里属于图书馆的键 */
const LIBRARY_KEYS = ['linkMode', 'chat', 'layout', 'ui', 'webSearch', 'study'];
const LEGACY_KEY = 'mw.settings';
const MIGRATION_MARK = 'mw.settings.migrated';

/* 一次性迁移。只在目标 key 还不存在时写，避免覆盖用户在新版本里已经改过的值。
   可在探针里重复调用（有 mark 短路）。 */
export function runSettingsMigration() {
  if (localStorage.getItem(MIGRATION_MARK) === '2') return { migrated: false };
  let old = null;
  try { old = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null'); } catch { old = null; }

  let migrated = false;
  if (old && typeof old === 'object') {
    if (!localStorage.getItem(SHELL_SETTINGS_KEY)) {
      const p = {};
      if (typeof old.theme === 'string') p.theme = old.theme;
      if (typeof old.privacyNoticeShown === 'boolean') p.privacyNoticeShown = old.privacyNoticeShown;
      shellSettings.replace(p);
      migrated = true;
    }
    if (!localStorage.getItem(LIBRARY_SETTINGS_KEY)) {
      const p = {};
      for (const k of LIBRARY_KEYS) if (old[k] !== undefined) p[k] = old[k];
      if (Object.keys(p).length) { librarySettings.replace(p); migrated = true; }
    }
    if (!localStorage.getItem(NOTES_SETTINGS_KEY) && old.notes && typeof old.notes === 'object') {
      notesSettings.replace(old.notes);
      migrated = true;
    }
  }
  localStorage.setItem(MIGRATION_MARK, '2');
  return { migrated };
}

runSettingsMigration();

/* 按 key 拆分 patch，路由到各自 store */
function splitPatch(patch) {
  const shell = {}, lib = {}, note = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === 'theme' || k === 'privacyNoticeShown') shell[k] = v;
    else if (k === 'notes') Object.assign(note, v || {});
    else if (LIBRARY_KEYS.includes(k)) lib[k] = v;
  }
  return { shell, lib, note };
}

/* 兼容门面：对外形状仍是旧版那个大对象，内部已经按模块落盘 */
export const settings = {
  get() {
    return {
      ...shellSettings.get(),
      ...librarySettings.get(),
      notes: { ...notesSettings.get() }
    };
  },
  save(patch) {
    const { shell, lib, note } = splitPatch(patch);
    if (Object.keys(shell).length) shellSettings.save(shell);
    if (Object.keys(lib).length) librarySettings.save(lib);
    if (Object.keys(note).length) notesSettings.save(note);
    return this.get();
  },
  replace(raw) {
    const r = raw || {};
    const shell = {}, lib = {};
    for (const k of ['theme', 'privacyNoticeShown']) if (r[k] !== undefined) shell[k] = r[k];
    for (const k of LIBRARY_KEYS) if (r[k] !== undefined) lib[k] = r[k];
    shellSettings.replace(shell);
    librarySettings.replace(lib);
    notesSettings.replace(r.notes && typeof r.notes === 'object' ? r.notes : {});
    return this.get();
  },
  raw() {
    return { ...shellSettings.raw(), ...librarySettings.raw(), notes: notesSettings.raw() };
  },
  onChange(fn) {
    const offs = [shellSettings.onChange(fn), librarySettings.onChange(fn), notesSettings.onChange(fn)];
    return () => offs.forEach(off => { try { off(); } catch {} });
  }
};

export { librarySettings, notesSettings, tasksSettings };

/* 设置作用域清单：数据迁移后每个 scope 对应服务端 data/settings/<scope>.json。
   放在这里而不是各模块自己声明——settingsSync 要按同一份清单做写透与回填，
   两份清单迟早会漂移。新增模块时在这里加一行即可。 */
export const SETTINGS_SCOPES = [
  { scope: 'shell', key: SHELL_SETTINGS_KEY, store: shellSettings },
  { scope: 'library', key: LIBRARY_SETTINGS_KEY, store: librarySettings },
  { scope: 'notes', key: NOTES_SETTINGS_KEY, store: notesSettings },
  { scope: 'tasks', key: TASKS_SETTINGS_KEY, store: tasksSettings }
];
