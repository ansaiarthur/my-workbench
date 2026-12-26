/* 随手记 · 数据加载与便签操作（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   包含：loadNotes（首屏/刷新，一次拉第一页 + summaryCounts）、refreshLists、commitDrop（拖拽落点 → 中间时间戳）、
   recycleNote / restoreNote / purgeNote / purgeAll、togglePin、delNote（+ 5 秒撤销 Toast showUndo）。
   渲染在 noteList.js；表单编辑在 noteEditor.js；拖拽 DOM 机制在 noteDrag.js。 */
import { $, esc, toast, confirmBox } from '../../lib/ui.js';
import { noteStore } from '../../lib/noteStore.js';
import { view, ns, NOTE_PAGE_SIZE } from './noteState.js';
import { renderFilter, renderBody } from './noteList.js';

export async function loadNotes() {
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

/* 统一刷新：主列表 + 回收站 + 筛选行 + body */
export async function refreshLists() {
  await loadNotes();
}

/* ── 落点提交 ──
   用户第四轮定的规则是「置顶 → 更新时间倒序」，同时拖拽要能落到指定位置。
   做法不是「拖完把 updatedAt 改成现在」（那样拖到中间也会弹回最前），
   而是在落点前后两张便签的 updatedAt 之间插一个中间时间戳：
   排序键仍然只有 updatedAt，但落点被精确表达出来。 */
export async function commitDrop(ids, pos) {
  const srcId = ns.dragSrcId;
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
    /* manualSort：这张便签的次序是手动拖出来的（角标「手动排序」）；排序键仍是 updatedAt */
    await noteStore.saveNote({ ...src, updatedAt: new Date(ts).toISOString(), manualSort: true });
    await refreshLists();
    toast('顺序已更新');
  } catch (e) {
    toast('排序失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* 拖到回收站：打 #已回收 标签 + 记 recycledAt（用户要求 4） */
export async function recycleNote(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  try {
    await noteStore.recycle(id);
    await refreshLists();
    /* 阶段 8：回收弧松手回收后给 5 秒「撤销」Toast（不用模态确认框打断心流）。
       撤销走 noteStore.restore（清 recycledAt + 只移除 #已回收 标签），数据与回收前一致。 */
    showToastAction('已移到回收站', '撤销', async () => {
      await noteStore.restore(id);
      await refreshLists();
      toast('已恢复', 'ok');
    });
  } catch (e) { toast('回收失败：' + (e && e.message ? e.message : e), 'warn'); }
}

export async function restoreNote(id) {
  try {
    await noteStore.restore(id);
    /* 恢复后必须退出回收站视图：留在回收站里看一条空列表，用户会以为恢复失败了 */
    view.tag = '';
    await refreshLists();
    toast('已从回收站恢复', 'ok');
  } catch (e) { toast('恢复失败：' + (e && e.message ? e.message : e), 'warn'); }
}

export async function purgeNote(id) {
  const n = view.trash.find(x => x.id === id);
  const ok = await confirmBox('彻底删除这条便签？', (n?.title || n?.content || '').slice(0, 60) + '\n\n从回收站删除后无法恢复。');
  if (!ok) return;
  try {
    await noteStore.purge(id);
    await refreshLists();
    toast('已彻底删除');
  } catch (e) { toast('删除失败：' + (e && e.message ? e.message : e), 'warn'); }
}

export async function purgeAll() {
  if (!view.trash.length) return;
  const ok = await confirmBox(`清空回收站？`, `将彻底删除 ${view.trash.length} 条便签，无法恢复。`);
  if (!ok) return;
  try {
    const n = await noteStore.purgeAll();
    await refreshLists();
    toast(`已清空 ${n} 条`);
  } catch (e) { toast('清空失败：' + (e && e.message ? e.message : e), 'warn'); }
}

/* ── 操作 ── */
export async function togglePin(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  try {
    const next = { ...n, pinned: !n.pinned, updatedAt: new Date().toISOString() };
    await noteStore.saveNote(next);
    await refreshLists();
    toast(next.pinned ? '已置顶' : '已取消置顶');
  } catch (e) { toast('置顶失败：' + (e && e.message ? e.message : e), 'warn'); }
}

export async function delNote(id) {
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

/* 带「撤销」按钮的 Toast（阶段 8）：5 秒后自动消失；点撤销执行 onUndo。
   回收 / 删除共用，不再各写一份计时器。 */
function showToastAction(message, label, onUndo, ms = 5000) {
  const wrap = $('#toastWrap');
  if (!wrap) { toast(message); return; }
  const el = document.createElement('div');
  el.className = 'toast show toast-undoable';
  el.innerHTML = `<span>${esc(message)}</span><button class="toast-undo">${esc(label)}</button>`;
  wrap.appendChild(el);
  const timer = setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 220); }, ms);
  el.querySelector('.toast-undo').addEventListener('click', async () => {
    clearTimeout(timer);
    el.remove();
    try { await onUndo(); }
    catch (e) { toast('撤销失败：' + (e && e.message ? e.message : e), 'warn'); }
  });
  return el;
}

/* 撤销删除：把原记录重新写回（id 不变，等于原地恢复） */
function showUndo(note) {
  return showToastAction('已删除', '撤销', async () => {
    await noteStore.saveNote(note);
    await loadNotes();
    toast('已恢复', 'ok');
  });
}
