/* 手动生成复习卡片（阶段 5.2a 从 reader.js 抽出）
   手动触发而非章节结束自动调用：一本 200 章的书自动生成会产生上千张卡，token 成本不可控。
   同章已有卡片先 confirmBox；生成后一次 storage.putCards(cards) 批量落库（阶段 4.3）。 */
import { state, currentBookTitle } from '../state.js';
import { storage } from '../../../lib/storage.js';
import { $, esc, toast, confirmBox, modal, closeModal } from '../../../lib/ui.js';
import { llmClient, friendlyError } from '../../../lib/llmClient.js';
import { generateCardsForChapter } from '../study/cardGen.js';
import { cardMetaOf } from '../study/cardSchema.js';
import { recordCardsGenerated } from '../stats.js';

/* 阶段 3：用户确认前不进入正式复习队列 —— 生成后先弹出勾选列表。
   返回用户勾选的卡片数组（取消 / 关闭 / Esc → []）。 */
function confirmGeneratedCards(cards) {
  return new Promise(resolve => {
    let settled = false;
    const finish = picked => { if (settled) return; settled = true; resolve(picked); };
    const rows = cards.map((c, i) => {
      const cm = cardMetaOf(c);
      return `<label class="card-confirm-item" style="display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--border)">
        <input type="checkbox" data-ci="${i}" checked style="width:auto;margin-top:4px">
        <span><span class="pill">${esc(cm.typeLabel)}</span> <b>${esc(c.question)}</b>
        <span class="hint">${esc(cm.sourceLabel)}</span></span></label>`;
    }).join('');
    const body = modal('确认加入复习的卡片',
      `<div class="hint">AI 生成了 ${cards.length} 张卡片。<b>确认后才会加入复习队列</b>；可以取消不想留的。</div>
       <div class="card-confirm-list" style="max-height:46vh;overflow:auto;margin-top:8px">${rows}</div>`,
      `<button class="btn sm" data-act="close-modal">取消</button>
       <button class="btn sm primary" data-act="cardgen-confirm">加入复习队列</button>`,
      { onClose: () => finish([]) });
    if (!body) { finish([]); return; }
    const mask = body.closest('.modal-mask');
    if (!mask) { finish([]); return; }
    mask.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act !== 'cardgen-confirm') return;
      const picked = [...mask.querySelectorAll('input[data-ci]')].filter(x => x.checked).map(x => cards[+x.dataset.ci]);
      settled = true;
      closeModal();
      resolve(picked);
    });
  });
}

export async function generateCards() {
  const bookId = state.bookId;
  const chapterIndex = state.sectionIndex ?? 0;
  if (!bookId) return;
  /* 没配模型就别走后面那一串读写，直接引导去设置 */
  if (!llmClient.isConfigured('chat')) {
    toast('还没有配置对话模型。到「设置」里填 Base URL 与模型名后就能生成卡片。', 'warn');
    return;
  }

  /* 同一章已有卡片时先问一句，避免反复点生成把重复题塞满库 */
  const existing = (await storage.listCards(bookId)).filter(c => String(c.chapterId) === String(chapterIndex));
  if (existing.length) {
    const ok = await confirmBox('这一章已经有卡片', `已有 ${existing.length} 张，继续生成会追加新卡片。要接着生成吗？`);
    if (!ok) return;
  }

  const btn = $('[data-act="gen-cards"]');
  if (btn) { btn.disabled = true; btn.textContent = '生成中'; }
  try {
    let { cards, dropped } = await generateCardsForChapter({
      bookId,
      chapterIndex,
      chapterTitle: state.chapter || '',
      bookTitle: currentBookTitle(),
      existingQuestions: existing.map(c => c.question)
    });
    /* 阶段 3：确认前不自动进复习队列（生成后弹勾选列表） */
    const picked = await confirmGeneratedCards(cards);
    if (!picked.length) {
      toast('已取消，没有卡片进入复习队列', 'ok');
      return;
    }
    cards = picked;   // 只把用户勾选的卡片写入复习队列
    /* 阶段 4.3：一次批量写（1 次 POST /batch）代替逐张 PUT */
    await storage.putCards(cards);
    recordCardsGenerated(cards.length);
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    /* 有卡片因「考具体数字」被过滤时要说出来：静默少几张会让人以为生成失败 */
    const skip = dropped?.length ? `（另有 ${dropped.length} 张因在考具体数字被跳过）` : '';
    toast(`已加入 ${cards.length} 张卡片${skip}，去「复习」里可以按这本书看到`, 'ok');
  } catch (e) {
    toast('生成卡片失败：' + friendlyError(e), 'warn');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '卡片'; }
  }
}
