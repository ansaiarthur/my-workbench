/* 阅读位置变化（foliate relocate）→ 状态同步 / 进度保存 / 目录高亮 / 章节结束触发（阶段 5.2a 从 reader.js 抽出）
   onRelocate 只做接线：章节结束「判据」在 study/chapterEnd.js；陪读触发/清理在 companionBridge.js；
   目录高亮在 toc.js / panes.js；进度防抖保存在 readerState.rs.saveTimer。 */
import { state, data, chapterCount } from '../state.js';
import { librarySettings as settings } from '../settings.js';
import { $, $$ } from '../../../lib/ui.js';
import { noteChapterVisit } from '../stats.js';
import { onChapterRelocate } from '../study/chapterEnd.js';
import { resetCompanionPane } from '../companionUI.js';
import { resetGuidePane } from '../guideUI.js';
import { clearCompanionMarks, triggerChapterGuide } from './companionBridge.js';
import { activeTocKey } from './toc.js';
import { renderLeftBody } from './panes.js';
import { rs } from './readerState.js';
import { showChapterWrapUp, hideChapterWrapUp } from './wrapUp.js';

/* ---------- foliate 事件 ---------- */
export function onRelocate(e) {
  const d = e.detail;
  /* 章节结束判定要拿到「上一次」的章节与进度，所以必须在覆盖 state 之前先记下来。
     sectionFraction 是上一章的章内进度（foliate view 的 sectionFraction），
     不能再拿 d.fraction（整书进度）代替——那会造成跳章漏触发/短书误触发。 */
  const prevIndex = state.sectionIndex;
  const prevFraction = state.fraction;
  const prevSectionFraction = Number.isFinite(state.sectionFraction) ? state.sectionFraction : null;
  const prevDwellMs = Date.now() - (rs.lastRelocateAt || Date.now());
  rs.lastRelocateAt = Date.now();

  state.fraction = d.fraction || 0;
  state.sectionIndex = d.section?.current ?? 0;
  state.sectionFraction = Number.isFinite(d.sectionFraction)
    ? d.sectionFraction
    : (Number.isFinite(d.section?.fraction) ? d.section.fraction : 0);
  state.chapter = d.tocItem?.label || state.chapter;
  state.lastCfi = d.cfi || state.lastCfi;
  noteChapterVisit(state.sectionIndex);

  /* 判定走独立策略模块，判据本身不写在这里（用户要求保留换判据的余地） */
  const currIndex = state.sectionIndex;
  if (prevIndex !== currIndex) {
    /* 阶段 5：换章先撤掉上一章的学习收尾条（如还挂着） */
    hideChapterWrapUp();
    /* 换章就撤掉上一章的陪读高亮：高亮锚在旧章的 CFI 上，留在新章里既画不出来
       也会让 state.companionMarks 越积越多。这一步与是否触发提问无关。 */
    clearCompanionMarks();
    const r = onChapterRelocate({
      prevIndex, currIndex, prevFraction, prevSectionFraction,
      currFraction: state.fraction, prevDwellMs, flow: state.layout?.mode, settings: settings.get()
    });
    if (r?.ended) {
      /* 阶段 1：提问针对刚读完的那一章（r.chapterIndex），不是刚翻到的新章；
         现在打开的是「引导」Tab 的一个动态理解问题（可跳过），不再自动开始三题陪读。 */
      resetCompanionPane();
      resetGuidePane();
      void triggerChapterGuide(r.chapterIndex);
      /* 阶段 5：章节结束的可跳过学习收尾（非模态，不抢焦点） */
      void showChapterWrapUp(r.chapterIndex);
    } else {
      /* 没有触发章节结束（往回翻 / 跳章 / 已问过）时，上一章的陪读 / 引导会话已经失效，
         必须清掉，否则新章节的面板里还挂着旧章节的问题（契约 2.2） */
      resetCompanionPane();
      resetGuidePane();
    }
  }
  const p = $('#tbProgress'); if (p) p.textContent = Math.round(state.fraction * 100) + '%';
  const c = $('#tbChap'); if (c) c.textContent = state.chapter || '';
  const foot = $('#readerFoot');
  const pg = state.view?.renderer?.page, pgs = state.view?.renderer?.pages;
  const pageNav = state.layout?.mode === 'paginated'
    ? `<span style="margin-left:12px;display:inline-flex;align-items:center;gap:4px"><button class="btn sm" data-act="page-prev" title="上一页">上一页</button><span>${Number.isFinite(pg) ? pg : '-'}/${Number.isFinite(pgs) ? pgs : '-'}</span><button class="btn sm" data-act="page-next" title="下一页">下一页</button></span>`
    : '';
  if (foot) foot.innerHTML = `<span>第 ${state.sectionIndex + 1} 章 / 共 ${chapterCount()} 章</span><span>进度 ${Math.round(state.fraction * 100)}%</span>${pageNav}
    <span style="margin-left:auto">跳转：<input id="gotoPct" class="inp" style="width:58px;display:inline-block;padding:2px 6px;font-size:11.5px" placeholder="%"> <button class="btn sm" data-act="goto-pct">前往</button></span>`;
  /* 目录高亮按 item 的稳定 key 比对，不比 label：真实书里「小结」「前言」这类标题会重复，
     按 label 高亮会同时点亮好几行。当前章若被折叠或不在可视区，重渲染左栏让它露出来；
     只在「当前 key 变了」时才重渲染，否则每次 relocate（翻页也算）都重建 DOM 会很卡。 */
  const activeKey = activeTocKey();
  if (activeKey !== state.__tocActiveKey) {
    state.__tocActiveKey = activeKey;
    if (state.leftTab === 'toc' && $('#leftBody')) void renderLeftBody();
  } else {
    $$('.toc-item').forEach(el => el.classList.toggle('on', el.dataset.key === activeKey));
  }
  clearTimeout(rs.saveTimer);
  rs.saveTimer = setTimeout(async () => {
    if (!state.book) return;
    state.book.lastLoc = d.cfi || state.book.lastLoc;
    state.book.progress = state.fraction;
    state.book.status = state.fraction >= 0.995 ? 'done' : (state.fraction > 0 ? 'reading' : 'unread');
    await data.saveBook(state.book);
  }, 600);
}
