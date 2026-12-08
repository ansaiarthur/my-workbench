/* 任务管理模块的对外数据门面
   ────────────────────────────────────────────────────────────────
   只暴露 summary() 只读投影；任务标题、备注等明细不出模块。
   首页只认固定形状 { primary, secondary, updatedAt }。

   注意：summary 走 taskStore.summaryCounts()，服务端适配器下是三次 count 查询，
   **不把整张任务表拉到浏览器**（性能契约 C1）。 */
import { taskStore } from './taskStore.js';

export const data = {
  async summary() {
    const s = await taskStore.summaryCounts();
    return {
      primary: { label: '待办', value: `${s.pending} 项` },
      secondary: `今天到期 ${s.dueToday} 项 · 已完成 ${s.done} 项`,
      updatedAt: s.updatedAt
    };
  }
};
