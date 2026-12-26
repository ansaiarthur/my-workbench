/* 随手记 · 列表/便签墙渲染与布局（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   包含：时间/纯文本高亮格式化、筛选行 HTML、便签墙/列表 body HTML、空状态、卡片/行模板、
   便签墙 JS 分列（layoutWall，依赖 columns.js 的纯函数 DP 断点）、FLIP 筛选动画、加载更多。
   数据加载（首屏/刷新）在 noteActions.js；交互事件在 noteEvents.js；拖拽在 noteDrag.js。 */
import { $, $$, esc, toast } from '../../lib/ui.js';
import { noteStore } from '../../lib/noteStore.js';
import { view, visibleNotes, allTags, RECYCLE_TAG, NOTE_PAGE_SIZE } from './noteState.js';
import { effectiveColumns, columnBreaks } from './columns.js';
import { renderNoteMarkdown, stripMarkdown } from './markdown.js';
import { bindDragHandlers } from './noteDrag.js';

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

export function renderFilter() {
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
      ${trashCount ? `<button class="chip chip-trash ${view.tag === RECYCLE_TAG ? 'on' : ''}" data-act="notes-tag" data-v="${esc(RECYCLE_TAG)}" title="查看回收站">🗑 ${esc(RECYCLE_TAG)} ${trashCount}</button>` : ''}
    </div>
    <button class="notes-setbtn" data-act="notes-settings" id="notesSettings" title="随手记设置">
      <svg viewBox="0 0 24 24" class="mini"><circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18"/></svg>
      <span>设置</span>
    </button>`;
}

export function renderBody(opts = {}) {
  const el = $('#notesBody');
  if (!el) return;
  /* 切换标签/搜索词时传 animate=true：先记下当前卡片位置，
     重绘后把「老卡新位置」补间过去、新出现的卡淡入。 */
  const prev = opts.animate ? captureItemRects() : null;
  if (view.loading && !view.ready) { el.innerHTML = '<div class="notes-empty">正在读取便签…</div>'; return; }
  /* 回收站视图：点 #已回收 胶囊时展示回收站 */
  const inTrashView = view.tag === RECYCLE_TAG;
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

/* 滚动到底（或点「加载更多」）时追加下一页，不重复拉全表。
   放在渲染模块：它只由 renderBody 的「加载更多」按钮 / 滚动监听触发，是列表分页行为的一部分。 */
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
export function layoutWall() {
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
  /* 阶段 8：排序状态提示——「置顶」与「手动排序」分开显示，避免把拖过的便签误当成按时间排的 */
  const sortTag = n.manualSort ? '<span class="note-sort-tag" title="已手动拖动排序（不是按更新时间自然排序）">↕ 手动排序</span>' : '';
  const body = renderNoteMarkdown(n.content || '', { highlight: kw });
  return `<article class="note-card${n.pinned ? ' is-pinned' : ''}" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    ${n.pinned ? '<span class="note-pinbar"></span>' : ''}
    <div class="note-card-head">
      ${n.title ? `<div class="note-title">${highlightPlain(n.title, kw)}</div>` : ''}
      ${pin}
      ${sortTag}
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
      <span class="note-time" title="${esc(absTime(n.updatedAt))}${n.manualSort ? ' · 已手动排序' : ''}">${inTrash ? '回收于 ' + esc(relTime(n.recycledAt)) : esc(relTime(n.updatedAt))}</span>
      <div class="note-row-ops">${ops}</div>
    </div>
  </div>`;
}
