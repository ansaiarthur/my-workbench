/* 图书馆模块的对外数据门面
   ────────────────────────────────────────────────────────────────
   模块契约要求：跨模块（首页 / 未来的全局报表）只能经这里拿**只读投影**，
   不得直接 import storage 或读 IndexedDB。

   summary() 返回固定形状：
     { primary: { label, value }, secondary, updatedAt }
   首页按这个形状渲染通用卡片，新增字段不需要改首页。 */
import { storage } from '../../lib/storage.js';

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
  }
};
