/* 通用 UI 工具：与工作台一致的最小封装 */
export const $ = s => document.querySelector(s);
export const $$ = s => Array.from(document.querySelectorAll(s));
export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const today = () => new Date().toISOString().slice(0, 10);
export const dateAdd = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
export const uid = () => 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const fmtTime = t => {
  if (!t) return '—';
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天 ' + d.toTimeString().slice(0, 5);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
export const fmtSize = n => !n ? '—' : (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB');

export function toast(msg, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = msg;
  $('#toastWrap')?.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 220); }, 2600);
}

/* modal 返回 body 元素，调用方自行绑定事件；closeModal 统一收口
   注意：CSP 的 script-src 不含 'unsafe-inline'，模板里写内联 onclick 会被静默禁用，
   所以「点弹窗内部不误关」必须在下方 document 级监听里判断，不能靠 stopPropagation。

   opts.onClose：任何方式关闭都会回调（✕ / 点遮罩 / 调 closeModal）。
   为什么需要：全局处理器会直接关掉弹窗，调用方「点完成才刷新」的假设不成立——
   用户点 ✕ 关闭时表单数据已自动保存，但列表不会刷新（真实 bug）。 */
let modalFocusStack = [];
export function modal(title, bodyHTML, footHTML = '<button class="btn sm" data-act="close-modal">关闭</button>', opts = {}) {
  /* 阶段 8：焦点管理——记住打开前焦点，关闭后还回去；打开时先聚焦第一个可输入项（或弹窗本身） */
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) modalFocusStack.push(active);
  $('#modalWrap').innerHTML = `<div class="modal-mask" data-act="close-modal"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1" style="width:640px">
    <div class="modal-head"><div class="modal-title">${esc(title)}</div><button class="icon-btn" data-act="close-modal">✕</button></div>
    <div class="modal-body" id="modalBody">${bodyHTML}</div>
    <div class="modal-foot" id="modalFoot">${footHTML}</div>
  </div></div>`;
  /* 回调挂在当前遮罩元素上而不是模块变量：打开新弹窗会整体替换 innerHTML，
     旧回调随旧元素一起消失，不会误触发到下一个弹窗。 */
  const mask = $('#modalWrap .modal-mask');
  if (mask && typeof opts.onClose === 'function') mask.__onClose = opts.onClose;
  setTimeout(() => {
    const body = $('#modalBody');
    if (!body) return;
    const first = body.querySelector('input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])');
    const target = first || document.querySelector('#modalWrap .modal');
    try { target?.focus?.(); } catch {}
  }, 0);
  return $('#modalBody');
}
export function closeModal() {
  const mask = $('#modalWrap .modal-mask');
  const cb = mask && mask.__onClose;
  $('#modalWrap').innerHTML = '';
  /* 阶段 8：关闭后把焦点还给打开弹窗前的那一个元素（跳过已被销毁的） */
  while (modalFocusStack.length) {
    const el = modalFocusStack.pop();
    if (el && el.isConnected) { try { el.focus(); } catch {} break; }
  }
  /* 先清 DOM 再回调：回调里可能会再开一个弹窗，顺序反了会把新弹窗内容一起清掉。 */
  if (typeof cb === 'function') { try { cb(); } catch (e) { console.error(e); } }
}
export function setModalFoot(html) { const f = $('#modalFoot'); if (f) f.innerHTML = html; }
document.addEventListener('click', e => {
  /* 点弹窗内部时 closest 会一路找到遮罩，不能据此关闭；
     只认「点在自身带 close-modal 的元素（✕ / 取消按钮）」或「点遮罩空白」。 */
  const el = e.target.closest('[data-act="close-modal"]');
  if (e.target.classList?.contains('modal-mask') || (el && el === e.target)) closeModal();
});
/* 阶段 8：弹窗打开时 Esc 关闭 + Tab 焦点圈在弹窗内（不再从弹窗后面逃出去） */
document.addEventListener('keydown', e => {
  const mask = document.querySelector('#modalWrap .modal-mask');
  if (!mask) return;
  if (e.key === 'Escape') {
    if (e.defaultPrevented) return;
    e.preventDefault();
    closeModal();
    return;
  }
  if (e.key !== 'Tab') return;
  const list = Array.from(mask.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
    .filter(el => !el.disabled && el.offsetParent !== null);
  if (!list.length) return;
  const first = list[0], last = list[list.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first || !mask.contains(document.activeElement)) { e.preventDefault(); last.focus(); }
  } else if (document.activeElement === last) { e.preventDefault(); first.focus(); }
});

export function download(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/* 中文确认框：不阻塞渲染，避免原生 confirm 在沉浸阅读里打断 */
export function confirmBox(title, text) {
  return new Promise(resolve => {
    const body = modal(title, `<div style="font-size:13px;line-height:1.8">${esc(text)}</div>`,
      `<button class="btn sm" data-act="confirm-no">取消</button><button class="btn sm danger" data-act="confirm-yes">确定</button>`);
    const mask = body.closest('.modal-mask');
    mask.addEventListener('click', e => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (a === 'confirm-yes') { closeModal(); resolve(true); }
      else if (a === 'confirm-no' || a === 'close-modal') { closeModal(); resolve(false); }
    });
  });
}

/* 带输入框的确认框：返回输入的字符串，取消返回 null。
   为什么不用原生 prompt：会阻塞渲染、样式与主题不统一，沉浸阅读时弹系统框体验差
   （与 confirmBox 同一理由）。回车确认 / Esc 取消，输入分组名这种小操作不该逼用户点按钮。 */
export function promptBox(title, label, defaultValue = '', placeholder = '') {
  return new Promise(resolve => {
    const body = modal(title,
      `<label class="field"><span>${esc(label)}</span>
        <input id="promptInput" class="inp" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}"></label>`,
      `<button class="btn sm" data-act="prompt-no">取消</button><button class="btn sm primary" data-act="prompt-yes">确定</button>`);
    const mask = body.closest('.modal-mask');
    const input = body.querySelector('#promptInput');
    setTimeout(() => { try { input.focus(); input.select(); } catch {} }, 30);
    const done = v => { closeModal(); resolve(v); };
    mask.addEventListener('click', e => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (a === 'prompt-yes') done(String(input.value || '').trim());
      else if (a === 'prompt-no' || a === 'close-modal') done(null);
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); done(String(input.value || '').trim()); }
      else if (e.key === 'Escape') { e.preventDefault(); done(null); }
    });
  });
}
