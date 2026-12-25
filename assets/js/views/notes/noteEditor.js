/* 随手记 · 新建 / 编辑表单（自动保存 / 取消语义 / 关闭兜底）（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   规格 6.4：新建与编辑共用同一表单。输入 500ms 防抖自动保存；「取消」= 丢弃本次编辑
   （新建的删掉、编辑的恢复打开前原样）；✕/点遮罩关闭走 modal 的 onClose 兜底补存 + 刷新。
   draft / draftIsNew / saveTimer 统一在 noteState.ns（唯一一份）。 */
import { $, $$, esc, toast, modal, closeModal, uid } from '../../lib/ui.js';
import { noteStore } from '../../lib/noteStore.js';
import { view, ns, COLOR_LABEL } from './noteState.js';
import { loadNotes } from './noteActions.js';

/* ── 新建 / 编辑表单（规格 6.4：共用同一表单） ── */
export function openForm(id) {
  const src = id ? view.notes.find(n => n.id === id) : null;
  ns.draftIsNew = !src;
  const now = new Date().toISOString();
  ns.draft = src
    ? { ...src, tags: [...src.tags] }
    : { id: uid(), title: '', content: '', color: 'moss', tags: [], pinned: false, createdAt: now, updatedAt: now, fileName: '' };

  /* 表单可能被三种方式关掉：完成、取消、✕/点遮罩。
     前两种自己会刷新列表；第三种只走全局 closeModal，必须靠 onClose 兜底。
     否则用户加完标签点 ✕ 关掉，数据其实已自动保存，但筛选栏仍是旧数据
     （真实反馈：加上的标签不出现）。 */
  let finalized = false;
  const settleOnClose = () => {
    if (finalized) return;
    finalized = true;
    clearTimeout(ns.saveTimer);
    /* ✕ 关闭时可能还有未落盘的输入，先补一次保存再刷新 */
    void Promise.resolve(persistDraft()).then(() => refreshAfterForm());
  };

  const body = modal(src ? '编辑便签' : '写便签', `
    <label class="field"><span>标题（可选）</span>
      <input id="nfTitle" class="inp" placeholder="给这条便签起个名字" value="${esc(ns.draft.title)}" maxlength="200"></label>
    <label class="field"><span>正文</span>
      <textarea id="nfContent" class="inp notes-textarea" placeholder="随手写点什么…" rows="9">${esc(ns.draft.content)}</textarea></label>
    <div class="row2">
      <div class="field"><span>颜色</span>
        <div class="note-colors">${noteStore.COLORS.map(c =>
          `<button class="note-color" data-color="${c}" data-act="nf-color" data-v="${c}" title="${COLOR_LABEL[c]}"${ns.draft.color === c ? ' data-on="1"' : ''}></button>`).join('')}</div>
      </div>
      <label class="field"><span>标签（逗号或空格分隔）</span>
        <input id="nfTags" class="inp" placeholder="理财, 想法" value="${esc(ns.draft.tags.join(', '))}"></label>
    </div>
    <label class="notes-check">
      <input type="checkbox" id="nfPinned" ${ns.draft.pinned ? 'checked' : ''}>
      <span>置顶这条便签</span>
    </label>
    <div class="hint" id="nfHint">自动保存已开启 —— 输入即落盘，关掉窗口不会丢。</div>`,
    `<button class="btn sm" data-act="nf-cancel">取消</button><button class="btn sm primary" data-act="nf-done">完成</button>`, { onClose: settleOnClose });

  const mask = body.closest('.modal-mask');
  const markDirty = () => {
    const h = $('#nfHint');
    if (h) h.textContent = '正在保存…';
    clearTimeout(ns.saveTimer);
    ns.saveTimer = setTimeout(() => { void persistDraft(); }, 500);
  };
  mask.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'nfTitle') { ns.draft.title = t.value; markDirty(); }
    else if (t.id === 'nfContent') { ns.draft.content = t.value; markDirty(); }
    else if (t.id === 'nfTags') {
      ns.draft.tags = t.value.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
      markDirty();
    }
  });
  mask.addEventListener('change', e => {
    if (e.target.id === 'nfPinned') { ns.draft.pinned = e.target.checked; markDirty(); }
  });
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'nf-color') {
      ns.draft.color = t.dataset.v;
      $$('.note-color').forEach(b => { if (b.dataset.v === ns.draft.color) b.setAttribute('data-on', '1'); else b.removeAttribute('data-on'); });
      markDirty();
    } else if (act === 'nf-cancel') {
      finalized = true;
      await cancelForm();
    } else if (act === 'nf-done') {
      finalized = true;
      clearTimeout(ns.saveTimer);
      await persistDraft();
      closeModal();
      await refreshAfterForm();
      toast('已保存', 'ok');
    }
  });
  setTimeout(() => $('#nfContent')?.focus(), 40);
}

/* 落盘。空便签不写：新建后什么都没输入就关掉，不应该在墙上留一张空白卡。 */
export async function persistDraft() {
  if (!ns.draft) return;
  const empty = !ns.draft.title.trim() && !ns.draft.content.trim();
  const h = $('#nfHint');
  if (empty && ns.draftIsNew) {
    if (h) h.textContent = '内容为空，不会保存';
    return;
  }
  try {
    ns.draft.updatedAt = new Date().toISOString();
    await noteStore.saveNote(ns.draft);
    /* 这里不能改 draftIsNew：它记的是「本次编辑是不是新建」，
       取消时还要靠它决定删不删。改成 false 会让自动保存过的半成品删不掉。 */
    if (h) h.textContent = '已自动保存';
  } catch (e) {
    if (h) h.textContent = '保存失败：' + (e && e.message ? e.message : e);
    toast('保存失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* 取消：规格 6.4 要求「取消不保留改动」。
   但自动保存已经落盘了，所以这里的语义是「丢弃本次编辑」——
   新建的删掉，编辑的恢复成打开前的样子。 */
export async function cancelForm() {
  clearTimeout(ns.saveTimer);
  if (ns.draft && ns.draftIsNew) {
    try { await noteStore.deleteNote(ns.draft.id); } catch {}
  } else if (ns.draft) {
    const orig = view.notes.find(n => n.id === ns.draft.id);
    if (orig) { try { await noteStore.saveNote(orig); } catch {} }
  }
  ns.draft = null;
  closeModal();
  await refreshAfterForm();
}

export async function refreshAfterForm() {
  ns.draft = null;
  /* loadNotes 内部已过 filterRecycled，并只拉第一页。 */
  await loadNotes();
}
