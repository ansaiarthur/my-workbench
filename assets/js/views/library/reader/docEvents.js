/* 章节文档加载后的事件绑定（阶段 5.2a 从 reader.js 抽出）
   foliate 每加载一章的 iframe 文档都会触发 load 事件；这里给该文档绑定：
   mouseup → 划词浮条（annotations.onDocMouseup）、方向键/PageUp/PageDown → 翻页、
   wheel → 分页模式滚轮翻页、图片点击 → 弹窗查看。 */
import { state } from '../state.js';
import { esc, modal } from '../../../lib/ui.js';
import { paintDoc, onDocMouseup } from './annotations.js';
import { turnPage, maybeWheelTurn } from './pagination.js';

export function onLoad({ detail: { doc } }) {
  paintDoc(doc);
  doc.addEventListener('mouseup', e => onDocMouseup(doc, e));
  doc.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); void turnPage(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); void turnPage(-1); }
  });
  doc.addEventListener('wheel', maybeWheelTurn, { passive: false });
  doc.addEventListener('click', e => {
    if (e.target.tagName === 'IMG') {
      modal('图片', `<div style="text-align:center"><img src="${esc(e.target.src)}" style="max-width:100%;max-height:70vh;border-radius:8px"></div>`);
    }
  });
}
