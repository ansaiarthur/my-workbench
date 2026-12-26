/* 阅读器左右栏渲染（阶段 5.2a 从 reader.js 抽出）
   renderPanes：左栏（目录/笔记/书签/搜索）+ 右栏（AI 对话/陪读/笔记）；
   renderLeftBody：按 state.leftTab 渲染左栏正文（目录树/标注列表/搜索）；
   renderRightBody：按 state.rightTab 渲染右栏（AI 面板/陪读/笔记）；
   noteListHTML / searchResultsHTML / noteListHTMLCached：列表 HTML 拼装。 */
import { state, data, hlColor } from '../state.js';
import { $, esc, fmtTime } from '../../../lib/ui.js';
import { aiPaneHTML, renderChat, renderSkillQuick } from '../ai.js';
import { mountCompanion } from '../companionUI.js';
import { mountGuide } from '../guideUI.js';
import { bindAIPane } from './aiPane.js';
import { applyUI } from './layout.js';
import { paneHead } from './shell.js';
import { activeTocKey, expandTocAncestors, findTocItemByKey, flattenToc, tocAncestorKeys } from './toc.js';
import { rs, HL_KEYS } from './readerState.js';

export async function renderPanes() {
  const left = $('#leftPane'), right = $('#rightPane');
  if (!left || !right) return;
  applyUI();
  const tabs = [['toc', '☰', '目录'], ['notes', '✎', '笔记'], ['marks', '⚑', '书签'], ['search', '⌕', '搜索']];
  const label = (tabs.find(t => t[0] === state.leftTab) || tabs[0])[2];
  /* 图标条常驻；面板展开时在右侧滑出，再点同一个图标收回（用户 2026-12-04 要求） */
  left.innerHTML = `<div class="left-rail" id="leftRail">${tabs.map(([k, ic, n]) =>
    `<button class="${state.leftMode === 'open' && state.leftTab === k ? 'on' : ''}" data-act="rail" data-tab="${k}" title="${n}">${ic}</button>`).join('')}</div>`
    + (state.leftMode === 'open'
      ? `<div class="left-panel" id="leftPanel">
           <div class="left-panel-head"><span>${label}</span><button data-act="left-collapse" title="收起面板">×</button></div>
           <div class="pane-body" id="leftBody"></div>
         </div>`
      : '');
  if (state.leftMode === 'open') await renderLeftBody();
  right.innerHTML = paneHead([['ai', 'AI 对话'], ['guide', '引导'], ['companion', '陪读'], ['notes', '笔记']], state.rightTab)
    + `<div class="pane-body" id="rightBody" style="padding:0;display:flex;flex-direction:column"></div>`;
  await renderRightBody();
}

export async function renderLeftBody() {
  const el = $('#leftBody'); if (!el) return;
  if (state.leftTab === 'toc') {
    const toc = state.view?.book?.toc || [];
    /* 换书时清掉折叠状态：上一本的 id 在新书里没有意义，留着会让新书莫名少几行 */
    if (rs.tocBookId !== state.bookId) {
      rs.tocCollapsed.clear(); rs.tocBookId = state.bookId; rs.lastAutoExpandKey = null;
    }
    const activeKey = activeTocKey();
    /* 只在当前章变化时自动展开祖先 + 滚动定位；重复渲染不打扰用户的折叠状态 */
    const shouldAutoReveal = !!activeKey && activeKey !== rs.lastAutoExpandKey;
    if (shouldAutoReveal) {
      expandTocAncestors(toc, activeKey);
      rs.lastAutoExpandKey = activeKey;
    }
    const activeAncestors = new Set(tocAncestorKeys(toc, activeKey) || []);
    const rows = flattenToc(toc, 0, [], activeAncestors);
    /* 当前章的名字：折叠时挂在「藏住它的那一行」上显示，用户不用展开就知道在哪一章。
       只取最后一段（「1.1 小节甲」而不是「第一部分 › 第1章 › 1.1 小节甲」）：
       左栏 240px 放不下完整路径，父项本身已经表达了上面的层级。 */
    const activeItem = activeKey ? findTocItemByKey(toc, activeKey) : null;
    const activeLabel = activeItem?.label || '';
    let n = 0;
    el.innerHTML = rows.length ? rows.map(({ item, depth, key, hasKids, collapsed, hidesActive }) => {
      n++;
      const isActive = key === activeKey;
      /* 三角只在有子项时出现；占位用同宽空 span，避免有无三角的行文字错位 */
      const caret = hasKids
        ? `<span class="toc-caret${collapsed ? '' : ' open'}" data-act="toc-fold" data-key="${esc(key)}">▶</span>`
        : '<span class="toc-caret ghost"></span>';
      const label = item.label || '未命名章节';
      /* hidesActive：这一行折叠着，而当前读的章节就在它里面。
         240px 的左栏放不下「父章节名 + 当前章名」两个完整标题（实测会把
         父章节名挤成「第一部…」），所以提示不塞在同一行，而是单独占一行小字，
         缩进对齐子级。父章节名保持完整，当前章名也能读全。 */
      const hintRow = hidesActive && activeLabel
        ? `<div class="toc-holds-row" data-act="toc-reveal" data-key="${esc(key)}"
             title="当前正在读：${esc(activeLabel)}（点击展开）"
             style="padding-left:${6 + (depth + 1) * 14}px">↳ ${esc(activeLabel)}</div>`
        : '';
      /* title 用原生提示而不是自绘浮层：左栏是 overflow:auto 的滚动容器，
         自绘浮层会被裁掉；原生提示不受裁剪影响，也不需要额外 JS。 */
      return `<div class="toc-item${isActive ? ' on' : ''}${hidesActive ? ' holds-active' : ''}" data-act="chapter" data-href="${esc(item.href || '')}"
        data-label="${esc(item.label || '')}" data-key="${esc(key)}" title="${esc(label)}"
        style="padding-left:${6 + depth * 14}px">
        ${caret}<span class="toc-n">${n}</span><span class="toc-label">${esc(label)}</span></div>${hintRow}`;
    }).join('') : '<div class="empty">这本书没有目录</div>';
    /* 当前章滚到可视区中部：长目录里进书时能立刻看到自己在哪。
       同样只在换章时滚，否则每次折叠重绘都会把列表跳回去。 */
    if (shouldAutoReveal) {
      const cur = el.querySelector('.toc-item.on');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'center' });
    }
  } else if (state.leftTab === 'notes' || state.leftTab === 'marks') {
    const list = state.leftTab === 'notes'
      ? (await data.annotations(state.bookId)).filter(a => a.kind !== 'bookmark')
      : await data.bookmarks(state.bookId);
    rs.cachedNotes = list;
    const shown = state.__noteShown || 150;
    el.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:8px">
        <input id="noteFilter" class="inp" placeholder="搜索…" value="${esc(state.__noteFilter || '')}" style="font-size:12px">
        <select id="noteColor" class="inp" style="width:78px;font-size:12px">
          <option value="">全部色</option>${Object.entries(HL_KEYS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}
        </select></div>
      <div id="noteList">${noteListHTML(list, state.__noteFilter || '', state.__noteColor || '', shown)}</div>
      ${state.leftTab === 'notes' ? '<button class="btn sm wide mt12" data-act="export-excerpts">导出摘录</button>' : '<button class="btn sm wide mt12" data-act="add-mark">在此时添加书签</button>'}`;
  } else {
    el.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:8px">
        <input id="searchInput" class="inp" placeholder="书内搜索…" value="${esc(state.searchQuery)}" style="font-size:12px">
      </div>
      <div class="seg" style="margin-bottom:8px">
        <button data-act="search-scope" data-v="book" class="${state.searchScope === 'book' ? 'on' : ''}">本书</button>
        <button data-act="search-scope" data-v="all" class="${state.searchScope === 'all' ? 'on' : ''}">全库</button>
      </div>
      <div id="searchResults">${searchResultsHTML()}</div>`;
  }
}

export function noteListHTML(list, filter, color, limit = 150) {
  const f = String(filter || '').toLowerCase();
  const all = list.filter(a => (!f || (a.text || '').toLowerCase().includes(f) || (a.note || '').toLowerCase().includes(f)) && (!color || a.color === color));
  if (!all.length) return '<div class="empty">还没有内容</div>';
  /* 万级标注不做一次性渲染：先出前 limit 条，底部按钮再加量，避免上千 DOM 卡住滚动 */
  const rows = all.slice(0, limit);
  const more = all.length > rows.length
    ? `<button class="btn sm wide mt12" data-act="note-more">显示更多（已显示 ${rows.length} / 共 ${all.length}）</button>`
    : (all.length > 150 ? `<div class="hint" style="text-align:center;margin-top:8px">已显示全部 ${all.length} 条</div>` : '');
  const byChapter = {};
  for (const a of rows) (byChapter[a.chapter || '未分章'] ||= []).push(a);
  return Object.entries(byChapter).map(([ch, arr]) => `
    <div style="font-size:11.5px;color:var(--text-3);margin:10px 0 6px">${esc(ch)}</div>
    ${arr.map(a => `<div class="note-card" data-act="goto-note" data-cfi="${esc(a.cfi)}" data-id="${esc(a.id)}">
      <div class="nq" style="border-left-color:${hlColor(a.color || 'y')}">${esc((a.text || '').slice(0, 90))}</div>
      ${a.note ? `<div style="margin-top:5px;font-size:12px;color:var(--text-2)">${esc(a.note)}</div>` : ''}
      <div class="nm"><span>${esc(a.kind === 'material' ? '学习素材' + (a.sourceLabel ? ' · ' + a.sourceLabel : '') : (a.kind || '标注'))} · ${fmtTime(a.createdAt)}</span>
        <span data-act="del-note" data-id="${esc(a.id)}" style="color:var(--text-3)">删除</span></div></div>`).join('')}`).join('') + more;
}

export function searchResultsHTML() {
  const list = state.searchResults || [];
  if (!list.length) return `<div class="empty">${state.searchQuery ? '没有找到相关内容' : '输入关键词开始搜索'}</div>`;
  const per = 10, pages = Math.ceil(list.length / per);
  const page = Math.min(rs.searchPage, Math.max(0, pages - 1));
  const rows = list.slice(page * per, page * per + per);
  const q = esc(state.searchQuery);
  return rows.map(r => `<div class="sr-item" role="button" tabindex="0" data-act="goto-search" data-href="${esc(r.href)}" data-book="${esc(r.bookId)}">
      ${r.bookTitle !== state.book?.title ? `<div class="c">《${esc(r.bookTitle)}》</div>` : ''}
      <div class="c">${esc(r.chapter)}</div>
      <div>${esc(r.excerpt).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), m => `<mark>${m}</mark>`)}</div>
    </div>`).join('')
    + `<div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-size:11.5px;color:var(--text-3)">
        <span>共 ${list.length} 条 · 第 ${page + 1}/${pages} 页</span>
        <span><button class="btn sm" data-act="search-page" data-d="-1">上一页</button> <button class="btn sm" data-act="search-page" data-d="1">下一页</button></span></div>`;
}

export async function renderRightBody() {
  const el = $('#rightBody'); if (!el) return;
  if (state.rightTab === 'ai') {
    el.innerHTML = `<div style="flex:1;min-height:0;display:flex;flex-direction:column;padding:10px" id="aiScroll">${aiPaneHTML()}</div>`;
    renderChat(); renderSkillQuick(); bindAIPane(el, { refreshPanes: renderPanes });
  } else if (state.rightTab === 'companion') {
    mountCompanion(el);
  } else if (state.rightTab === 'guide') {
    mountGuide(el);
  } else {
    const list = await data.annotations(state.bookId);
    el.innerHTML = `<div style="flex:1;overflow-y:auto;padding:10px">${noteListHTML(list, '', '')}</div>`;
  }
}

export function noteListHTMLCached() {
  return noteListHTML(rs.cachedNotes, state.__noteFilter || '', state.__noteColor || '');
}
