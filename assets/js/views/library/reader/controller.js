/* 阅读器主流程：进入 / 离开（阶段 5.2a 从 reader.js 抽出）
   enterReader：读设置 → 建外壳 → 打开 foliate view → 挂 foliate 事件（onRelocate / onLoad /
   onDrawAnnotation / onShowAnnotation / onCreateOverlay）→ 预热缓存 → 渲染面板 → 绑事件 → 计时。
   leaveReader：停计时、清陪读/临时高亮、关 view、落盘最后进度、释放 state.book 对整本 EPUB File 的引用。
   其余职责分别在 layout / panes / navigation / annotations / events / keyboard / appearance / cards 等模块。 */
import { state, data, readerCSS } from '../state.js';
import { librarySettings as settings } from '../settings.js';
import { $, toast } from '../../../lib/ui.js';
import { getChunks } from '../search.js';
import { refreshSessions } from '../ai.js';
import { startTimer, stopTimer } from '../stats.js';
import { resetCompanionPane } from '../companionUI.js';
import { resetGuidePane } from '../guideUI.js';
import { renderShell, toolbarHTML } from './shell.js';
import { applyUI, effectiveInlineSize } from './layout.js';
import { renderPanes } from './panes.js';
import { onRelocate } from './navigation.js';
import { onLoad } from './docEvents.js';
import { paintAllDocs, onDrawAnnotation, onShowAnnotation, onCreateOverlay } from './annotations.js';
import { bindEvents } from './events.js';
import { rs, LEFT_W, LEFT_RANGE, RIGHT_RANGE } from './readerState.js';
import { hideChapterWrapUp } from './wrapUp.js';

/* ---------- 打开 / 离开 ---------- */
export async function enterReader(root, bookId) {
  state.screen = 'reader'; state.bookId = bookId;
  state.sectionFraction = 0;
  state.book = await data.book(bookId);
  if (!state.book?.file) { toast('这本书的文件不见了，请重新导入', 'warn'); state.screen = 'shelf'; return false; }
  /* 这本书上次用的排版优先，没记过才用全局默认 */
  state.layout = { ...settings.get().layout, ...(state.book.layout || {}) };
  /* 规格是单栏限宽；旧书/旧设置里的双栏会产生空白第二页 */
  state.layout.columns = 1;
  /* 页宽：px 模式夹在 720–1800（旧设置可能留下 480 甚至更小，正文会缩成窄栏）；
     pct 夹在 40–100；widthMode 只认三个合法值，其余降级为 pct。
     老版本存的是 widthFull 布尔值，这里迁移成 widthMode='full'，避免用户设置丢失。 */
  state.layout.width = Math.min(1800, Math.max(720, Number(state.layout.width) || 760));
  state.layout.widthPct = Math.min(100, Math.max(40, Number(state.layout.widthPct) || 100));
  if (state.layout.widthFull === true && !state.layout.widthMode) state.layout.widthMode = 'full';
  delete state.layout.widthFull;
  if (!['px', 'pct', 'full'].includes(state.layout.widthMode)) state.layout.widthMode = 'pct';
  state.leftTab = 'toc'; state.rightTab = 'ai'; state.chat = []; state.sessionId = null;
  /* 恢复上次的栏位与阅读模式（规格：面板宽度 / 收起的栏 / 阅读模式要记忆） */
  const savedUI = settings.get().ui || {};
  state.leftMode = ['open', 'icon', 'hidden'].includes(savedUI.left) ? savedUI.left : 'open';
  const narrow = window.matchMedia('(max-width: 1439px)').matches;
  state.rightOpen = narrow ? savedUI.rightOpenNarrow === true : savedUI.rightOpen !== false;
  state.ui = {
    leftWidth: Math.min(LEFT_RANGE[1], Math.max(LEFT_RANGE[0], Number(savedUI.leftWidth) || LEFT_W.open)),
    rightWidth: Math.min(RIGHT_RANGE[1], Math.max(RIGHT_RANGE[0], Number(savedUI.rightWidth) || 380)),
    reading: savedUI.reading || 'compare'
  };
  if (state.ui.reading === 'focus') { state.leftMode = 'hidden'; state.rightOpen = false; }
  /* 窄屏默认把左栏收成图标条，别一进来就盖住正文（规格 4：<1024 单栏） */
  if (window.matchMedia('(max-width: 1023px)').matches && state.leftMode === 'open') state.leftMode = 'icon';
  state.focus = state.ui.reading === 'focus';
  document.body.classList.toggle('focus-mode', state.focus);
  renderShell(root);
  $('#readerToolbar').innerHTML = toolbarHTML();
  applyUI();
  try {
    if (state.view) { try { state.view.close(); } catch {} state.view.remove(); }
    state.view = document.createElement('foliate-view');
    $('#readerHost').append(state.view);
    await state.view.open(state.book.file);
    const r = state.view.renderer;
    r.setAttribute('flow', state.layout.mode === 'paginated' ? 'paginated' : 'scrolled');
    /* 顺序很重要：gap / 栏数先设，最后设 max-inline-size 触发重排。
       栏数属性本身不会触发 render，设晚了版面会停在默认双栏（iframe 被撑到约两倍宽）。 */
    r.setAttribute('gap', '4%'); r.setAttribute('margin', '4');
    r.setAttribute('max-column-count', String(state.layout.columns));
    const host = $('#readerHost');
    /* 页宽折成绝对 px；pct/full 依赖正文可用宽度，此刻左右栏已由 applyUI 设好 */
    const initPx = effectiveInlineSize();
    if (host) host.style.maxWidth = state.layout.widthMode === 'px' ? `${initPx}px` : 'none';
    /* 这个值会被直接塞进 CSS 变量（--_max-width: calc(...)），必须带单位；
       无单位会让滚动模式下的网格列失效，正文缩成 min-content 窄条。 */
    r.setAttribute('max-inline-size', `${initPx}px`);
    r.setStyles?.(readerCSS());
    state.view.addEventListener('relocate', onRelocate);
    state.view.addEventListener('load', onLoad);
    state.view.addEventListener('draw-annotation', onDrawAnnotation);
    state.view.addEventListener('show-annotation', onShowAnnotation);
    state.view.addEventListener('create-overlay', onCreateOverlay);
    $('#tbTitle').textContent = state.book.title || '';
    await state.view.init({ lastLocation: state.book.lastLoc || undefined });
    state.book.lastOpen = Date.now();
    if (!state.book.status || state.book.progress > 0) state.book.status = 'reading';
    await data.saveBook(state.book);
    $('#readerLoading')?.remove();
    /* 预热：把索引与标注提前读进内存缓存，首次搜索 / 开笔记面板不用等 IDB */
    void getChunks(state.bookId).catch(() => {});
    void data.annotations(state.bookId).catch(() => {});
    setTimeout(paintAllDocs, 300);
    await refreshSessions();
    renderPanes();
    bindEvents(root, { enterReader, leaveReader });
    startTimer();
    return true;
  } catch (e) {
    console.error(e);
    toast('这本书打不开：' + (e.message || e), 'warn');
    leaveReader();
    return false;
  }
}

export function leaveReader() {
  stopTimer();
  /* 离开阅读器时陪读会话与临时高亮都作废，否则下次进书会看到上一次的残留。
     resetCompanionPane 会先把这一轮陪读写入 studySessions，再清空面板状态。 */
  resetCompanionPane();
  resetGuidePane();
  hideChapterWrapUp();
  state.companionMarks = [];
  if (state.view) { try { state.view.close(); } catch {} state.view.remove(); state.view = null; }
  $('#selBar').hidden = true;
  document.body.classList.remove('focus-mode', 'left-closed', 'right-closed', 'left-icon');
  state.screen = 'shelf'; state.focus = false;
  /* 退出阅读器：把最后一刻的进度先落盘，再放掉 state.book 对整本 EPUB File 的引用。
     之前只关 view、不清 state.book，一本 20MB+ 的 File 会一直留到下次打开别的书。 */
  clearTimeout(rs.saveTimer);
  rs.saveTimer = null;
  const book = state.book;
  if (book) {
    if (state.lastCfi) book.lastLoc = state.lastCfi;
    book.progress = state.fraction || 0;
    book.status = book.progress >= 0.995 ? 'done' : (book.progress > 0 ? 'reading' : 'unread');
    state.book = null;
    void data.saveBook(book).catch(() => {});
  }
  state.bookId = null; state.chapter = ''; state.sectionIndex = 0; state.sectionFraction = 0; state.fraction = 0; state.lastCfi = null;
}
