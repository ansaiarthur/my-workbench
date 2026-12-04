/* 抽象层 ④：fontProvider
   UI 只拿「可用字体列表」；现在用内置字体栈 + 用户上传的字体文件，将来桌面壳可换成枚举系统字体。 */
import { storage } from './storage.js';

const BUILTIN = [
  { id: 'serif', name: '衬线 · 宋体 / Georgia', css: 'Georgia, "Songti SC", "STSong", "SimSun", serif' },
  { id: 'sans', name: '无衬线 · 黑体', css: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif' },
  { id: 'kai', name: '楷体', css: '"Kaiti SC", "STKaiti", "KaiTi", serif' },
  { id: 'mono', name: '等宽', css: '"SFMono-Regular", Consolas, "Courier New", monospace' }
];
let custom = [];

export const fontProvider = {
  list() { return [...BUILTIN, ...custom.map(f => ({ id: 'custom:' + f.name, name: f.name, css: `"${f.name}"` }))]; },
  css(id) { return this.list().find(f => f.id === id)?.css || BUILTIN[0].css; },
  async add(file) {
    const name = file.name.replace(/\.[^.]+$/, '').replace(/["']/g, '');
    const buf = await file.arrayBuffer();
    const face = new FontFace(name, buf);
    await face.load();
    document.fonts.add(face);
    custom.push({ name, data: buf });
    await storage.putMeta('fonts', custom.map(f => ({ name: f.name, data: f.data })));
    return name;
  },
  async restore() {
    const saved = await storage.getMeta('fonts');
    if (!saved?.value?.length) return;
    for (const f of saved.value) {
      try { const face = new FontFace(f.name, f.data); await face.load(); document.fonts.add(face); custom.push(f); }
      catch { /* 字体文件损坏时跳过，不影响阅读 */ }
    }
  }
};
