/* 随手记模块自己的设置
   ────────────────────────────────────────────────────────────────
   存储 key：mw.module.notes。
   只放界面偏好（列数、视图），不放便签数据本身——
   数据在 noteStore 的独立 DB 里，两者互不牵连。 */
import { createSettingsStore } from '../../lib/settingsStore.js';

export const NOTES_SETTINGS_KEY = 'mw.module.notes';

export const NOTES_SETTINGS_DEFAULTS = {
  wallColumns: 4,      // 便签墙列数，4–7
  viewMode: 'wall'     // wall | list
};

export const notesSettings = createSettingsStore(NOTES_SETTINGS_KEY, NOTES_SETTINGS_DEFAULTS);
