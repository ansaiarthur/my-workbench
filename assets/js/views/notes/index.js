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
import { settings } from '../../lib/settings.js';
import { effectiveColumns, columnBreaks } from './columns.js';

export const meta = { key: 'notes', title: '随手记', sub: '本地灵感便签 · 离线保存' };

/* ── 视图状态 ──
   全部放模块内而不是全局 state：随手记与图书馆无共享状态，
   塞进 views/library/state.js 只会让那个文件越来越难读。 */
const view = {
  mode: 'wall',        // wall | list
  keyword: '',
  tag: '',             // 空 = 全部
  notes: [],           // 主列表（已排除回收站）
  trash: [],           // 回收站
  ready: false,
  loading: false,
  columns: 4,          // 便签墙列数 4–7，来自 settings.notes.wallColumns
  /* 拖拽状态：从哪张卡开始拖。放模块内而不是 DOM dataset，
     因为 pointermove 期间需要跨元素读它。 */
  dragId: null,
  dragging: false
};
/* 列数面板是否展开（墙按钮二次点击） */
let colPanelOpen = false;
let root = null;
let bound = false;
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

/* ── 渲染 ── */
export function mount(el) {
  root = el;
  root.className = 'view';
  if (!bound) {
    bound = true;
    /* 快捷键：Ctrl+J 快速新建（规格 6.5 提到）。只在随手记页面内生效，
       且输入框里不抢按键——否则在便签正文里按 Ctrl+J 会误触发。 */
    window.addEventListener('keydown', e => {
      if (!root || !root.isConnected) return;
      if (location.hash.replace(/^#\//, '') !== 'notes') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        openForm(null);
      }
    });
    /* 窗口缩放要重新分列：列数是按可用宽度收敛的（effectiveColumns），
       宽度变了断点就得重算。用 rAF 合并，避免拖动窗口时每像素都重排。 */
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (!root || !root.isConnected) return;
      if (location.hash.replace(/^#\//, '') !== 'notes') return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (view.mode === 'wall' && view.tag !== noteStore.RECYCLE_TAG) layoutWall();
      }, 120);
    });
  }
  render();
  /* 每次挂载都重新读库：切走再切回来时别的入口可能已经改过数据
     （比如设置页导入、或另一个标签页写入）。只 render 不重读会显示旧列表。 */
  void loadNotes();
}

async function loadNotes() {
  view.loading = true;
  try {
    const all = await noteStore.listNotes();
    /* 主列表与回收站分开：回收站的便签不参与主列表排序与计数 */
    view.notes = noteStore.filterRecycled(all);
    view.trash = noteStore.filterTrash(all);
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

/* 外壳只在首次挂载时建一次，后续只重绘 body —— 否则每次输入搜索词都重建搜索框，焦点会丢 */
function render() {
  if (!root) return;
  /* 列数从设置读：用户改过要记住，切走再回来还是那个列数 */
  view.columns = clampColumns(settings.get().notes?.wallColumns);
  view.mode = settings.get().notes?.viewMode === 'list' ? 'list' : 'wall';

  root.innerHTML = `
    <div class="notes-page">
      <div class="notes-head">
        <div class="notes-title-wrap">
          <h2 class="notes-title">随手记</h2>
          <span class="notes-sub">本地灵感便签 · 离线保存</span>
        </div>
        <div class="notes-actions">
          <input id="notesSearch" class="inp notes-search" placeholder="搜索便签…" value="${esc(view.keyword)}">
          <button class="btn primary" data-act="notes-new">＋ 写便签</button>
          <div class="seg notes-viewseg">
            <button data-act="notes-mode" data-v="wall" class="${view.mode === 'wall' ? 'on' : ''}" title="便签墙（再点一次调整列数）">▦</button>
            <button data-act="notes-mode" data-v="list" class="${view.mode === 'list' ? 'on' : ''}" title="列表">☰</button>
          </div>
        </div>
      </div>
      <div class="notes-filter" id="notesFilter"></div>
      <div class="notes-body" id="notesBody"></div>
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
  const total = view.notes.length;
  el.innerHTML = `
    <div class="notes-chips">
      <button class="chip ${!view.tag ? 'on' : ''}" data-act="notes-tag" data-v="">全部 ${total}</button>
      ${tags.map(t => `<button class="chip ${view.tag === t ? 'on' : ''}" data-act="notes-tag" data-v="${esc(t)}">#${esc(t)}</button>`).join('')}
      ${view.trash.length ? `<button class="chip chip-trash ${view.tag === noteStore.RECYCLE_TAG ? 'on' : ''}" data-act="notes-tag" data-v="${esc(noteStore.RECYCLE_TAG)}" title="查看回收站">🗑 ${esc(noteStore.RECYCLE_TAG)} ${view.trash.length}</button>` : ''}
    </div>
    <button class="notes-loc" data-act="notes-settings" id="notesLoc">存储位置：<b>浏览器本地库</b> ›</button>`;
  /* 存储位置异步补真实值，不阻塞首屏 */
  void noteStore.info().then(i => {
    const b = $('#notesLoc')?.querySelector('b');
    if (b) b.textContent = i.label;
  }).catch(() => {});
}

function renderBody() {
  const el = $('#notesBody');
  if (!el) return;
  if (view.loading && !view.ready) { el.innerHTML = '<div class="notes-empty">正在读取便签…</div>'; return; }
  /* 回收站视图：点 #已回收 胶囊时展示回收站，不显示回收站投放区（避免自己拖自己） */
  const inTrashView = view.tag === noteStore.RECYCLE_TAG;
  const list = inTrashView ? view.trash : visibleNotes();

  if (!inTrashView && !view.notes.length) { el.innerHTML = emptyState() + trashZoneHTML(); bindDragHandlers(); return; }
  if (!list.length) {
    const msg = inTrashView ? '回收站是空的' : `没有匹配的便签${view.keyword ? `（关键词「${esc(view.keyword)}」）` : ''}`;
    el.innerHTML = `<div class="notes-empty">${msg}</div>` + (inTrashView ? '' : trashZoneHTML());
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

  el.innerHTML = bodyHTML + (inTrashView ? '' : trashZoneHTML());
  if (!inTrashView && view.mode === 'wall') layoutWall();
  bindDragHandlers();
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

/* 回收站投放区：墙/列表最下边。拖到上面即回收（用户要求 4）。 */
function trashZoneHTML() {
  return `<div class="trash-zone" id="trashZone" data-drop="trash">
    <span class="trash-zone-icon">🗑</span>
    <span class="trash-zone-text">拖便签到此处回收${view.trash.length ? `（已有 ${view.trash.length} 条）` : ''}</span>
  </div>`;
}

function emptyState() {
  return `<div class="notes-empty notes-empty-first">
    <div class="notes-empty-icon">✎</div>
    <div class="notes-empty-title">记下第一个灵感吧</div>
    <div class="notes-empty-hint">点右上角「写便签」，或按 <kbd>Ctrl</kbd> + <kbd>J</kbd> 快速新建</div>
    <button class="btn primary mt12" data-act="notes-new">＋ 写便签</button>
  </div>`;
}

/* 卡片：正文为主体，底部相对时间 + 标签，悬停浮出操作（规格 6.3） */
function cardHTML(n) {
  const pin = n.pinned ? '<span class="note-pin" title="已置顶">📌</span>' : '';
  return `<article class="note-card" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    ${n.pinned ? '<span class="note-pinbar"></span>' : ''}
    <div class="note-card-head">
      ${n.title ? `<div class="note-title">${esc(n.title)}</div>` : ''}
      ${pin}
    </div>
    <div class="note-content" data-act="notes-open">${esc(n.content || '（空）')}</div>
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
  const ops = inTrash
    ? `<button class="note-op" data-act="notes-restore" title="恢复到便签墙">恢复</button>
       <button class="note-op danger" data-act="notes-purge" title="彻底删除">彻底删除</button>`
    : `<button class="note-op" data-act="notes-pin">${n.pinned ? '取消置顶' : '置顶'}</button>
       <button class="note-op" data-act="notes-edit">编辑</button>
       <button class="note-op danger" data-act="notes-del">删除</button>`;
  return `<div class="note-row${inTrash ? ' in-trash' : ''}" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    <div class="note-row-main" data-act="${inTrash ? '' : 'notes-open'}">
      <div class="note-row-title">${n.pinned ? '📌 ' : ''}${esc(n.title || '（无标题）')}</div>
      <div class="note-row-preview">${esc((n.content || '').replace(/\s+/g, ' ').slice(0, 120))}</div>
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
    settings.save({ notes: { ...(settings.get().notes || {}), viewMode: want } });
    colPanelOpen = false;
    render();
    return;
  }
  if (act === 'notes-cols') { setColumns(+t.dataset.v); return; }
  if (act === 'notes-tag') { view.tag = t.dataset.v || ''; renderFilter(); renderBody(); return; }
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
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: view.columns } });
  /* 只重绘 body 与面板，不 render() 整个外壳 —— 否则面板自己会被销毁，
     用户点第二列时面板闪一下就没了，体验很差。 */
  renderBody();
  $$('#colPanel .col-opt').forEach(b => b.classList.toggle('on', +b.dataset.v === view.columns));
}

/* ── 拖拽排序（用户要求 3） ──
   用 HTML5 draggable 而不是 pointer 事件：
   ① 便签里有可点击的正文与按钮，pointer 方案要自己区分「点击」与「拖拽」，
      很容易误触发（拖 3px 就变成拖拽，点不开便签）；
   ② HTML5 拖拽自带拖影、自动滚动、跨容器语义，浏览器已经处理好了。
   代价是触屏不支持 —— 用 @media (hover:none) 时降级为不启用拖拽（见 CSS），
   移动端本来也不适合拖便签墙。

   排序只以手动顺序为主（用户要求）：拖完写回 order，updatedAt 不参与排序。 */
let dragSrcId = null;

function bindDragHandlers() {
  const body = $('#notesBody');
  if (!body) return;

  /* 可拖元素：墙里的卡片、列表里的行。
     注意墙里的卡片现在嵌在 .notes-wall-col 里，不能再用「直接子元素」选择器。 */
  const items = $$('#notesWall .note-card, #notesList > .note-row');
  for (const el of items) {
    el.draggable = true;
    el.addEventListener('dragstart', e => {
      dragSrcId = el.dataset.id;
      view.dragging = true;
      el.classList.add('dragging');
      /* setData 是必需的：Firefox 不设 dataTransfer 就不会触发 drop */
      try { e.dataTransfer.setData('text/plain', dragSrcId); } catch {}
      e.dataTransfer.effectAllowed = 'move';
      document.body.classList.add('notes-dragging');
      /* 墙上拖拽：给被拖卡片造一个等高的占位块跟着落点走。
         这是「推开感」的来源 —— 周围卡片让开的是这个占位块，
         而不是等松手后整墙重排一次。 */
      if (isWallDrag(el)) beginWallDrag(el);
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      dragSrcId = null;
      view.dragging = false;
      document.body.classList.remove('notes-dragging');
      $$('.drop-target').forEach(n => n.classList.remove('drop-target'));
      $('#trashZone')?.classList.remove('hot');
      endWallDrag();
    });
    /* 拖到另一张便签上：墙上移动占位块（带过渡＝推开），列表只做描边提示 */
    el.addEventListener('dragover', e => {
      if (!dragSrcId || el.dataset.id === dragSrcId) return;
      e.preventDefault();
      /* 必须阻止冒泡：否则事件继续传到便签墙的 dragover，
         墙处理器会把占位块搬到列末，与这里的落点互相推翻。
         两个处理器每帧互相搬一次 → 目标卡在两个位置间反复补间 = 抖动。 */
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      /* 从回收站悬停区移回来时要把占位块高度还原 */
      showPlaceholder();
      $$('.drop-target').forEach(n => { if (n !== el) n.classList.remove('drop-target'); });
      el.classList.add('drop-target');
      if (dragPh) movePlaceholderNear(el, e.clientY);
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
    el.addEventListener('drop', e => {
      e.preventDefault();
      e.stopPropagation();
      const targetId = el.dataset.id;
      el.classList.remove('drop-target');
      if (!dragSrcId || !targetId || dragSrcId === targetId) return;
      /* 落点由占位块当前所在位置决定，而不是重新按鼠标算一次 ——
         否则「看到的位置」与「实际插入的位置」会不一致。
         注意 dataset 只存字符串：必须与 'true' 比较，
         用 !!dataset.before 会把 'false' 也判成真（非空字符串恒为真）。 */
      const before = dragPh ? dragPh.dataset.before === 'true' : null;
      void dropOnNote(dragSrcId, targetId, before);
    });
  }

  /* 拖到便签墙的空白处（列底、卡片之间）：也接受落点，
     否则墙下部的空白区会「拖不进去」，只能精准对准某张卡。 */
  const wall = $('#notesWall');
  if (wall) {
    wall.addEventListener('dragover', e => {
      if (!dragSrcId || !dragPh) return;
      /* 落在某张卡上时，落点由那张卡的处理器决定（它已 stopPropagation，
         正常不会走到这里）。这里再挡一次：事件目标是卡片就跳过，
         避免任何情况下两个处理器同时搬占位块。 */
      if (e.target.closest?.('.note-card')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      showPlaceholder();
      /* 指针落在哪一列，就把占位块移到那一列末尾 */
      const col = columnAtPoint(e.clientX, e.clientY);
      if (col) movePlaceholderToColumnEnd(col);
    });
    wall.addEventListener('drop', e => {
      if (!dragSrcId) return;
      e.preventDefault();
      const col = columnAtPoint(e.clientX, e.clientY);
      if (!col) return;
      const targetId = lastCardIdIn(col);
      if (!targetId) return;
      void dropOnNote(dragSrcId, targetId, false);
    });
  }

  /* 回收站投放区 */
  const zone = $('#trashZone');
  if (zone) {
    zone.addEventListener('dragover', e => {
      if (!dragSrcId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      zone.classList.add('hot');
      /* 悬在回收站上时把占位块收起来：否则墙上还留着一个「会插到这里」的空档，
         而用户此刻其实是要丢弃它，视觉语义冲突。 */
      hidePlaceholder();
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('hot'));
    zone.addEventListener('drop', e => {
      e.preventDefault();
      zone.classList.remove('hot');
      if (dragSrcId) void recycleNote(dragSrcId);
    });
  }
}

/* ── 便签墙的「推开感」实现 ──
   做法：拖起一张卡时，在原位留一个与它等高的占位块（.note-placeholder），
   被拖卡片本身变半透明留在原地不参与布局位移；指针移到别的卡上时，
   把占位块搬到那张卡的上面或下面。

   为什么占位块能产生推开感：占位块高度就是卡片高度，它插进某一列后，
   该列中位于它之后的卡片自然下移；因为列是独立 flex 容器（见 columns.js
   与 notes.css 的说明），其他列完全不动。配合 CSS transition 让位移连续，
   视觉上就是「周围便签被推开了」。

   为什么不用 column-count：多列的列高平衡会在插入时把卡片搬到别的列
   （实测跨列位移 269px），那样只会乱飞。 */
let dragPh = null;          // 当前占位块元素
let dragCardH = 0;          // 被拖卡片高度（占位块高度）
let dragSrcEl = null;       // 被拖卡片元素

const isWallDrag = el => !!el.closest('#notesWall');

function beginWallDrag(el) {
  const wall = $('#notesWall');
  if (!wall || !wall.classList.contains('is-columned')) return;
  dragSrcEl = el;
  dragCardH = Math.round(el.getBoundingClientRect().height);

  /* 占位块高度等于被拖卡片，所以它插进某一列时，推开距离与卡片实际高度一致。
     加 height 过渡是为了 hidePlaceholder()（悬停回收站时收起占位块）能平滑收回，
     而不是让整列卡片瞬间跳位。 */
  const ph = document.createElement('div');
  ph.className = 'note-placeholder';
  ph.style.height = dragCardH + 'px';
  ph.style.transition = 'height 140ms ease';
  dragPh = ph;

  /* 源卡必须彻底移出布局且不可见。
     为什么不用 position:absolute：那样它会留在原坐标、半透明地叠在
     补位上来的卡片上，看起来像故障（截图验证时发现的）。
     HTML5 拖拽本身有跟随指针的原生拖影，DOM 里的原件不需要再露脸。 */
  el.style.display = 'none';
  el.parentElement.insertBefore(ph, el);
}

/* 指针在目标卡的上半部 → 占位块插到它前面；下半部 → 插到后面。
   为什么按半区判断：这是拖拽排序的通用语义（也是用户描述「推开」时
   期待的方向性），比固定「插到后面」少一次「差一位」的意外。 */
function movePlaceholderNear(targetEl, clientY) {
  if (!dragPh || !targetEl) return;
  const r = targetEl.getBoundingClientRect();
  const before = clientY < r.top + r.height / 2;

  /* 已经是目标位置就不要重排：重复 dragover 每秒几十次，
     每次都动 DOM 会让动画不断重启，看起来像抖动。 */
  if (dragPh.dataset.before === String(before) && dragPh.nextElementSibling === targetEl) return;
  if (dragPh.dataset.before === String(before) && dragPh.previousElementSibling === targetEl) return;

  const col = targetEl.parentElement;
  flipColumns(() => {
    dragPh.dataset.before = String(before);
    if (before) col.insertBefore(dragPh, targetEl);
    else col.insertBefore(dragPh, targetEl.nextSibling);
  });
}

/* 落到某列末尾（拖到空白处时） */
function movePlaceholderToColumnEnd(col) {
  if (!dragPh) return;
  if (dragPh.parentElement === col && dragPh.nextElementSibling === null) return;
  flipColumns(() => {
    dragPh.dataset.before = 'false';
    col.appendChild(dragPh);
  });
}

/* ── FLIP：让占位块移动时，受影响的卡片平滑滑到新位置 ──
   为什么必须用 FLIP 而不是给卡片加 CSS transition：
   多列/flex 的布局位移是浏览器算出来的，没有任何 CSS 属性可以 transition
   一个元素「因为兄弟节点变化而移动」的距离。FLIP 的做法是
   ① 先记录每张卡的旧位置 ② 改 DOM ③ 记录新位置
   ④ 用 transform 把它瞬间拉回旧位置 ⑤ 下一帧把 transform 归零，
   浏览器就会补间出「从旧位置滑到新位置」的动画。

   只动画「列内纵向位移」，横向（跨列）不做补间：
   跨列是重排的结果，硬补间会让卡片斜着飞过另一列，很怪。 */
function flipColumns(mutate) {
  const wall = $('#notesWall');
  if (!wall) { mutate(); return; }
  const cards = Array.from(wall.querySelectorAll('.note-card'));

  /* ① 旧位置 */
  const first = new Map();
  for (const c of cards) {
    const r = c.getBoundingClientRect();
    first.set(c, { x: r.left, y: r.top });
  }

  /* ② 改 DOM */
  mutate();

  /* ③④⑤ 新位置 → 反向位移 → 归零 */
  for (const c of cards) {
    const r = c.getBoundingClientRect();
    const f = first.get(c);
    if (!f) continue;
    const dx = f.x - r.left;
    const dy = f.y - r.top;
    /* 只补纵向；跨列（dx≠0）说明卡片被重排到别的列，硬补会斜飞 */
    if (Math.abs(dy) < 1) continue;
    c.style.transition = 'none';
    c.style.transform = `translateY(${dy}px)`;
    /* 读一次布局，强制浏览器记下这个起点，否则同一帧改两次会被合并掉 */
    void c.offsetHeight;
    c.style.transition = 'transform 160ms cubic-bezier(.2,.7,.3,1)';
    c.style.transform = '';
    const done = () => {
      c.style.transition = '';
      c.style.transform = '';
      c.removeEventListener('transitionend', done);
    };
    c.addEventListener('transitionend', done);
    /* 兜底：transitionend 在某些情况下不触发（元素被移除等），
       残留的 transition 会让后续 hover 动画变慢，所以定个定时器清掉。 */
    setTimeout(done, 260);
  }
}

/* 找到指针所在列。用 getBoundingClientRect 判断，不用 elementFromPoint ——
   指针下面是半透明的被拖卡片，elementFromPoint 会返回它自己。 */
function columnAtPoint(x, y) {
  const wall = $('#notesWall');
  if (!wall) return null;
  for (const col of wall.querySelectorAll('.notes-wall-col')) {
    const r = col.getBoundingClientRect();
    if (x >= r.left - 7 && x <= r.right + 7) return col;
  }
  return null;
}
function lastCardIdIn(col) {
  const cards = col.querySelectorAll('.note-card');
  return cards.length ? cards[cards.length - 1].dataset.id : null;
}

function hidePlaceholder() {
  if (dragPh) dragPh.style.height = '0px';
}
/* 从回收站悬停区移回便签墙时要把占位块高度还原：
   否则它会一直是 0 高，用户看到的落点空档消失，但松手仍会插进去。 */
function showPlaceholder() {
  if (dragPh && dragCardH) dragPh.style.height = dragCardH + 'px';
}

/* 收尾：把被拖卡片恢复到文档流。
   无论 drop 成功与否都要执行，否则卡片会永远停在被隐藏的状态。 */
function endWallDrag() {
  if (dragPh) { dragPh.remove(); dragPh = null; }
  if (dragSrcEl) {
    dragSrcEl.style.display = '';
    delete dragSrcEl.dataset.dragOrigin;
    dragSrcEl = null;
  }
  dragCardH = 0;
}

/* 把 srcId 插到 targetId 的前面或后面。
   before 为 null 时（列表视图没有占位块）退回「插到后面」的旧语义。 */
async function dropOnNote(srcId, targetId, before = null) {
  /* 首次拖拽先把老数据的 order 补齐，否则新位置永远排在它们前面 */
  await noteStore.ensureOrder();
  const list = await noteStore.listNotes();
  const live = noteStore.filterRecycled(list);
  const ids = live.map(n => n.id);
  const from = ids.indexOf(srcId);
  const to = ids.indexOf(targetId);
  if (from < 0 || to < 0) return;
  ids.splice(from, 1);
  /* 移除后目标下标可能前移一位，重新取 */
  const at = ids.indexOf(targetId);
  const insertAt = before === true ? at : at + 1;
  ids.splice(insertAt, 0, srcId);
  try {
    await noteStore.reorder(ids);
    await refreshLists();
    toast('顺序已更新');
  } catch (e) { toast('排序失败：' + (e && e.message ? e.message : e), 'warn'); }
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
  const all = await noteStore.listNotes();
  view.notes = noteStore.filterRecycled(all);
  view.trash = noteStore.filterTrash(all);
  renderFilter();
  renderBody();
}

function onInput(e) {
  if (e.target.id !== 'notesSearch') return;
  view.keyword = e.target.value;
  clearTimeout(searchTimer);
  /* 只重绘 body：搜索框本身不重建，否则输入时焦点和光标位置都会丢 */
  searchTimer = setTimeout(renderBody, 140);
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
      view.notes = await noteStore.listNotes();
      renderFilter();
      renderBody();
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
    `<button class="btn sm" data-act="nf-cancel">取消</button><button class="btn sm primary" data-act="nf-done">完成</button>`);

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
      await cancelForm();
    } else if (act === 'nf-done') {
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
  view.notes = await noteStore.listNotes();
  renderFilter();
  renderBody();
}

/* ── 设置（规格 5.5） ── */
async function openSettings() {
  let info;
  try { info = await noteStore.info(); }
  catch (e) { toast('读取存储信息失败：' + (e && e.message ? e.message : e), 'warn'); return; }

  const kb = info.bytes < 1024 ? `${info.bytes} B` : info.bytes < 1048576 ? `${(info.bytes / 1024).toFixed(1)} KB` : `${(info.bytes / 1048576).toFixed(1)} MB`;
  const body = modal('随手记设置', `
    <div class="notes-set">
      <div class="kv"><span class="k">存储方式</span><span>${esc(info.label)}</span></div>
      <div class="kv"><span class="k">存储位置</span><span>${esc(info.location)}</span></div>
      <div class="kv"><span class="k">便签条数</span><span>${info.count} 条${info.recycledCount ? `（回收站 ${info.recycledCount} 条）` : ''}</span></div>
      <div class="kv"><span class="k">占用空间</span><span>${kb}</span></div>
    </div>
    <div class="hint mt12">
      ${info.locationEditable
        ? '可以更换存储位置，数据会全量迁移。'
        : '当前使用浏览器本地库，位置不可更改。浏览器本地库随浏览器数据一起清除，<b>请定期导出备份</b>。打包为桌面应用后可直接读写你选定的文件夹。'}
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
        const r = await noteStore.exportAll(fmt);
        download(r.fileName, r.content, r.mime);
        toast(`已导出 ${info.count} 条便签`, 'ok');
      } catch (err) { toast('导出失败：' + (err && err.message ? err.message : err), 'warn'); }
    } else if (act === 'notes-import') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        try {
          const text = await inp.files[0].text();
          const n = await noteStore.importJSON(text);
          view.notes = await noteStore.listNotes();
          closeModal();
          renderFilter();
          renderBody();
          toast(`已导入 ${n} 条便签`, 'ok');
        } catch (err) { toast('导入失败：' + (err && err.message ? err.message : err), 'warn'); }
      };
      inp.click();
    }
  });
}
