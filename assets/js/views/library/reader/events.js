/* 阅读器事件委托（阶段 5.2a 从 reader.js 抽出）
   bindEvents(root, { enterReader, leaveReader })：工具栏/左栏/右栏/划词浮条/搜索/目录/标注/翻页等
   data-act 统一分派；左右栏拖拽调宽；窗口 resize 重排；全局 keydown / wb:theme 监听（先 remove 再 add，防重复）。
   doSearch：书内/全库搜索；onThemeChange：主题切换后重涂文档 + 重渲染面板。
   说明：enterReader / leaveReader 由调用方注入，避免 events ↔ controller 循环依赖。 */
import { state, data, bus } from '../state.js';
import { $, esc, toast, modal, closeModal, setModalFoot, uid } from '../../../lib/ui.js';
import { search } from '../search.js';
import { toolbarHTML } from './shell.js';
import { applyUI, saveUI, reflowWidth, applyLayout } from './layout.js';
import { restoreFraction, turnPage, maybeWheelTurn } from './pagination.js';
import { appearancePop } from './appearance.js';
import { generateCards } from './cards.js';
import { applyReadingMode } from './modes.js';
import { renderPanes, renderLeftBody, noteListHTMLCached, searchResultsHTML } from './panes.js';
import { addAnnotation, hideSel, exportExcerpts, paintAllDocs } from './annotations.js';
import { readerKeys } from './keyboard.js';
import { rs, LEFT_W, LEFT_RANGE, RIGHT_RANGE } from './readerState.js';
import { refreshAiContextPanel } from '../ai.js';
import { flashSearchHitSoon } from './searchFlash.js';
import { openQuickReview } from './quickReview.js';
import { seedPracticeFromSelection } from '../study/chapterGuide.js';

export function bindEvents(root, { enterReader, leaveReader } = {}) {
  const onAct = async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act;
    /* 点下拉里的条目后收起菜单（菜单本身用 details，点 summary 不算） */
    if (e.target.closest('.tb-menu-list')) document.getElementById('tbMenu')?.removeAttribute('open');
    if (act === 'back') { leaveReader?.(); bus.emit('goto-shelf'); }
    else if (act === 'mode') {
      /* 切 flow 会重建文档，CFI 的 rect 此刻不可靠（实测会掉回章首），必须按书级进度回位 */
      const keepFrac = state.fraction || 0;
      const mode = state.layout.mode === 'paginated' ? 'scrolled' : 'paginated';
      state.layout.mode = mode;
      state.view?.renderer.setAttribute('flow', mode);
      applyLayout();
      restoreFraction(keepFrac);
      toast(mode === 'paginated' ? '已切换分页（按章滚动关闭）' : '已切换按章滚动', 'ok');
    }
    else if (act === 'appearance') appearancePop();
    else if (act === 'gen-cards') { void generateCards(); }
    else if (act === 'quick-review') { void openQuickReview(); }
    else if (act === 'toggle-right') {
      state.rightOpen = !state.rightOpen;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      state.focus = false; document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      if (state.rightOpen) setTimeout(() => $('#chatText')?.focus(), 30);
    }
    else if (act === 'rail') {
      const tab = t.dataset.tab;
      const same = state.leftMode === 'open' && state.leftTab === tab;
      state.leftTab = tab;
      state.leftMode = same ? 'icon' : 'open';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      if (state.leftMode === 'open' && state.leftTab === 'search') setTimeout(() => $('#searchInput')?.focus(), 30);
    }
    else if (act === 'left-collapse') {
      state.leftMode = 'icon';
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'edge-left') {
      state.leftMode = 'open';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'edge-right') {
      state.rightOpen = true; state.focus = false;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      setTimeout(() => $('#chatText')?.focus(), 30);
    }
    else if (act === 'reading-mode') { await applyReadingMode(t.dataset.mode); }
    else if (act === 'left-hide') {
      state.leftMode = 'hidden';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'right-hide') {
      state.rightOpen = false;
      if (state.ui.reading === 'qa') state.ui.reading = 'compare';
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; }
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
    }
    else if (act === 'layout-reset') {
      state.leftMode = 'open'; state.rightOpen = true; state.ui.rightWidth = 380;
      state.ui.reading = 'compare'; state.focus = false;
      document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      toast('布局已重置：目录 + 正文 + AI', 'ok');
    }
    else if (act === 'tab') {
      const pane = t.closest('.pane').id === 'leftPane' ? 'leftTab' : 'rightTab';
      state[pane] = t.dataset.tab; await renderPanes();
      if (state.leftTab === 'search') setTimeout(() => $('#searchInput')?.focus(), 30);
    }
    else if (act === 'toc-reveal') {
      /* 点折叠行下方那行「↳ 当前章名」：展开祖先，把当前章露出来。
         这是给「我看到了但懒得找三角」留的捷径。 */
      const key = t.dataset.key;
      rs.tocCollapsed.delete(key);
      rs.lastAutoExpandKey = null;   // 允许下次按当前章重新定位
      await renderLeftBody();
    }
    else if (act === 'toc-fold') {
      /* 折叠三角只切换展开状态，不跳转：点三角时用户想看的是结构，不是被弹到那一章。
         stopPropagation 在下面统一处理（三角在 .toc-item 内部，事件会冒到跳转分支） */
      const key = t.dataset.key;
      if (rs.tocCollapsed.has(key)) rs.tocCollapsed.delete(key); else rs.tocCollapsed.add(key);
      await renderLeftBody();
    }
    else if (act === 'chapter') {
      try { await state.view?.goTo(t.dataset.href); } catch (err) { toast('跳转失败：' + err.message, 'warn'); }
      /* 窄屏左栏是浮层，跳完自动收起，别挡住正文 */
      if (window.matchMedia('(max-width: 1023px)').matches) {
        state.leftMode = 'hidden'; await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      }
    }
    else if (act === 'goto-note' || act === 'goto-mark') { await state.view?.goTo(t.dataset.cfi); }
    else if (act === 'del-note') { e.stopPropagation(); await data.deleteAnnotation(t.dataset.id); renderPanes(); }
    else if (act === 'note-more') { state.__noteShown = (state.__noteShown || 150) + 150; renderLeftBody(); }
    else if (act === 'add-mark') {
      await data.saveBookmark({ id: uid(), bookId: state.bookId, cfi: state.lastCfi || '', chapter: state.chapter || '当前位置', label: (state.chapter || '书签').slice(0, 24), createdAt: Date.now() });
      toast('书签已添加', 'ok'); renderPanes();
    }
    else if (act === 'export-excerpts') {
      modal('导出摘录', '<div style="font-size:13px;line-height:1.8">选择格式，导出内容含书名、章节与定位符（CFI）。</div>',
        '<button class="btn sm" data-act="close-modal">取消</button><button class="btn sm" data-act="exp-md">Markdown</button><button class="btn sm primary" data-act="exp-txt">TXT</button>');
      document.querySelector('.modal-mask').addEventListener('click', ev => {
        const a = ev.target.closest('[data-act]')?.dataset.act;
        if (a === 'exp-md' || a === 'exp-txt') { closeModal(); exportExcerpts(a === 'exp-md' ? 'md' : 'txt'); }
      });
    }
    else if (act === 'hl') await addAnnotation('highlight', t.dataset.c);
    else if (act === 'underline') await addAnnotation('underline', 'b');
    else if (act === 'note' || act === 'excerpt-one') {
      const rec = await addAnnotation(act === 'note' ? 'note' : 'excerpt', 'y');
      if (rec && act === 'note') {
        const body = modal('写笔记', `<div class="note-card" style="cursor:default"><div class="nq">${esc(rec.text)}</div></div>
          <label class="field mt12"><span>备注</span><textarea id="quickNote" rows="3"></textarea></label>`);
        setModalFoot('<button class="btn sm" data-act="close-modal">取消</button><button class="btn primary sm" data-act="quick-note-save">保存</button>');
        body.closest('.modal-mask').addEventListener('click', async ev => {
          if (ev.target.closest('[data-act="quick-note-save"]')) { rec.note = $('#quickNote').value; await data.saveAnnotation(rec); closeModal(); renderPanes(); toast('笔记已保存', 'ok'); }
        });
      }
    }
    else if (act === 'copy') { if (state.pending) { await navigator.clipboard.writeText(state.pending.text).catch(() => {}); hideSel(); toast('已复制'); } }
    /* 阶段 5 · 划词浮条：当前选区 → 理解练习 / 学习素材（都不建卡；素材存 annotations） */
    else if (act === 'sel-practice') {
      const text = state.pending?.text || '';
      const chapter = state.chapter || '';
      hideSel();
      if (!text) return;
      seedPracticeFromSelection({ text, chapter });
      state.rightTab = 'guide'; state.rightOpen = true;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      state.focus = false; document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      toast('已转为理解练习：用自己的话解释这段文字', 'ok');
    }
    else if (act === 'sel-material') {
      const text = state.pending?.text || '';
      if (!text) return;
      let cfi = '';
      try { if (state.view && state.pending?.range) cfi = state.view.getCFI(state.sectionIndex, state.pending.range); } catch {}
      const rec = {
        id: uid(), bookId: state.bookId, kind: 'material', color: 'b', cfi,
        chapter: state.chapter || '', text: text.slice(0, 2000), note: '', createdAt: Date.now(),
        sourceKind: 'book', sourceLabel: '书本原文',
        source: { bookId: state.bookId, bookTitle: state.book?.title || '', chapter: state.chapter || '' }
      };
      await data.saveAnnotation(rec);
      hideSel();
      toast('已保存为学习素材（书本原文）', 'ok');
      bus.emit('annotations-changed');
      await renderPanes();
    }
    else if (act === 'ask-sel') {
      const text = state.pending?.text || ''; hideSel();
      state.rightTab = 'ai'; state.rightOpen = true;
      if (state.ui.reading === 'focus') state.ui.reading = 'compare';
      state.focus = false; document.body.classList.remove('focus-mode');
      await renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      const ta = $('#chatText'); if (ta) { ta.value = '请结合这段内容讲解：' + text.slice(0, 60); ta.focus(); }
      state.__pendingSelection = text;
      refreshAiContextPanel();
    }
    else if (act === 'ann-ask') { /* 由 onShowAnnotation 独立处理 */ }
    else if (act === 'page-prev') { void turnPage(-1); }
    else if (act === 'page-next') { void turnPage(1); }
    else if (act === 'goto-pct') {
      const v = +$('#gotoPct')?.value;
      if (!isNaN(v) && v >= 0 && v <= 100) { try { await state.view.goToFraction(v / 100); } catch (err) { toast('跳转失败', 'warn'); } }
    }
    else if (act === 'search-scope') { state.searchScope = t.dataset.v; rs.searchPage = 0; await doSearch(); }
    else if (act === 'search-page') { rs.searchPage = Math.max(0, rs.searchPage + (+t.dataset.d)); $('#searchResults').innerHTML = searchResultsHTML(); }
    else if (act === 'goto-search') {
      if (t.dataset.book !== state.bookId) {
        toast('正在打开目标书籍…');
        const ok = await enterReader(document.querySelector('#view') || document.querySelector('.view'), t.dataset.book);
        if (!ok) return;
      }
      try { await state.view?.goTo(t.dataset.href); } catch (err) { toast('跳转失败', 'warn'); }
      /* 阶段 8：跳转后把命中词所在段落闪一下（约 1.2s），方便视觉定位 */
      flashSearchHitSoon(state.searchQuery || '');
    }
  };
  /* 划词浮条在 #view 之外，必须单独绑，否则浮条上的高亮/笔记等按钮点了没反应 */
  root.onclick = onAct;
  /* 每次 enterReader 都会重新 bindEvents：命名 handler + 先 remove 再 add，避免监听越挂越多 */
  root.removeEventListener('wheel', maybeWheelTurn);
  root.addEventListener('wheel', maybeWheelTurn, { passive: false });
  const selBar = $('#selBar');
  if (selBar) selBar.onclick = onAct;
  root.oninput = e => {
    if (e.target.id === 'noteFilter') { state.__noteFilter = e.target.value; $('#noteList').innerHTML = noteListHTMLCached(); }
    if (e.target.id === 'searchInput') {
      state.searchQuery = e.target.value;
      clearTimeout(rs.searchTimer);
      rs.searchTimer = setTimeout(doSearch, 220);
    }
  };
  root.onchange = e => {
    if (e.target.id === 'noteColor') { state.__noteColor = e.target.value; renderLeftBody(); }
  };
  /* 阶段 8：搜索结果键盘可达 —— 搜索框里 Enter 跳第一条；结果条目可 Tab 聚焦后 Enter 跳转 */
  root.onkeydown = e => {
    if (e.key !== 'Enter') return;
    if (e.target?.id === 'searchInput') {
      const first = $('#searchResults [data-act="goto-search"]');
      if (first) { e.preventDefault(); first.click(); }
      return;
    }
    const item = e.target?.closest?.('[data-act="goto-search"]');
    if (item) { e.preventDefault(); item.click(); }
  };
  /* 右栏拖拽调宽：松手才落盘（规格 3.4）。
     拖动过程中若页宽是 pct/full，正文要跟着重算——否则用户把侧栏拉宽后
     正文还按旧宽度排，会横向溢出或右侧留一条空白。 */
  const rz = $('#rightResizer');
  if (rz) rz.onpointerdown = e => {
    if (!state.rightOpen) return;
    e.preventDefault();
    rz.classList.add('dragging');
    try { rz.setPointerCapture(e.pointerId); } catch {}
    const x0 = e.clientX, w0 = state.ui.rightWidth || 380;
    const move = ev => {
      state.ui.rightWidth = Math.max(RIGHT_RANGE[0], Math.min(RIGHT_RANGE[1], Math.round(w0 - (ev.clientX - x0))));
      applyUI();
      reflowWidth();
    };
    const up = () => {
      rz.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      saveUI();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };
  /* 左栏拖拽调宽：与右栏同款，方向相反（往右拖变宽） */
  const lz = $('#leftResizer');
  if (lz) lz.onpointerdown = e => {
    if (state.leftMode !== 'open') return;
    e.preventDefault();
    lz.classList.add('dragging');
    try { lz.setPointerCapture(e.pointerId); } catch {}
    const x0 = e.clientX, w0 = state.ui.leftWidth || LEFT_W.open;
    const move = ev => {
      state.ui.leftWidth = Math.max(LEFT_RANGE[0], Math.min(LEFT_RANGE[1], Math.round(w0 + (ev.clientX - x0))));
      applyUI();
      reflowWidth();
    };
    const up = () => {
      lz.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      saveUI();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  };
  /* 窗口尺寸变化时，pct/full 模式的正文要按新的可用宽度重算 */
  window.removeEventListener('resize', onWindowResize);
  window.addEventListener('resize', onWindowResize);
  /* 点阅读区空白处收起工具栏下拉 */
  root.removeEventListener('click', onRootClick);
  root.addEventListener('click', onRootClick);
  document.removeEventListener('keydown', readerKeys);
  document.addEventListener('keydown', readerKeys);
  window.removeEventListener('wb:theme', onThemeChange);
  window.addEventListener('wb:theme', onThemeChange);
}

function onThemeChange() { paintAllDocs(); renderPanes(); }

/* 命名 handler（模块级）：bindEvents 每次 enterReader 都会被调用一次——
   匿名函数无法 remove，resize / click / wheel 监听会随开书次数越挂越多。 */
function onWindowResize() { reflowWidth(); }
function onRootClick(e) {
  const menu = document.getElementById('tbMenu');
  if (menu?.open && !e.target.closest('.tb-menu')) menu.open = false;
}

export async function doSearch() {
  if (!state.searchQuery.trim()) { state.searchResults = []; }
  else state.searchResults = await search(state.searchQuery, state.searchScope, state.bookId);
  rs.searchPage = 0;
  const el = $('#searchResults'); if (el) el.innerHTML = searchResultsHTML();
}
