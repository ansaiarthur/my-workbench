/* 图书馆模块的对外数据门面
   ────────────────────────────────────────────────────────────────
   模块契约要求：跨模块（首页 / 未来的全局报表）只能经这里拿**只读投影**，
   不得直接 import storage 或读 IndexedDB。

   summary() 返回固定形状：
     { primary: { label, value }, secondary, updatedAt }
   首页按这个形状渲染通用卡片，新增字段不需要改首页。
   阶段 5 新增 todayLearning()：首页「今天的学习」区（只读；不暴露 store 句柄）。 */
import { storage } from '../../lib/storage.js';
import { librarySettings } from './settings.js';
import { buildTodayLearning, latestSuccessCardId } from './study/todayLearning.js';

export const data = {
  async summary() {
    const s = await storage.summaryStats();
    return {
      primary: { label: '藏书', value: `${s.books} 本` },
      secondary: `标注 ${s.annotations} 条 · 书签 ${s.bookmarks} 条`,
      /* 图书馆没有统一的「最近更新」时间戳（书籍 addedAt / 标注 ts 各异），
         这里返回 null，首页会隐藏时间行而不是显示一个假时间。 */
      updatedAt: null
    };
  },

  /* 阶段 5 · 首页「今天的学习」：今日到期数 / 今日建议 1–3 个 / 上次继续阅读 /
     上次留下的待理解问题 / 近期进展。只读投影，形状由 buildTodayLearning 决定。 */
  async todayLearning() {
    const now = Date.now();
    const [dueRows, dueCount, books, logs, meta] = await Promise.all([
      storage.listDueCards(now, 300),
      storage.countDueCards(now),
      storage.listBooks(),
      storage.listReviewLogs(),
      Promise.resolve(storage.getMeta('study.lastGuideQuestion')).catch(() => null)
    ]);
    let understoodToday = '';
    try {
      const cid = latestSuccessCardId(logs, now);
      if (cid) understoodToday = (await storage.getCard(cid))?.question || '';
    } catch { /* 只影响一行文案，读不到就不显示 */ }
    return buildTodayLearning({
      dueCards: dueRows, dueCount, books, logs,
      pendingQuestion: meta && meta.value ? meta.value : null,
      understoodToday,
      dailyGoal: librarySettings.get().study?.memory?.dailyGoal,
      now
    });
  }
};
