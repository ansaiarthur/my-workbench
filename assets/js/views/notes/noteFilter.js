/* 随手记 · 搜索输入防抖与标签筛选（阶段 5.2b 从 notes/index.js 抽出）
   对应任务书建议里的 search / tags 两块：内存过滤（visibleNotes/allTags 在 noteState.js）+
   输入防抖（onInput）+ 标签切换（applyTagFilter，带 FLIP 过程动画）。 */
import { view, ns } from './noteState.js';
import { renderFilter, renderBody } from './noteList.js';

/* 切换标签筛选。必须带过程动画：
   直接重绘会让整面墙「啪」地换掉，用户明确说过那样很生硬。 */
export function applyTagFilter(next) {
  if (view.tag === next) return;
  view.tag = next;
  renderFilter();
  renderBody({ animate: true });
}

export function onInput(e) {
  if (e.target.id !== 'notesSearch') return;
  view.keyword = e.target.value;
  clearTimeout(ns.searchTimer);
  /* 只重绘 body：搜索框本身不重建，否则输入时焦点和光标位置都会丢。
     搜索同样走筛选动画，不然每敲一个字墙都闪一下。 */
  ns.searchTimer = setTimeout(() => renderBody({ animate: true }), 140);
}
