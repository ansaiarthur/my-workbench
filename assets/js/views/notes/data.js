/* 随手记模块的对外数据门面
   ────────────────────────────────────────────────────────────────
   只暴露 summary() 只读投影；便签正文等敏感/大字段不出模块。 */
import { noteStore } from '../../lib/noteStore.js';

export const data = {
  async summary() {
    const all = await noteStore.listNotes();
    const live = noteStore.filterRecycled(all);
    const trash = noteStore.filterTrash(all);
    const pinned = live.filter(n => n.pinned).length;
    /* 便签本身很小，listNotes 已经在内存缓存里，成本可忽略 */
    const latest = live.length ? live[0].updatedAt : null;
    return {
      primary: { label: '便签', value: `${live.length} 条` },
      secondary: `置顶 ${pinned} 条 · 回收站 ${trash.length} 条`,
      updatedAt: latest
    };
  }
};
