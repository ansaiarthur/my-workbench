/* 目录树纯逻辑（阶段 5.2a 从 reader.js 抽出）：稳定 key / DFS 展平 / 祖先查找 / 自动展开 / 章节标题。
   折叠状态在 readerState.rs.tocCollapsed（全局唯一一份，跨重渲染保留；换书清空）。 */
import { state } from '../state.js';
import { rs } from './readerState.js';

/* 目录项的稳定 key：优先 foliate 的 id，退回 href，最后退回 label */
export function tocKeyOf(item) {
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
export function flattenToc(items, depth = 0, out = [], activeAncestors = null) {
  for (const item of items || []) {
    const key = tocKeyOf(item);
    const hasKids = !!item.subitems?.length;
    const collapsed = rs.tocCollapsed.has(key);
    const hidesActive = collapsed && !!activeAncestors && activeAncestors.has(key);
    out.push({ item, depth, key, hasKids, collapsed, hidesActive });
    if (hasKids && !collapsed) flattenToc(item.subitems, depth + 1, out, activeAncestors);
  }
  return out;
}

/* 当前章到根的祖先 key 路径（不含自身）。找不到返回 null。 */
export function tocAncestorKeys(items, targetKey, path = []) {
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
export function findTocItemByKey(items, targetKey) {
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
export function activeTocKey() {
  const t = state.view?.lastLocation?.tocItem;
  if (!t) return null;
  return tocKeyOf(t);
}

/* 展开某个 key 的所有祖先，否则当前章藏在折叠节点里，滚动定位找不到它 */
export function expandTocAncestors(items, targetKey, depth = 0, path = []) {
  for (const item of items || []) {
    const key = tocKeyOf(item);
    if (key === targetKey) {
      /* 找到了：把路径上每一层都从折叠集合里移除 */
      for (const k of path) rs.tocCollapsed.delete(k);
      return true;
    }
    if (item.subitems?.length && expandTocAncestors(item.subitems, targetKey, depth + 1, [...path, key])) return true;
  }
  return false;
}

/* 按章节 index 从目录里取标题；取不到就返回空串，让 companion.js 用它的兜底文案 */
export function chapterTitleOf(index) {
  try {
    const toc = state.view?.book?.toc || [];
    const flat = [];
    const walk = items => { for (const t of items || []) { flat.push(t); if (t.subitems) walk(t.subitems); } };
    walk(toc);
    return flat[index]?.label || '';
  } catch { return ''; }
}
