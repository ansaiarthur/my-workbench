/* 抽象层 ⑤：backupProvider
   零依赖手写 ZIP（store 模式，无压缩）：现在打包成 zip 下载，将来桌面壳可直接写目录。
   书籍 Blob 转 base64 才能进 JSON；向量不进备份（可由原文重建），避免备份体积膨胀。 */
import { storage } from './storage.js';
import { settings } from './settings.js';
import { download, today } from './ui.js';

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
function makeZip(name, data) {
  const fn = new TextEncoder().encode(name), crc = crc32(data);
  const local = [];
  pushU32(local, 0x04034b50); pushU16(local, 20); pushU16(local, 0); pushU16(local, 0);
  pushU16(local, 0); pushU16(local, 0); pushU32(local, crc);
  pushU32(local, data.length); pushU32(local, data.length);
  pushU16(local, fn.length); pushU16(local, 0);
  const head = new Uint8Array(local), lh = new Uint8Array(head.length + fn.length + data.length);
  lh.set(head); lh.set(fn, head.length); lh.set(data, head.length + fn.length);
  const central = [];
  pushU32(central, 0x02014b50); pushU16(central, 20); pushU16(central, 20);
  pushU16(central, 0); pushU16(central, 0); pushU16(central, 0); pushU16(central, 0);
  pushU32(central, crc); pushU32(central, data.length); pushU32(central, data.length);
  pushU16(central, fn.length); pushU16(central, 0); pushU16(central, 0);
  pushU16(central, 0); pushU16(central, 0); pushU32(central, 0); pushU32(central, 0);
  const ch = new Uint8Array(central), cd = new Uint8Array(ch.length + fn.length);
  cd.set(ch); cd.set(fn, ch.length);
  const end = [];
  pushU32(end, 0x06054b50); pushU16(end, 0); pushU16(end, 0);
  pushU16(end, 1); pushU16(end, 1); pushU32(end, cd.length); pushU32(end, lh.length); pushU16(end, 0);
  const eo = new Uint8Array(end);
  const out = new Uint8Array(lh.length + cd.length + eo.length);
  out.set(lh); out.set(cd, lh.length); out.set(eo, lh.length + cd.length);
  return new Blob([out], { type: 'application/zip' });
}
function readZip(buf) {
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
  async export() {
    const data = await storage.exportAll();
    data.settings = settings.raw();
    for (const b of (data.tables.books || [])) {
      b.file = await blobToObj(b.file);
      if (b.cover) b.cover = await blobToObj(b.cover);
    }
    for (const c of (data.tables.chunks || [])) delete c.vector;
    const json = new TextEncoder().encode(JSON.stringify(data));
    download(`我的工作台-备份-${today()}.zip`, makeZip('workbench-backup.json', json), 'application/zip');
    return { books: (data.tables.books || []).length, bytes: json.length };
  },
  async import(file) {
    const buf = await file.arrayBuffer();
    const bytes = file.name.toLowerCase().endsWith('.json') ? new Uint8Array(buf) : readZip(buf);
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (data.__app !== 'my-workbench') throw new Error('不是本工作台的备份文件');
    for (const b of (data.tables.books || [])) {
      b.file = objToBlob(b.file);
      if (b.cover) b.cover = objToBlob(b.cover);
    }
    await storage.importAll(data);
    window.dispatchEvent(new CustomEvent('wb:data-restored'));   // 让各模块清掉内存缓存
    if (data.settings) settings.replace(data.settings);
    return { books: (data.tables.books || []).length };
  }
};
