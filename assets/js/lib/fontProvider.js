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
/* 自定义字体条目：{ name, data?: ArrayBuffer（IDB 模式）, file?: string（服务端模式）, face?: FontFace } */
let custom = [];
/* 被用户删掉的内置字体 id。内置字体是写在代码里的常量，删不掉代码，只能记「隐藏了哪些」。
   存在 meta 的 fontsHidden 里，跟设置一样会同步到服务端，换浏览器也保持一致。 */
let hidden = new Set();

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';
const fontUrl = fileName => `/api/data/library/fonts/${encodeURIComponent(fileName)}`;

async function loadHidden() {
  try {
    const rec = await storage.getMeta('fontsHidden');
    hidden = new Set(Array.isArray(rec?.value) ? rec.value : []);
  } catch { hidden = new Set(); }
}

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

async function deleteFontFile(fileName) {
  const r = await fetch(fontUrl(fileName), { method: 'DELETE', headers: { 'x-wb-token': token() } });
  /* 文件本来就不在也算成功：删除是幂等的，不能因为「已经没了」就报错 */
  if (!r.ok && r.status !== 404) throw new Error(`字体删除失败（${r.status}）`);
}

export const fontProvider = {
  /* 内置字体在前、自定义在后；被隐藏的内置字体不出现。
     `builtin` 让 UI 知道删除时该走哪条路（隐藏 vs 删文件）。 */
  list() {
    const builtins = BUILTIN.filter(b => !hidden.has(b.id)).map(b => ({ ...b, builtin: true }));
    const customs = custom.map(f => ({ id: 'custom:' + f.name, name: f.name, css: `"${f.name}"`, builtin: false }));
    return [...builtins, ...customs];
  },
  /* 找不到就退到第一个可用字体——选中的字体被删掉时不能让 css 变成 undefined */
  css(id) {
    const all = this.list();
    return (all.find(f => f.id === id) || all[0] || BUILTIN[0]).css;
  },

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
      const entry = { name, file: fileName, face };
      custom.push(entry);
      await storage.putMeta('fonts', custom.map(f => (f.file ? { name: f.name, file: f.file } : { name: f.name })));
    } else {
      const entry = { name, data: buf, face };
      custom.push(entry);
      await storage.putMeta('fonts', custom.map(f => ({ name: f.name, data: f.data })));
    }
    return name;
  },

  /* 删除字体。
     · 至少要保留一个字体：只剩一个时再删会把字体列表变成空的，阅读器无从选择，
       直接拒绝并抛中文错误，由调用方提示用户。
     · 内置字体：代码里删不掉，记进 hidden 列表持久化。
     · 自定义字体：删字体文件 + 从 meta 里移除，并 document.fonts.delete 释放内存。 */
  async remove(id) {
    const all = this.list();
    if (all.length <= 1) throw new Error('至少要保留一个字体，当前只剩一个，无法删除');
    const target = all.find(f => f.id === id);
    if (!target) return false;

    if (target.builtin) {
      hidden.add(id);
      await storage.putMeta('fontsHidden', Array.from(hidden));
      return true;
    }

    const entry = custom.find(f => 'custom:' + f.name === id);
    if (!entry) return false;
    if (entry.face) { try { document.fonts.delete(entry.face); } catch { /* 已被移除 */ } }
    if (entry.file) { try { await deleteFontFile(entry.file); } catch { /* 文件缺失不影响从列表移除 */ } }
    custom = custom.filter(f => f !== entry);
    await storage.putMeta('fonts', custom.map(f => (f.file ? { name: f.name, file: f.file } : { name: f.name })));
    return true;
  },

  /* 恢复被删掉的内置字体。没有这个入口的话，用户把内置字体删光后自己就回不去了。 */
  async restoreDefaults() {
    hidden = new Set();
    await storage.putMeta('fontsHidden', []);
  },

  /* UI 用：是否隐藏过内置字体，决定要不要显示「恢复默认字体」入口 */
  hasHidden() { return hidden.size > 0; },

  async restore() {
    await loadHidden();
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
        custom.push({ ...f, face });
      } catch { /* 字体文件损坏或缺失时跳过，不影响阅读 */ }
    }
  }
};
