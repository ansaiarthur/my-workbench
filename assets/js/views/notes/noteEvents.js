/* 随手记 · 外壳渲染 + 事件绑定（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   render：只建一次外壳（搜索框 / 视图切换 / 筛选行 / body / 回收弧），后续只重绘 body，避免输入搜索词时重建搜索框丢焦点；
   onClick：data-act 统一委托（新建 / 视图 / 列数 / 标签 / 设置 / 打开 / 编辑 / 置顶 / 删除 / 回收站操作）；
   bindGlobalHandlers：全局 keydown（Ctrl+J 新建）与 resize（重新分列），unmount 时通过 cleanup 解绑，防幽灵监听。 */
import { $, esc } from '../../lib/ui.js';
import { notesSettings } from './settings.js';
import { view, ns, RECYCLE_TAG } from './noteState.js';
import { renderFilter, renderBody, layoutWall } from './noteList.js';
import { applyTagFilter, onInput } from './noteFilter.js';
import { clampColumns, toggleColumnPanel, setColumns } from './columnPanel.js';
import { openForm } from './noteEditor.js';
import { openSettings } from './noteSettings.js';
import { togglePin, delNote, restoreNote, purgeNote, purgeAll } from './noteActions.js';

/* 外壳只在首次挂载时建一次，后续只重绘 body —— 否则每次输入搜索词都重建搜索框，焦点会丢 */
export function render() {
  if (!ns.root) return;
  /* 列数从设置读：用户改过要记住，切走再回来还是那个列数 */
  view.columns = clampColumns(notesSettings.get().wallColumns);
  view.mode = notesSettings.get().viewMode === 'list' ? 'list' : 'wall';

  ns.root.innerHTML = `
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

  ns.root.addEventListener('click', onClick);
  ns.root.addEventListener('input', onInput);
  const s = $('#notesSearch');
  if (s) s.addEventListener('keydown', e => { if (e.key === 'Escape') { s.value = ''; view.keyword = ''; renderBody(); } });
  renderFilter();
  renderBody();
}

/* ── 事件 ── */
export function onClick(e) {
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
    ns.colPanelOpen = false;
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

/* ── 全局监听 ──
   只在第一次挂载时绑定（模块可能被反复 mount，比如探针）。
   unmount() 会解绑并把 cleanup 置空，下次挂载重新绑——这样壳切走时不会留下
   「页面上没有随手记，但按键还在响应」的幽灵监听。 */
export function bindGlobalHandlers() {
  if (ns.globalCleanup) return;
  /* 快捷键：Ctrl+J 快速新建（规格 6.5 提到）。只在随手记页面内生效，
     且输入框里不抢按键——否则在便签正文里按 Ctrl+J 会误触发。 */
  const onKey = e => {
    if (!ns.root || !ns.root.isConnected) return;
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
    if (!ns.root || !ns.root.isConnected) return;
    if (location.hash.replace(/^#\//, '') !== 'notes') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (view.mode === 'wall' && view.tag !== RECYCLE_TAG) layoutWall();
    }, 120);
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  ns.globalCleanup = () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    clearTimeout(resizeTimer);
  };
}
