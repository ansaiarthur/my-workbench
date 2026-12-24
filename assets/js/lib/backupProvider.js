/* 图书馆模块的备份与恢复（P0-3：从全局按钮下沉到模块设置）
   ────────────────────────────────────────────────────────────────
   备份格式（新）：
     { __app:'my-workbench', module:'library', moduleVersion, schemaVersion, exportedAt,
       payload: { tables, settings } }
   导入只接受 module='library' 的备份；别的模块的备份会被拒绝。

   旧备份兼容：老版本导出的 zip 里是 { __app:'my-workbench', tables, settings }，
   没有 module 字段。这里识别并当作图书馆备份处理，避免用户手上的旧备份作废。 */
import { storage } from './storage.js';
import { librarySettings } from '../views/library/settings.js';
import libraryManifest from '../views/library/manifest.js';
import { exportBackup, readBackupFile, readZip } from './moduleBackup.js';
import { redactSecretsWithReport } from './secrets.js';

/* 图书馆 DB 当前版本：v2（10 个 store）。
   这是「数据 schema 版本」，不是功能版本；manifest.version 才是功能版本。 */
const LIBRARY_SCHEMA_VERSION = 2;

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function blobToObj(b) {
  if (!(b instanceof Blob)) return b;
  return { __blob: b.type || 'application/octet-stream', data: b64(new Uint8Array(await b.arrayBuffer())) };
}
function objToBlob(o) {
  if (!o || !o.__blob) return o;
  return new Blob([unb64(o.data)], { type: o.__blob });
}

export const backupProvider = {
  /* 组装备份数据（不含下载动作，方便探针直接验证内容） */
  async buildPayload({ includeSecrets = false } = {}) {
    const data = await storage.exportAll();
    for (const b of (data.tables.books || [])) {
      b.file = await blobToObj(b.file);
      if (b.cover) b.cover = await blobToObj(b.cover);
    }
    /* 向量不进备份：可由原文重建，带上会让备份体积膨胀 */
    for (const c of (data.tables.chunks || [])) delete c.vector;
    /* 用 get() 而不是 raw()：raw 只返回用户改过的字段，新装环境是空对象；
       备份应当带上完整设置（含默认值），恢复后行为才一致。
       阶段 2 · 任务 2.4：默认脱敏——chat.apiKey、webSearch.tavilyKey 清空为 ''；
       只有显式 includeSecrets:true（界面勾选「包含 API Key」）才保留明文。 */
    const settings = librarySettings.get();
    if (includeSecrets) return { tables: data.tables, settings };
    const { value } = redactSecretsWithReport(settings);
    return { tables: data.tables, settings: value };
  },

  async export({ includeSecrets = false } = {}) {
    const payload = await this.buildPayload({ includeSecrets });
    const r = await exportBackup({
      manifest: libraryManifest,
      schemaVersion: LIBRARY_SCHEMA_VERSION,
      payload,
      ext: 'zip'
    });
    return { books: (payload.tables.books || []).length, bytes: r.bytes, fileName: r.fileName, includeSecrets: !!includeSecrets };
  },

  async import(file) {
    let obj;
    try {
      obj = await readBackupFile(file, libraryManifest);
    } catch (err) {
      /* 旧备份兜底：没有 module 字段、tables 直接在顶层 */
      const buf = await file.arrayBuffer();
      const bytes = file.name.toLowerCase().endsWith('.json') ? new Uint8Array(buf) : readZip(buf);
      let raw = null;
      try { raw = JSON.parse(new TextDecoder().decode(bytes)); } catch {}
      if (!raw || raw.__app !== 'my-workbench' || !raw.tables) throw err;
      obj = { payload: { tables: raw.tables, settings: raw.settings } };
    }
    return this.importObject(obj);
  },

  /* 核心恢复逻辑：探针可直接传一个 envelope 验证，不需要真的下载文件 */
  async importObject(obj) {
    const payload = obj?.payload || {};
    const tables = payload.tables || {};
    for (const b of (tables.books || [])) {
      b.file = objToBlob(b.file);
      if (b.cover) b.cover = objToBlob(b.cover);
    }
    await storage.importAll({ __app: 'my-workbench', tables });
    window.dispatchEvent(new CustomEvent('wb:data-restored'));
    if (payload.settings) librarySettings.replace(payload.settings);
    return { books: (tables.books || []).length };
  }
};
