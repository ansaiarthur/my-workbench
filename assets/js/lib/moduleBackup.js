/* 模块备份的公共机制
   ────────────────────────────────────────────────────────────────
   每个模块「各备各的」，但备份文件的**外壳**必须一致：
     { __app, module, moduleVersion, schemaVersion, exportedAt, payload }

   为什么把两个版本分开：
     moduleVersion  —— 功能版本，给人看，进文件名
     schemaVersion  —— 数据格式版本，导入时决定要不要迁移
   混成一个数字，将来「加个功能」和「改表结构」就分不清了。

   为什么 ZIP 实现放这里而不是各模块各写一份：
   这是纯机制（store 模式 ZIP），与模块业务无关；共享它不会造成数据耦合。 */
import { download } from './ui.js';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function pushU16(a, n) { a.push(n & 255, (n >>> 8) & 255); }
function pushU32(a, n) { a.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255); }

export function makeZip(name, data) {
  const fn = new TextEncoder().encode(name), crc = crc32(data);
  const local = [];
  pushU32(local, 0x04034b50); pushU16(local, 20); pushU16(local, 0); pushU16(local, 0);
  pushU16(local, 0); pushU16(local, 0); pushU32(local, crc);
  pushU32(local, data.length); pushU32(local, data.length);
  pushU16(local, fn.length); pushU16(local, 0);
  const head = new Uint8Array(local);
  const lh = new Uint8Array(head.length + fn.length + data.length);
  lh.set(head); lh.set(fn, head.length); lh.set(data, head.length + fn.length);

  const central = [];
  pushU32(central, 0x02014b50); pushU16(central, 20); pushU16(central, 20);
  pushU16(central, 0); pushU16(central, 0); pushU16(central, 0); pushU16(central, 0);
  pushU32(central, crc); pushU32(central, data.length); pushU32(central, data.length);
  pushU16(central, fn.length); pushU16(central, 0); pushU16(central, 0);
  pushU16(central, 0); pushU16(central, 0); pushU32(central, 0); pushU32(central, 0);
  const ch = new Uint8Array(central);
  const cd = new Uint8Array(ch.length + fn.length);
  cd.set(ch); cd.set(fn, ch.length);

  const end = [];
  pushU32(end, 0x06054b50); pushU16(end, 0); pushU16(end, 0);
  pushU16(end, 1); pushU16(end, 1); pushU32(end, cd.length); pushU32(end, lh.length); pushU16(end, 0);
  const eo = new Uint8Array(end);
  const out = new Uint8Array(lh.length + cd.length + eo.length);
  out.set(lh); out.set(cd, lh.length); out.set(eo, lh.length + cd.length);
  return new Blob([out], { type: 'application/zip' });
}

export function readZip(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 65558; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 备份文件');
  const cdOff = dv.getUint32(eocd + 16, true);
  if (dv.getUint32(cdOff, true) !== 0x02014b50) throw new Error('备份文件目录损坏');
  const size = dv.getUint32(cdOff + 20, true);
  const localOff = dv.getUint32(cdOff + 42, true);
  const fnLen = dv.getUint16(localOff + 26, true), exLen = dv.getUint16(localOff + 28, true);
  const start = localOff + 30 + fnLen + exLen;
  return u8.slice(start, start + size);
}

/* 文件名：模块名-v模块版本-YYYYMMDD-HHmm.扩展名 */
export function backupFileName(manifest, ext = 'zip', when = new Date()) {
  const p = n => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}${p(when.getMonth() + 1)}${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}`;
  return `${manifest.title}-v${manifest.version || '0.0.0'}-${stamp}.${ext}`;
}

export function buildBackupEnvelope({ manifest, schemaVersion, payload, when = new Date() }) {
  return {
    __app: 'my-workbench',
    module: manifest.key,
    moduleVersion: manifest.version || '0.0.0',
    schemaVersion: schemaVersion ?? manifest.schemaVersion ?? 1,
    exportedAt: when.toISOString(),
    payload
  };
}

/* 生成并下载备份。ext='json' 时直接下 JSON（便于人看），否则打包 ZIP。 */
export async function exportBackup({ manifest, schemaVersion, payload, ext = 'zip' }) {
  const obj = buildBackupEnvelope({ manifest, schemaVersion, payload });
  const json = new TextEncoder().encode(JSON.stringify(obj));
  const fileName = backupFileName(manifest, ext);
  if (ext === 'json') download(fileName, new TextDecoder().decode(json), 'application/json;charset=utf-8');
  else download(fileName, makeZip('backup.json', json), 'application/zip');
  return { fileName, bytes: json.length };
}

/* 只用于报错文案：把模块 key 变成用户看得懂的名字。
   不引入注册表是为了避免 lib → shell 的反向依赖；新增模块时在这里补一行即可。 */
const MODULE_LABELS = { home: '首页', library: '图书馆', notes: '随手记', tasks: '任务管理' };

/* 读备份并校验归属：不允许把「图书馆」的备份导进随手记 */
export async function readBackupFile(file, manifest) {
  const buf = await file.arrayBuffer();
  const bytes = file.name.toLowerCase().endsWith('.json') ? new Uint8Array(buf) : readZip(buf);
  let obj;
  try { obj = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error('备份文件内容不是有效的 JSON'); }
  if (!obj || obj.__app !== 'my-workbench') throw new Error('不是本工作台的备份文件');
  if (obj.module !== manifest.key) {
    const label = MODULE_LABELS[obj.module] || obj.module || '未知模块';
    throw new Error(`这个备份属于「${label}」，不能导入到「${manifest.title}」`);
  }
  return obj;
}
