/* 随手记 · 拖拽排序 + 回收弧命中/显示（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   包含：可拖元素装配（HTML5 draggable）、便签墙/列表的 dragover/drop 落点判定、
   等高占位块与 FLIP 推开动画、回收弧的命中区与显隐。
   落点提交（commitDrop）与回收动作（recycleNote）在 noteActions.js —— 通过
   configureDragHandlers({ onCommitDrop, onRecycle }) 注入，避免 drag ↔ actions 循环依赖。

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
import { $, $$ } from '../../lib/ui.js';
import { view, ns } from './noteState.js';

const hooks = { onCommitDrop: null, onRecycle: null };

/** 注入落点提交 / 回收动作（由 controller.js 在模块加载时接线） */
export function configureDragHandlers({ onCommitDrop, onRecycle } = {}) {
  hooks.onCommitDrop = typeof onCommitDrop === 'function' ? onCommitDrop : null;
  hooks.onRecycle = typeof onRecycle === 'function' ? onRecycle : null;
}

export function bindDragHandlers() {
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
    ns.dragSrcId = el.dataset.id;
    view.dragging = true;
    el.classList.add('dragging');
    /* setData 是必需的：Firefox 不设 dataTransfer 就不会触发 drop */
    try { e.dataTransfer.setData('text/plain', ns.dragSrcId); } catch {}
    e.dataTransfer.effectAllowed = 'move';
    document.body.classList.add('notes-dragging');
    onStart(el);
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    ns.dragSrcId = null;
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
    if (!ns.dragSrcId || !ns.dragPh) return;
    /* 回收弧区域由页面级捕获监听接管，这里不参与 */
    if (isInTrashZone(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    showPlaceholder();

    /* 稳态：指针就在占位块自己身上 —— 不动。
       这一条是修抖动的关键，缺了它就会「搬走→指针落回卡片→搬回」无限循环。
       用布局坐标判，占位块高度在过渡中也算得准。 */
    const pr = layoutBox(ns.dragPh);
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
    if (!ns.dragSrcId) return;
    if (isInTrashZone(e.clientX, e.clientY)) return;
    e.preventDefault();
    const order = wallOrderWithPlaceholder();
    if (!order) return;
    void hooks.onCommitDrop?.(order.ids, order.pos);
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
      if (child === ns.dragSrcEl) continue;
      if (child === ns.dragPh) { pos = ids.length; continue; }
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
    if (!ns.dragSrcId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const row = rowAtPoint(e.clientX, e.clientY);
    $$('.drop-target').forEach(n => { if (n !== row) n.classList.remove('drop-target'); });
    if (row) row.classList.add('drop-target');
  });
  list.addEventListener('drop', e => {
    if (!ns.dragSrcId) return;
    e.preventDefault();
    const row = rowAtPoint(e.clientX, e.clientY);
    if (!row) return;
    const ids = rows.map(r => r.dataset.id).filter(id => id !== ns.dragSrcId);
    const at = ids.indexOf(row.dataset.id);
    if (at < 0) return;
    void hooks.onCommitDrop?.(ids, at + 1);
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
    if (el === ns.dragSrcEl) continue;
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
  ns.dragSrcEl = el;
  ns.dragCardH = Math.round(el.getBoundingClientRect().height);

  const ph = document.createElement('div');
  ph.className = 'note-placeholder';
  ph.style.height = ns.dragCardH + 'px';
  ph.style.transition = 'height 140ms ease';
  ns.dragPh = ph;

  /* 源卡彻底移出布局且不可见。
     为什么不用 position:absolute：那样它会留在原坐标、半透明地叠在
     补位上来的卡片上，看起来像故障（截图验证时发现的）。
     HTML5 拖拽本身有跟随指针的原生拖影，DOM 里的原件不需要再露脸。 */
  el.style.display = 'none';
  el.parentElement.insertBefore(ph, el);
}

function movePlaceholderNear(targetEl, before) {
  if (!ns.dragPh || !targetEl) return;
  if (ns.dragPh.dataset.before === String(before)
      && (ns.dragPh.nextElementSibling === targetEl || ns.dragPh.previousElementSibling === targetEl)) return;
  const col = targetEl.parentElement;
  flipColumns(() => {
    ns.dragPh.dataset.before = String(before);
    if (before) col.insertBefore(ns.dragPh, targetEl);
    else col.insertBefore(ns.dragPh, targetEl.nextSibling);
  });
}

function movePlaceholderToColumnEnd(col) {
  if (!ns.dragPh) return;
  if (ns.dragPh.parentElement === col && ns.dragPh.nextElementSibling === null) return;
  flipColumns(() => {
    ns.dragPh.dataset.before = 'false';
    col.appendChild(ns.dragPh);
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
  if (ns.dragPh) ns.dragPh.style.height = '0px';
}
function showPlaceholder() {
  if (ns.dragPh && ns.dragCardH && ns.dragPh.style.height !== ns.dragCardH + 'px') ns.dragPh.style.height = ns.dragCardH + 'px';
}

function endDrag() {
  if (ns.dragPh) { ns.dragPh.remove(); ns.dragPh = null; }
  if (ns.dragSrcEl) {
    ns.dragSrcEl.style.display = '';
    ns.dragSrcEl = null;
  }
  ns.dragCardH = 0;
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
    if (!ns.dragSrcId) return;
    if (!isInTrashZone(e.clientX, e.clientY)) { hideTrashArc(); return; }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    showTrashArc();
    /* 悬在回收弧上时收起占位块：此刻用户是要丢弃，墙上不该还留着「会插到这里」的空档 */
    hidePlaceholder();
  }, true);

  page.addEventListener('drop', e => {
    if (!ns.dragSrcId) return;
    if (!isInTrashZone(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    const id = ns.dragSrcId;
    hideTrashArc();
    void hooks.onRecycle?.(id);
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
