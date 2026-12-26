/* 阅读器标注：绘制 / 恢复 / 弹窗 / 划词浮条 / 新增标注 / 摘录导出（阶段 5.2a 从 reader.js 抽出）
   - paintDoc / paintAllDocs：把主题背景色与文字色写进每章 iframe（书自带白底时也一致）
   - onDrawAnnotation / onCreateOverlay / onShowAnnotation：foliate overlay 事件与标注弹窗
   - onDocMouseup / hideSel / addAnnotation：划词浮条与高亮/下划线/笔记/摘录落库
   - exportExcerpts：导出当前书摘录（Markdown / TXT） */
import { state, data, hlColor, currentBookTitle } from '../state.js';
import { $, esc, toast, modal, closeModal, setModalFoot, download, uid, fmtTime, today } from '../../../lib/ui.js';
import { Overlayer as OL } from '../../../foliate/overlayer.js';
import { renderPanes } from './panes.js';
import { askAI } from './aiPane.js';
import { HL_KEYS } from './readerState.js';
import { librarySettings as settings } from '../settings.js';
import { AI_PRIVACY_NOTE, modelInfo } from '../../../lib/aiContext.js';

/* 导入书的 CSS 可能自带白底/固定宽度，主题样式在某些文档里会被盖掉：
   直接在文档根节点上写 important 背景色与文字色，保证深浅主题一致 */
export function paintDoc(doc) {
  if (!doc?.documentElement) return;
  try {
    const cs = getComputedStyle(document.documentElement);
    const bg = cs.getPropertyValue('--bg').trim();
    const fg = cs.getPropertyValue('--text').trim();
    doc.documentElement.style.setProperty('background', bg, 'important');
    doc.documentElement.style.setProperty('color', fg, 'important');
    doc.body?.style.setProperty('background', bg, 'important');
    doc.body?.style.setProperty('color', fg, 'important');
  } catch { /* 文档尚未就绪 */ }
}

export function paintAllDocs() {
  try { for (const c of state.view?.renderer?.getContents?.() || []) paintDoc(c.doc); } catch {}
}

export function onDrawAnnotation(e) {
  const { draw, annotation } = e.detail;
  const fn = annotation.kind === 'underline' ? OL.underline : OL.highlight;
  draw(fn, { color: annotation.kind === 'underline' ? hlColor('b') : hlColor(annotation.key || 'y') });
}

export async function onCreateOverlay() {
  const list = await data.annotations(state.bookId);
  for (const a of list) {
    if (a.kind === 'highlight' || a.kind === 'underline') {
      try { state.view.addAnnotation({ value: a.cfi, key: a.color, kind: a.kind }); } catch {}
    }
  }
  /* 文档重建后 overlay 是空的，陪读的临时高亮也要重画，否则跳转后一换章就消失 */
  for (const cfi of (state.companionMarks || [])) {
    try { state.view.addAnnotation({ value: cfi, key: 'b', kind: 'highlight' }); } catch {}
  }
}

export async function onShowAnnotation(e) {
  const list = await data.annotations(state.bookId);
  const a = list.find(x => x.cfi === e.detail.value);
  if (!a) return;
  const body = modal('标注', `
    <div class="note-card" style="cursor:default"><div class="nq">${esc(a.text)}</div>
      <div class="nm"><span>${esc(a.chapter || '')} · ${fmtTime(a.createdAt)}</span></div></div>
    <label class="field"><span>备注</span><textarea id="annNote" rows="3">${esc(a.note || '')}</textarea></label>`);
  setModalFoot(`<button class="btn sm" data-act="ann-save" data-id="${esc(a.id)}">保存备注</button>
    <button class="btn sm" data-act="ann-ask" data-text="${esc(a.text)}" title="将这段文字作为选中段落发送：${esc(AI_PRIVACY_NOTE)}">问 AI 这段</button>
    <button class="btn sm danger" data-act="ann-del" data-id="${esc(a.id)}">删除</button>
    <button class="btn sm" data-act="close-modal">关闭</button>`);
  body.closest('.modal-mask').addEventListener('click', async ev => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'ann-save') { a.note = $('#annNote').value; await data.saveAnnotation(a); closeModal(); toast('备注已保存', 'ok'); renderPanes(); }
    else if (act === 'ann-del') {
      state.view?.deleteAnnotation?.({ value: a.cfi });
      await data.deleteAnnotation(a.id); closeModal(); renderPanes();
    } else if (act === 'ann-ask') { closeModal(); state.rightTab = 'ai'; renderPanes(); askAI('', ev.target.closest('[data-act]').dataset.text); }
  });
}

/* ---------- 划词 ---------- */
export function onDocMouseup(doc, e) {
  const sel = doc.defaultView.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { hideSel(); return; }
  const text = sel.toString().trim();
  if (!text) { hideSel(); return; }
  const range = sel.getRangeAt(0);
  const frame = doc.defaultView.frameElement;
  const fr = frame ? frame.getBoundingClientRect() : { left: 0, top: 0 };
  const r = range.getBoundingClientRect();
  state.pending = { text, range };
  const bar = $('#selBar');
  const mi = modelInfo(settings.get().chat);
  bar.innerHTML = `
    ${Object.entries(HL_KEYS).map(([k, n]) => `<button data-act="hl" data-c="${k}" title="${n}高亮"><span class="dot" style="background:${hlColor(k)}"></span>${n}</button>`).join('')}
    <button data-act="underline">下划线</button>
    <button data-act="note">写笔记</button>
    <button data-act="excerpt-one">摘录</button>
    <button data-act="copy">复制</button>
    <button data-act="sel-practice" title="把选中的这段文字当参考，用自己的话解释一遍（不建卡）">转为理解练习</button>
    <button data-act="sel-material" title="把这段文字保存为学习素材（书本原文，不建卡）">保存素材</button>
    <button data-act="ask-sel" title="将选中段落（${text.length} 字）和你的问题发送到：${esc(mi.label)}。${esc(AI_PRIVACY_NOTE)}">问 AI</button>
    <span class="selbar-ctx" title="${esc(AI_PRIVACY_NOTE)}">将发送：选中段落 ${text.length} 字 · ${esc(mi.label)}</span>`;
  bar.hidden = false;
  const bw = bar.offsetWidth, bh = bar.offsetHeight;
  bar.style.left = Math.max(8, Math.min(window.innerWidth - bw - 8, r.left + fr.left + r.width / 2 - bw / 2)) + 'px';
  bar.style.top = Math.max(8, r.top + fr.top - bh - 8) + 'px';
}

export function hideSel() { const b = $('#selBar'); if (b) b.hidden = true; state.pending = null; }

export async function addAnnotation(kind, color = 'y') {
  if (!state.pending || !state.view) return null;
  let cfi;
  try { cfi = state.view.getCFI(state.sectionIndex, state.pending.range); }
  catch (e) { toast('这段没法标注：' + (e.message || e), 'warn'); return null; }
  const rec = {
    id: uid(), bookId: state.bookId, cfi, kind, color,
    text: state.pending.text.slice(0, 400), note: '',
    chapter: state.chapter || '当前位置', createdAt: Date.now()
  };
  await data.saveAnnotation(rec);
  if (kind === 'highlight' || kind === 'underline') {
    try { state.view.addAnnotation({ value: cfi, key: color, kind }); } catch {}
  }
  try { state.view.deselect(); } catch {}
  hideSel(); renderPanes();
  toast(kind === 'excerpt' ? '已加入摘录' : kind === 'note' ? '已存为笔记' : '已标注', 'ok');
  return rec;
}

/* ---------- 摘录导出 ---------- */
export async function exportExcerpts(fmt) {
  const list = (await data.annotations(state.bookId)).filter(a => a.kind === 'excerpt' || a.kind === 'note' || a.kind === 'highlight');
  if (!list.length) { toast('还没有可导出的摘录', 'warn'); return; }
  const lines = list.map((a, i) => fmt === 'md'
    ? `## ${i + 1}. ${a.chapter || '未分章'}\n\n> ${a.text}\n\n${a.note ? '备注：' + a.note + '\n\n' : ''}位置：\`${a.cfi || '—'}\`\n`
    : `${i + 1}. [${a.chapter || '未分章'}] ${a.text}${a.note ? '  备注：' + a.note : ''}  位置：${a.cfi || '—'}`);
  const head = fmt === 'md' ? `# 《${currentBookTitle()}》摘录\n\n导出时间：${today()}\n\n` : `《${currentBookTitle()}》摘录  导出时间：${today()}\n\n`;
  download(`${currentBookTitle()}-摘录.${fmt}`, head + lines.join('\n'), fmt === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8');
  toast(`已导出 ${list.length} 条`, 'ok');
}
