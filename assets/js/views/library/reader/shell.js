/* 阅读器外壳与工具栏 HTML（阶段 5.2a 从 reader.js 抽出）
   renderShell 只建一次（避免销毁 foliate-view）；toolbarHTML / paneHead 是纯字符串拼装。 */
import { state, currentBookTitle } from '../state.js';
import { esc } from '../../../lib/ui.js';

export function renderShell(root) {
  root.className = 'view flush';
  root.innerHTML = `
    <div class="reader-shell">
      <div class="reader-toolbar" id="readerToolbar"></div>
      <div class="reader-cols" id="readerCols">
        <div class="pane pane-left" id="leftPane"></div>
        <div class="pane-resizer left" id="leftResizer" title="拖拽调整左栏宽度"></div>
        <button class="edge-btn left" data-act="edge-left" title="展开目录">☰</button>
        <div class="reader-host" id="readerHost"><div class="reader-loading" id="readerLoading">正在打开这本书…</div></div>
        <button class="edge-btn right" data-act="edge-right" title="展开 AI">AI</button>
        <div class="pane-resizer" id="rightResizer" title="拖拽调整 AI 栏宽度"></div>
        <div class="pane pane-right" id="rightPane"></div>
      </div>
      <div id="readerFoot" style="height:26px;flex:0 0 26px;display:flex;align-items:center;gap:10px;padding:0 14px;border-top:1px solid var(--border);background:var(--surface);font-size:11.5px;color:var(--text-3)"></div>
    </div>`;
}

export function toolbarHTML() {
  const L = state.layout;
  const mode = state.ui?.reading || 'compare';
  const tick = m => mode === m ? '<span>✓</span>' : '';
  return `
    <button class="icon-btn" data-act="back" title="返回书库">←</button>
    <span class="tb-title" id="tbTitle">${esc(currentBookTitle())}</span>
    <span class="tb-chap" id="tbChap"></span>
    <span style="flex:1"></span>
    <button class="icon-btn" data-act="gen-cards" title="把这一章生成复习卡片">卡片</button>
    <button class="icon-btn" data-act="quick-review" title="查看这本书待复习的知识点，或在阅读间隙复习 1 张">复习</button>
    <button class="icon-btn ${state.rightOpen ? 'on' : ''}" data-act="toggle-right" title="AI 对话 / 笔记">AI</button>
    <details class="tb-menu" id="tbMenu">
      <summary class="icon-btn" title="更多：阅读模式 / 外观 / 布局">⋯</summary>
      <div class="tb-menu-list">
        <button data-act="reading-mode" data-mode="compare">对照学习 ${tick('compare')}</button>
        <button data-act="reading-mode" data-mode="focus">专注阅读 ${tick('focus')}</button>
        <button data-act="reading-mode" data-mode="qa">集中问答 ${tick('qa')}</button>
        <div class="tb-menu-sep"></div>
        <button data-act="appearance">排版与外观</button>
        <button data-act="mode">${L.mode === 'paginated' ? '切换为按章滚动' : '切换为分页'}</button>
        <div class="tb-menu-sep"></div>
        <button data-act="left-hide">隐藏左栏</button>
        <button data-act="right-hide">隐藏右栏</button>
        <button data-act="layout-reset">重置布局</button>
      </div>
    </details>
    <span class="tb-progress" id="tbProgress">${Math.round((state.fraction || 0) * 100)}%</span>`;
}

export function paneHead(tabs, active) {
  return `<div class="pane-head"><div class="pane-tabs">${tabs.map(([k, n]) => `<div class="pane-tab ${k === active ? 'on' : ''}" data-act="tab" data-tab="${k}">${n}</div>`).join('')}</div></div>`;
}
