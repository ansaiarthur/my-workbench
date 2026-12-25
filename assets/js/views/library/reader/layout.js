/* 阅读器三栏布局 / 页宽 / 排版应用（阶段 5.2a 从 reader.js 抽出）
   负责：左/右栏宽度与收起态、正文可用宽度、页宽折算、拖动重排（reflowWidth）、
   applyLayout（把 state.layout 应用成 foliate 属性 + 重放标注 + 刷新工具栏）。
   阅读模式切换（applyReadingMode）在 modes.js；排版弹窗在 appearance.js。 */
import { state, data, applyAppearance } from '../state.js';
import { librarySettings as settings } from '../settings.js';
import { $ } from '../../../lib/ui.js';
import { rs, LEFT_W } from './readerState.js';
import { toolbarHTML } from './shell.js';

/* 正文可用宽度（px）：整行宽减去左右栏与两条拖拽条。
   页宽的 pct 模式按它算，这样拖动侧栏时正文跟着变，不会溢出。 */
export function textAvailWidth() {
  const cols = $('#readerCols');
  if (!cols) return 0;
  const total = cols.getBoundingClientRect().width;
  const left = state.leftMode === 'hidden' ? 0
    : state.leftMode === 'icon' ? LEFT_W.icon
      : (state.ui.leftWidth || LEFT_W.open);
  const right = state.rightOpen ? (state.ui.rightWidth || 380) : 0;
  return Math.max(0, total - left - right);
}

/* 把 layout.widthMode 折算成 foliate 要的 max-inline-size。
   为什么 pct/full 也要折成绝对 px：foliate 会把这个值乘进 CSS 变量算网格
   （--_max-width: calc(max-inline-size * 栏数)），百分比会让 calc 失效。
   full 用可用宽度本身；pct 按可用宽度乘比例，并留一点余量给滚动条。 */
export function effectiveInlineSize() {
  const L = state.layout;
  const avail = textAvailWidth();
  if (L.widthMode === 'full') return avail > 0 ? avail : 99999;
  if (L.widthMode === 'pct') {
    const pct = Math.min(100, Math.max(40, Number(L.widthPct) || 100));
    /* 可用宽度拿不到时（还没挂载）退回固定值，别给 0 让正文消失 */
    return avail > 0 ? Math.max(320, Math.round(avail * pct / 100)) : (Number(L.width) || 760);
  }
  return Number(L.width) || 760;
}

export function applyUI() {
  const cols = $('#readerCols'); if (!cols) return;
  const lw = state.leftMode === 'open' ? (state.ui.leftWidth || LEFT_W.open) : (LEFT_W[state.leftMode] ?? 240);
  cols.style.setProperty('--left-w', lw + 'px');
  cols.style.setProperty('--right-w', (state.rightOpen ? (state.ui.rightWidth || 380) : 0) + 'px');
  document.body.classList.toggle('left-closed', state.leftMode === 'hidden');
  document.body.classList.toggle('left-icon', state.leftMode === 'icon');
  document.body.classList.toggle('right-closed', !state.rightOpen);
  document.body.classList.toggle('focus-mode', !!state.focus);
}

export function saveUI() {
  const narrow = window.matchMedia('(max-width: 1439px)').matches;
  settings.save({ ui: {
    left: state.leftMode,
    leftWidth: state.ui.leftWidth,
    rightWidth: state.ui.rightWidth,
    reading: state.ui.reading,
    /* 宽屏三栏与窄屏抽屉分开记，避免在笔记本上关掉后回大屏也打不开 */
    ...(narrow ? { rightOpenNarrow: state.rightOpen } : { rightOpen: state.rightOpen })
  } });
}

/* 只重算正文宽度，不重建文档、不重放标注 —— 给「拖动侧栏 / 窗口缩放」用。
   为什么不能直接调 applyLayout：它会重写整份 CSS 与工具栏，拖动时每帧都做太重，
   而且 setStyles 会触发文档重排导致正在拖的手感发涩。这里只改 max-inline-size
   一个属性，foliate 会自己重新分栏。
   导出给探针用：拖拽是 pointer 事件序列，探针无法稳定模拟连续拖动，
   直接调它验证「可用宽度变了 → 正文跟着变」这段逻辑。 */
export function reflowWidth() {
  const r = state.view?.renderer; if (!r) return;
  /* 合并同一帧内的多次调用：pointermove 触发频率远高于重排所需 */
  clearTimeout(rs.reflowTimer);
  rs.reflowTimer = setTimeout(() => {
    const px = effectiveInlineSize();
    const w = `${px}px`;
    if (r.getAttribute('max-inline-size') !== w) r.setAttribute('max-inline-size', w);
    const host = $('#readerHost');
    if (host) host.style.maxWidth = state.layout.widthMode === 'px' ? `${px}px` : 'none';
  }, 60);
}

/* 只负责应用参数与样式，不负责恢复位置（两部分拆开，避免互相抢） */
export function applyLayout() {
  /* 全局值作为新书的默认；当前书的排版按书记忆（规格要求「按书记忆……另有全局默认值」） */
  settings.save({ layout: { ...state.layout } });
  if (state.book) {
    state.book.layout = { ...state.layout };
    clearTimeout(rs.layoutSaveTimer);
    rs.layoutSaveTimer = setTimeout(() => { if (state.book) data.saveBook(state.book); }, 400);
  }
  const r = state.view?.renderer; if (!r) return;
  /* setAttribute 即使值相同也会触发重排，只在真正变化时设置，避免每次拖动字号都重建文档 */
  const c = String(state.layout.columns);
  /* 栏数先设，再设 max-inline-size 触发重排（栏数属性本身不触发 render） */
  if (r.getAttribute('max-column-count') !== c) r.setAttribute('max-column-count', c);
  /* 页宽：三种模式都折成绝对 px（pct/full 按正文可用宽度算）。
     必须用绝对 px 而不是百分比：foliate 把该值乘进 CSS 变量算网格
     （--_max-width: calc(max-inline-size * 栏数)），百分比会让 calc 失效。 */
  const px = effectiveInlineSize();
  const w = `${px}px`;
  /* 书页容器：只有 px 模式限宽并居中；pct/full 都是「相对可用空间」，
     容器必须放开，否则会被上一次的固定宽度夹住。 */
  const host = $('#readerHost');
  if (host) host.style.maxWidth = state.layout.widthMode === 'px' ? `${px}px` : 'none';
  if (r.getAttribute('max-inline-size') !== w) r.setAttribute('max-inline-size', w);
  /* 重排会让已画的高亮按旧 rect 落在错位置（切模式时 overlay 随文档重建直接消失），
     必须重放标注；applyAppearance 同时负责 setStyles，这里不再单独设置 */
  void applyAppearance();
  $('#readerToolbar').innerHTML = toolbarHTML();
}
