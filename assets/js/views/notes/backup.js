/* 随手记 · 统一信封备份（阶段 2 · 任务 2.4）
   ────────────────────────────────────────────────────────────────
   为什么新增：图书馆 / 任务管理的备份都用统一信封
     { __app:'my-workbench', module, moduleVersion, schemaVersion, exportedAt, payload }
   而随手记原来只有 noteStore.exportAll('json') 的旧格式
     { __app:'my-workbench-notes', version:1, exportedAt, notes }
   既缺 module / moduleVersion / schemaVersion，也不带 mw.module.notes 设置
   （列数、视图）。这里按统一信封补上，并把设置纳入 payload。

   兼容：
     · 旧格式 JSON（__app='my-workbench-notes', notes 数组）仍可导入（走旧解析）；
     · noteStore.exportAll / importJSON 原样保留（历史探针与 Markdown 导出还在用）；
     · 本模块只被随手记设置弹窗的「导出 JSON / 导入 JSON」使用。

   导出的是 JSON 文件（不是 zip）：文件名 `随手记-v1.0.0-YYYYMMDD-HHmm.json`。 */

import { exportBackup, readBackupFile } from '../../lib/moduleBackup.js';
import { noteStore } from '../../lib/noteStore.js';
import { notesSettings } from './settings.js';
import notesManifest from './manifest.js';

export const NOTES_SCHEMA_VERSION = 1;

export const notesBackup = {
  /* 组装备份数据（不含下载动作，方便测试/探针直接验证） */
  async buildPayload() {
    return {
      notes: await noteStore.listNotes(),
      /* 用 get() 而不是 raw()：带完整设置（含默认值），恢复后行为才一致 */
      settings: notesSettings.get()
    };
  },

  async export() {
    const payload = await this.buildPayload();
    const r = await exportBackup({
      manifest: notesManifest,
      schemaVersion: NOTES_SCHEMA_VERSION,
      payload,
      ext: 'json'
    });
    return { notes: payload.notes.length, bytes: r.bytes, fileName: r.fileName };
  },

  async import(file) {
    let obj;
    try {
      obj = await readBackupFile(file, notesManifest);
    } catch (err) {
      /* 旧格式兼容：__app='my-workbench-notes' 的旧随手记备份 */
      let legacy = null;
      try { legacy = JSON.parse(await file.text()); } catch { /* 不是 JSON */ }
      if (legacy && legacy.__app === 'my-workbench-notes' && Array.isArray(legacy.notes)) {
        return this.importObject({ payload: { notes: legacy.notes } });
      }
      throw err;
    }
    return this.importObject(obj);
  },

  /* 核心恢复逻辑（测试可直接传 envelope）：
       notes    → 交给 noteStore.importJSON 逐条归一化 + upsert（复用原导入语义）；
       settings → notesSettings.replace（缺字段回落默认值）。
     旧格式没有 settings → 只导入便签、不动当前设置。 */
  async importObject(obj) {
    const payload = obj && obj.payload ? obj.payload : {};
    const rows = Array.isArray(payload.notes) ? payload.notes : [];
    const n = await noteStore.importJSON(JSON.stringify({ __app: 'my-workbench-notes', notes: rows }));
    let settings = false;
    if (payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)) {
      notesSettings.replace(payload.settings);
      settings = true;
    }
    return { notes: n, settings };
  }
};
