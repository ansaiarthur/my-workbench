/* 阅读器全局键盘快捷键（阶段 5.2a 从 reader.js 抽出）
   readerKeys：Ctrl/⌘+F 书内搜索、Ctrl/⌘+B 加书签、Ctrl+Shift+A 唤出 AI、Esc 退出专注/关弹窗、
   ? 快捷键说明、方向键/PageUp/PageDown 翻页、上下滚动。
   shortcuts：快捷键说明弹窗。 */
import { state, data } from '../state.js';
import { $, toast, closeModal, modal, uid } from '../../../lib/ui.js';
import { renderPanes } from './panes.js';
import { toolbarHTML } from './shell.js';
import { saveUI } from './layout.js';
import { turnPage } from './pagination.js';

export function readerKeys(e) {
  if (state.screen !== 'reader') return;
  const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); state.leftTab = 'search'; state.leftMode = 'open'; state.ui.reading = state.ui.reading === 'focus' ? 'compare' : state.ui.reading; state.focus = false; document.body.classList.remove('focus-mode'); renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML(); setTimeout(() => $('#searchInput')?.focus(), 30); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); data.saveBookmark({ id: uid(), bookId: state.bookId, cfi: state.lastCfi || '', chapter: state.chapter || '书签', label: (state.chapter || '书签').slice(0, 24), createdAt: Date.now() }).then(() => { toast('书签已添加'); renderPanes(); }); return; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'a') { e.preventDefault(); state.rightTab = 'ai'; state.rightOpen = true; state.ui.reading = state.ui.reading === 'focus' ? 'compare' : state.ui.reading; state.focus = false; document.body.classList.remove('focus-mode'); renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML(); setTimeout(() => $('#chatText')?.focus(), 30); return; }
  if (e.key === 'Escape') {
    if (state.focus) {
      state.focus = false; state.ui.reading = 'compare'; state.leftMode = 'open'; state.rightOpen = true;
      document.body.classList.remove('focus-mode');
      renderPanes(); saveUI(); $('#readerToolbar').innerHTML = toolbarHTML();
      toast('已退出专注阅读');
    }
    else { $('#selBar').hidden = true; closeModal(); }
    return;
  }
  if (e.key === '?') { shortcuts(); return; }
  if (inField) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); void turnPage(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); void turnPage(-1); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const doc = state.view?.renderer?.getContents?.()?.[0]?.doc;
    doc?.defaultView?.scrollBy(0, e.key === 'ArrowDown' ? 180 : -180);
  }
}

export function shortcuts() {
  modal('快捷键', `<div style="font-size:13px;line-height:2">
    <div class="kv"><span class="k">← / →</span><span>翻页</span></div>
    <div class="kv"><span class="k">PageUp / PageDown</span><span>翻页（分页模式）</span></div>
    <div class="kv"><span class="k">↑ / ↓</span><span>滚动</span></div>
    <div class="kv"><span class="k">Ctrl + K</span><span>全局搜索</span></div>
    <div class="kv"><span class="k">Ctrl + F</span><span>书内搜索</span></div>
    <div class="kv"><span class="k">Ctrl + B</span><span>添加书签</span></div>
    <div class="kv"><span class="k">Ctrl + Shift + A</span><span>唤出 AI</span></div>
    <div class="kv"><span class="k">Esc</span><span>关闭面板 / 退出沉浸</span></div>
  </div>`);
}
