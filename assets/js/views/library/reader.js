/* 阅读器：foliate-js 真实 EPUB 渲染 + 三栏面板 + 划词标注 + 搜索跳转 */
import { Overlayer as OL } from '../../foliate/overlayer.js';
import { storage } from '../../lib/storage.js';
import { librarySettings as settings } from './settings.js';
import { fontProvider } from '../../lib/fontProvider.js';
import { $, $$, esc, toast, modal, closeModal, setModalFoot, confirmBox, download, uid, fmtTime, today } from '../../lib/ui.js';
import { state, bus, data, readerCSS, hlColor, applyAppearance, currentBookTitle, chapterCount } from './state.js';
import { llmClient, friendlyError } from '../../lib/llmClient.js';
import { search, getChunks } from './search.js';
import { startTimer, stopTimer, noteChapterVisit, recordCardsGenerated } from './stats.js';
import { generateCardsForChapter } from './study/cardGen.js';
import { mountCompanion, resetCompanionPane, runCompanion } from './companionUI.js';
import { onChapterRelocate } from './study/chapterEnd.js';
import { aiPaneHTML, renderChat, refreshSessions, renderSkillQuick, ensureSkills, sendQuestion, saveCurrentSession, loadSession, newSession, saveAnswer, renderTemplate } from './ai.js';

let saveTimer = null, searchTimer = null, searchPage = 0, currentCitations = [];
/* 上一次 relocate 的时刻：用于算「在上一章停留了多久」，dwellTime 判据要用 */
let lastRelocateAt = 0;
const HL_KEYS = { y: '琥珀', g: '青绿', b: '湖蓝', r: '赭红' };

/* ---------- 三栏布局状态 ---------- */
/* 左栏三种形态的固定宽度；open 态由 state.ui.leftWidth 覆盖（可拖） */
const LEFT_W = { open: 240, icon: 56, hidden: 0 };
/* 左右栏的拖拽范围。左栏下限要放得下「▶ 编号 标题」，上限避免把正文挤没。 */
const LEFT_RANGE = [180, 420];
const RIGHT_RANGE = [320, 560];

/* 正文可用宽度（px）：整行宽减去左右栏与两条拖拽条。
   页宽的 pct 模式按它算，这样拖动侧栏时正文跟着变，不会溢出。 */
function textAvailWidth() {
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
function effectiveInlineSize() {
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

function applyUI() {
  const cols = $('#readerCols'); if (!cols) return;
  const lw = state.leftMode === 'open' ? (state.ui.leftWidth || LEFT_W.open) : (LEFT_W[state.leftMode] ?? 240);
  cols.style.setProperty('--left-w', lw + 'px');
  cols.style.setProperty('--right-w', (state.rightOpen ? (state.ui.rightWidth || 380) : 0) + 'px');
  document.body.classList.toggle('left-closed', state.leftMode === 'hidden');
  document.body.classList.toggle('left-icon', state.leftMode === 'icon');
  document.body.classList.toggle('right-closed', !state.rightOpen);
  document.body.classList.toggle('focus-mode', !!state.focus);
}
function saveUI() {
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
/* 三种阅读模式：对照学习 / 专注阅读 / 集中问答（规格第 5 节） */
async function applyReadingMode(mode) {
  state.ui.reading = mode;
  if (mode === 'focus') {
    state.leftMode = 'hidden'; state.rightOpen = false; state.focus = true;
    document.body.classList.add('focus-mode');
  } else {
    state.focus = false; document.body.classList.remove('focus-mode');
    if (mode === 'qa') {
      state.__prevRightWidth = state.ui.rightWidth;
      state.leftMode = 'icon'; state.rightOpen = true;
      state.ui.rightWidth = Math.max(480, state.ui.rightWidth || 380);
    } else {
      state.leftMode = 'open'; state.rightOpen = true;
      if (state.__prevRightWidth) { state.ui.rightWidth = state.__prevRightWidth; state.__prevRightWidth = null; }
    }
  }
  applyUI();
  await renderPanes();
  $('#readerToolbar').innerHTML = toolbarHTML();
  saveUI();
  toast(mode === 'focus' ? '专注阅读：按 Esc 退出' : mode === 'qa' ? '集中问答：左栏收起，AI 栏加宽' : '对照学习：目录与 AI 并排');
}

/* 只重算正文宽度，不重建文档、不重放标注 —— 给「拖动侧栏 / 窗口缩放」用。
   为什么不能直接调 applyLayout：它会重写整份 CSS 与工具栏，拖动时每帧都做太重，
   而且 setStyles 会触发文档重排导致正在拖的手感发涩。这里只改 max-inline-size
   一个属性，foliate 会自己重新分栏。
   导出给探针用：拖拽是 pointer 事件序列，探针无法稳定模拟连续拖动，
   直接调它验证「可用宽度变了 → 正文跟着变」这段逻辑。 */
let reflowTimer = null;
export function reflowWidth() {
  const r = state.view?.renderer; if (!r) return;
  /* 合并同一帧内的多次调用：pointermove 触发频率远高于重排所需 */
  clearTimeout(reflowTimer);
  reflowTimer = setTimeout(() => {
    const px = effectiveInlineSize();
    const w = `${px}px`;
    if (r.getAttribute('max-inline-size') !== w) r.setAttribute('max-inline-size', w);
    const host = $('#readerHost');
    if (host) host.style.maxWidth = state.layout.widthMode === 'px' ? `${px}px` : 'none';
  }, 60);
}

/* ---------- 外壳（只建一次，避免销毁 foliate-view） ---------- */
export function renderShell(root) {
  root.className = 'view flush';
  root.innerHTML = `
    <div class="reader-shell">
      <div class="reader-toolbar" id="readerToolbar"></div>
      <div class="reader-cols" id="readerCols">
        <div class="pane pane-left" id="leftPane"></div>
        <div class="pane-resizer left" id="leftResizer" title="拖拽调整左栏宽度"></div>
        <button class="edge-btn left" data-act="edge-left" title="展开目录">☰</button>
        <div class="reader-host" id="readerHost"><div class="reader-loading" id="readerLoading">正在打开这本书…</div></div>
        <button class="edge-btn right" data-act="edge-right" title="展开 AI">AI</button>
        <div class="pane-resizer" id="rightResizer" title="拖拽调整 AI 栏宽度"></div>
        <div class="pane pane-right" id="rightPane"></div>
      </div>
      <div id="readerFoot" style="height:26px;flex:0 0 26px;display:flex;align-items:center;gap:10px;padding:0 14px;border-top:1px solid var(--border);background:var(--surface);font-size:11.5px;color:var(--text-3)"></div>
    </div>`;
}

function toolbarHTML() {
  const L = state.layout;
  const mode = state.ui?.reading || 'compare';
  const tick = m => mode === m ? '<span>✓</span>' : '';
  return `
    <button class="icon-btn" data-act="back" title="返回书库">←</button>
    <span class="tb-title" id="tbTitle">${esc(currentBookTitle())}</span>
    <span class="tb-chap" id="tbChap"></span>
    <span style="flex:1"></span>
    <button class="icon-btn" data-act="gen-cards" title="把这一章生成复习卡片">卡片</button>
    <button class="icon-btn ${state.rightOpen ? 'on' : ''}" data-act="toggle-right" title="AI 对话 / 笔记">AI</button>
    <details class="tb-menu" id="tbMenu">
      <summary class="icon-btn" title="更多：阅读模式 / 外观 / 布局">⋯</summary>
      <div class="tb-menu-list">
        <button data-act="reading-mode" data-mode="compare">对照学习 ${tick('compare')}</button>
        <button data-act="reading-mode" data-mode="focus">专注阅读 ${tick('focus')}</button>
        <button data-act="reading-mode" data-mode="qa">集中问答 ${tick('qa')}</button>
        <div class="tb-menu-sep"></div>
        <button data-act="appearance">排版与外观</button>
        <button data-act="mode">${L.mode === 'paginated' ? '切换为按章滚动' : '切换为分页'}</button>
        <div class="tb-menu-sep"></div>
        <button data-act="left-hide">隐藏左栏</button>
        <button data-act="right-hide">隐藏右栏</button>
        <button data-act="layout-reset">重置布局</button>
      </div>
    </details>
    <span class="tb-progress" id="tbProgress">${Math.round((state.fraction || 0) * 100)}%</span>`;
}
function paneHead(tabs, active) {
  return `<div class="pane-head"><div class="pane-tabs">${tabs.map(([k, n]) => `<div class="pane-tab ${k === active ? 'on' : ''}" data-act="tab" data-tab="${k}">${n}</div>`).join('')}</div></div>`;
}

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
    bindEvents(root);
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
  state.companionMarks = [];
  if (state.view) { try { state.view.close(); } catch {} state.view.remove(); state.view = null; }
  $('#selBar').hidden = true;
  document.body.classList.remove('focus-mode', 'left-closed', 'right-closed', 'left-icon');
  state.screen = 'shelf'; state.focus = false;
  /* 退出阅读器：把最后一刻的进度先落盘，再放掉 state.book 对整本 EPUB File 的引用。
     之前只关 view、不清 state.book，一本 20MB+ 的 File 会一直留到下次打开别的书。 */
  clearTimeout(saveTimer);
  saveTimer = null;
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

/* ---------- foliate 事件 ---------- */
function onRelocate(e) {
  const d = e.detail;
  /* 章节结束判定要拿到「上一次」的章节与进度，所以必须在覆盖 state 之前先记下来。
     sectionFraction 是上一章的章内进度（foliate view 的 sectionFraction），
     不能再拿 d.fraction（整书进度）代替——那会造成跳章漏触发/短书误触发。 */
  const prevIndex = state.sectionIndex;
  const prevFraction = state.fraction;
  const prevSectionFraction = Number.isFinite(state.sectionFraction) ? state.sectionFraction : null;
  const prevDwellMs = Date.now() - (lastRelocateAt || Date.now());
  lastRelocateAt = Date.now();

  state.fraction = d.fraction || 0;
  state.sectionIndex = d.section?.current ?? 0;
  state.sectionFraction = Number.isFinite(d.sectionFraction)
    ? d.sectionFraction
    : (Number.isFinite(d.section?.fraction) ? d.section.fraction : 0);
  state.chapter = d.tocItem?.label || state.chapter;
  state.lastCfi = d.cfi || state.lastCfi;
  noteChapterVisit(state.sectionIndex);

  /* 判定走独立策略模块，判据本身不写在这里（用户要求保留换判据的余地） */
  const currIndex = state.sectionIndex;
  if (prevIndex !== currIndex) {
    /* 换章就撤掉上一章的陪读高亮：高亮锚在旧章的 CFI 上，留在新章里既画不出来
       也会让 state.companionMarks 越积越多。这一步与是否触发提问无关。 */
    clearCompanionMarks();
    const r = onChapterRelocate({
      prevIndex, currIndex, prevFraction, prevSectionFraction,
      currFraction: state.fraction, prevDwellMs, flow: state.layout?.mode, settings: settings.get()
    });
    if (r?.ended) {
      /* 提问针对刚读完的那一章（r.chapterIndex），不是刚翻到的新章 */
      void triggerCompanion(r.chapterIndex);
    } else {
      /* 没有触发章节结束（往回翻 / 跳章 / 已问过）时，上一章的陪读会话已经失效，
         必须清掉，否则新章节的面板里还挂着旧章节的问题（契约 2.2） */
      resetCompanionPane();
    }
  }
  const p = $('#tbProgress'); if (p) p.textContent = Math.round(state.fraction * 100) + '%';
  const c = $('#tbChap'); if (c) c.textContent = state.chapter || '';
  const foot = $('#readerFoot');
  const pg = state.view?.renderer?.page, pgs = state.view?.renderer?.pages;
  const pageNav = state.layout?.mode === 'paginated'
    ? `<span style="margin-left:12px;display:inline-flex;align-items:center;gap:4px"><button class="btn sm" data-act="page-prev" title="上一页">上一页</button><span>${Number.isFinite(pg) ? pg : '-'}/${Number.isFinite(pgs) ? pgs : '-'}</span><button class="btn sm" data-act="page-next" title="下一页">下一页</button></span>`
    : '';
  if (foot) foot.innerHTML = `<span>第 ${state.sectionIndex + 1} 章 / 共 ${chapterCount()} 章</span><span>进度 ${Math.round(state.fraction * 100)}%</span>${pageNav}
    <span style="margin-left:auto">跳转：<input id="gotoPct" class="inp" style="width:58px;display:inline-block;padding:2px 6px;font-size:11.5px" placeholder="%"> <button class="btn sm" data-act="goto-pct">前往</button></span>`;
  /* 目录高亮按 item 的稳定 key 比对，不比 label：真实书里「小结」「前言」这类标题会重复，
     按 label 高亮会同时点亮好几行。当前章若被折叠或不在可视区，重渲染左栏让它露出来；
     只在「当前 key 变了」时才重渲染，否则每次 relocate（翻页也算）都重建 DOM 会很卡。 */
  const activeKey = activeTocKey();
  if (activeKey !== state.__tocActiveKey) {
    state.__tocActiveKey = activeKey;
    if (state.leftTab === 'toc' && $('#leftBody')) void renderLeftBody();
  } else {
    $$('.toc-item').forEach(el => el.classList.toggle('on', el.dataset.key === activeKey));
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!state.book) return;
    state.book.lastLoc = d.cfi || state.book.lastLoc;
    state.book.progress = state.fraction;
    state.book.status = state.fraction >= 0.995 ? 'done' : (state.fraction > 0 ? 'reading' : 'unread');
    await data.saveBook(state.book);
  }, 600);
}
/* 导入书的 CSS 可能自带白底/固定宽度，主题样式在某些文档里会被盖掉：
   直接在文档根节点上写 important 背景色与文字色，保证深浅主题一致 */
function paintDoc(doc) {
  if (!doc?.documentElement) return;
  try {
    const cs = getComputedStyle(document.documentElement);
    const bg = cs.getPropertyValue('--bg').trim();
    const fg = cs.getPropertyValue('--text').trim();
    doc.documentElement.style.setProperty('background', bg, 'important');
    doc.documentElement.style.setProperty('color', fg, 'important');
    doc.body?.style.setProperty('background', bg, 'important');
    doc.body?.style.setProperty('color', fg, 'important');
  } catch { /* 文档尚未就绪 */ }
}
function paintAllDocs() {
  try { for (const c of state.view?.renderer?.getContents?.() || []) paintDoc(c.doc); } catch {}
}
function onLoad({ detail: { doc } }) {
  paintDoc(doc);
  doc.addEventListener('mouseup', e => onDocMouseup(doc, e));
  doc.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); void turnPage(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); void turnPage(-1); }
  });
  doc.addEventListener('wheel', maybeWheelTurn, { passive: false });
  doc.addEventListener('click', e => {
    if (e.target.tagName === 'IMG') {
      modal('图片', `<div style="text-align:center"><img src="${esc(e.target.src)}" style="max-width:100%;max-height:70vh;border-radius:8px"></div>`);
    }
  });
}
function onDrawAnnotation(e) {
  const { draw, annotation } = e.detail;
  const fn = annotation.kind === 'underline' ? OL.underline : OL.highlight;
  draw(fn, { color: annotation.kind === 'underline' ? hlColor('b') : hlColor(annotation.key || 'y') });
}
async function onCreateOverlay() {
  const list = await data.annotations(state.bookId);
  for (const a of list) {
    if (a.kind === 'highlight' || a.kind === 'underline') {
      try { state.view.addAnnotation({ value: a.cfi, key: a.color, kind: a.kind }); } catch {}
    }
  }
  /* 文档重建后 overlay 是空的，陪读的临时高亮也要重画，否则跳转后一换章就消失 */
  for (const cfi of (state.companionMarks || [])) {
    try { state.view.addAnnotation({ value: cfi, key: 'b', kind: 'highlight' }); } catch {}
  }
}
async function onShowAnnotation(e) {
  const list = await data.annotations(state.bookId);
  const a = list.find(x => x.cfi === e.detail.value);
  if (!a) return;
  const body = modal('标注', `
    <div class="note-card" style="cursor:default"><div class="nq">${esc(a.text)}</div>
      <div class="nm"><span>${esc(a.chapter || '')} · ${fmtTime(a.createdAt)}</span></div></div>
    <label class="field"><span>备注</span><textarea id="annNote" rows="3">${esc(a.note || '')}</textarea></label>`);
  setModalFoot(`<button class="btn sm" data-act="ann-save" data-id="${esc(a.id)}">保存备注</button>
    <button class="btn sm" data-act="ann-ask" data-text="${esc(a.text)}">问 AI 这段</button>
    <button class="btn sm danger" data-act="ann-del" data-id="${esc(a.id)}">删除</button>
    <button class="btn sm" data-act="close-modal">关闭</button>`);
  body.closest('.modal-mask').addEventListener('click', async ev => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'ann-save') { a.note = $('#annNote').value; await data.saveAnnotation(a); closeModal(); toast('备注已保存', 'ok'); renderPanes(); }
    else if (act === 'ann-del') {
      state.view?.deleteAnnotation?.({ value: a.cfi });
      await data.deleteAnnotation(a.id); closeModal(); renderPanes();
    } else if (act === 'ann-ask') { closeModal(); state.rightTab = 'ai'; renderPanes(); askAI('', ev.target.closest('[data-act]').dataset.text); }
  });
}

/* ---------- 划词 ---------- */
function onDocMouseup(doc, e) {
  const sel = doc.defaultView.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { hideSel(); return; }
  const text = sel.toString().trim();
  if (!text) { hideSel(); return; }
  const range = sel.getRangeAt(0);
  const frame = doc.defaultView.frameElement;
  const fr = frame ? frame.getBoundingClientRect() : { left: 0, top: 0 };
  const r = range.getBoundingClientRect();
  state.pending = { text, range };
  const bar = $('#selBar');
  bar.innerHTML = `
    ${Object.entries(HL_KEYS).map(([k, n]) => `<button data-act="hl" data-c="${k}" title="${n}高亮"><span class="dot" style="background:${hlColor(k)}"></span>${n}</button>`).join('')}
    <button data-act="underline">下划线</button>
    <button data-act="note">写笔记</button>
    <button data-act="excerpt-one">摘录</button>
    <button data-act="copy">复制</button>
    <button data-act="ask-sel">问 AI</button>`;
  bar.hidden = false;
  const bw = bar.offsetWidth, bh = bar.offsetHeight;
  bar.style.left = Math.max(8, Math.min(window.innerWidth - bw - 8, r.left + fr.left + r.width / 2 - bw / 2)) + 'px';
  bar.style.top = Math.max(8, r.top + fr.top - bh - 8) + 'px';
}
function hideSel() { const b = $('#selBar'); if (b) b.hidden = true; state.pending = null; }
async function addAnnotation(kind, color = 'y') {
  if (!state.pending || !state.view) return null;
  let cfi;
  try { cfi = state.view.getCFI(state.sectionIndex, state.pending.range); }
  catch (e) { toast('这段没法标注：' + (e.message || e), 'warn'); return null; }
  const rec = {
    id: uid(), bookId: state.bookId, cfi, kind, color,
    text: state.pending.text.slice(0, 400), note: '',
    chapter: state.chapter || '当前位置', createdAt: Date.now()
  };
  await data.saveAnnotation(rec);
  if (kind === 'highlight' || kind === 'underline') {
    try { state.view.addAnnotation({ value: cfi, key: color, kind }); } catch {}
  }
  try { state.view.deselect(); } catch {}
  hideSel(); renderPanes();
  toast(kind === 'excerpt' ? '已加入摘录' : kind === 'note' ? '已存为笔记' : '已标注', 'ok');
  return rec;
}

/* ---------- 左右栏 ---------- */
export async function renderPanes() {
  const left = $('#leftPane'), right = $('#rightPane');
  if (!left || !right) return;
  applyUI();
  const tabs = [['toc', '☰', '目录'], ['notes', '✎', '笔记'], ['marks', '⚑', '书签'], ['search', '⌕', '搜索']];
  const label = (tabs.find(t => t[0] === state.leftTab) || tabs[0])[2];
  /* 图标条常驻；面板展开时在右侧滑出，再点同一个图标收回（用户 2026-12-04 要求） */
  left.innerHTML = `<div class="left-rail" id="leftRail">${tabs.map(([k, ic, n]) =>
    `<button class="${state.leftMode === 'open' && state.leftTab === k ? 'on' : ''}" data-act="rail" data-tab="${k}" title="${n}">${ic}</button>`).join('')}</div>`
    + (state.leftMode === 'open'
      ? `<div class="left-panel" id="leftPanel">
           <div class="left-panel-head"><span>${label}</span><button data-act="left-collapse" title="收起面板">×</button></div>
           <div class="pane-body" id="leftBody"></div>
         </div>`
      : '');
  if (state.leftMode === 'open') await renderLeftBody();
  right.innerHTML = paneHead([['ai', 'AI 对话'], ['companion', '陪读'], ['notes', '笔记']], state.rightTab)
    + `<div class="pane-body" id="rightBody" style="padding:0;display:flex;flex-direction:column"></div>`;
  await renderRightBody();
}

/* 目录折叠状态：key 用 foliate 分配的 item.id（progress.js 的 assignIDs 按深度优先编号，
   同一本书每次打开都一致）。不能拿 label 当 key——真实书里「小结」「前言」这类标题会重复，
   用 label 会导致折叠一个连带折叠另一个。 */
const tocCollapsed = new Set();
let tocBookId = null;

/* 目录项的稳定 key：优先 foliate 的 id，退回 href，最后退回 label */
function tocKeyOf(item) {
  if (item?.id !== undefined && item.id !== null) return 'i' + item.id;
  if (item?.href) return 'h' + item.href;
  return 'l' + (item?.label || '');
}

/* 深度优先展开成扁平列表 —— 必须 DFS，不能「先列本层再列子层」。
   为什么：真实 EPUB 的 NCX 把子章节嵌在父项内部（第一部分 → 第1章 → 1.1），
   按层拼接会把「第二部分」排到「第1章」前面，层级关系整体错乱。
   折叠的节点不展开其子项，但仍保留自身这一行。

   activeAncestors：当前章到根路径上的所有 key。折叠节点若包含当前章，标 hidesActive，
   渲染时给出「当前章藏在这里」的提示——否则用户一收父章节，就再也看不出自己在哪一章。 */
function flattenToc(items, depth = 0, out = [], activeAncestors = null) {
  for (const item of items || []) {
    const key = tocKeyOf(item);
    const hasKids = !!item.subitems?.length;
    const collapsed = tocCollapsed.has(key);
    const hidesActive = collapsed && !!activeAncestors && activeAncestors.has(key);
    out.push({ item, depth, key, hasKids, collapsed, hidesActive });
    if (hasKids && !collapsed) flattenToc(item.subitems, depth + 1, out, activeAncestors);
  }
  return out;
}

/* 当前章到根的祖先 key 路径（不含自身）。找不到返回 null。 */
function tocAncestorKeys(items, targetKey, path = []) {
  for (const item of items || []) {
    const key = tocKeyOf(item);
    if (key === targetKey) return path;
    if (item.subitems?.length) {
      const r = tocAncestorKeys(item.subitems, targetKey, [...path, key]);
      if (r) return r;
    }
  }
  return null;
}

/* 按 key 在目录树里找那一项本身（用于在折叠的父项上显示当前章的名字） */
function findTocItemByKey(items, targetKey) {
  for (const item of items || []) {
    if (tocKeyOf(item) === targetKey) return item;
    if (item.subitems?.length) {
      const r = findTocItemByKey(item.subitems, targetKey);
      if (r) return r;
    }
  }
  return null;
}

/* 当前章节所在的目录项 key：relocate 时 foliate 给出 tocItem（就是 toc 里的那个对象），
   用它的 id 精确定位。比原来比对 label 可靠——label 重复时会高亮错行。 */
function activeTocKey() {
  const t = state.view?.lastLocation?.tocItem;
  if (!t) return null;
  return tocKeyOf(t);
}

/* 展开某个 key 的所有祖先，否则当前章藏在折叠节点里，滚动定位找不到它 */
function expandTocAncestors(items, targetKey, depth = 0, path = []) {
  for (const item of items || []) {
    const key = tocKeyOf(item);
    if (key === targetKey) {
      /* 找到了：把路径上每一层都从折叠集合里移除 */
      for (const k of path) tocCollapsed.delete(k);
      return true;
    }
    if (item.subitems?.length && expandTocAncestors(item.subitems, targetKey, depth + 1, [...path, key])) return true;
  }
  return false;
}

/* 自动展开只在「当前章节变了」时做一次。
   为什么必须记住上一次：renderLeftBody 会被折叠点击、窗口变化、relocate 反复调用，
   如果每次都按当前章展开祖先，用户手动收起的父章节会被立刻顶回来——
   表现为「正在读这个子章节时，它的父章节收不起来」。
   用户明确反馈过这个问题，所以折叠权必须高于自动定位，只在换章时让路一次。 */
let lastAutoExpandKey = null;

async function renderLeftBody() {
  const el = $('#leftBody'); if (!el) return;
  if (state.leftTab === 'toc') {
    const toc = state.view?.book?.toc || [];
    /* 换书时清掉折叠状态：上一本的 id 在新书里没有意义，留着会让新书莫名少几行 */
    if (tocBookId !== state.bookId) {
      tocCollapsed.clear(); tocBookId = state.bookId; lastAutoExpandKey = null;
    }
    const activeKey = activeTocKey();
    /* 只在当前章变化时自动展开祖先 + 滚动定位；重复渲染不打扰用户的折叠状态 */
    const shouldAutoReveal = !!activeKey && activeKey !== lastAutoExpandKey;
    if (shouldAutoReveal) {
      expandTocAncestors(toc, activeKey);
      lastAutoExpandKey = activeKey;
    }
    const activeAncestors = new Set(tocAncestorKeys(toc, activeKey) || []);
    const rows = flattenToc(toc, 0, [], activeAncestors);
    /* 当前章的名字：折叠时挂在「藏住它的那一行」上显示，用户不用展开就知道在哪一章。
       只取最后一段（「1.1 小节甲」而不是「第一部分 › 第1章 › 1.1 小节甲」）：
       左栏 240px 放不下完整路径，父项本身已经表达了上面的层级。 */
    const activeItem = activeKey ? findTocItemByKey(toc, activeKey) : null;
    const activeLabel = activeItem?.label || '';
    let n = 0;
    el.innerHTML = rows.length ? rows.map(({ item, depth, key, hasKids, collapsed, hidesActive }) => {
      n++;
      const isActive = key === activeKey;
      /* 三角只在有子项时出现；占位用同宽空 span，避免有无三角的行文字错位 */
      const caret = hasKids
        ? `<span class="toc-caret${collapsed ? '' : ' open'}" data-act="toc-fold" data-key="${esc(key)}">▶</span>`
        : '<span class="toc-caret ghost"></span>';
      const label = item.label || '未命名章节';
      /* hidesActive：这一行折叠着，而当前读的章节就在它里面。
         240px 的左栏放不下「父章节名 + 当前章名」两个完整标题（实测会把
         父章节名挤成「第一部…」），所以提示不塞在同一行，而是单独占一行小字，
         缩进对齐子级。父章节名保持完整，当前章名也能读全。 */
      const hintRow = hidesActive && activeLabel
        ? `<div class="toc-holds-row" data-act="toc-reveal" data-key="${esc(key)}"
             title="当前正在读：${esc(activeLabel)}（点击展开）"
             style="padding-left:${6 + (depth + 1) * 14}px">↳ ${esc(activeLabel)}</div>`
        : '';
      /* title 用原生提示而不是自绘浮层：左栏是 overflow:auto 的滚动容器，
         自绘浮层会被裁掉；原生提示不受裁剪影响，也不需要额外 JS。 */
      return `<div class="toc-item${isActive ? ' on' : ''}${hidesActive ? ' holds-active' : ''}" data-act="chapter" data-href="${esc(item.href || '')}"
        data-label="${esc(item.label || '')}" data-key="${esc(key)}" title="${esc(label)}"
        style="padding-left:${6 + depth * 14}px">
        ${caret}<span class="toc-n">${n}</span><span class="toc-label">${esc(label)}</span></div>${hintRow}`;
    }).join('') : '<div class="empty">这本书没有目录</div>';
    /* 当前章滚到可视区中部：长目录里进书时能立刻看到自己在哪。
       同样只在换章时滚，否则每次折叠重绘都会把列表跳回去。 */
    if (shouldAutoReveal) {
      const cur = el.querySelector('.toc-item.on');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'center' });
    }
  } else if (state.leftTab === 'notes' || state.leftTab === 'marks') {
    const list = state.leftTab === 'notes'
      ? (await data.annotations(state.bookId)).filter(a => a.kind !== 'bookmark')
      : await data.bookmarks(state.bookId);
    cachedNotes = list;
    const shown = state.__noteShown || 150;
    el.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:8px">
        <input id="noteFilter" class="inp" placeholder="搜索…" value="${esc(state.__noteFilter || '')}" style="font-size:12px">
        <select id="noteColor" class="inp" style="width:78px;font-size:12px">
          <option value="">全部色</option>${Object.entries(HL_KEYS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}
        </select></div>
      <div id="noteList">${noteListHTML(list, state.__noteFilter || '', state.__noteColor || '', shown)}</div>
      ${state.leftTab === 'notes' ? '<button class="btn sm wide mt12" data-act="export-excerpts">导出摘录</button>' : '<button class="btn sm wide mt12" data-act="add-mark">在此时添加书签</button>'}`;
  } else {
    el.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:8px">
        <input id="searchInput" class="inp" placeholder="书内搜索…" value="${esc(state.searchQuery)}" style="font-size:12px">
      </div>
      <div class="seg" style="margin-bottom:8px">
        <button data-act="search-scope" data-v="book" class="${state.searchScope === 'book' ? 'on' : ''}">本书</button>
        <button data-act="search-scope" data-v="all" class="${state.searchScope === 'all' ? 'on' : ''}">全库</button>
      </div>
      <div id="searchResults">${searchResultsHTML()}</div>`;
  }
}
function noteListHTML(list, filter, color, limit = 150) {
  const f = String(filter || '').toLowerCase();
  const all = list.filter(a => (!f || (a.text || '').toLowerCase().includes(f) || (a.note || '').toLowerCase().includes(f)) && (!color || a.color === color));
  if (!all.length) return '<div class="empty">还没有内容</div>';
  /* 万级标注不做一次性渲染：先出前 limit 条，底部按钮再加量，避免上千 DOM 卡住滚动 */
  const rows = all.slice(0, limit);
  const more = all.length > rows.length
    ? `<button class="btn sm wide mt12" data-act="note-more">显示更多（已显示 ${rows.length} / 共 ${all.length}）</button>`
    : (all.length > 150 ? `<div class="hint" style="text-align:center;margin-top:8px">已显示全部 ${all.length} 条</div>` : '');
  const byChapter = {};
  for (const a of rows) (byChapter[a.chapter || '未分章'] ||= []).push(a);
  return Object.entries(byChapter).map(([ch, arr]) => `
    <div style="font-size:11.5px;color:var(--text-3);margin:10px 0 6px">${esc(ch)}</div>
    ${arr.map(a => `<div class="note-card" data-act="goto-note" data-cfi="${esc(a.cfi)}" data-id="${esc(a.id)}">
      <div class="nq" style="border-left-color:${hlColor(a.color || 'y')}">${esc((a.text || '').slice(0, 90))}</div>
      ${a.note ? `<div style="margin-top:5px;font-size:12px;color:var(--text-2)">${esc(a.note)}</div>` : ''}
      <div class="nm"><span>${esc(a.kind || '标注')} · ${fmtTime(a.createdAt)}</span>
        <span data-act="del-note" data-id="${esc(a.id)}" style="color:var(--text-3)">删除</span></div></div>`).join('')}`).join('') + more;
}
function searchResultsHTML() {
  const list = state.searchResults || [];
  if (!list.length) return `<div class="empty">${state.searchQuery ? '没有找到相关内容' : '输入关键词开始搜索'}</div>`;
  const per = 10, pages = Math.ceil(list.length / per);
  const page = Math.min(searchPage, Math.max(0, pages - 1));
  const rows = list.slice(page * per, page * per + per);
  const q = esc(state.searchQuery);
  return rows.map(r => `<div class="sr-item" data-act="goto-search" data-href="${esc(r.href)}" data-book="${esc(r.bookId)}">
      ${r.bookTitle !== state.book?.title ? `<div class="c">《${esc(r.bookTitle)}》</div>` : ''}
      <div class="c">${esc(r.chapter)}</div>
      <div>${esc(r.excerpt).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), m => `<mark>${m}</mark>`)}</div>
    </div>`).join('')
    + `<div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-size:11.5px;color:var(--text-3)">
        <span>共 ${list.length} 条 · 第 ${page + 1}/${pages} 页</span>
        <span><button class="btn sm" data-act="search-page" data-d="-1">上一页</button> <button class="btn sm" data-act="search-page" data-d="1">下一页</button></span></div>`;
}
async function renderRightBody() {
  const el = $('#rightBody'); if (!el) return;
  if (state.rightTab === 'ai') {
    el.innerHTML = `<div style="flex:1;min-height:0;display:flex;flex-direction:column;padding:10px" id="aiScroll">${aiPaneHTML()}</div>`;
    renderChat(); renderSkillQuick(); bindAIPane(el);
  } else if (state.rightTab === 'companion') {
    mountCompanion(el);
  } else {
    const list = await data.annotations(state.bookId);
    el.innerHTML = `<div style="flex:1;overflow-y:auto;padding:10px">${noteListHTML(list, '', '')}</div>`;
  }
}

/* ---------- AI 面板交互 ---------- */
function bindAIPane(el) {
  el.onclick = async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act;
    if (act === 'chat-send') {
      const q = $('#chatText')?.value.trim();
      if (q) { await askAI(q, state.__pendingSelection || ''); state.__pendingSelection = ''; }
    }
    else if (act === 'chat-stop') { state.abort?.abort(); state.streaming = false; }
    else if (act === 'chat-clear') { await newSession(); renderChat(); }
    else if (act === 'skill-run') {
      const skills = await ensureSkills(), sk = skills.find(s => s.id === t.dataset.id);
      if (sk && sk.enabled === false) { toast(`「${sk.name}」已关闭，可在技能页重新启用`, 'warn'); return; }
      const q = $('#chatText')?.value.trim() || '';
      /* 模板里带 {{context}} 的技能靠当前章节上下文就能跑；都不带的（如阅读向导）空跑没意义，提示用户 */
      const tpl = String(sk?.user || '');
      if (!q && !state.pending?.text && !tpl.includes('{{context}}')) { toast('先在输入框写一句问题，或选中一段文字再点技能', 'warn'); return; }
      if (sk) await askAI(q, state.pending?.text || '', sk);
    }
    else if (act === 'cite') {
      const n = +t.dataset.n, c = currentCitations[n - 1];
      if (c) { await state.view?.goTo(c.href || c.cfi); toast('已跳到依据所在章节', 'ok'); }
    }
    else if (act === 'answer-note' || act === 'answer-excerpt') {
      const last = [...state.chat].reverse().find(m => m.role === 'ai');
      if (last) await saveAnswer(act === 'answer-excerpt' ? 'excerpt' : 'note', last.content);
    }
    else if (act === 'session-new') { await newSession(); await refreshSessions(); renderPanes(); }
    else if (act === 'session-del') {
      if (state.sessionId) { await data.deleteSession(state.sessionId); state.sessionId = null; state.chat = []; await refreshSessions(); renderPanes(); }
    } else if (act === 'session-rename') {
      const name = prompt('会话名称', '新对话');
      if (name && state.sessionId) { const s = (await data.sessions(state.bookId)).find(x => x.id === state.sessionId); if (s) { s.name = name; await data.saveSession(s); await refreshSessions(); renderPanes(); } }
    }
  };
  el.onchange = async e => {
    if (e.target.id === 'sessionPick' && e.target.value) { await loadSession(e.target.value); renderChat(); }
  };
  /* 回车发送，Shift+回车换行；中文输入法组合中不触发 */
  el.onkeydown = e => {
    if (e.target.id !== 'chatText') return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      document.getElementById('sendBtn')?.click();
    }
  };
}
async function askAI(question, selection = '', skill = null) {
  if (state.streaming) { toast('上一条回答还在输出，请稍候或点「中断」', 'warn'); return; }
  const shown = question || (skill ? skill.name : '就选段提问');
  state.chat.push({ role: 'user', content: shown });
  if (selection) state.chat.push({ role: 'notice', content: `已附带选中的 ${selection.length} 字作为上下文锚点` });
  const notice = { role: 'notice', content: '' };
  notice.content = '正在思考…';
  state.chat.push(notice);
  renderChat();
  const aiMsg = { role: 'ai', content: '', citations: [], mode: '' };
  state.chat.push(aiMsg);
  state.streaming = true;
  const send = $('#sendBtn'), stop = $('#stopBtn');
  if (send) send.hidden = true; if (stop) stop.hidden = false;
  try {
    const res = await sendQuestion({
      question, selection, skill,
      onMeta: ({ citations, mode, count, agent, toolsUnsupported }) => {
        currentCitations = citations;
        notice.content = toolsUnsupported
          ? '模型不支持工具调用，已退回直接回答（仍可正常聊天）'
          : agent
            ? 'Agent 模式：模型可自行决定读章节或联网搜索'
            : '本次会把你的问题直接发送到你配置的模型端点（不检索书籍）';
        aiMsg.citations = citations;
        renderChat();
      },
      onStep: step => {
        const r = step?.result || {};
        if (step?.type === 'tool-start') {
          notice.content = step.name === 'read_chapter'
            ? `正在读取第 ${(Number(step.args?.index) || 0) + 1} 章…`
            : step.name === 'web_search'
              ? `正在联网搜索「${step.args?.query || ''}」…`
              : step.name === 'web_fetch'
                ? '正在读取网页正文…'
                : '正在调用工具…';
        } else if (step?.type === 'tool-done') {
          if (step.name === 'read_chapter') {
            notice.content = r.error
              ? `读取章节失败（${r.error}），继续用已有信息回答`
              : `已读取「${r.title || '章节'}」${r.chars || 0} 字${r.truncated ? '（截断）' : ''}，继续思考…`;
          } else if (step.name === 'web_fetch') {
            notice.content = r.ok === false
              ? `读取网页失败（${r.error}），继续用已有信息回答`
              : `已读取网页「${r.title || '未命名'}」${r.chars || 0} 字，继续思考…`;
          } else {
            notice.content = r.ok === false
              ? `联网搜索失败（${r.error}），继续用已有信息回答`
              : `已搜到 ${r.items?.length || 0} 条（${r.provider || '搜索'}），继续思考…`;
          }
        }
        renderChat();
      },
      onDelta: (_c, full) => { aiMsg.content = full; renderChat(); }
    });
    aiMsg.content = res.text || '（没有返回内容）';
    aiMsg.mode = res.mode || '';
  } catch (err) {
    /* 中断要保留已经流出来的半截回答，直接盖成提示会把用户想看的内容弄丢 */
    const partial = aiMsg.content || '';
    /* 上游（模型服务）的原始错误要露出来，否则「请求被拒绝」这类兜底文案没法定位问题 */
    const detail = err?.detail && err?.kind !== 'network' ? `\n\n上游信息：${String(err.detail).slice(0, 200)}` : '';
    aiMsg.content = err?.name === 'AbortError'
      ? (partial ? partial + '\n\n（已中断）' : '已中断本次回答。')
      : `⚠ ${friendlyError(err)}${detail}`;
    aiMsg.mode = '';
  } finally {
    state.streaming = false;
    if (send) send.hidden = false; if (stop) stop.hidden = true;
    const ta = $('#chatText'); if (ta) ta.value = '';
    renderChat();
    await saveCurrentSession();
    await refreshSessions();
  }
}

/* ---------- 摘录导出 ---------- */
async function exportExcerpts(fmt) {
  const list = (await data.annotations(state.bookId)).filter(a => a.kind === 'excerpt' || a.kind === 'note' || a.kind === 'highlight');
  if (!list.length) { toast('还没有可导出的摘录', 'warn'); return; }
  const lines = list.map((a, i) => fmt === 'md'
    ? `## ${i + 1}. ${a.chapter || '未分章'}\n\n> ${a.text}\n\n${a.note ? '备注：' + a.note + '\n\n' : ''}位置：\`${a.cfi || '—'}\`\n`
    : `${i + 1}. [${a.chapter || '未分章'}] ${a.text}${a.note ? '  备注：' + a.note : ''}  位置：${a.cfi || '—'}`);
  const head = fmt === 'md' ? `# 《${currentBookTitle()}》摘录\n\n导出时间：${today()}\n\n` : `《${currentBookTitle()}》摘录  导出时间：${today()}\n\n`;
  download(`${currentBookTitle()}-摘录.${fmt}`, head + lines.join('\n'), fmt === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8');
  toast(`已导出 ${list.length} 条`, 'ok');
}

/* ---------- 外观 / 模式 ---------- */
let layoutSaveTimer = null, restoreTimer = null;
let restoreFractionTimers = [];
let lastWheelTurn = 0;
/* 只负责应用参数与样式，不负责恢复位置（两部分拆开，避免互相抢） */
function applyLayout() {
  /* 全局值作为新书的默认；当前书的排版按书记忆（规格要求「按书记忆……另有全局默认值」） */
  settings.save({ layout: { ...state.layout } });
  if (state.book) {
    state.book.layout = { ...state.layout };
    clearTimeout(layoutSaveTimer);
    layoutSaveTimer = setTimeout(() => { if (state.book) data.saveBook(state.book); }, 400);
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
/* 字号/行距/页宽/字体变更后按 CFI 精确回位：
   重排完成时机不确定，必须等样式落定再跳，否则会跳到旧布局的位置（实测会前移半页）；
   同一 CFI 重复跳转是幂等的，补跳一次兜住慢重排。 */
function restoreCfi(cfi) {
  if (!cfi || !state.view) return;
  clearTimeout(restoreTimer);
  restoreTimer = setTimeout(() => {
    state.view?.goTo(cfi).catch(() => {});
    setTimeout(() => state.view?.goTo(cfi).catch(() => {}), 400);
  }, 180);
}
/* 分页↔滚动切换会重建文档，此刻 CFI 的 rect 不可靠，只能按「书级进度」回位（误差一页内） */
function cancelRestoreFraction() {
  for (const t of restoreFractionTimers) clearTimeout(t);
  restoreFractionTimers = [];
}
function restoreFraction(frac) {
  cancelRestoreFraction();
  if (!(frac > 0)) return;
  /* 只排一次：切 flow 的重排很快落定；原来 300/800/1500 三连发，用户刚翻的页
     会在 300ms 被 goToFraction(旧位置) 拉回第 1 页（2026-12-17 复现）。 */
  restoreFractionTimers.push(setTimeout(() => {
    restoreFractionTimers = [];
    state.view?.goToFraction(frac).catch(() => {});
  }, 300));
}
/* 所有「用户主动翻页」都走这里：先取消切模式后的回位定时器，再翻页。 */
function turnPage(dir) {
  cancelRestoreFraction();
  if (!state.view) return;
  return dir > 0 ? state.view.next() : state.view.prev();
}
/* 分页模式的滚轮翻页（累计阈值 + 350ms 防抖，避免触控板惯性连翻多页） */
function maybeWheelTurn(e) {
  if (state.layout?.mode !== 'paginated' || e.ctrlKey) return;
  if (Math.abs(e.deltaY) < 4) return;
  e.preventDefault();
  const now = Date.now();
  if (now - lastWheelTurn < 350) return;
  lastWheelTurn = now;
  void turnPage(e.deltaY > 0 ? 1 : -1);
}
function appearancePop() {
  const L = state.layout;
  /* 滑块旁的数值必须随拖动实时更新，所以每个 label 里放一个独立的 <b> 承接。
     原来把数值写死在 label 文本里（「字号（17px）」），而 modal 只渲染一次，
     拖动时自然纹丝不动 —— 这是用户反馈的第 3 个问题。
     id 用 layXxxVal 统一命名，下面 syncLayVals() 一处刷新。 */
  const avail = textAvailWidth();
  /* 字体选择改成自定义列表而不是原生 <select>：原生 select 的选项里塞不了按钮，
     而需求是「鼠标移到字体右侧出现 X」。列表自己渲染，删除按钮才有地方放。 */
  const fonts = fontProvider.list();
  const curFont = fonts.find(f => f.id === L.font) || fonts[0] || { name: '—', id: '' };
  modal('排版与外观', `
    <div class="row2">
      <label class="field"><span>字号（<b id="layFsVal">${L.fs}</b> px）</span><input type="range" id="layFs" min="13" max="26" value="${L.fs}"></label>
      <label class="field"><span>行距（<b id="layLhVal">${L.lh}</b>）</span><input type="range" id="layLh" min="1.4" max="2.4" step="0.1" value="${L.lh}"></label>
    </div>
    <div class="row2">
      <label class="field"><span>段间距（<b id="layParaVal">${L.para}</b> px）</span><input type="range" id="layPara" min="0" max="28" value="${L.para}"></label>
      <label class="field"><span>首行缩进（<b id="layIndentVal">${L.indent}</b> 字）</span><input type="range" id="layIndent" min="0" max="4" step="0.5" value="${L.indent}"></label>
    </div>
    <div class="field">
      <span>页宽（<b id="layWVal"></b>）</span>
      <div class="seg" style="margin:4px 0 8px">
        <button data-act="lay-wmode" data-v="pct" class="${L.widthMode === 'pct' ? 'on' : ''}">按比例</button>
        <button data-act="lay-wmode" data-v="px" class="${L.widthMode === 'px' ? 'on' : ''}">固定像素</button>
        <button data-act="lay-wmode" data-v="full" class="${L.widthMode === 'full' ? 'on' : ''}">占满</button>
      </div>
      <input type="range" id="layW" min="40" max="100" step="1" value="${L.widthPct}" style="display:${L.widthMode === 'pct' ? 'block' : 'none'}">
      <input type="range" id="layWPx" min="480" max="1800" step="20" value="${L.width}" style="display:${L.widthMode === 'px' ? 'block' : 'none'}">
      <div class="hint" style="margin-top:4px">「按比例」按正文可用宽度算（拖动左右栏时自动跟着变）；「占满」不留白；「固定像素」不随侧栏变化。</div>
    </div>
    <div class="row2">
      <div class="field"><span>字体</span>
        <div class="font-pick" id="layFontPick">
          <button type="button" class="font-pick-btn" data-act="font-pick-toggle">
            <span class="font-pick-cur">${esc(curFont.name)}</span><span class="font-pick-chev">▾</span>
          </button>
          <div class="font-pick-list" id="layFontList" hidden>
            ${fonts.map(f => `<div class="font-pick-row ${f.id === L.font ? 'on' : ''}" data-act="font-pick-row" data-font-id="${esc(f.id)}">
              <span class="font-pick-name">${esc(f.name)}</span>
              <button type="button" class="font-del" data-act="font-del" data-font-id="${esc(f.id)}" data-font-name="${esc(f.name)}" title="删除字体">×</button>
            </div>`).join('')}
          </div>
        </div>
        ${fontProvider.hasHidden() ? '<button type="button" class="font-reset" data-act="font-reset">恢复默认字体</button>' : ''}
      </div>
      <div class="field"><span>&nbsp;</span>
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;color:var(--text-2);min-height:30px">
          <input type="checkbox" id="layOverride" ${L.overrideLayout ? 'checked' : ''} style="width:auto;margin:0">
          <span style="margin:0">强制使用上面的排版</span>
        </label>
      </div>
    </div>
    <label class="field"><span>上传字体文件（.ttf / .otf / .woff2）</span><input type="file" id="layFontFile" accept=".ttf,.otf,.woff2"></label>
    <div class="hint">默认<b>尊重原书排版</b>：字号、行距、缩进、段距只在书没声明时才用上面的值，书自己怎么写就怎么显示（多数中文书自带 2 字缩进与标题居中）。勾选「强制使用上面的排版」才会覆盖。颜色一律跟随全局主题；参数按书记忆，同时作为全局默认值。</div>`);

  /* 把当前值刷进各个 <b>。拖动与切换单位都调它，保证显示与滑块同步。 */
  const syncLayVals = () => {
    const set = (id, v) => { const el = $('#' + id); if (el) el.textContent = v; };
    set('layFsVal', state.layout.fs);
    set('layLhVal', state.layout.lh);
    set('layParaVal', state.layout.para);
    set('layIndentVal', state.layout.indent);
    const a = textAvailWidth();
    const px = effectiveInlineSize();
    set('layWVal', state.layout.widthMode === 'full'
      ? `占满 · 约 ${px}px`
      : state.layout.widthMode === 'pct'
        ? `${state.layout.widthPct}% · 约 ${px}px（可用 ${a}px）`
        : `${state.layout.width}px`);
  };
  syncLayVals();

  const mask = document.querySelector('.modal-mask');
  mask.addEventListener('input', e => {
    const id = e.target.id;
    if (id === 'layFs') state.layout.fs = +e.target.value;
    if (id === 'layLh') state.layout.lh = +e.target.value;
    if (id === 'layW') state.layout.widthPct = +e.target.value;
    if (id === 'layWPx') state.layout.width = +e.target.value;
    if (id === 'layPara') state.layout.para = +e.target.value;
    if (id === 'layIndent') state.layout.indent = +e.target.value;
    if (['layFs', 'layLh', 'layW', 'layWPx', 'layPara', 'layIndent'].includes(id)) {
      syncLayVals();
      const keep = state.lastCfi;   // 先记位置：重排会改写 relocate，晚拿就不是原位置了
      applyLayout();
      restoreCfi(keep);
    }
  });
  /* 面板里的按钮都用 data-act 分派（原生 select 已换成自定义列表，见字体区块） */
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    const act = t?.dataset.act;
    if (!act) return;

    if (act === 'font-pick-toggle') {
      const list = $('#layFontList');
      if (list) list.hidden = !list.hidden;
      return;
    }
    if (act === 'font-pick-row') {
      const id = t.dataset.fontId;
      if (!id || id === state.layout.font) { const l = $('#layFontList'); if (l) l.hidden = true; return; }
      const keep = state.lastCfi;
      state.layout.font = id;
      applyLayout();
      restoreCfi(keep);
      appearancePop();   // 重开面板：按钮上的字体名与选中态要跟着变
      return;
    }
    if (act === 'font-del') {
      /* 点 X 不能顺带触发整行的「选中」：行和删除按钮是父子关系，必须阻止冒泡 */
      e.stopPropagation();
      const id = t.dataset.fontId;
      const name = t.dataset.fontName || '';
      const yes = await confirmBox('删除字体', `确定删除字体「${name}」吗？删除后需要重新上传才能使用。`);
      if (!yes) { appearancePop(); return; }   // confirmBox 会把面板顶掉，取消后要还原
      try {
        const wasCurrent = state.layout.font === id;
        await fontProvider.remove(id);
        /* 删的正是当前字体：切到剩下的第一个。不能让 layout.font 指向已删除的 id，
           否则 css() 只能拿兜底值，界面看起来像「字体没生效」。 */
        if (wasCurrent) state.layout.font = fontProvider.list()[0]?.id || 'serif';
        const keep = state.lastCfi;
        applyLayout();
        restoreCfi(keep);
        toast(`字体「${name}」已删除`, 'ok');
      } catch (err) {
        toast(err.message || '删除失败', 'warn');
      }
      appearancePop();
      return;
    }
    if (act === 'font-reset') {
      await fontProvider.restoreDefaults();
      toast('已恢复默认字体', 'ok');
      appearancePop();
      return;
    }
    if (act === 'lay-wmode') {
      state.layout.widthMode = t.dataset.v;
      const keep = state.lastCfi;
      applyLayout();
      restoreCfi(keep);
      appearancePop();   // 重开面板：切换单位要换滑块本身，不只是改数值
      return;
    }
  });
  mask.addEventListener('change', async e => {
    if (e.target.id === 'layOverride') {
      const keep = state.lastCfi;
      state.layout.overrideLayout = !!e.target.checked;
      applyLayout();
      restoreCfi(keep);
      toast(state.layout.overrideLayout ? '已改为强制我的排版' : '已改回尊重原书排版', 'ok');
    }
    if (e.target.id === 'layFontFile' && e.target.files[0]) {
      try { const name = await fontProvider.add(e.target.files[0]); toast(`字体「${name}」已加载`, 'ok'); appearancePop(); }
      catch (err) { toast('字体加载失败：' + err.message, 'warn'); }
    }
  });
}

/* ---------- 陪读原文定位 ---------- */
/* 陪读高亮是临时的：不进 annotations store（那是用户自己的标注），
   只存在内存里，切章或关闭时清掉，避免污染用户的标注列表。 */
function clearCompanionMarks() {
  const marks = state.companionMarks || [];
  for (const cfi of marks) {
    try { state.view?.deleteAnnotation?.({ value: cfi }); } catch {}
  }
  state.companionMarks = [];
}

async function gotoCompanionExcerpt(cfi) {
  if (!cfi || !state.view) return;
  try {
    clearCompanionMarks();
    await state.view.goTo(cfi);
    /* 高亮要等目标章节渲染完才画得上；goTo 是异步的，延一帧再画 */
    setTimeout(() => {
      try {
        state.view?.addAnnotation?.({ value: cfi, key: 'b', kind: 'highlight' });
        state.companionMarks = [cfi];
      } catch {}
    }, 260);
    toast('已跳到原文', 'ok');
  } catch (e) {
    toast('跳转失败：' + (e?.message || e), 'warn');
  }
}
window.addEventListener('wb:companion-goto', e => { void gotoCompanionExcerpt(e.detail?.cfi); });

/* ---------- 陪读触发 ---------- */
/* 章节结束触发：默认只在章节结束时介入，其余触发点由设置里的开关决定（契约 1.3）。
   这里不做去重，去重已在 chapterEnd.js 内部按章记录。 */
async function triggerCompanion(chapterIndex) {
  const trig = settings.get().study?.trigger;
  if (trig?.chapterEnd?.enabled === false) return;
  if (!llmClient.isConfigured('chat')) return;   // 没配模型就静默跳过，不打扰阅读
  /* 陪读要占用右侧面板，先把它打开到「陪读」Tab，否则用户看不到问题 */
  if (!state.rightOpen) state.rightOpen = true;
  state.rightTab = 'companion';
  if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; document.body.classList.remove('focus-mode'); }
  await renderPanes();
  $('#readerToolbar').innerHTML = toolbarHTML();
  saveUI();
  await runCompanion({
    bookId: state.bookId,
    chapterIndex,
    /* 传空串会让 prompt 里的章节标题变成「当前章节」，模型不知道问的是哪一章。
       state.chapter 此刻已是被翻过去的新章，所以按 chapterIndex 从目录里取旧章标题。 */
    chapterTitle: chapterTitleOf(chapterIndex),
    bookTitle: state.book?.title || '',
    count: trig?.chapterEnd?.count || 3
  });
}

/* 按章节 index 从目录里取标题；取不到就返回空串，让 companion.js 用它的兜底文案 */
function chapterTitleOf(index) {
  try {
    const toc = state.view?.book?.toc || [];
    const flat = [];
    const walk = items => { for (const t of items || []) { flat.push(t); if (t.subitems) walk(t.subitems); } };
    walk(toc);
    return flat[index]?.label || '';
  } catch { return ''; }
}

/* ---------- 生成复习卡片 ---------- */
/* 手动触发而非章节结束自动调用：一本 200 章的书自动生成会产生上千张卡，token 成本不可控 */
async function generateCards() {
  const bookId = state.bookId;
  const chapterIndex = state.sectionIndex ?? 0;
  if (!bookId) return;
  /* 没配模型就别走后面那一串读写，直接引导去设置 */
  if (!llmClient.isConfigured('chat')) {
    toast('还没有配置对话模型。到「设置」里填 Base URL 与模型名后就能生成卡片。', 'warn');
    return;
  }

  /* 同一章已有卡片时先问一句，避免反复点生成把重复题塞满库 */
  const existing = (await storage.listCards(bookId)).filter(c => String(c.chapterId) === String(chapterIndex));
  if (existing.length) {
    const ok = await confirmBox('这一章已经有卡片', `已有 ${existing.length} 张，继续生成会追加新卡片。要接着生成吗？`);
    if (!ok) return;
  }

  const btn = $('[data-act="gen-cards"]');
  if (btn) { btn.disabled = true; btn.textContent = '生成中'; }
  try {
    const { cards, dropped } = await generateCardsForChapter({
      bookId,
      chapterIndex,
      chapterTitle: state.chapter || '',
      bookTitle: currentBookTitle(),
      existingQuestions: existing.map(c => c.question)
    });
    /* 阶段 4.3：一次批量写（1 次 POST /batch）代替逐张 PUT */
    await storage.putCards(cards);
    recordCardsGenerated(cards.length);
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    /* 有卡片因「考具体数字」被过滤时要说出来：静默少几张会让人以为生成失败 */
    const skip = dropped?.length ? `（另有 ${dropped.length} 张因在考具体数字被跳过）` : '';
    toast(`生成了 ${cards.length} 张卡片${skip}，去「复习」里可以按这本书看到`, 'ok');
  } catch (e) {
    toast('生成卡片失败：' + friendlyError(e), 'warn');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '卡片'; }
  }
}

/* ---------- 事件绑定 ---------- */
function bindEvents(root) {
  const onAct = async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act;
    /* 点下拉里的条目后收起菜单（菜单本身用 details，点 summary 不算） */
    if (e.target.closest('.tb-menu-list')) document.getElementById('tbMenu')?.removeAttribute('open');
    if (act === 'back') { leaveReader(); bus.emit('goto-shelf'); }
    else if (act === 'mode') {
      /* 切 flow 会重建文档，CFI 的 rect 此刻不可靠（实测会掉回章首），必须按书级进度回位 */
      const keepFrac = state.fraction || 0;
      const mode = state.layout.mode === 'paginated' ? 'scrolled' : 'paginated';
      state.layout.mode = mode;
      state.view?.renderer.setAttribute('flow', mode);
      applyLayout();
      restoreFraction(keepFrac);
      toast(mode === 'paginated' ? '已切换分页（按章滚动关闭）' : '已切换按章滚动', 'ok');
    }
    else if (act === 'appearance') appearancePop();
    else if (act === 'gen-cards') { void generateCards(); }
    else if (act === 'toggle-right') {
      state.rightOpen = !state.rightOpen;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      state.focus = false; document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      if (state.rightOpen) setTimeout(() => $('#chatText')?.focus(), 30);
    }
    else if (act === 'rail') {
      const tab = t.dataset.tab;
      const same = state.leftMode === 'open' && state.leftTab === tab;
      state.leftTab = tab;
      state.leftMode = same ? 'icon' : 'open';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      if (state.leftMode === 'open' && state.leftTab === 'search') setTimeout(() => $('#searchInput')?.focus(), 30);
    }
    else if (act === 'left-collapse') {
      state.leftMode = 'icon';
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'edge-left') {
      state.leftMode = 'open';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'edge-right') {
      state.rightOpen = true; state.focus = false;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      setTimeout(() => $('#chatText')?.focus(), 30);
    }
    else if (act === 'reading-mode') { await applyReadingMode(t.dataset.mode); }
    else if (act === 'left-hide') {
      state.leftMode = 'hidden';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'right-hide') {
      state.rightOpen = false;
      if (state.ui.reading === 'qa') state.ui.reading = 'compare';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'layout-reset') {
      state.leftMode = 'open'; state.rightOpen = true; state.ui.rightWidth = 380;
      state.ui.reading = 'compare'; state.focus = false;
      document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      toast('布局已重置：目录 + 正文 + AI', 'ok');
    }
    else if (act === 'tab') {
      const pane = t.closest('.pane').id === 'leftPane' ? 'leftTab' : 'rightTab';
      state[pane] = t.dataset.tab; await renderPanes();
      if (state.leftTab === 'search') setTimeout(() => $('#searchInput')?.focus(), 30);
    }
    else if (act === 'toc-reveal') {
      /* 点折叠行下方那行「↳ 当前章名」：展开祖先，把当前章露出来。
         这是给「我看到了但懒得找三角」留的捷径。 */
      const key = t.dataset.key;
      tocCollapsed.delete(key);
      lastAutoExpandKey = null;   // 允许下次按当前章重新定位
      await renderLeftBody();
    }
    else if (act === 'toc-fold') {
      /* 折叠三角只切换展开状态，不跳转：点三角时用户想看的是结构，不是被弹到那一章。
         stopPropagation 在下面统一处理（三角在 .toc-item 内部，事件会冒到跳转分支） */
      const key = t.dataset.key;
      if (tocCollapsed.has(key)) tocCollapsed.delete(key); else tocCollapsed.add(key);
      await renderLeftBody();
    }
    else if (act === 'chapter') {
      try { await state.view?.goTo(t.dataset.href); } catch (err) { toast('跳转失败：' + err.message, 'warn'); }
      /* 窄屏左栏是浮层，跳完自动收起，别挡住正文 */
      if (window.matchMedia('(max-width: 1023px)').matches) {
        state.leftMode = 'hidden'; await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      }
    }
    else if (act === 'goto-note' || act === 'goto-mark') { await state.view?.goTo(t.dataset.cfi); }
    else if (act === 'del-note') { e.stopPropagation(); await data.deleteAnnotation(t.dataset.id); renderPanes(); }
    else if (act === 'note-more') { state.__noteShown = (state.__noteShown || 150) + 150; renderLeftBody(); }
    else if (act === 'add-mark') {
      await data.saveBookmark({ id: uid(), bookId: state.bookId, cfi: state.lastCfi || '', chapter: state.chapter || '当前位置', label: (state.chapter || '书签').slice(0, 24), createdAt: Date.now() });
      toast('书签已添加', 'ok'); renderPanes();
    }
    else if (act === 'export-excerpts') {
      modal('导出摘录', '<div style="font-size:13px;line-height:1.8">选择格式，导出内容含书名、章节与定位符（CFI）。</div>',
        '<button class="btn sm" data-act="close-modal">取消</button><button class="btn sm" data-act="exp-md">Markdown</button><button class="btn sm primary" data-act="exp-txt">TXT</button>');
      document.querySelector('.modal-mask').addEventListener('click', ev => {
        const a = ev.target.closest('[data-act]')?.dataset.act;
        if (a === 'exp-md' || a === 'exp-txt') { closeModal(); exportExcerpts(a === 'exp-md' ? 'md' : 'txt'); }
      });
    }
    else if (act === 'hl') await addAnnotation('highlight', t.dataset.c);
    else if (act === 'underline') await addAnnotation('underline', 'b');
    else if (act === 'note' || act === 'excerpt-one') {
      const rec = await addAnnotation(act === 'note' ? 'note' : 'excerpt', 'y');
      if (rec && act === 'note') {
        const body = modal('写笔记', `<div class="note-card" style="cursor:default"><div class="nq">${esc(rec.text)}</div></div>
          <label class="field mt12"><span>备注</span><textarea id="quickNote" rows="3"></textarea></label>`);
        setModalFoot('<button class="btn sm" data-act="close-modal">取消</button><button class="btn primary sm" data-act="quick-note-save">保存</button>');
        body.closest('.modal-mask').addEventListener('click', async ev => {
          if (ev.target.closest('[data-act="quick-note-save"]')) { rec.note = $('#quickNote').value; await data.saveAnnotation(rec); closeModal(); renderPanes(); toast('笔记已保存', 'ok'); }
        });
      }
    }
    else if (act === 'copy') { if (state.pending) { await navigator.clipboard.writeText(state.pending.text).catch(() => {}); hideSel(); toast('已复制'); } }
    else if (act === 'ask-sel') {
      const text = state.pending?.text || ''; hideSel();
      state.rightTab = 'ai'; state.rightOpen = true;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      state.focus = false; document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      const ta = $('#chatText'); if (ta) { ta.value = '请结合这段内容讲解：' + text.slice(0, 60); ta.focus(); }
      state.__pendingSelection = text;
    }
    else if (act === 'ann-ask') { /* 由 onShowAnnotation 独立处理 */ }
    else if (act === 'page-prev') { void turnPage(-1); }
    else if (act === 'page-next') { void turnPage(1); }
    else if (act === 'goto-pct') {
      const v = +$('#gotoPct')?.value;
      if (!isNaN(v) && v >= 0 && v <= 100) { try { await state.view.goToFraction(v / 100); } catch (err) { toast('跳转失败', 'warn'); } }
    }
    else if (act === 'search-scope') { state.searchScope = t.dataset.v; searchPage = 0; await doSearch(); }
    else if (act === 'search-page') { searchPage = Math.max(0, searchPage + (+t.dataset.d)); $('#searchResults').innerHTML = searchResultsHTML(); }
    else if (act === 'goto-search') {
      if (t.dataset.book !== state.bookId) {
        toast('正在打开目标书籍…');
        const ok = await enterReader(document.querySelector('#view') || document.querySelector('.view'), t.dataset.book);
        if (!ok) return;
      }
      try { await state.view?.goTo(t.dataset.href); } catch (err) { toast('跳转失败', 'warn'); }
    }
  };
  /* 划词浮条在 #view 之外，必须单独绑，否则浮条上的高亮/笔记等按钮点了没反应 */
  root.onclick = onAct;
  root.addEventListener('wheel', maybeWheelTurn, { passive: false });
  const selBar = $('#selBar');
  if (selBar) selBar.onclick = onAct;
  root.oninput = e => {
    if (e.target.id === 'noteFilter') { state.__noteFilter = e.target.value; $('#noteList').innerHTML = noteListHTMLCached(); }
    if (e.target.id === 'searchInput') {
      state.searchQuery = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(doSearch, 220);
    }
  };
  root.onchange = e => {
    if (e.target.id === 'noteColor') { state.__noteColor = e.target.value; renderLeftBody(); }
  };
  /* 右栏拖拽调宽：松手才落盘（规格 3.4）。
     拖动过程中若页宽是 pct/full，正文要跟着重算——否则用户把侧栏拉宽后
     正文还按旧宽度排，会横向溢出或右侧留一条空白。 */
  const rz = $('#rightResizer');
  if (rz) rz.onpointerdown = e => {
    if (!state.rightOpen) return;
    e.preventDefault();
    rz.classList.add('dragging');
    try { rz.setPointerCapture(e.pointerId); } catch {}
    const x0 = e.clientX, w0 = state.ui.rightWidth || 380;
    const move = ev => {
      state.ui.rightWidth = Math.max(RIGHT_RANGE[0], Math.min(RIGHT_RANGE[1], Math.round(w0 - (ev.clientX - x0))));
      applyUI();
      reflowWidth();
    };
    const up = () => {
      rz.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      saveUI();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };
  /* 左栏拖拽调宽：与右栏同款，方向相反（往右拖变宽） */
  const lz = $('#leftResizer');
  if (lz) lz.onpointerdown = e => {
    if (state.leftMode !== 'open') return;
    e.preventDefault();
    lz.classList.add('dragging');
    try { lz.setPointerCapture(e.pointerId); } catch {}
    const x0 = e.clientX, w0 = state.ui.leftWidth || LEFT_W.open;
    const move = ev => {
      state.ui.leftWidth = Math.max(LEFT_RANGE[0], Math.min(LEFT_RANGE[1], Math.round(w0 + (ev.clientX - x0))));
      applyUI();
      reflowWidth();
    };
    const up = () => {
      lz.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      saveUI();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };
  /* 窗口尺寸变化时，pct/full 模式的正文要按新的可用宽度重算 */
  window.addEventListener('resize', () => reflowWidth());
  /* 点阅读区空白处收起工具栏下拉 */
  root.addEventListener('click', e => {
    const menu = document.getElementById('tbMenu');
    if (menu?.open && !e.target.closest('.tb-menu')) menu.open = false;
  });
  document.removeEventListener('keydown', readerKeys);
  document.addEventListener('keydown', readerKeys);
  window.removeEventListener('wb:theme', onThemeChange);
  window.addEventListener('wb:theme', onThemeChange);
}
function onThemeChange() { paintAllDocs(); renderPanes(); }
let cachedNotes = [];
function noteListHTMLCached() { return noteListHTML(cachedNotes, state.__noteFilter || '', state.__noteColor || ''); }
async function doSearch() {
  if (!state.searchQuery.trim()) { state.searchResults = []; }
  else state.searchResults = await search(state.searchQuery, state.searchScope, state.bookId);
  searchPage = 0;
  const el = $('#searchResults'); if (el) el.innerHTML = searchResultsHTML();
}
function readerKeys(e) {
  if (state.screen !== 'reader') return;
  const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); state.leftTab = 'search'; state.leftMode = 'open'; state.ui.reading = state.ui.reading === 'focus' ? 'compare' : state.ui.reading; state.focus = false; document.body.classList.remove('focus-mode'); renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML(); setTimeout(() => $('#searchInput')?.focus(), 30); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); data.saveBookmark({ id: uid(), bookId: state.bookId, cfi: state.lastCfi || '', chapter: state.chapter || '书签', label: (state.chapter || '书签').slice(0, 24), createdAt: Date.now() }).then(() => { toast('书签已添加'); renderPanes(); }); return; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'a') { e.preventDefault(); state.rightTab = 'ai'; state.rightOpen = true; state.ui.reading = state.ui.reading === 'focus' ? 'compare' : state.ui.reading; state.focus = false; document.body.classList.remove('focus-mode'); renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML(); setTimeout(() => $('#chatText')?.focus(), 30); return; }
  if (e.key === 'Escape') {
    if (state.focus) {
      state.focus = false; state.ui.reading = 'compare'; state.leftMode = 'open'; state.rightOpen = true;
      document.body.classList.remove('focus-mode');
      renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      toast('已退出专注阅读');
    }
    else { $('#selBar').hidden = true; closeModal(); }
    return;
  }
  if (e.key === '?') { shortcuts(); return; }
  if (inField) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); void turnPage(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); void turnPage(-1); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const doc = state.view?.renderer?.getContents?.()?.[0]?.doc;
    doc?.defaultView?.scrollBy(0, e.key === 'ArrowDown' ? 180 : -180);
  }
}
function shortcuts() {
  modal('快捷键', `<div style="font-size:13px;line-height:2">
    <div class="kv"><span class="k">← / →</span><span>翻页</span></div>
    <div class="kv"><span class="k">PageUp / PageDown</span><span>翻页（分页模式）</span></div>
    <div class="kv"><span class="k">↑ / ↓</span><span>滚动</span></div>
    <div class="kv"><span class="k">Ctrl + K</span><span>全局搜索</span></div>
    <div class="kv"><span class="k">Ctrl + F</span><span>书内搜索</span></div>
    <div class="kv"><span class="k">Ctrl + B</span><span>添加书签</span></div>
    <div class="kv"><span class="k">Ctrl + Shift + A</span><span>唤出 AI</span></div>
    <div class="kv"><span class="k">Esc</span><span>关闭面板 / 退出沉浸</span></div>
  </div>`);
}
export { askAI };
