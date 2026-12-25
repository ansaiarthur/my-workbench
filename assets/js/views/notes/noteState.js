/* 随手记 · 模块级可变状态与常量（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   为什么集中在这里：拆成多个文件后，`view`、定时器、当前草稿、拖拽中的元素引用等
   必须只有一份（各模块各持一份副本会让防抖/取消/拖拽状态失联）。
   - `view`：界面状态对象（对象引用不变，各模块直接读写其字段）
   - `ns`：其余 `let` 级状态（定时器 / root / 草稿 / 列数面板 / 全局监听 cleanup / 拖拽引用）
   - `visibleNotes` / `allTags`：基于 view 的派生查询（纯内存过滤，不做 DOM/IO） */
import { noteStore } from '../../lib/noteStore.js';

/* ── 视图状态 ──
   全部放模块内而不是全局 state：随手记与图书馆无共享状态，
   塞进 views/library/state.js 只会让那个文件越来越难读。 */
export const view = {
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
export const NOTE_PAGE_SIZE = 100;

/* ── 颜色板 ──
   只存 key，具体色值交给 CSS（`[data-color="moss"]`）。
   为什么不在 JS 里拼颜色：项目有 16 套主题，深色下必须压暗，
   写死色值在深色主题下会变成刺眼亮块（书架封面踩过同样的坑）。 */
export const COLOR_LABEL = { moss: '墨绿', sand: '暖沙', slate: '灰蓝', plum: '藕紫', teal: '灰青' };

/* 其余模块级可变状态（原 index.js 顶部的 let 变量） */
export const ns = {
  colPanelOpen: false,     // 列数面板是否展开（墙按钮二次点击）
  root: null,              // 当前挂载的根元素
  searchTimer: null,       // 搜索防抖：每敲一个字都全量过滤在千条内没问题，但重绘 DOM 会卡输入
  saveTimer: null,         // 表单自动保存的防抖计时器
  draft: null,             // 当前编辑中的便签草稿；null 表示表单未打开
  /* 本次表单是「新建」还是「编辑已有」。
     必须在打开表单时定下、整个会话内不再变——它描述的是「这次编辑的性质」，
     而不是「有没有落盘过」。自动保存会落盘，但取消时仍然要把新建的那条删掉
     （用户要求「取消 = 丢弃本次编辑」保持不变）。 */
  draftIsNew: false,
  globalCleanup: null,     // 全局监听 cleanup（keydown/resize）
  /* 拖拽中的引用（便签墙拖拽用）：源卡 id/元素、等高占位块、卡片高度 */
  dragSrcId: null,
  dragSrcEl: null,
  dragPh: null,
  dragCardH: 0
};

/* ── 过滤 ──
   搜索匹配标题 + 正文（规格 4.1-4 只检索随手记自身内容）。
   tag 过滤与关键词是 AND 关系：先按标签缩小，再按关键词。
   全部在内存里做：便签条数远小于书籍正文，不需要索引。 */
export function visibleNotes() {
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
export function allTags() {
  const set = new Set();
  for (const n of view.notes) for (const t of n.tags) set.add(t);
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh'));
}

/* 供 noteList / noteEvents 判断回收站标签（避免各自硬编码） */
export const RECYCLE_TAG = noteStore.RECYCLE_TAG;
