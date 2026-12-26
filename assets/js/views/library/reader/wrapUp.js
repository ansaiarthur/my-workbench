/* 阶段 5 · 阅读结束后的「学习收尾」（可跳过、不强制）
   ────────────────────────────────────────────────────────────────
   需求 8.3：阅读结束时给一个简短收尾——今天读到了哪里 / 今天真正理解了哪个知识点 /
   是否有一个值得生成卡片的内容 / 是否有到期复习项。用户可以直接结束，不要求完成全部项目。
   实现：章节结束（navigation.onRelocate → r.ended）时在右下角浮出一条**非模态**的收尾条
   （#readerWrap），不遮挡正文、不抢焦点、不阻塞阅读；「先这样」直接关掉，或不管它继续读。
   按钮：复习 1 张（openQuickReview）/ 理解这一章（triggerChapterGuide）/ 先这样（关掉）。 */
import { esc } from '../../../lib/ui.js';
import { state } from '../state.js';
import { storage } from '../../../lib/storage.js';
import { openQuickReview } from './quickReview.js';
import { triggerChapterGuide } from './companionBridge.js';
import { chapterTitleOf } from './toc.js';

let bar = null;
const shown = new Set();   // 同一本书同一章本次会话只提示一次（不反复打扰）

export function hideChapterWrapUp() {
  if (bar) { try { bar.remove(); } catch {} }
  bar = null;
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export async function showChapterWrapUp(chapterIndex) {
  if (!state.bookId || !state.book) return;
  const key = state.bookId + ':' + chapterIndex;
  if (shown.has(key)) return;
  shown.add(key);
  const now = Date.now();
  let due = 0, cards = [], logs = [];
  try {
    [due, cards, logs] = await Promise.all([
      storage.countDueCardsByBook(state.bookId, now),
      storage.listCards(state.bookId),
      storage.listReviewLogs()
    ]);
  } catch { /* 收尾是增强信息：读不到就显示 0 / 空 */ }
  if (!state.bookId) return;   // 异步期间已经离开阅读器

  const bookTitle = state.book?.title || '这本书';
  const chapterTitle = chapterTitleOf(chapterIndex) || (state.chapter || '');
  const progress = Math.round((state.fraction || 0) * 100);
  const chapterCards = (Array.isArray(cards) ? cards : [])
    .filter(c => String(c.chapterId) === String(chapterIndex)).length;
  const todayStart = startOfDay(now);
  const todayLogs = (Array.isArray(logs) ? logs : [])
    .filter(l => Number(l.ts) >= todayStart).sort((a, b) => Number(b.ts) - Number(a.ts));
  const success = todayLogs.find(l => Number(l.grade) >= 4);
  const cardById = new Map((Array.isArray(cards) ? cards : []).map(c => [String(c.id), c]));
  const understood = success ? (cardById.get(String(success.cardId))?.question || '') : '';

  hideChapterWrapUp();
  bar = document.createElement('div');
  bar.id = 'readerWrap';
  bar.className = 'reader-wrap';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `
    <div class="reader-wrap-head"><span>本章读完 · 学习收尾</span><button class="reader-wrap-x" data-act="wrap-close" aria-label="关闭">×</button></div>
    <div class="reader-wrap-line">今天读到了：《${esc(bookTitle)}》· ${esc(chapterTitle || ('第 ' + (Number(chapterIndex) + 1) + ' 章'))} · 进度 ${progress}%</div>
    <div class="reader-wrap-line">${understood ? '今天真正理解了：' + esc(understood) : '今天还没有成功回忆的记录'}</div>
    <div class="reader-wrap-line">本章卡片 ${chapterCards} 张 · 本书到期复习 ${due} 张</div>
    <div class="reader-wrap-actions">
      <button class="btn sm primary" data-act="wrap-review"${due ? '' : ' disabled'}>复习 1 张</button>
      <button class="btn sm" data-act="wrap-guide">理解这一章</button>
      <button class="btn sm" data-act="wrap-close">先这样，继续阅读</button>
    </div>`;
  bar.onclick = e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'wrap-close') { hideChapterWrapUp(); }
    else if (act === 'wrap-review') { hideChapterWrapUp(); void openQuickReview(); }
    else if (act === 'wrap-guide') { hideChapterWrapUp(); void triggerChapterGuide(chapterIndex); }
  };
  document.body.append(bar);
}
