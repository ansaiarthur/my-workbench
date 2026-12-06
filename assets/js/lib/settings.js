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
     widthMode：页宽的单位。'px' 固定像素 / 'pct' 正文区可用宽度的百分比 / 'full' 占满。
       pct 与 full 都是「相对可用空间」，这样拖动左右栏改变可用宽度时正文会自动跟着变，
       不会出现「页宽 1140 但只剩 800 可用」的溢出。
     width：px 模式下的宽度；widthPct：pct 模式下的百分比。两个值都保留，
       切换单位时能回到上一次的设定，不会互相覆盖。 */
  layout: {
    fs: 17, lh: 1.9, font: 'serif', para: 10, indent: 2, columns: 1, mode: 'paginated',
    overrideLayout: false,
    widthMode: 'pct', width: 760, widthPct: 100
  },
  /* 三栏布局的用户状态：左栏 open/icon/hidden、左栏面板宽度、右栏宽度与开合、阅读模式。
     leftWidth 只对 open 态生效（icon 是固定 56px 的图标条，hidden 是 0）。 */
  ui: { left: 'open', leftWidth: 240, rightOpen: true, rightWidth: 380, reading: 'compare' },
  webSearch: { enabled: true, tavilyKey: '', count: 5 },
  /* 随手记自己的偏好。放在 settings 而不是 noteStore：
     这是界面偏好不是便签数据，换机器/导入备份时不该跟着走。 */
  notes: {
    wallColumns: 4,      // 便签墙列数，4–7（用户要求最少 4 最多 7）
    viewMode: 'wall'     // wall | list，记住上次用的视图
  },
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
