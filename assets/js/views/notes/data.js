/* 随手记模块的对外数据门面
   ────────────────────────────────────────────────────────────────
   只暴露 summary() 只读投影；便签正文等敏感/大字段不出模块。 */
import { noteStore } from '../../lib/noteStore.js';

export const data = {
  async summary() {
    /* 首页汇总走 count 查询，不把整张便签表 listNotes() 拉进内存（2026-12-17 优化）。 */
    const s = await noteStore.summaryCounts();
    return {
      primary: { label: '便签', value: `${s.total} 条` },
      secondary: `置顶 ${s.pinned} 条 · 回收站 ${s.trash} 条`,
      updatedAt: s.updatedAt
    };
  }
};
