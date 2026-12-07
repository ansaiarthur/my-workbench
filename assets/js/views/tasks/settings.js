/* 任务管理模块自己的设置
   ────────────────────────────────────────────────────────────────
   存储 key：mw.module.tasks。
   只放界面偏好，任务数据在独立 DB my-workbench-tasks 里，两者互不牵连。 */
import { createSettingsStore } from '../../lib/settingsStore.js';

export const TASKS_SETTINGS_KEY = 'mw.module.tasks';

export const TASKS_SETTINGS_DEFAULTS = {
  /* 当前只有列表视图；保留字段是为了以后加看板/日历视图时不用改 key 结构 */
  defaultView: 'list',
  /* 「全部」筛选下是否隐藏已完成任务。已完成筛选页不受影响。 */
  hideDone: false
};

export const tasksSettings = createSettingsStore(TASKS_SETTINGS_KEY, TASKS_SETTINGS_DEFAULTS);
