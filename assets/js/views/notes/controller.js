/* 随手记 · 挂载 / 卸载生命周期（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   mount(el)：设根元素 → 绑全局监听 → 建外壳 → 读库；
   unmount()：解绑全局监听、清在途定时器、关列数面板、清草稿、释放便签数组引用（2026-12-17 内存优化）。
   同时在这里把 noteActions 的 commitDrop / recycleNote 注入 noteDrag（拖拽模块不反向 import actions）。 */
import { view, ns } from './noteState.js';
import { render, bindGlobalHandlers } from './noteEvents.js';
import { loadNotes, commitDrop, recycleNote } from './noteActions.js';
import { closeColumnPanel } from './columnPanel.js';
import { configureDragHandlers } from './noteDrag.js';
import { takeCrossSearch } from '../../lib/crossSearch.js';

/* 拖拽落点提交 / 回收弧动作的接线（唯一一处把「拖拽 DOM 机制」与「数据操作」连起来） */
configureDragHandlers({ onCommitDrop: commitDrop, onRecycle: recycleNote });

export function mount(el) {
  ns.root = el;
  ns.root.className = 'view';
  bindGlobalHandlers();
  /* 阶段 8：从 Ctrl+K 面板「在随手记中搜索 xxx」跳来 → 用本模块自己的搜索框消费关键词 */
  const cross = takeCrossSearch('notes');
  if (cross) { view.keyword = cross; view.tag = ''; }
  render();
  /* 每次挂载都重新读库：切走再切回来时别的入口可能已经改过数据
     （比如设置页导入、或另一个标签页写入）。只 render 不重读会显示旧列表。 */
  void loadNotes();
}

/* 模块契约：壳切走时调用。清掉全局监听与所有在途定时器，
   避免「已经离开随手记，Ctrl+J 还能弹表单」这类幽灵行为。 */
export function unmount() {
  if (ns.globalCleanup) { ns.globalCleanup(); ns.globalCleanup = null; }
  clearTimeout(ns.searchTimer);
  clearTimeout(ns.saveTimer);
  closeColumnPanel();
  ns.draft = null;
  ns.draftIsNew = false;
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
  ns.root = null;
}
