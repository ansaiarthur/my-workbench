/* 设置类小数据（单 key 远小于 100KB）走 localStorage；业务只调 settings 接口 */
const KEY = 'mw.settings';
const DEFAULT = {
  theme: 'chenwu',
  linkMode: 'proxy',              // proxy（默认，走 /api/ai/*） / direct（前端直连）
  chat: { baseUrl: '', apiKey: '', model: '', temperature: 0.3, maxTokens: 2048, apiStyle: 'openai' },
  layout: { fs: 17, lh: 1.9, width: 760, font: 'serif', para: 10, columns: 1, mode: 'paginated' },
  /* 三栏布局的用户状态：左栏 open/icon/hidden、右栏宽度与开合、阅读模式 */
  ui: { left: 'open', rightOpen: true, rightWidth: 380, reading: 'compare' },
  webSearch: { enabled: true, tavilyKey: '', count: 5 },
  privacyNoticeShown: false
};
function merge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(patch || {})) {
    const v = patch[k];
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
      ? merge(base[k], v) : v;
  }
  return out;
}
let cur = null;
const listeners = new Set();
export const settings = {
  get() {
    if (cur) return cur;
    try { cur = merge(DEFAULT, JSON.parse(localStorage.getItem(KEY) || '{}')); }
    catch { cur = merge(DEFAULT, {}); }
    return cur;
  },
  save(patch) {
    cur = merge(this.get(), patch);
    localStorage.setItem(KEY, JSON.stringify(cur));
    for (const fn of listeners) fn(cur);
    return cur;
  },
  replace(raw) {
    cur = merge(DEFAULT, raw || {});
    localStorage.setItem(KEY, JSON.stringify(cur));
    for (const fn of listeners) fn(cur);
    return cur;
  },
  raw() { return JSON.parse(localStorage.getItem(KEY) || '{}'); },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
};
