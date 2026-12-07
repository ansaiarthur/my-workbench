/* 任务管理 · 备份与恢复
   ────────────────────────────────────────────────────────────────
   使用 lib/moduleBackup.js 的统一信封与文件名：
     { __app:'my-workbench', module:'tasks', moduleVersion, schemaVersion,
       exportedAt, payload:{ tasks, settings } }
   导入只接受 module='tasks' 的备份；别的模块的备份会被 readBackupFile 拒绝。
   恢复是「整体替换」：与图书馆的恢复语义一致，避免同一任务在库里出现两份。 */
import { exportBackup, readBackupFile } from '../../lib/moduleBackup.js';
import { taskStore } from './taskStore.js';
import { tasksSettings } from './settings.js';
import tasksManifest from './manifest.js';

export const TASKS_SCHEMA_VERSION = 1;

export const taskBackup = {
  /* 组装备份数据（不含下载动作，方便探针直接验证内容） */
  async buildPayload() {
    return {
      tasks: await taskStore.listTasks(),
      /* 用 get() 而不是 raw()：备份应带完整设置，恢复后行为才一致 */
      settings: tasksSettings.get()
    };
  },

  async export() {
    const payload = await this.buildPayload();
    const r = await exportBackup({
      manifest: tasksManifest,
      schemaVersion: TASKS_SCHEMA_VERSION,
      payload,
      ext: 'zip'
    });
    return { tasks: payload.tasks.length, bytes: r.bytes, fileName: r.fileName };
  },

  async import(file) {
    const obj = await readBackupFile(file, tasksManifest);
    return this.importObject(obj);
  },

  /* 核心恢复逻辑：探针可直接传 envelope 验证，不需要真的生成 File */
  async importObject(obj) {
    const payload = obj?.payload || {};
    const rows = Array.isArray(payload.tasks) ? payload.tasks : [];
    const n = await taskStore.replaceAll(rows);
    if (payload.settings) tasksSettings.replace(payload.settings);
    return { tasks: n };
  }
};
