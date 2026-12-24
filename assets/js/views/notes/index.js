/* 随手记 · 模块入口
   ────────────────────────────────────────────────────────────────
   定位：本地灵感便签本。打开就写，不强制结构化分类。
   与图书馆的关系：只共用视觉风格，数据/搜索/备份完全独立（规格 1.2）。

   为什么单独一个 view 目录而不是塞进 library：
   图书馆是「书 → 章节 → 卡片」的三层结构，随手记是扁平的便签列表，
   两者没有共享状态。混在一起会让 state.js 变成杂物间。

   路由：只在 #/notes 一个页面，内部视图（墙/列表）与筛选都不走 hash
   —— 沿用项目既有约定「模块内切换不用 hash」。 */
import { $, $$, esc, toast, modal, closeModal, download, confirmBox, uid } from '../../lib/ui.js';
import { noteStore } from '../../lib/noteStore.js';
import { notesSettings } from './settings.js';
import notesManifest from './manifest.js';
import { backupFileName } from '../../lib/moduleBackup.js';
import { notesBackup } from './backup.js';
import { effectiveColumns, columnBreaks } from './columns.js';
import { renderNoteMarkdown, stripMarkdown } from './markdown.js';

export const meta = { key: 'notes', title: '随手记', sub: '本地灵感便签 · 离线保存' };

/* 纯文本高亮（标题、列表预览用）。
   为什么不像正文那样直接拼 HTML 再替换：拼好的 HTML 里可能含标签，
   关键词恰好是 strong/mark 之类的词就会把标签拆坏。
   这里按原文切片：命中片段转义后包 <mark>，其余转义后原样输出。 */
function highlightPlain(text, keyword) {
  const s = String(text == null ? '' : text);
  const kw = String(keyword || '').trim();
  if (!kw) return esc(s);
  const re = new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  let out = '', last = 0, m;
  while ((m = re.exec(s)) && m[0]) {
    out += esc(s.slice(last, m.index)) + `<mark class="note-hl">${esc(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

/* ── 视图状态 ──
   全部放模块内而不是全局 state：随手记与图书馆无共享状态，
   塞进 views/library/state.js 只会让那个文件越来越难读。 */
const view = {
  mode: 'wall',        // wall | list
  keyword: '',
  tag: '',             // 空 = 全部
  notes: [],           // 主列表（已排除回收站）
  trash: [],           // 回收站
  total: null,         // 主列表总条数（summaryCounts，不是只算当前页）
  trashCount: null,
  loadedCount: 0,      // 已从服务端拉回的条数（含回收站）
  hasMore: false,
  loadingMore: false,
  ready: false,
  loading: false,
  columns: 4,          // 便签墙列数 4–7，来自 settings.notes.wallColumns
  /* 拖拽状态：从哪张卡开始拖。放模块内而不是 DOM dataset，
     因为 pointermove 期间需要跨元素读它。 */
  dragId: null,
  dragging: false
};
/* 每次只拉 100 条；滚动到底再拉下一页（2026-12-17 内存优化）。 */
const NOTE_PAGE_SIZE = 100;
/* 列数面板是否展开（墙按钮二次点击） */
let colPanelOpen = false;
let root = null;
/* 搜索防抖：每敲一个字都全量过滤在千条内没问题，但重绘 DOM 会卡输入 */
let searchTimer = null;
/* 表单自动保存的防抖计时器 */
let saveTimer = null;
/* 当前编辑中的便签草稿；null 表示表单未打开 */
let draft = null;
/* 本次表单是「新建」还是「编辑已有」。
   必须在打开表单时定下、整个会话内不再变——它描述的是「这次编辑的性质」，
   而不是「有没有落盘过」。自动保存会落盘，但取消时仍然要把新建的那条删掉
   （用户要求「取消 = 丢弃本次编辑」保持不变）。
   早先的写法是在 persistDraft 里把它置 false，导致自动保存后取消删不掉半成品。 */
let draftIsNew = false;

/* ── 颜色板 ──
   只存 key，具体色值交给 CSS（`[data-color="moss"]`）。
   为什么不在 JS 里拼颜色：项目有 16 套主题，深色下必须压暗，
   写死色值在深色主题下会变成刺眼亮块（书架封面踩过同样的坑）。 */
const COLOR_LABEL = { moss: '墨绿', sand: '暖沙', slate: '灰蓝', plum: '藕紫', teal: '灰青' };

/* 相对时间：规格 7 要求「10 分钟前 / 昨天 / 2 天前」，悬浮显示绝对时间 */
function relTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 0) return '刚刚';
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) {
    /* 同一天内按小时显示；跨天用自然日差，避免「23 小时前」这种反直觉文案 */
    const d0 = new Date(t), now = new Date();
    if (d0.toDateString() === now.toDateString()) return `${hour} 小时前`;
  }
  const d0 = new Date(t); d0.setHours(0, 0, 0, 0);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const days = Math.round((now - d0) / 86400000);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  return `${d0.getMonth() + 1} 月 ${d0.getDate()} 日`;
}
function absTime(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ── 过滤 ──
   搜索匹配标题 + 正文（规格 4.1-4 只检索随手记自身内容）。
   tag 过滤与关键词是 AND 关系：先按标签缩小，再按关键词。
   全部在内存里做：便签条数远小于书籍正文，不需要索引。 */
function visibleNotes() {
  const kw = view.keyword.trim().toLowerCase();
  return view.notes.filter(n => {
    if (view.tag && !n.tags.includes(view.tag)) return false;
    if (!kw) return true;
    return (n.title || '').toLowerCase().includes(kw)
      || (n.content || '').toLowerCase().includes(kw)
      || n.tags.some(t => t.toLowerCase().includes(kw));
  });
}
/* 所有已用标签，用于筛选行胶囊 */
function allTags() {
  const set = new Set();
  for (const n of view.notes) for (const t of n.tags) set.add(t);
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh'));
}

/* ── 渲染 ──
   全局监听只在第一次挂载时绑定（模块可能被反复 mount，比如探针）。
   unmount() 会解绑并把 cleanup 置空，下次挂载重新绑——这样壳切走时不会留下
   「页面上没有随手记，但按键还在响应」的幽灵监听。 */
let globalCleanup = null;
function bindGlobalHandlers() {
  if (globalCleanup) return;
  /* 快捷键：Ctrl+J 快速新建（规格 6.5 提到）。只在随手记页面内生效，
     且输入框里不抢按键——否则在便签正文里按 Ctrl+J 会误触发。 */
  const onKey = e => {
    if (!root || !root.isConnected) return;
    if (location.hash.replace(/^#\//, '') !== 'notes') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      openForm(null);
    }
  };
  /* 窗口缩放要重新分列：列数是按可用宽度收敛的（effectiveColumns），
     宽度变了断点就得重算。用防抖合并，避免拖动窗口时每像素都重排。 */
  let resizeTimer = null;
  const onResize = () => {
    if (!root || !root.isConnected) return;
    if (location.hash.replace(/^#\//, '') !== 'notes') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (view.mode === 'wall' && view.tag !== noteStore.RECYCLE_TAG) layoutWall();
    }, 120);
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  globalCleanup = () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    clearTimeout(resizeTimer);
  };
}

export function mount(el) {
  root = el;
  root.className = 'view';
  bindGlobalHandlers();
  render();
  /* 每次挂载都重新读库：切走再切回来时别的入口可能已经改过数据
     （比如设置页导入、或另一个标签页写入）。只 render 不重读会显示旧列表。 */
  void loadNotes();
}

/* 模块契约：壳切走时调用。清掉全局监听与所有在途定时器，
   避免「已经离开随手记，Ctrl+J 还能弹表单」这类幽灵行为。 */
export function unmount() {
  if (globalCleanup) { globalCleanup(); globalCleanup = null; }
  clearTimeout(searchTimer);
  clearTimeout(saveTimer);
  closeColumnPanel();
  draft = null;
  draftIsNew = false;
  /* 离开随手记就放掉便签数组的引用（2026-12-17 内存优化）；下次 mount 会重新 loadNotes。 */
  view.notes = [];
  view.trash = [];
  view.total = null;
  view.trashCount = null;
  view.loadedCount = 0;
  view.hasMore = false;
  view.loadingMore = false;
  view.ready = false;
  view.loading = true;
  root = null;
}

async function loadNotes() {
  view.loading = true;
  try {
    const [page, stats] = await Promise.all([
      noteStore.listNotesPage({ limit: NOTE_PAGE_SIZE, offset: 0 }),
      noteStore.summaryCounts()
    ]);
    /* 主列表与回收站分开：回收站的便签不参与主列表排序与计数。只拿第一页，不全量拉。 */
    view.notes = noteStore.filterRecycled(page.items);
    view.trash = noteStore.filterTrash(page.items);
    view.total = stats.total;
    view.trashCount = stats.trash;
    view.loadedCount = page.items.length;
    view.hasMore = view.loadedCount < page.total;
    view.ready = true;
  } catch (e) {
    view.ready = true;
    toast('读取便签失败：' + (e && e.message ? e.message : e), 'warn');
  } finally {
    view.loading = false;
    /* 两个都要重绘：筛选行的标签胶囊与计数也依赖 view.notes，
       只刷 body 会让标签列表停留在上一次的旧数据上。 */
    renderFilter();
    renderBody();
  }
}

/* 滚动到底（或点「加载更多」）时追加下一页，不重复拉全表。 */
async function loadMoreNotes() {
  if (view.loadingMore || !view.hasMore) return;
  view.loadingMore = true;
  try {
    const page = await noteStore.listNotesPage({ limit: NOTE_PAGE_SIZE, offset: view.loadedCount });
    view.notes.push(...noteStore.filterRecycled(page.items));
    view.trash.push(...noteStore.filterTrash(page.items));
    view.loadedCount += page.items.length;
    view.hasMore = view.loadedCount < page.total;
    renderFilter();
    renderBody();
  } catch (e) {
    toast('加载更多便签失败：' + (e && e.message ? e.message : e), 'warn');
  } finally {
    view.loadingMore = false;
  }
}

/* 外壳只在首次挂载时建一次，后续只重绘 body —— 否则每次输入搜索词都重建搜索框，焦点会丢 */
function render() {
  if (!root) return;
  /* 列数从设置读：用户改过要记住，切走再回来还是那个列数 */
  view.columns = clampColumns(notesSettings.get().wallColumns);
  view.mode = notesSettings.get().viewMode === 'list' ? 'list' : 'wall';

  root.innerHTML = `
    <div class="notes-page">
      <div class="notes-head">
        <div class="notes-title-wrap">
          <h2 class="notes-title">随手记</h2>
          <span class="notes-sub">本地灵感便签 · 离线保存</span>
        </div>
        <div class="notes-actions">
          <input id="notesSearch" class="inp notes-search" placeholder="搜索标题或正文…" value="${esc(view.keyword)}">
          <button class="btn primary" data-act="notes-new">＋ 写便签</button>
          <div class="seg notes-viewseg">
            <button data-act="notes-mode" data-v="wall" class="${view.mode === 'wall' ? 'on' : ''}" title="便签墙（再点一次调整列数）">▦</button>
            <button data-act="notes-mode" data-v="list" class="${view.mode === 'list' ? 'on' : ''}" title="列表">☰</button>
          </div>
        </div>
      </div>
      <div class="notes-filter" id="notesFilter"></div>
      <div class="notes-body" id="notesBody"></div>
      <!-- 回收弧：固定在随手记页面最下方居中，宽度为页面一半。
           平时隐藏（opacity 0 + 下移），只在拖拽接近时浮现。
           放在 .notes-page 内而不是 .notes-body 内：它不该跟着便签墙滚动，
           也不该占便签墙的布局高度。 -->
      <div class="notes-trash-arc" id="trashArc" aria-hidden="true">
        <span class="notes-trash-arc-icon">🗑</span>
        <span class="notes-trash-arc-text">松手回收</span>
      </div>
    </div>`;

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  const s = $('#notesSearch');
  if (s) s.addEventListener('keydown', e => { if (e.key === 'Escape') { s.value = ''; view.keyword = ''; renderBody(); } });
  renderFilter();
  renderBody();
}

function renderFilter() {
  const el = $('#notesFilter');
  if (!el) return;
  const tags = allTags();
  const total = view.total == null ? view.notes.length : view.total;
  const trashCount = view.trashCount == null ? view.trash.length : view.trashCount;
  /* 标签胶囊全部来自真实数据：有多少个标签就出现多少个，没有就只剩「全部」。
     设置入口放在这一行最右侧（便签墙与列表共用同一行，所以两处都有）。 */
  el.innerHTML = `
    <div class="notes-chips" id="notesChips">
      <button class="chip ${!view.tag ? 'on' : ''}" data-act="notes-tag" data-v="">全部 ${total}</button>
      ${tags.map(t => `<button class="chip ${view.tag === t ? 'on' : ''}" data-act="notes-tag" data-v="${esc(t)}">#${esc(t)}</button>`).join('')}
      ${trashCount ? `<button class="chip chip-trash ${view.tag === noteStore.RECYCLE_TAG ? 'on' : ''}" data-act="notes-tag" data-v="${esc(noteStore.RECYCLE_TAG)}" title="查看回收站">🗑 ${esc(noteStore.RECYCLE_TAG)} ${trashCount}</button>` : ''}
    </div>
    <button class="notes-setbtn" data-act="notes-settings" id="notesSettings" title="随手记设置">
      <svg viewBox="0 0 24 24" class="mini"><circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18"/></svg>
      <span>设置</span>
    </button>`;
}

function renderBody(opts = {}) {
  const el = $('#notesBody');
  if (!el) return;
  /* 切换标签/搜索词时传 animate=true：先记下当前卡片位置，
     重绘后把「老卡新位置」补间过去、新出现的卡淡入。 */
  const prev = opts.animate ? captureItemRects() : null;
  if (view.loading && !view.ready) { el.innerHTML = '<div class="notes-empty">正在读取便签…</div>'; return; }
  /* 回收站视图：点 #已回收 胶囊时展示回收站 */
  const inTrashView = view.tag === noteStore.RECYCLE_TAG;
  const list = inTrashView ? view.trash : visibleNotes();

  if (!inTrashView && !view.notes.length) { el.innerHTML = emptyState(); bindDragHandlers(); return; }
  if (!list.length) {
    const msg = inTrashView ? '回收站是空的' : `没有匹配的便签${view.keyword ? `（关键词「${esc(view.keyword)}」）` : ''}`;
    el.innerHTML = `<div class="notes-empty">${msg}</div>`;
    bindDragHandlers();
    return;
  }

  /* 列数用内联 CSS 变量传给样式，避免为 4/5/6/7 各写一套 class */
  const wallStyle = `--note-cols:${view.columns}`;
  const bodyHTML = inTrashView
    ? `<div class="notes-list">${list.map(listRowHTML).join('')}</div>
       <div class="trash-actions"><button class="btn sm danger" data-act="notes-purge-all">清空回收站（${view.trash.length}）</button></div>`
    : view.mode === 'wall'
      ? wallHTML(list, wallStyle)
      : `<div class="notes-list" id="notesList">${list.map(listRowHTML).join('')}</div>`;

  el.innerHTML = bodyHTML;
  if (view.hasMore) {
    el.insertAdjacentHTML('beforeend',
      `<div class="notes-more"><button class="btn sm" data-act="notes-load-more">加载更多（已载 ${view.loadedCount} / 共 ${(view.total || 0) + (view.trashCount || 0)} 条）</button></div>`);
    const more = el.querySelector('[data-act="notes-load-more"]');
    if (more) more.onclick = () => { void loadMoreNotes(); };
  }
  el.onscroll = () => {
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) void loadMoreNotes();
  };
  if (!inTrashView && view.mode === 'wall') layoutWall();
  bindDragHandlers();
  if (prev) animateFilteredIn(prev);
}

/* 记录当前可见项的位置（墙里的卡、列表里的行），供筛选动画做 FLIP */
function captureItemRects() {
  const m = new Map();
  for (const el of $$('#notesWall .note-card, #notesList .note-row')) {
    m.set(el.dataset.id, el.getBoundingClientRect());
  }
  return m;
}

/* 筛选切换动画：
   · 切换前后都存在的卡 → FLIP 从旧位置滑到新位置
   · 新出现的卡 → 淡入 + 轻微上浮（错开一点延迟，避免整片同时闪）
   为什么用 Web Animations 而不是加 CSS class：动画只跑一次，跑完自动清掉，
   不会留下 `transition` 干扰后续的 hover 位移。 */
function animateFilteredIn(prev) {
  const items = $$('#notesWall .note-card, #notesList .note-row');
  items.forEach((el, i) => {
    const b = prev.get(el.dataset.id);
    if (b) {
      const r = el.getBoundingClientRect();
      const dx = b.left - r.left, dy = b.top - r.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: 280, easing: 'cubic-bezier(.2,.7,.3,1)' }
      );
    } else {
      el.animate(
        [{ opacity: 0, transform: 'translateY(10px) scale(.97)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, delay: Math.min(i * 22, 200), easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' }
      );
    }
  });
}

/* 便签墙 HTML：先按「单列」输出所有卡片，再由 layoutWall() 用 JS 分列。
   为什么不在字符串里直接分好：分列需要每张卡的真实渲染高度，
   而高度只有在 DOM 里量得到。所以先挂上、量完、再搬进各列。 */
function wallHTML(list, style) {
  return `<div class="notes-wall" id="notesWall" style="${style}" data-cols="${view.columns}">${list.map(cardHTML).join('')}</div>`;
}

/* ── 便签墙分列 ──
   为什么不在 renderBody 里同步分好：卡片高度必须实测。
   先把所有卡片放在墙里量一次高，再按 DP 断点搬进各列容器。

   这个函数是「纯布局」，不改数据，所以可以在 resize、列数变更、
   拖拽结束后反复调用。 */
function layoutWall() {
  const wall = $('#notesWall');
  if (!wall) return;
  const cards = Array.from(wall.children).filter(n => n.classList.contains('note-card'));
  if (!cards.length) return;

  /* 量高前必须让墙处于「单列」状态：已分列时列宽更窄，卡片会变高，
     断点就会漂移，同一个窗口尺寸下反复 resize 会越分越歪。 */
  if (wall.classList.contains('is-columned')) {
    wall.classList.remove('is-columned');
    for (const c of cards) wall.appendChild(c);
    void wall.offsetHeight;
  }

  const gap = 14;
  const cols = effectiveColumns(view.columns, wall.clientWidth);
  const heights = cards.map(c => c.getBoundingClientRect().height);
  /* 列数用 cols 而不是 min(cols, cards.length)：
     卡片比列少时也要建满列，否则 flex 会把每张卡拉宽
     （1 条便签占满整行，而 column-count 下它只占 1/4 宽）。 */
  const segs = columnBreaks(heights, cols, gap);

  /* 建列容器并搬卡片。先清空再插：卡片节点已存在，appendChild 是移动不是复制，
     所以不会丢事件监听（监听是委托在 root 上的，本来也不受影响）。 */
  wall.innerHTML = '';
  for (const seg of segs) {
    const col = document.createElement('div');
    col.className = 'notes-wall-col';
    for (let i = seg.start; i < seg.end; i++) col.appendChild(cards[i]);
    wall.appendChild(col);
  }
  wall.classList.add('is-columned');
}

/* 回收站投放区改为页面底部的「回收弧」（见 .notes-trash-arc）。
   原来那条常驻虚线框占便签墙高度、每屏都在，用户明确要求换掉。 */

function emptyState() {
  return `<div class="notes-empty notes-empty-first">
    <div class="notes-empty-icon">✎</div>
    <div class="notes-empty-title">记下第一个灵感吧</div>
    <div class="notes-empty-hint">点右上角「写便签」，或按 <kbd>Ctrl</kbd> + <kbd>J</kbd> 快速新建</div>
    <button class="btn primary mt12" data-act="notes-new">＋ 写便签</button>
  </div>`;
}

/* 卡片：正文为主体，底部相对时间 + 标签，悬停浮出操作（规格 6.3）。
   正文走轻量 Markdown 渲染（标题/加粗/列表/箭头），搜索命中词高亮。
   置顶卡加 is-pinned：光靠顶部 3px 色条在小屏上不够显眼，用户要求「图钉状态清晰」。 */
function cardHTML(n) {
  const kw = view.keyword.trim();
  const pin = n.pinned ? '<span class="note-pin" title="已置顶">📌 置顶</span>' : '';
  const body = renderNoteMarkdown(n.content || '', { highlight: kw });
  return `<article class="note-card${n.pinned ? ' is-pinned' : ''}" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    ${n.pinned ? '<span class="note-pinbar"></span>' : ''}
    <div class="note-card-head">
      ${n.title ? `<div class="note-title">${highlightPlain(n.title, kw)}</div>` : ''}
      ${pin}
    </div>
    <div class="note-content" data-act="notes-open">${body || '<span class="note-empty-text">（空）</span>'}</div>
    <div class="note-card-foot">
      <span class="note-time" title="${esc(absTime(n.updatedAt))}">${esc(relTime(n.updatedAt))}</span>
      <span class="note-tags">${n.tags.map(t => `<span class="note-tag">#${esc(t)}</span>`).join('')}</span>
    </div>
    <div class="note-card-ops">
      <button class="note-op" data-act="notes-pin" title="${n.pinned ? '取消置顶' : '置顶'}">${n.pinned ? '取消置顶' : '置顶'}</button>
      <button class="note-op" data-act="notes-edit" title="编辑">编辑</button>
      <button class="note-op danger" data-act="notes-del" title="删除">删除</button>
    </div>
  </article>`;
}

function listRowHTML(n) {
  /* 回收站里的行给「恢复 / 彻底删除」而不是「置顶 / 编辑 / 删除」：
     在回收站里还能编辑、还能置顶是没意义的，只会让人误以为它还在主列表。 */
  const inTrash = noteStore.isRecycled(n);
  const kw = view.keyword.trim();
  const ops = inTrash
    ? `<button class="note-op" data-act="notes-restore" title="恢复到便签墙">恢复</button>
       <button class="note-op danger" data-act="notes-purge" title="彻底删除">彻底删除</button>`
    : `<button class="note-op" data-act="notes-pin">${n.pinned ? '取消置顶' : '置顶'}</button>
       <button class="note-op" data-act="notes-edit">编辑</button>
       <button class="note-op danger" data-act="notes-del">删除</button>`;
  /* 预览先裁到 120 字再去渲染高亮：先高亮再裁会把 <mark> 标签切成两半 */
  const preview = stripMarkdown(n.content || '').slice(0, 120);
  return `<div class="note-row${inTrash ? ' in-trash' : ''}${n.pinned ? ' is-pinned' : ''}" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    <div class="note-row-main" data-act="${inTrash ? '' : 'notes-open'}">
      <div class="note-row-title">${n.pinned ? '📌 ' : ''}${highlightPlain(n.title || '（无标题）', kw)}</div>
      <div class="note-row-preview">${highlightPlain(preview, kw) || '（空）'}</div>
    </div>
    <div class="note-row-side">
      <span class="note-time" title="${esc(absTime(n.updatedAt))}">${inTrash ? '回收于 ' + esc(relTime(n.recycledAt)) : esc(relTime(n.updatedAt))}</span>
      <div class="note-row-ops">${ops}</div>
    </div>
  </div>`;
}

/* ── 事件 ── */
function onClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  const card = t.closest('[data-id]');
  const id = card?.dataset.id;

  if (act === 'notes-new') { openForm(null); return; }
  if (act === 'notes-mode') {
    const want = t.dataset.v;
    /* 用户要求 1：已在便签墙时再点一次墙按钮 → 弹列数设置；否则切视图。
       注意「当前是列表时点墙按钮」只切换，不弹面板 —— 用户明确说了这个顺序。 */
    if (want === 'wall' && view.mode === 'wall') { toggleColumnPanel(t); return; }
    view.mode = want;
    notesSettings.save({ viewMode: want });
    colPanelOpen = false;
    render();
    return;
  }
  if (act === 'notes-cols') { setColumns(+t.dataset.v); return; }
  if (act === 'notes-tag') { applyTagFilter(t.dataset.v || ''); return; }
  if (act === 'notes-settings') { openSettings(); return; }
  if (act === 'notes-open') { if (id) openForm(id); return; }
  if (act === 'notes-edit') { e.stopPropagation(); if (id) openForm(id); return; }
  if (act === 'notes-pin') { e.stopPropagation(); if (id) void togglePin(id); return; }
  if (act === 'notes-del') { e.stopPropagation(); if (id) void delNote(id); return; }
  /* 回收站里的操作 */
  if (act === 'notes-restore') { e.stopPropagation(); if (id) void restoreNote(id); return; }
  if (act === 'notes-purge') { e.stopPropagation(); if (id) void purgeNote(id); return; }
  if (act === 'notes-purge-all') { void purgeAll(); return; }
}

/* ── 列数设置面板（用户要求 1） ──
   定位：挂在墙按钮下方。不用 modal，因为要求「在按钮下方弹出一个小窗口」，
   而且要能边点边看效果。点别处关闭。 */
function toggleColumnPanel(anchor) {
  if (colPanelOpen) { closeColumnPanel(); return; }
  colPanelOpen = true;
  const r = anchor.getBoundingClientRect();
  const wrap = document.createElement('div');
  wrap.className = 'col-panel';
  wrap.id = 'colPanel';
  wrap.innerHTML = `
    <div class="col-panel-title">便签墙列数</div>
    <div class="col-panel-grid">
      ${[4, 5, 6, 7].map(n => `<button class="col-opt ${view.columns === n ? 'on' : ''}" data-act="notes-cols" data-v="${n}">
        <span class="col-opt-preview" style="--p:${n}">${'<i></i>'.repeat(n)}</span>
        <span class="col-opt-num">${n} 列</span>
      </button>`).join('')}
    </div>`;
  document.body.appendChild(wrap);
  /* 面板挂在 body 上（要贴按钮下方、不能被 .notes-page 的 overflow 裁掉），
     所以它的点击不会冒泡到 root 上的 onClick —— 必须单独绑。
     这是本轮踩到的真 bug：面板显示正常但点列数完全没反应。 */
  wrap.addEventListener('click', ev => {
    const b = ev.target.closest('[data-act="notes-cols"]');
    if (b) setColumns(+b.dataset.v);
  });
  /* 贴按钮下方右对齐；靠近右边缘时向左展开，避免溢出屏幕 */
  const w = 210;
  const left = Math.min(window.innerWidth - w - 12, Math.max(12, r.right - w));
  wrap.style.left = left + 'px';
  wrap.style.top = (r.bottom + 6) + 'px';

  /* 点别处关闭。用 setTimeout 避开当前这次点击 */
  setTimeout(() => {
    const off = ev => {
      if (!wrap.contains(ev.target) && !anchor.contains(ev.target)) {
        closeColumnPanel();
        document.removeEventListener('click', off, true);
      }
    };
    document.addEventListener('click', off, true);
    wrap.__off = off;
  }, 0);
}
function closeColumnPanel() {
  const w = $('#colPanel');
  if (w) { if (w.__off) document.removeEventListener('click', w.__off, true); w.remove(); }
  colPanelOpen = false;
}
function clampColumns(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 4;
  return Math.min(7, Math.max(4, Math.round(v)));
}
function setColumns(n) {
  view.columns = clampColumns(n);
  notesSettings.save({ wallColumns: view.columns });
  /* 只重绘 body 与面板，不 render() 整个外壳 —— 否则面板自己会被销毁，
     用户点第二列时面板闪一下就没了，体验很差。 */
  renderBody();
  $$('#colPanel .col-opt').forEach(b => b.classList.toggle('on', +b.dataset.v === view.columns));
}

/* ── 拖拽：提前让位 + 松手吸附 ──
   用 HTML5 draggable 而不是 pointer 事件：
   ① 便签里有可点击的正文与按钮，pointer 方案要自己区分「点击」与「拖拽」，
      很容易误触发（拖 3px 就变成拖拽，点不开便签）；
   ② HTML5 拖拽自带拖影、自动滚动、跨容器语义，浏览器已经处理好了。
   代价是触屏不支持 —— 用 @media (hover:none) 时降级为不启用拖拽。

   ⚠️ 这里有一条用血换来的约束：**占位块该在哪，只能有一个决策者**。
   早先版本让「每张卡片的 dragover」和「便签墙的 dragover」各自搬占位块，
   而占位块插进列里后光标底下就是占位块自己（它与卡片等高），
   于是卡片处理器不触发、墙处理器把它搬到列末，搬走后光标又落回卡片，
   两个位置无限交替 → 用户看到「同一个向下动画被无限重复」。
   现在的做法：
   · 只有便签墙一个 dragover 监听（没有 per-card dragover）
   · 指针落在占位块自己的矩形内时**什么都不做**（稳态）
   · 占位块 CSS 加 pointer-events:none，永远不参与命中测试
   · 落点用坐标判定，不依赖 event.target */
let dragSrcId = null;
let dragSrcEl = null;
let dragPh = null;          // 便签墙拖拽时的等高占位块
let dragCardH = 0;

function bindDragHandlers() {
  const wall = $('#notesWall');
  if (wall) bindWallDrag(wall);
  const list = $('#notesList');
  if (list) bindListDrag(list);
  bindTrashArc();
}

/* 统一的「可拖元素」装配：只管起拖与收尾，落点交给容器判定 */
function makeDraggable(el, onStart) {
  el.draggable = true;
  el.addEventListener('dragstart', e => {
    dragSrcId = el.dataset.id;
    view.dragging = true;
    el.classList.add('dragging');
    /* setData 是必需的：Firefox 不设 dataTransfer 就不会触发 drop */
    try { e.dataTransfer.setData('text/plain', dragSrcId); } catch {}
    e.dataTransfer.effectAllowed = 'move';
    document.body.classList.add('notes-dragging');
    onStart(el);
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    dragSrcId = null;
    view.dragging = false;
    document.body.classList.remove('notes-dragging');
    $$('.drop-target').forEach(n => n.classList.remove('drop-target'));
    hideTrashArc();
    endDrag();
  });
}

function bindWallDrag(wall) {
  for (const el of wall.querySelectorAll('.note-card')) makeDraggable(el, beginWallDrag);

  wall.addEventListener('dragover', e => {
    if (!dragSrcId || !dragPh) return;
    /* 回收弧区域由页面级捕获监听接管，这里不参与 */
    if (isInTrashZone(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    showPlaceholder();

    /* 稳态：指针就在占位块自己身上 —— 不动。
       这一条是修抖动的关键，缺了它就会「搬走→指针落回卡片→搬回」无限循环。
       用布局坐标判，占位块高度在过渡中也算得准。 */
    const pr = layoutBox(dragPh);
    if (e.clientX >= pr.left && e.clientX <= pr.left + pr.width
        && e.clientY >= pr.top && e.clientY <= pr.top + pr.height) return;

    const hit = cardAtPoint(e.clientX, e.clientY);
    if (hit) {
      $$('.drop-target').forEach(n => { if (n !== hit.el) n.classList.remove('drop-target'); });
      hit.el.classList.add('drop-target');
      movePlaceholderNear(hit.el, hit.before);
      return;
    }
    $$('.drop-target').forEach(n => n.classList.remove('drop-target'));
    const col = columnAtPoint(e.clientX, e.clientY);
    if (col) movePlaceholderToColumnEnd(col);
  });

  wall.addEventListener('drop', e => {
    if (!dragSrcId) return;
    if (isInTrashZone(e.clientX, e.clientY)) return;
    e.preventDefault();
    const order = wallOrderWithPlaceholder();
    if (!order) return;
    void commitDrop(order.ids, order.pos);
  });
}

/* 便签墙的可见顺序（列优先），占位块的位置就是插入下标。
   拖拽中的源卡是 display:none，必须排除，否则它会占一个下标。 */
function wallOrderWithPlaceholder() {
  const wall = $('#notesWall');
  if (!wall) return null;
  const ids = [];
  let pos = -1;
  for (const col of wall.querySelectorAll('.notes-wall-col')) {
    for (const child of col.children) {
      if (child === dragSrcEl) continue;
      if (child === dragPh) { pos = ids.length; continue; }
      if (child.classList.contains('note-card')) ids.push(child.dataset.id);
    }
  }
  if (pos < 0) pos = ids.length;
  return { ids, pos };
}

/* 列表视图：没有占位块，落点直接由指针相对行的高度的半区决定 */
function bindListDrag(list) {
  const rows = Array.from(list.children).filter(n => n.classList.contains('note-row'));
  for (const el of rows) makeDraggable(el, () => {});
  list.addEventListener('dragover', e => {
    if (!dragSrcId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const row = rowAtPoint(e.clientX, e.clientY);
    $$('.drop-target').forEach(n => { if (n !== row) n.classList.remove('drop-target'); });
    if (row) row.classList.add('drop-target');
  });
  list.addEventListener('drop', e => {
    if (!dragSrcId) return;
    e.preventDefault();
    const row = rowAtPoint(e.clientX, e.clientY);
    if (!row) return;
    const ids = rows.map(r => r.dataset.id).filter(id => id !== dragSrcId);
    const at = ids.indexOf(row.dataset.id);
    if (at < 0) return;
    void commitDrop(ids, at + 1);
  });
}

/* 布局坐标（不受 transform 影响）。
   为什么不能用 getBoundingClientRect 做拖拽命中：FLIP 动画期间卡片带着
   translate 位移，视觉位置与布局位置不一致。拿视觉矩形去判断「指针在哪张卡上」，
   会在动画进行中判到隔壁卡片，于是占位块被反复搬动、动画反复重启 = 抖动。
   offsetLeft/offsetTop 是布局值，动画再跑也不会变。 */
function layoutBox(el) {
  /* offsetLeft/offsetTop 是相对 offsetParent 的**内边距盒**，不是相对页面。
     卡片的 offsetParent 是 #notesBody（它才是滚动容器），所以基准要取
     offsetParent 自己的矩形，并减掉它的滚动量。取错基准会让整块判定区
     整体偏移一百多像素（实测：按 .notes-page 算，e0 算成 80 而实际在 190）。 */
  const op = el.offsetParent;
  if (!op) return el.getBoundingClientRect();
  const base = op.getBoundingClientRect();
  return {
    left: base.left + el.offsetLeft - op.scrollLeft,
    top: base.top + el.offsetTop - op.scrollTop,
    width: el.offsetWidth,
    height: el.offsetHeight
  };
}

function cardAtPoint(x, y) {
  const wall = $('#notesWall');
  if (!wall) return null;
  for (const el of wall.querySelectorAll('.note-card')) {
    if (el === dragSrcEl) continue;
    const r = layoutBox(el);
    if (x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height) {
      return { el, before: y < r.top + r.height / 2 };
    }
  }
  return null;
}
function rowAtPoint(x, y) {
  for (const el of $$('#notesList .note-row')) {
    const r = layoutBox(el);
    if (x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height) return el;
  }
  return null;
}

/* 便签墙的「推开感」：拖起一张卡时，原位留一个与它等高的占位块。
   占位块插进某一列后，该列位于它之后的卡片自然下移；每列是独立 flex 容器
   （见 columns.js 与 notes.css），其他列完全不动 —— 这才是「推开」而不是
   column-count 那种整墙重排（实测跨列位移 269px）。 */
function beginWallDrag(el) {
  const wall = $('#notesWall');
  if (!wall || !wall.classList.contains('is-columned')) return;
  dragSrcEl = el;
  dragCardH = Math.round(el.getBoundingClientRect().height);

  const ph = document.createElement('div');
  ph.className = 'note-placeholder';
  ph.style.height = dragCardH + 'px';
  ph.style.transition = 'height 140ms ease';
  dragPh = ph;

  /* 源卡彻底移出布局且不可见。
     为什么不用 position:absolute：那样它会留在原坐标、半透明地叠在
     补位上来的卡片上，看起来像故障（截图验证时发现的）。
     HTML5 拖拽本身有跟随指针的原生拖影，DOM 里的原件不需要再露脸。 */
  el.style.display = 'none';
  el.parentElement.insertBefore(ph, el);
}

function movePlaceholderNear(targetEl, before) {
  if (!dragPh || !targetEl) return;
  if (dragPh.dataset.before === String(before)
      && (dragPh.nextElementSibling === targetEl || dragPh.previousElementSibling === targetEl)) return;
  const col = targetEl.parentElement;
  flipColumns(() => {
    dragPh.dataset.before = String(before);
    if (before) col.insertBefore(dragPh, targetEl);
    else col.insertBefore(dragPh, targetEl.nextSibling);
  });
}

function movePlaceholderToColumnEnd(col) {
  if (!dragPh) return;
  if (dragPh.parentElement === col && dragPh.nextElementSibling === null) return;
  flipColumns(() => {
    dragPh.dataset.before = 'false';
    col.appendChild(dragPh);
  });
}

/* ── FLIP：让占位块移动时，受影响的卡片平滑滑到新位置 ──
   为什么必须用 FLIP：没有任何 CSS 属性可以 transition「元素因为兄弟节点
   变化而移动」的距离。做法是记录旧位置 → 改 DOM → 用 transform 反向位移
   → 下一帧归零，浏览器补间出滑动。
   只补间纵向位移：跨列（dx≠0）硬补间会让卡片斜着飞过另一列，很怪。 */
function flipColumns(mutate) {
  const wall = $('#notesWall');
  if (!wall) { mutate(); return; }
  const cards = Array.from(wall.querySelectorAll('.note-card'));

  const first = new Map();
  for (const c of cards) {
    const r = c.getBoundingClientRect();
    first.set(c, { x: r.left, y: r.top });
  }

  mutate();

  for (const c of cards) {
    const r = c.getBoundingClientRect();
    const f = first.get(c);
    if (!f) continue;
    const dx = f.x - r.left;
    const dy = f.y - r.top;
    if (Math.abs(dy) < 1) continue;
    c.style.transition = 'none';
    c.style.transform = `translateY(${dy}px)`;
    void c.offsetHeight;
    c.style.transition = 'transform 160ms cubic-bezier(.2,.7,.3,1)';
    c.style.transform = '';
    const done = () => {
      c.style.transition = '';
      c.style.transform = '';
      c.removeEventListener('transitionend', done);
    };
    c.addEventListener('transitionend', done);
    setTimeout(done, 260);
  }
}

/* 指针在哪一列。用坐标判断，不用 elementFromPoint —— 被拖的是原生拖影，
   DOM 里的源卡已 display:none，但占位块/半透明层仍可能干扰命中。 */
function columnAtPoint(x, y) {
  const wall = $('#notesWall');
  if (!wall) return null;
  for (const col of wall.querySelectorAll('.notes-wall-col')) {
    const r = col.getBoundingClientRect();
    if (x >= r.left - 7 && x <= r.right + 7) return col;
  }
  return null;
}

function hidePlaceholder() {
  if (dragPh) dragPh.style.height = '0px';
}
function showPlaceholder() {
  if (dragPh && dragCardH && dragPh.style.height !== dragCardH + 'px') dragPh.style.height = dragCardH + 'px';
}

function endDrag() {
  if (dragPh) { dragPh.remove(); dragPh = null; }
  if (dragSrcEl) {
    dragSrcEl.style.display = '';
    dragSrcEl = null;
  }
  dragCardH = 0;
}

/* ── 落点提交 ──
   用户第四轮定的规则是「置顶 → 更新时间倒序」，同时拖拽要能落到指定位置。
   做法不是「拖完把 updatedAt 改成现在」（那样拖到中间也会弹回最前），
   而是在落点前后两张便签的 updatedAt 之间插一个中间时间戳：
   排序键仍然只有 updatedAt，但落点被精确表达出来。 */
async function commitDrop(ids, pos) {
  const srcId = dragSrcId;
  if (!srcId) return;
  const all = view.notes;   // 只用于已加载页内的落点邻居比较（不再为一次拖拽全量 listNotes）
  const byId = new Map(all.map(n => [n.id, n]));
  const src = byId.get(srcId);
  if (!src) return;

  const beforeId = pos > 0 ? ids[pos - 1] : null;
  const afterId = pos < ids.length ? ids[pos] : null;
  const timeOf = id => {
    const n = byId.get(id);
    const v = n ? Date.parse(n.updatedAt) : NaN;
    return Number.isFinite(v) ? v : 0;
  };

  /* 只和「同一置顶组」的邻居比较：置顶便签永远排在最前，
     跨组的中间时间戳没有意义（排序时会按 pinned 再分一次组）。 */
  const sameGroup = id => {
    const n = byId.get(id);
    return n && !!n.pinned === !!src.pinned;
  };
  const prev = beforeId && sameGroup(beforeId) ? beforeId : null;
  const next = afterId && sameGroup(afterId) ? afterId : null;

  const now = Date.now();
  let ts;
  if (!prev && !next) ts = now;
  else if (!prev) ts = Math.max(now, timeOf(next) + 1000);      // 组内顶部
  else if (!next) ts = timeOf(prev) - 1000;                      // 组内末尾
  else ts = Math.round((timeOf(prev) + timeOf(next)) / 2);

  /* 毫秒精度可能撞车，撞了就退让一格，保证排序结果与落点一致 */
  if (prev && ts >= timeOf(prev)) ts = timeOf(prev) - 1;
  if (next && ts <= timeOf(next)) ts = timeOf(next) + 1;

  try {
    await noteStore.saveNote({ ...src, updatedAt: new Date(ts).toISOString() });
    await refreshLists();
    toast('顺序已更新');
  } catch (e) {
    toast('排序失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* ── 回收弧 ──
   固定在随手记页面最下方居中（不是便签墙下方），宽度为页面的一半。
   平时隐藏，只有拖拽接近时才浮现并高亮；不弹任何确认框。 */
function bindTrashArc() {
  const page = $('.notes-page');
  if (!page || page.dataset.arcBound) return;
  page.dataset.arcBound = '1';

  /* 捕获阶段拦截：必须在卡片/便签墙的 drop 之前决定「这是回收，不是排序」 */
  page.addEventListener('dragover', e => {
    if (!dragSrcId) return;
    if (!isInTrashZone(e.clientX, e.clientY)) { hideTrashArc(); return; }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    showTrashArc();
    /* 悬在回收弧上时收起占位块：此刻用户是要丢弃，墙上不该还留着「会插到这里」的空档 */
    hidePlaceholder();
  }, true);

  page.addEventListener('drop', e => {
    if (!dragSrcId) return;
    if (!isInTrashZone(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    const id = dragSrcId;
    hideTrashArc();
    void recycleNote(id);
  }, true);
}

/* 回收弧的命中区按「比可见弧稍大一圈」算：
   用户不必把指针精确压到弧面上，接近就该亮起来。
   判定用坐标，不依赖 event.target —— 弧本身是 pointer-events:none。 */
function isInTrashZone(x, y) {
  const arc = $('#trashArc');
  if (!arc) return false;
  const r = arc.getBoundingClientRect();
  /* 命中区只比弧面外扩 16px：外扩太大时，拖到屏幕最下面那张便签的下半部
     会被误判成「拖进回收站」，卡片反而拖不动（探针 64 实测踩到）。 */
  const pad = 16;
  return x >= r.left - pad && x <= r.right + pad
      && y >= r.top - pad && y <= r.bottom + pad;
}
function showTrashArc() {
  const arc = $('#trashArc');
  if (!arc) return;
  arc.classList.add('show', 'hot');
  arc.setAttribute('aria-hidden', 'false');
}
function hideTrashArc() {
  const arc = $('#trashArc');
  if (!arc) return;
  arc.classList.remove('show', 'hot');
  arc.setAttribute('aria-hidden', 'true');
}

/* 拖到回收站：打 #已回收 标签 + 记 recycledAt（用户要求 4） */
async function recycleNote(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  try {
    await noteStore.recycle(id);
    await refreshLists();
    toast(`已移到回收站（标记 #${noteStore.RECYCLE_TAG}）`, 'ok');
  } catch (e) { toast('回收失败：' + (e && e.message ? e.message : e), 'warn'); }
}

async function restoreNote(id) {
  try {
    await noteStore.restore(id);
    /* 恢复后必须退出回收站视图：留在回收站里看一条空列表，用户会以为恢复失败了 */
    view.tag = '';
    await refreshLists();
    toast('已从回收站恢复', 'ok');
  } catch (e) { toast('恢复失败：' + (e && e.message ? e.message : e), 'warn'); }
}

async function purgeNote(id) {
  const n = view.trash.find(x => x.id === id);
  const ok = await confirmBox('彻底删除这条便签？', (n?.title || n?.content || '').slice(0, 60) + '\n\n从回收站删除后无法恢复。');
  if (!ok) return;
  try {
    await noteStore.purge(id);
    await refreshLists();
    toast('已彻底删除');
  } catch (e) { toast('删除失败：' + (e && e.message ? e.message : e), 'warn'); }
}

async function purgeAll() {
  if (!view.trash.length) return;
  const ok = await confirmBox(`清空回收站？`, `将彻底删除 ${view.trash.length} 条便签，无法恢复。`);
  if (!ok) return;
  try {
    const n = await noteStore.purgeAll();
    await refreshLists();
    toast(`已清空 ${n} 条`);
  } catch (e) { toast('清空失败：' + (e && e.message ? e.message : e), 'warn'); }
}

/* 统一刷新：主列表 + 回收站 + 筛选行 + body */
async function refreshLists() {
  await loadNotes();
}

/* 切换标签筛选。必须带过程动画：
   直接重绘会让整面墙「啪」地换掉，用户明确说过那样很生硬。 */
function applyTagFilter(next) {
  if (view.tag === next) return;
  view.tag = next;
  renderFilter();
  renderBody({ animate: true });
}

function onInput(e) {
  if (e.target.id !== 'notesSearch') return;
  view.keyword = e.target.value;
  clearTimeout(searchTimer);
  /* 只重绘 body：搜索框本身不重建，否则输入时焦点和光标位置都会丢。
     搜索同样走筛选动画，不然每敲一个字墙都闪一下。 */
  searchTimer = setTimeout(() => renderBody({ animate: true }), 140);
}

/* ── 操作 ── */
async function togglePin(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  try {
    const next = { ...n, pinned: !n.pinned, updatedAt: new Date().toISOString() };
    await noteStore.saveNote(next);
    await refreshLists();
    toast(next.pinned ? '已置顶' : '已取消置顶');
  } catch (e) { toast('置顶失败：' + (e && e.message ? e.message : e), 'warn'); }
}

async function delNote(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  const ok = await confirmBox('删除这条便签？', (n.title || n.content || '').slice(0, 60) + '\n\n删除后不可恢复。');
  if (!ok) return;
  try {
    await noteStore.deleteNote(id);
    await refreshLists();
    /* 规格 8-8 提到删除 Toast 可带撤销。这里做成「删掉后 5 秒内可点撤销」，
       比回收站轻，也不会让「删除」变成假动作。 */
    showUndo(n);
  } catch (e) { toast('删除失败：' + (e && e.message ? e.message : e), 'warn'); }
}

/* 撤销删除：把原记录重新写回（id 不变，等于原地恢复） */
function showUndo(note) {
  const wrap = $('#toastWrap');
  if (!wrap) { toast('已删除'); return; }
  const el = document.createElement('div');
  el.className = 'toast show';
  el.innerHTML = `<span>已删除</span><button class="toast-undo">撤销</button>`;
  wrap.appendChild(el);
  const timer = setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 220); }, 5000);
  el.querySelector('.toast-undo').addEventListener('click', async () => {
    clearTimeout(timer);
    el.remove();
    try {
      await noteStore.saveNote(note);
      await loadNotes();
      toast('已恢复', 'ok');
    } catch (e) { toast('恢复失败：' + (e && e.message ? e.message : e), 'warn'); }
  });
}

/* ── 新建 / 编辑表单（规格 6.4：共用同一表单） ── */
function openForm(id) {
  const src = id ? view.notes.find(n => n.id === id) : null;
  draftIsNew = !src;
  const now = new Date().toISOString();
  draft = src
    ? { ...src, tags: [...src.tags] }
    : { id: uid(), title: '', content: '', color: 'moss', tags: [], pinned: false, createdAt: now, updatedAt: now, fileName: '' };

  /* 表单可能被三种方式关掉：完成、取消、✕/点遮罩。
     前两种自己会刷新列表；第三种只走全局 closeModal，必须靠 onClose 兜底。
     否则用户加完标签点 ✕ 关掉，数据其实已自动保存，但筛选栏仍是旧数据
     （真实反馈：加上的标签不出现）。 */
  let finalized = false;
  const settleOnClose = () => {
    if (finalized) return;
    finalized = true;
    clearTimeout(saveTimer);
    /* ✕ 关闭时可能还有未落盘的输入，先补一次保存再刷新 */
    void Promise.resolve(persistDraft()).then(() => refreshAfterForm());
  };

  const body = modal(src ? '编辑便签' : '写便签', `
    <label class="field"><span>标题（可选）</span>
      <input id="nfTitle" class="inp" placeholder="给这条便签起个名字" value="${esc(draft.title)}" maxlength="200"></label>
    <label class="field"><span>正文</span>
      <textarea id="nfContent" class="inp notes-textarea" placeholder="随手写点什么…" rows="9">${esc(draft.content)}</textarea></label>
    <div class="row2">
      <div class="field"><span>颜色</span>
        <div class="note-colors">${noteStore.COLORS.map(c =>
          `<button class="note-color" data-color="${c}" data-act="nf-color" data-v="${c}" title="${COLOR_LABEL[c]}"${draft.color === c ? ' data-on="1"' : ''}></button>`).join('')}</div>
      </div>
      <label class="field"><span>标签（逗号或空格分隔）</span>
        <input id="nfTags" class="inp" placeholder="理财, 想法" value="${esc(draft.tags.join(', '))}"></label>
    </div>
    <label class="notes-check">
      <input type="checkbox" id="nfPinned" ${draft.pinned ? 'checked' : ''}>
      <span>置顶这条便签</span>
    </label>
    <div class="hint" id="nfHint">自动保存已开启 —— 输入即落盘，关掉窗口不会丢。</div>`,
    `<button class="btn sm" data-act="nf-cancel">取消</button><button class="btn sm primary" data-act="nf-done">完成</button>`, { onClose: settleOnClose });

  const mask = body.closest('.modal-mask');
  const markDirty = () => {
    const h = $('#nfHint');
    if (h) h.textContent = '正在保存…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void persistDraft(); }, 500);
  };
  mask.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'nfTitle') { draft.title = t.value; markDirty(); }
    else if (t.id === 'nfContent') { draft.content = t.value; markDirty(); }
    else if (t.id === 'nfTags') {
      draft.tags = t.value.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
      markDirty();
    }
  });
  mask.addEventListener('change', e => {
    if (e.target.id === 'nfPinned') { draft.pinned = e.target.checked; markDirty(); }
  });
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'nf-color') {
      draft.color = t.dataset.v;
      $$('.note-color').forEach(b => { if (b.dataset.v === draft.color) b.setAttribute('data-on', '1'); else b.removeAttribute('data-on'); });
      markDirty();
    } else if (act === 'nf-cancel') {
      finalized = true;
      await cancelForm();
    } else if (act === 'nf-done') {
      finalized = true;
      clearTimeout(saveTimer);
      await persistDraft();
      closeModal();
      await refreshAfterForm();
      toast('已保存', 'ok');
    }
  });
  setTimeout(() => $('#nfContent')?.focus(), 40);
}

/* 落盘。空便签不写：新建后什么都没输入就关掉，不应该在墙上留一张空白卡。 */
async function persistDraft() {
  if (!draft) return;
  const empty = !draft.title.trim() && !draft.content.trim();
  const h = $('#nfHint');
  if (empty && draftIsNew) {
    if (h) h.textContent = '内容为空，不会保存';
    return;
  }
  try {
    draft.updatedAt = new Date().toISOString();
    await noteStore.saveNote(draft);
    /* 这里不能改 draftIsNew：它记的是「本次编辑是不是新建」，
       取消时还要靠它决定删不删。改成 false 会让自动保存过的半成品删不掉。 */
    if (h) h.textContent = '已自动保存';
  } catch (e) {
    if (h) h.textContent = '保存失败：' + (e && e.message ? e.message : e);
    toast('保存失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* 取消：规格 6.4 要求「取消不保留改动」。
   但自动保存已经落盘了，所以这里的语义是「丢弃本次编辑」——
   新建的删掉，编辑的恢复成打开前的样子。 */
async function cancelForm() {
  clearTimeout(saveTimer);
  if (draft && draftIsNew) {
    try { await noteStore.deleteNote(draft.id); } catch {}
  } else if (draft) {
    const orig = view.notes.find(n => n.id === draft.id);
    if (orig) { try { await noteStore.saveNote(orig); } catch {} }
  }
  draft = null;
  closeModal();
  await refreshAfterForm();
}

async function refreshAfterForm() {
  draft = null;
  /* loadNotes 内部已过 filterRecycled，并只拉第一页。 */
  await loadNotes();
}

/* ── 设置 ──
   用户第四轮明确：设置入口放在标签筛选行右侧，里面「暂时只有存储位置的设置」。
   所以这里只做存储位置（含条数与占用这类同源信息）与导出/导入这类存储工具，
   不再堆别的偏好项。 */
async function openSettings() {
  let info;
  try { info = await noteStore.info(); }
  catch (e) { toast('读取存储信息失败：' + (e && e.message ? e.message : e), 'warn'); return; }

  const kb = info.bytes < 1024 ? `${info.bytes} B` : info.bytes < 1048576 ? `${(info.bytes / 1024).toFixed(1)} KB` : `${(info.bytes / 1048576).toFixed(2)} MB`;
  const body = modal('随手记设置', `
    <div class="notes-set">
      <div class="notes-set-h">存储位置</div>
      <div class="kv"><span class="k">当前位置</span><span>${esc(info.location)}</span></div>
      <div class="kv"><span class="k">存储方式</span><span>${esc(info.label)}</span></div>
      <div class="kv"><span class="k">便签条数</span><span>${info.count} 条${info.recycledCount ? `（回收站 ${info.recycledCount} 条）` : ''}</span></div>
      <div class="kv"><span class="k">占用空间</span><span>${kb}</span></div>
    </div>
    <div class="hint mt12">
      ${info.locationEditable
        ? '可以更换存储位置，数据会全量迁移。'
        : '当前使用浏览器本地库，<b>位置不可更改</b>。数据只存在这台电脑的当前浏览器里，清理浏览器数据会一并删除——请定期用下面的按钮导出备份。'}
    </div>
    <div class="hint">随手记的数据与图书馆<b>完全独立</b>：不参与图书馆的备份与全局搜索，也不会出现在书内页面。</div>`,
    `<button class="btn sm" data-act="notes-export-json">导出 JSON</button>
     <button class="btn sm" data-act="notes-export-md">导出 Markdown</button>
     <button class="btn sm" data-act="notes-import">导入 JSON</button>
     <button class="btn sm primary" data-act="close-modal">关闭</button>`);

  const mask = body.closest('.modal-mask');
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'notes-export-json' || act === 'notes-export-md') {
      const fmt = act === 'notes-export-json' ? 'json' : 'md';
      try {
        if (fmt === 'json') {
          /* 阶段 2：统一信封 + 带 mw.module.notes 设置（文件名 随手记-v版本-时间.json） */
          const r = await notesBackup.export();
          toast(`已导出 ${r.notes} 条便签（含设置）`, 'ok');
        } else {
          const r = await noteStore.exportAll('md');
          /* 文件名统一规则：模块名-v模块版本-YYYYMMDD-HHmm（P0-3） */
          download(backupFileName(notesManifest, 'md'), r.content, r.mime);
          toast(`已导出 ${info.count} 条便签`, 'ok');
        }
      } catch (err) { toast('导出失败：' + (err && err.message ? err.message : err), 'warn'); }
    } else if (act === 'notes-import') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        try {
          /* 新格式（含设置）与旧格式（__app=my-workbench-notes）都认 */
          const r = await notesBackup.import(inp.files[0]);
          closeModal();
          if (r.settings) {
            /* 设置已恢复（列数/视图）→ 刷新页面让随手记按新设置重新渲染 */
            toast(`已导入 ${r.notes} 条便签，设置已恢复`, 'ok');
            setTimeout(() => location.reload(), 600);
          } else {
            await loadNotes();
            toast(`已导入 ${r.notes} 条便签`, 'ok');
          }
        } catch (err) { toast('导入失败：' + (err && err.message ? err.message : err), 'warn'); }
      };
      inp.click();
    }
  });
}
