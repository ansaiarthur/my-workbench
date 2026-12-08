/* 抽象层 ④：fontProvider
   UI 只拿「可用字体列表」；现在用内置字体栈 + 用户上传的字体文件，将来桌面壳可换成枚举系统字体。

   ── 数据迁移 Stage 6 后的变化 ──
   字体是二进制（ArrayBuffer），不能存进 meta 的 JSON 里——`JSON.stringify(ArrayBuffer)` 会变成 `{}`，
   存在浏览器里时没问题（IndexedDB 能存结构化对象），但一写到服务端 JSON 就整个丢失。
   所以服务端模式改成：**字体文件放 `data/library/fonts/<名字>.<扩展名>`，meta 里只记文件名**。
   IndexedDB 模式保持原样（直接把 ArrayBuffer 存在 meta 里），这样回滚路径完全不受影响。 */
import { storage } from './storage.js';

const BUILTIN = [
  { id: 'serif', name: '衬线 · 宋体 / Georgia', css: 'Georgia, "Songti SC", "STSong", "SimSun", serif' },
  { id: 'sans', name: '无衬线 · 黑体', css: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif' },
  { id: 'kai', name: '楷体', css: '"Kaiti SC", "STKaiti", "KaiTi", serif' },
  { id: 'mono', name: '等宽', css: '"SFMono-Regular", Consolas, "Courier New", monospace' }
];
/* 自定义字体条目：{ name, data?: ArrayBuffer（IDB 模式）, file?: string（服务端模式） } */
let custom = [];

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';
const fontUrl = fileName => `/api/data/library/fonts/${encodeURIComponent(fileName)}`;

/* 上传字体二进制。扩展名从用户选的文件名里取，只留字母数字防止拼出奇怪路径。 */
async function uploadFont(name, file) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(file.name || ''));
  const ext = m ? m[1].toLowerCase() : 'woff2';
  const fileName = `${name}.${ext}`;
  const r = await fetch(fontUrl(fileName), {
    method: 'PUT',
    headers: { 'x-wb-token': token() },
    body: file
  });
  if (!r.ok) throw new Error(`字体上传失败（${r.status}）`);
  return fileName;
}

async function downloadFont(fileName) {
  const r = await fetch(fontUrl(fileName), { headers: { 'x-wb-token': token() }, cache: 'no-store' });
  if (!r.ok) throw new Error(`字体读取失败（${r.status}）`);
  return r.arrayBuffer();
}

export const fontProvider = {
  list() { return [...BUILTIN, ...custom.map(f => ({ id: 'custom:' + f.name, name: f.name, css: `"${f.name}"` }))]; },
  css(id) { return this.list().find(f => f.id === id)?.css || BUILTIN[0].css; },

  async add(file) {
    const name = file.name.replace(/\.[^.]+$/, '').replace(/["']/g, '');
    const buf = await file.arrayBuffer();
    const face = new FontFace(name, buf);
    await face.load();
    document.fonts.add(face);

    /* 用当前实际生效的适配器决定存法：字形加载两边一样，区别只在落盘形态。
       不要用 mw.data.mode 判断——那个值可能还没被其它模块写下来。 */
    const mode = await storage.activeAdapter();
    if (mode === 'server') {
      const fileName = await uploadFont(name, file);
      const entry = { name, file: fileName };
      custom.push(entry);
      await storage.putMeta('fonts', custom.map(f => (f.file ? { name: f.name, file: f.file } : { name: f.name })));
    } else {
      const entry = { name, data: buf };
      custom.push(entry);
      await storage.putMeta('fonts', custom.map(f => ({ name: f.name, data: f.data })));
    }
    return name;
  },

  async restore() {
    const saved = await storage.getMeta('fonts');
    const items = saved?.value;
    if (!Array.isArray(items) || !items.length) return;
    for (const f of items) {
      try {
        /* 两种历史形态都要能读：老数据是 data(ArrayBuffer)，服务端模式是 file(文件名) */
        const buf = f.file ? await downloadFont(f.file) : f.data;
        if (!buf) continue;
        const face = new FontFace(f.name, buf);
        await face.load();
        document.fonts.add(face);
        custom.push(f);
      } catch { /* 字体文件损坏或缺失时跳过，不影响阅读 */ }
    }
  }
};
