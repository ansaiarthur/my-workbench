/* 陪读原文定位与章节结束触发（阶段 5.2a 从 reader.js 抽出）
   - clearCompanionMarks / gotoCompanionExcerpt：陪读临时高亮（只在内存 state.companionMarks，不写 annotations）
   - triggerChapterGuide：章节结束判据命中后打开右栏「引导」并 runChapterGuide
     （阶段 1：默认三个固定问题已取消 → 一个动态、可跳过的理解引导；多题陪读仍可在「陪读」Tab 手动开始）
   - wb:companion-goto 事件监听（模块加载时注册一次，同拆分前）
   章节结束的「判据」仍在 study/chapterEnd.js；这里只做接线。 */
import { state } from '../state.js';
import { librarySettings as settings } from '../settings.js';
import { llmClient } from '../../../lib/llmClient.js';
import { $, toast } from '../../../lib/ui.js';
import { runChapterGuide } from '../guideUI.js';
import { renderPanes } from './panes.js';
import { toolbarHTML } from './shell.js';
import { saveUI } from './layout.js';
import { chapterTitleOf } from './toc.js';

/* 陪读高亮是临时的：不进 annotations store（那是用户自己的标注），
   只存在内存里，切章或关闭时清掉，避免污染用户的标注列表。 */
export function clearCompanionMarks() {
  const marks = state.companionMarks || [];
  for (const cfi of marks) {
    try { state.view?.deleteAnnotation?.({ value: cfi }); } catch {}
  }
  state.companionMarks = [];
}

export async function gotoCompanionExcerpt(cfi) {
  if (!cfi || !state.view) return;
  try {
    clearCompanionMarks();
    await state.view.goTo(cfi);
    /* 高亮要等目标章节渲染完才画得上；goTo 是异步的，延一帧再画 */
    setTimeout(() => {
      try {
        state.view?.addAnnotation?.({ value: cfi, key: 'b', kind: 'highlight' });
        state.companionMarks = [cfi];
      } catch {}
    }, 260);
    toast('已跳到原文', 'ok');
  } catch (e) {
    toast('跳转失败：' + (e?.message || e), 'warn');
  }
}
window.addEventListener('wb:companion-goto', e => { void gotoCompanionExcerpt(e.detail?.cfi); });

/* ---------- 章节理解引导触发（阶段 1） ---------- */
/* 章节结束触发：默认只在章节结束时介入，其余触发点由设置里的开关决定（契约 1.3）。
   这里不做去重，去重已在 chapterEnd.js 内部按章记录。
   阶段 1 起：不再自动开始「三个固定问题」的多题陪读 —— 只给一个动态理解引导（可跳过）。
   旧的陪读流程保留在「陪读」Tab（用户点「现在问我」手动开始）。 */
export async function triggerChapterGuide(chapterIndex) {
  const trig = settings.get().study?.trigger;
  if (trig?.chapterEnd?.enabled === false) return;
  if (!llmClient.isConfigured('chat')) return;   // 没配模型就静默跳过，不打扰阅读
  /* 引导要占用右侧面板，先把它打开到「引导」Tab，否则用户看不到问题 */
  if (!state.rightOpen) state.rightOpen = true;
  state.rightTab = 'guide';
  if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; document.body.classList.remove('focus-mode'); }
  await renderPanes();
  $('#readerToolbar').innerHTML = toolbarHTML();
  saveUI();
  await runChapterGuide({
    chapterIndex,
    /* 传空串会让 prompt 里的章节标题变成「当前章节」，模型不知道问的是哪一章。
       state.chapter 此刻已是被翻过去的新章，所以按 chapterIndex 从目录里取旧章标题。 */
    chapterTitle: chapterTitleOf(chapterIndex),
    bookTitle: state.book?.title || ''
  });
}
