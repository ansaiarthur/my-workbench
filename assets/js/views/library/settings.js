/* 图书馆模块自己的设置
   ────────────────────────────────────────────────────────────────
   存储 key：mw.module.library。
   为什么从全局 settings 里搬出来：AI 配置、阅读器排版、三栏布局、陪读策略
   都只属于图书馆；放在全局设置里会让「模块隔离」在设置层先破掉。 */
import { createSettingsStore } from '../../lib/settingsStore.js';

export const LIBRARY_SETTINGS_KEY = 'mw.module.library';

export const LIBRARY_SETTINGS_DEFAULTS = {
  linkMode: 'proxy',              // proxy（默认，走 /api/ai/*） / direct（前端直连）
  chat: { baseUrl: '', apiKey: '', model: '', temperature: 0.3, maxTokens: 2048, apiStyle: 'openai' },
  /* layout：阅读器排版。overrideLayout 默认 false＝尊重原书排版；
     widthMode：'px' 固定像素 / 'pct' 可用宽度百分比 / 'full' 占满。 */
  layout: {
    fs: 17, lh: 1.9, font: 'serif', para: 10, indent: 2, columns: 1, mode: 'paginated',
    overrideLayout: false,
    widthMode: 'pct', width: 760, widthPct: 100
  },
  /* 三栏布局的用户状态 */
  ui: { left: 'open', leftWidth: 240, rightOpen: true, rightWidth: 380, reading: 'compare' },
  webSearch: { enabled: true, tavilyKey: '', count: 5 },
  /* 陪读触发配置：strategy 单独抽出来，换章节结束判据只改数据不改代码 */
  study: {
    trigger: {
      chapterEnd: { enabled: true, count: 3 },
      everyNSections: { enabled: false, n: 8 },
      dwellTime: { enabled: false, ms: 90000 },
      strategy: 'nextChapter'
    },
    /* 阶段 4 · 记忆强化引擎（可配置、可调整的初始策略，不是写死的日期）：
       ladder = 初始成功复习节奏（天）；dailyGoal = 每日重点复习量（1–20，建议 1–3）。
       用户可在「设置 → 复习与记忆」里改；读取处统一走 recallSchedule.normalizeLadder/clampDailyGoal。 */
    memory: {
      ladder: [1, 3, 7, 16, 35],
      dailyGoal: 3
    }
  }
};

export const librarySettings = createSettingsStore(LIBRARY_SETTINGS_KEY, LIBRARY_SETTINGS_DEFAULTS);
