/* 跨模块「图书馆一次性意图」（阶段 5：首页 → 图书馆）
   ────────────────────────────────────────────────────────────────
   首页只通过图书馆的只读 data 门面拿数据，不 import 它的 store；但要「开始今天的回忆」
   得让图书馆在挂载后自动进入复习队列（而不是停在书架 Tab）。
   和 lib/crossSearch.js 同款做法：sessionStorage 一次性意图，只传类型/ id，不传数据。
   · { type:'today-review' }        → 图书馆 → 复习 Tab → 今日重点队列（全局）
   · { type:'review' }              → 图书馆 → 复习 Tab（文件夹首屏）
   · { type:'review-book', bookId } → 图书馆 → 复习 Tab → 这本书的今日重点队列
   · { type:'open-book', bookId }   → 图书馆 → 阅读器打开这本书
   用完即删（takeLibraryIntent），不留在存储里。 */
const KEY = 'mw.library.intent';

export function setLibraryIntent(intent) {
  try { sessionStorage.setItem(KEY, JSON.stringify(intent || {})); } catch { /* 私密模式等不可用 → 退化为普通跳转 */ }
}

export function takeLibraryIntent() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

export function peekLibraryIntent() {
  try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; }
}
