/* 随手记 · 模块入口
   ────────────────────────────────────────────────────────────────
   定位：本地灵感便签本。打开就写，不强制结构化分类。
   与图书馆的关系：只共用视觉风格，数据/搜索/备份完全独立（规格 1.2）。

   为什么单独一个 view 目录而不是塞进 library：
   图书馆是「书 → 章节 → 卡片」的三层结构，随手记是扁平的便签列表，
   两者没有共享状态。混在一起会让 state.js 变成杂物间。

   路由：只在 #/notes 一个页面，内部视图（墙/列表）与筛选都不走 hash
   —— 沿用项目既有约定「模块内切换不用 hash」。 */
import { $, $$, esc, toast, modal, closeModal, download, confirmBox, uid } from '../../lib/ui.js';
import { noteStore } from '../../lib/noteStore.js';

export const meta = { key: 'notes', title: '随手记', sub: '本地灵感便签 · 离线保存' };

/* ── 视图状态 ──
   全部放模块内而不是全局 state：随手记与图书馆无共享状态，
   塞进 views/library/state.js 只会让那个文件越来越难读。 */
const view = {
  mode: 'wall',        // wall | list
  keyword: '',
  tag: '',             // 空 = 全部
  notes: [],
  ready: false,
  loading: false
};
let root = null;
let bound = false;
/* 搜索防抖：每敲一个字都全量过滤在千条内没问题，但重绘 DOM 会卡输入 */
let searchTimer = null;
/* 表单自动保存的防抖计时器 */
let saveTimer = null;
/* 当前编辑中的便签草稿；null 表示表单未打开 */
let draft = null;
/* 草稿对应的原始记录，用于「取消」时判断是否新建（新建取消要删掉半成品） */
let draftIsNew = false;

/* ── 颜色板 ──
   只存 key，具体色值交给 CSS（`[data-color="moss"]`）。
   为什么不在 JS 里拼颜色：项目有 16 套主题，深色下必须压暗，
   写死色值在深色主题下会变成刺眼亮块（书架封面踩过同样的坑）。 */
const COLOR_LABEL = { moss: '墨绿', sand: '暖沙', slate: '灰蓝', plum: '藕紫', teal: '灰青' };

/* 相对时间：规格 7 要求「10 分钟前 / 昨天 / 2 天前」，悬浮显示绝对时间 */
function relTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 0) return '刚刚';
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) {
    /* 同一天内按小时显示；跨天用自然日差，避免「23 小时前」这种反直觉文案 */
    const d0 = new Date(t), now = new Date();
    if (d0.toDateString() === now.toDateString()) return `${hour} 小时前`;
  }
  const d0 = new Date(t); d0.setHours(0, 0, 0, 0);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const days = Math.round((now - d0) / 86400000);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  return `${d0.getMonth() + 1} 月 ${d0.getDate()} 日`;
}
function absTime(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ── 过滤 ──
   搜索匹配标题 + 正文（规格 4.1-4 只检索随手记自身内容）。
   tag 过滤与关键词是 AND 关系：先按标签缩小，再按关键词。
   全部在内存里做：便签条数远小于书籍正文，不需要索引。 */
function visibleNotes() {
  const kw = view.keyword.trim().toLowerCase();
  return view.notes.filter(n => {
    if (view.tag && !n.tags.includes(view.tag)) return false;
    if (!kw) return true;
    return (n.title || '').toLowerCase().includes(kw)
      || (n.content || '').toLowerCase().includes(kw)
      || n.tags.some(t => t.toLowerCase().includes(kw));
  });
}
/* 所有已用标签，用于筛选行胶囊 */
function allTags() {
  const set = new Set();
  for (const n of view.notes) for (const t of n.tags) set.add(t);
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh'));
}

/* ── 渲染 ── */
export function mount(el) {
  root = el;
  root.className = 'view';
  if (!bound) {
    bound = true;
    /* 快捷键：Ctrl+J 快速新建（规格 6.5 提到）。只在随手记页面内生效，
       且输入框里不抢按键——否则在便签正文里按 Ctrl+J 会误触发。 */
    window.addEventListener('keydown', e => {
      if (!root || !root.isConnected) return;
      if (location.hash.replace(/^#\//, '') !== 'notes') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        openForm(null);
      }
    });
  }
  render();
  /* 每次挂载都重新读库：切走再切回来时别的入口可能已经改过数据
     （比如设置页导入、或另一个标签页写入）。只 render 不重读会显示旧列表。 */
  void loadNotes();
}

async function loadNotes() {
  view.loading = true;
  try {
    view.notes = await noteStore.listNotes();
    view.ready = true;
  } catch (e) {
    view.ready = true;
    toast('读取便签失败：' + (e && e.message ? e.message : e), 'warn');
  } finally {
    view.loading = false;
    /* 两个都要重绘：筛选行的标签胶囊与计数也依赖 view.notes，
       只刷 body 会让标签列表停留在上一次的旧数据上。 */
    renderFilter();
    renderBody();
  }
}

/* 外壳只在首次挂载时建一次，后续只重绘 body —— 否则每次输入搜索词都重建搜索框，焦点会丢 */
function render() {
  if (!root) return;
  root.innerHTML = `
    <div class="notes-page">
      <div class="notes-head">
        <div class="notes-title-wrap">
          <h2 class="notes-title">随手记</h2>
          <span class="notes-sub">本地灵感便签 · 离线保存</span>
        </div>
        <div class="notes-actions">
          <input id="notesSearch" class="inp notes-search" placeholder="搜索便签…" value="${esc(view.keyword)}">
          <button class="btn primary" data-act="notes-new">＋ 写便签</button>
          <div class="seg notes-viewseg">
            <button data-act="notes-mode" data-v="wall" class="${view.mode === 'wall' ? 'on' : ''}" title="便签墙">▦</button>
            <button data-act="notes-mode" data-v="list" class="${view.mode === 'list' ? 'on' : ''}" title="列表">☰</button>
          </div>
        </div>
      </div>
      <div class="notes-filter" id="notesFilter"></div>
      <div class="notes-body" id="notesBody"></div>
    </div>`;

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  const s = $('#notesSearch');
  if (s) s.addEventListener('keydown', e => { if (e.key === 'Escape') { s.value = ''; view.keyword = ''; renderBody(); } });
  renderFilter();
  renderBody();
}

function renderFilter() {
  const el = $('#notesFilter');
  if (!el) return;
  const tags = allTags();
  const total = view.notes.length;
  el.innerHTML = `
    <div class="notes-chips">
      <button class="chip ${!view.tag ? 'on' : ''}" data-act="notes-tag" data-v="">全部 ${total}</button>
      ${tags.map(t => `<button class="chip ${view.tag === t ? 'on' : ''}" data-act="notes-tag" data-v="${esc(t)}">#${esc(t)}</button>`).join('')}
    </div>
    <button class="notes-loc" data-act="notes-settings" id="notesLoc">存储位置：<b>浏览器本地库</b> ›</button>`;
  /* 存储位置异步补真实值，不阻塞首屏 */
  void noteStore.info().then(i => {
    const b = $('#notesLoc')?.querySelector('b');
    if (b) b.textContent = i.label;
  }).catch(() => {});
}

function renderBody() {
  const el = $('#notesBody');
  if (!el) return;
  if (view.loading && !view.ready) { el.innerHTML = '<div class="notes-empty">正在读取便签…</div>'; return; }
  const list = visibleNotes();
  if (!view.notes.length) { el.innerHTML = emptyState(); return; }
  if (!list.length) {
    el.innerHTML = `<div class="notes-empty">没有匹配的便签${view.keyword ? `（关键词「${esc(view.keyword)}」）` : ''}</div>`;
    return;
  }
  el.innerHTML = view.mode === 'wall'
    ? `<div class="notes-wall">${list.map(cardHTML).join('')}</div>`
    : `<div class="notes-list">${list.map(listRowHTML).join('')}</div>`;
}

function emptyState() {
  return `<div class="notes-empty notes-empty-first">
    <div class="notes-empty-icon">✎</div>
    <div class="notes-empty-title">记下第一个灵感吧</div>
    <div class="notes-empty-hint">点右上角「写便签」，或按 <kbd>Ctrl</kbd> + <kbd>J</kbd> 快速新建</div>
    <button class="btn primary mt12" data-act="notes-new">＋ 写便签</button>
  </div>`;
}

/* 卡片：正文为主体，底部相对时间 + 标签，悬停浮出操作（规格 6.3） */
function cardHTML(n) {
  const pin = n.pinned ? '<span class="note-pin" title="已置顶">📌</span>' : '';
  return `<article class="note-card" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    ${n.pinned ? '<span class="note-pinbar"></span>' : ''}
    <div class="note-card-head">
      ${n.title ? `<div class="note-title">${esc(n.title)}</div>` : ''}
      ${pin}
    </div>
    <div class="note-content" data-act="notes-open">${esc(n.content || '（空）')}</div>
    <div class="note-card-foot">
      <span class="note-time" title="${esc(absTime(n.updatedAt))}">${esc(relTime(n.updatedAt))}</span>
      <span class="note-tags">${n.tags.map(t => `<span class="note-tag">#${esc(t)}</span>`).join('')}</span>
    </div>
    <div class="note-card-ops">
      <button class="note-op" data-act="notes-pin" title="${n.pinned ? '取消置顶' : '置顶'}">${n.pinned ? '取消置顶' : '置顶'}</button>
      <button class="note-op" data-act="notes-edit" title="编辑">编辑</button>
      <button class="note-op danger" data-act="notes-del" title="删除">删除</button>
    </div>
  </article>`;
}

function listRowHTML(n) {
  return `<div class="note-row" data-id="${esc(n.id)}" data-color="${esc(n.color)}">
    <div class="note-row-main" data-act="notes-open">
      <div class="note-row-title">${n.pinned ? '📌 ' : ''}${esc(n.title || '（无标题）')}</div>
      <div class="note-row-preview">${esc((n.content || '').replace(/\s+/g, ' ').slice(0, 120))}</div>
    </div>
    <div class="note-row-side">
      <span class="note-time" title="${esc(absTime(n.updatedAt))}">${esc(relTime(n.updatedAt))}</span>
      <div class="note-row-ops">
        <button class="note-op" data-act="notes-pin">${n.pinned ? '取消置顶' : '置顶'}</button>
        <button class="note-op" data-act="notes-edit">编辑</button>
        <button class="note-op danger" data-act="notes-del">删除</button>
      </div>
    </div>
  </div>`;
}

/* ── 事件 ── */
function onClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  const card = t.closest('[data-id]');
  const id = card?.dataset.id;

  if (act === 'notes-new') { openForm(null); return; }
  if (act === 'notes-mode') { view.mode = t.dataset.v; render(); return; }
  if (act === 'notes-tag') { view.tag = t.dataset.v || ''; renderFilter(); renderBody(); return; }
  if (act === 'notes-settings') { openSettings(); return; }
  if (act === 'notes-open') { if (id) openForm(id); return; }
  if (act === 'notes-edit') { e.stopPropagation(); if (id) openForm(id); return; }
  if (act === 'notes-pin') { e.stopPropagation(); if (id) void togglePin(id); return; }
  if (act === 'notes-del') { e.stopPropagation(); if (id) void delNote(id); return; }
}

function onInput(e) {
  if (e.target.id !== 'notesSearch') return;
  view.keyword = e.target.value;
  clearTimeout(searchTimer);
  /* 只重绘 body：搜索框本身不重建，否则输入时焦点和光标位置都会丢 */
  searchTimer = setTimeout(renderBody, 140);
}

/* ── 操作 ── */
async function togglePin(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  try {
    const next = { ...n, pinned: !n.pinned, updatedAt: new Date().toISOString() };
    await noteStore.saveNote(next);
    view.notes = await noteStore.listNotes();
    renderBody();
    toast(next.pinned ? '已置顶' : '已取消置顶');
  } catch (e) { toast('置顶失败：' + (e && e.message ? e.message : e), 'warn'); }
}

async function delNote(id) {
  const n = view.notes.find(x => x.id === id);
  if (!n) return;
  const ok = await confirmBox('删除这条便签？', (n.title || n.content || '').slice(0, 60) + '\n\n删除后不可恢复。');
  if (!ok) return;
  try {
    await noteStore.deleteNote(id);
    view.notes = await noteStore.listNotes();
    renderFilter();
    renderBody();
    /* 规格 8-8 提到删除 Toast 可带撤销。这里做成「删掉后 5 秒内可点撤销」，
       比回收站轻，也不会让「删除」变成假动作。 */
    showUndo(n);
  } catch (e) { toast('删除失败：' + (e && e.message ? e.message : e), 'warn'); }
}

/* 撤销删除：把原记录重新写回（id 不变，等于原地恢复） */
function showUndo(note) {
  const wrap = $('#toastWrap');
  if (!wrap) { toast('已删除'); return; }
  const el = document.createElement('div');
  el.className = 'toast show';
  el.innerHTML = `<span>已删除</span><button class="toast-undo">撤销</button>`;
  wrap.appendChild(el);
  const timer = setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 220); }, 5000);
  el.querySelector('.toast-undo').addEventListener('click', async () => {
    clearTimeout(timer);
    el.remove();
    try {
      await noteStore.saveNote(note);
      view.notes = await noteStore.listNotes();
      renderFilter();
      renderBody();
      toast('已恢复', 'ok');
    } catch (e) { toast('恢复失败：' + (e && e.message ? e.message : e), 'warn'); }
  });
}

/* ── 新建 / 编辑表单（规格 6.4：共用同一表单） ── */
function openForm(id) {
  const src = id ? view.notes.find(n => n.id === id) : null;
  draftIsNew = !src;
  const now = new Date().toISOString();
  draft = src
    ? { ...src, tags: [...src.tags] }
    : { id: uid(), title: '', content: '', color: 'moss', tags: [], pinned: false, createdAt: now, updatedAt: now, fileName: '' };

  const body = modal(src ? '编辑便签' : '写便签', `
    <label class="field"><span>标题（可选）</span>
      <input id="nfTitle" class="inp" placeholder="给这条便签起个名字" value="${esc(draft.title)}" maxlength="200"></label>
    <label class="field"><span>正文</span>
      <textarea id="nfContent" class="inp notes-textarea" placeholder="随手写点什么…" rows="9">${esc(draft.content)}</textarea></label>
    <div class="row2">
      <div class="field"><span>颜色</span>
        <div class="note-colors">${noteStore.COLORS.map(c =>
          `<button class="note-color" data-color="${c}" data-act="nf-color" data-v="${c}" title="${COLOR_LABEL[c]}"${draft.color === c ? ' data-on="1"' : ''}></button>`).join('')}</div>
      </div>
      <label class="field"><span>标签（逗号或空格分隔）</span>
        <input id="nfTags" class="inp" placeholder="理财, 想法" value="${esc(draft.tags.join(', '))}"></label>
    </div>
    <label class="notes-check">
      <input type="checkbox" id="nfPinned" ${draft.pinned ? 'checked' : ''}>
      <span>置顶这条便签</span>
    </label>
    <div class="hint" id="nfHint">自动保存已开启 —— 输入即落盘，关掉窗口不会丢。</div>`,
    `<button class="btn sm" data-act="nf-cancel">取消</button><button class="btn sm primary" data-act="nf-done">完成</button>`);

  const mask = body.closest('.modal-mask');
  const markDirty = () => {
    const h = $('#nfHint');
    if (h) h.textContent = '正在保存…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void persistDraft(); }, 500);
  };
  mask.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'nfTitle') { draft.title = t.value; markDirty(); }
    else if (t.id === 'nfContent') { draft.content = t.value; markDirty(); }
    else if (t.id === 'nfTags') {
      draft.tags = t.value.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
      markDirty();
    }
  });
  mask.addEventListener('change', e => {
    if (e.target.id === 'nfPinned') { draft.pinned = e.target.checked; markDirty(); }
  });
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'nf-color') {
      draft.color = t.dataset.v;
      $$('.note-color').forEach(b => { if (b.dataset.v === draft.color) b.setAttribute('data-on', '1'); else b.removeAttribute('data-on'); });
      markDirty();
    } else if (act === 'nf-cancel') {
      await cancelForm();
    } else if (act === 'nf-done') {
      clearTimeout(saveTimer);
      await persistDraft();
      closeModal();
      await refreshAfterForm();
      toast('已保存', 'ok');
    }
  });
  setTimeout(() => $('#nfContent')?.focus(), 40);
}

/* 落盘。空便签不写：新建后什么都没输入就关掉，不应该在墙上留一张空白卡。 */
async function persistDraft() {
  if (!draft) return;
  const empty = !draft.title.trim() && !draft.content.trim();
  const h = $('#nfHint');
  if (empty && draftIsNew) {
    if (h) h.textContent = '内容为空，不会保存';
    return;
  }
  try {
    draft.updatedAt = new Date().toISOString();
    await noteStore.saveNote(draft);
    draftIsNew = false;   // 已落盘，后续取消不该再删
    if (h) h.textContent = '已自动保存';
  } catch (e) {
    if (h) h.textContent = '保存失败：' + (e && e.message ? e.message : e);
    toast('保存失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* 取消：规格 6.4 要求「取消不保留改动」。
   但自动保存已经落盘了，所以这里的语义是「丢弃本次编辑」——
   新建的删掉，编辑的恢复成打开前的样子。 */
async function cancelForm() {
  clearTimeout(saveTimer);
  if (draft && draftIsNew) {
    try { await noteStore.deleteNote(draft.id); } catch {}
  } else if (draft) {
    const orig = view.notes.find(n => n.id === draft.id);
    if (orig) { try { await noteStore.saveNote(orig); } catch {} }
  }
  draft = null;
  closeModal();
  await refreshAfterForm();
}

async function refreshAfterForm() {
  draft = null;
  view.notes = await noteStore.listNotes();
  renderFilter();
  renderBody();
}

/* ── 设置（规格 5.5） ── */
async function openSettings() {
  let info;
  try { info = await noteStore.info(); }
  catch (e) { toast('读取存储信息失败：' + (e && e.message ? e.message : e), 'warn'); return; }

  const kb = info.bytes < 1024 ? `${info.bytes} B` : info.bytes < 1048576 ? `${(info.bytes / 1024).toFixed(1)} KB` : `${(info.bytes / 1048576).toFixed(1)} MB`;
  const body = modal('随手记设置', `
    <div class="notes-set">
      <div class="kv"><span class="k">存储方式</span><span>${esc(info.label)}</span></div>
      <div class="kv"><span class="k">存储位置</span><span>${esc(info.location)}</span></div>
      <div class="kv"><span class="k">便签条数</span><span>${info.count} 条</span></div>
      <div class="kv"><span class="k">占用空间</span><span>${kb}</span></div>
    </div>
    <div class="hint mt12">
      ${info.locationEditable
        ? '可以更换存储位置，数据会全量迁移。'
        : '当前使用浏览器本地库，位置不可更改。浏览器本地库随浏览器数据一起清除，<b>请定期导出备份</b>。打包为桌面应用后可直接读写你选定的文件夹。'}
    </div>
    <div class="hint">随手记的数据与图书馆<b>完全独立</b>：不参与图书馆的备份与全局搜索，也不会出现在书内页面。</div>`,
    `<button class="btn sm" data-act="notes-export-json">导出 JSON</button>
     <button class="btn sm" data-act="notes-export-md">导出 Markdown</button>
     <button class="btn sm" data-act="notes-import">导入 JSON</button>
     <button class="btn sm primary" data-act="close-modal">关闭</button>`);

  const mask = body.closest('.modal-mask');
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'notes-export-json' || act === 'notes-export-md') {
      const fmt = act === 'notes-export-json' ? 'json' : 'md';
      try {
        const r = await noteStore.exportAll(fmt);
        download(r.fileName, r.content, r.mime);
        toast(`已导出 ${info.count} 条便签`, 'ok');
      } catch (err) { toast('导出失败：' + (err && err.message ? err.message : err), 'warn'); }
    } else if (act === 'notes-import') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        try {
          const text = await inp.files[0].text();
          const n = await noteStore.importJSON(text);
          view.notes = await noteStore.listNotes();
          closeModal();
          renderFilter();
          renderBody();
          toast(`已导入 ${n} 条便签`, 'ok');
        } catch (err) { toast('导入失败：' + (err && err.message ? err.message : err), 'warn'); }
      };
      inp.click();
    }
  });
}
