/* 阅读器模块级可变状态（阶段 5.2a 从 reader.js 抽出）
   ────────────────────────────────────────────────────────────────
   为什么集中在这里：拆成多个文件后，定时器、目录折叠集合、滚动/翻页节流时间等
   都必须只有一份（不能各模块各持一份副本，否则清理/去重会失效）。
   统一挂到 `rs` 对象上，各模块读写同一个引用；纯常量也放这里。 */

export const rs = {
  /* 保存进度防抖（onRelocate 排、leaveReader 清） */
  saveTimer: null,
  /* 书内搜索输入防抖（bindEvents 的 oninput 排） */
  searchTimer: null,
  /* 搜索结果分页（renderPanes 的搜索页 / 翻页按钮 / doSearch） */
  searchPage: 0,
  /* 最近一次 AI 回答的引用（bindAIPane 的 cite 按钮 / askAI 的 onMeta 写） */
  currentCitations: [],
  /* 上一次 relocate 的时刻：算「在上一章停留了多久」，dwellTime 判据用 */
  lastRelocateAt: 0,
  /* 拖动侧栏 / 窗口缩放时合并重排（reflowWidth） */
  reflowTimer: null,
  /* 目录折叠状态：key 用 foliate 的 item.id（同一本书每次打开一致） */
  tocCollapsed: new Set(),
  tocBookId: null,
  /* 自动展开祖先只在「当前章节变了」时做一次（用户手动收起的父章节不能被顶回来） */
  lastAutoExpandKey: null,
  /* 排版保存防抖（applyLayout） */
  layoutSaveTimer: null,
  /* 按 CFI 精确回位（restoreCfi） */
  restoreTimer: null,
  /* 分页↔滚动切换按书级进度回位（restoreFraction / cancelRestoreFraction） */
  restoreFractionTimers: [],
  /* 分页模式滚轮翻页节流（maybeWheelTurn） */
  lastWheelTurn: 0,
  /* 左栏笔记/书签列表缓存（renderLeftBody 写、筛选输入用） */
  cachedNotes: []
};

/* 高亮色 key → 中文名（浮条按钮与左栏颜色筛选共用） */
export const HL_KEYS = { y: '琥珀', g: '青绿', b: '湖蓝', r: '赭红' };

/* ---------- 三栏布局状态 ---------- */
/* 左栏三种形态的固定宽度；open 态由 state.ui.leftWidth 覆盖（可拖） */
export const LEFT_W = { open: 240, icon: 56, hidden: 0 };
/* 左右栏的拖拽范围。左栏下限要放得下「▶ 编号 标题」，上限避免把正文挤没。 */
export const LEFT_RANGE = [180, 420];
export const RIGHT_RANGE = [320, 560];
