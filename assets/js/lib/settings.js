/* 设置类小数据（单 key 远小于 100KB）走 localStorage；业务只调 settings 接口 */
const KEY = 'mw.settings';
const DEFAULT = {
  theme: 'chenwu',
  linkMode: 'proxy',              // proxy（默认，走 /api/ai/*） / direct（前端直连）
  chat: { baseUrl: '', apiKey: '', model: '', temperature: 0.3, maxTokens: 2048, apiStyle: 'openai' },
  /* indent：段落首行缩进的兜底值（em）。书自己声明了 text-indent 就以书为准，
     这个值只在书没写时生效 —— 中文书普遍 2 字，英文书通常是 0。
     overrideLayout：默认 false＝尊重原书排版；打开后才用本项目的字号/行距/缩进/段距
     强制压过书里的声明（给「书排得太丑」的情况留一个出口）。
     widthFull：页宽占满可用宽度（左右不留白）。为 true 时 width 不生效，
     但仍保留它的值，取消勾选后能回到原来的固定页宽。 */
  layout: { fs: 17, lh: 1.9, width: 760, widthFull: false, font: 'serif', para: 10, indent: 2, columns: 1, mode: 'paginated', overrideLayout: false },
  /* 三栏布局的用户状态：左栏 open/icon/hidden、右栏宽度与开合、阅读模式 */
  ui: { left: 'open', rightOpen: true, rightWidth: 380, reading: 'compare' },
  webSearch: { enabled: true, tavilyKey: '', count: 5 },
  /* 学习模块的触发配置。strategy 单独抽出来，是为了以后换章节结束判据只改数据不改代码：
     chapterEnd.js 的策略表按这个名字取判据，取不到就降级为 nextChapter。 */
  study: {
    trigger: {
      chapterEnd: { enabled: true, count: 3 },   // 章节末提问，一次出 2-3 题
      everyNSections: { enabled: false, n: 8 },  // 每 N 段（第三阶段未实现）
      dwellTime: { enabled: false, ms: 90000 },  // 停留超时（第三阶段未实现）
      strategy: 'nextChapter'                    // 当前判据，见 study/chapterEnd.js 的 STRATEGIES
    }
  },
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
