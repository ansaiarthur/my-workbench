/* 任务管理模块的对外数据门面
   ────────────────────────────────────────────────────────────────
   只暴露 summary() 只读投影；任务标题、备注等明细不出模块。
   首页只认固定形状 { primary, secondary, updatedAt }。 */
import { taskStore, todayStr } from './taskStore.js';

export const data = {
  async summary() {
    const all = await taskStore.listTasks();
    const today = todayStr();
    const pending = all.filter(t => !t.done);
    const dueToday = pending.filter(t => t.due === today).length;
    const done = all.filter(t => t.done);
    let latest = null;
    for (const t of all) {
      if (!latest || String(t.updatedAt) > latest) latest = t.updatedAt;
    }
    return {
      primary: { label: '待办', value: `${pending.length} 项` },
      secondary: `今天到期 ${dueToday} 项 · 已完成 ${done.length} 项`,
      updatedAt: latest
    };
  }
};
