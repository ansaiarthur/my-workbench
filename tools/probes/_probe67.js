/* 探针 67：两个用户反馈 bug 的复现与回归

   ① 进过图书馆（shelf 渲染一次）后切到随手记，拖拽便签会弹出
      「松手把 EPUB 放进书架」全屏遮罩。
      根因怀疑：shelf.js 在 document 上绑了 dragenter/dragleave，
      只靠 `hint.__bound` 防重复绑定，但**离开图书馆从不解绑**。
      刷新页面后（直接落在 #/notes）图书馆从未 mount，所以不弹。

   ② 编辑已有便签加标签后，筛选栏不出现新标签。
      根因怀疑：refreshAfterForm() 里 `view.notes = await noteStore.listNotes()`
      少了 filterRecycled；但这不会让新标签消失。
      需要实际复现确认。 */
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import * as library from '../../assets/js/views/library/index.js';
import * as notes from '../../assets/js/views/notes/index.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

function dragEvent(type, opts = {}) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const store = new Map();
  ev.dataTransfer = {
    setData: (k, v) => store.set(k, v), getData: k => store.get(k) || '',
    effectAllowed: 'move', dropEffect: 'move',
    files: [], items: [], types: ['text/plain']
  };
  Object.assign(ev, opts);
  return ev;
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);

  const root = $('#view');

  /* ── 先模拟「进过图书馆」：mount 一次 library，让 shelf 绑上 document 监听 ── */
  location.hash = '#/library';
  try { library.mount(root); } catch (e) { log('LIB-MOUNT-ERR=' + e.message); }
  await wait(900);
  log('LIB-MOUNTED=' + !!$('#libTabs'));

  /* 图书馆里仍然要能弹出 EPUB 导入提示（不能为了修 bug 1 把它关死） */
  document.dispatchEvent(dragEvent('dragenter'));
  await wait(60);
  check('library-drop-hint-shows', $('#dropHint')?.hidden === false, 'hidden=' + $('#dropHint')?.hidden);
  document.dispatchEvent(dragEvent('dragleave'));
  await wait(60);
  check('library-drop-hint-hides', $('#dropHint')?.hidden === true, 'hidden=' + $('#dropHint')?.hidden);

  /* ── ① 切到随手记，造一条便签，拖起它，看遮罩会不会弹出 ── */
  location.hash = '#/notes';
  notes.mount(root);
  await wait(900);

  await noteStore.saveNote({
    id: 'q1', title: '拖拽测试', content: '正文', color: 'moss', tags: [], pinned: false,
    order: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), fileName: ''
  });
  notes.mount(root);
  await wait(900);

  const card = $('.note-card');
  check('card-exists', !!card);
  if (card) {
    card.dispatchEvent(dragEvent('dragstart'));
    await wait(120);
    /* 真实拖拽会在整页上不断触发 dragenter/dragover */
    document.dispatchEvent(dragEvent('dragenter'));
    document.dispatchEvent(dragEvent('dragover'));
    await wait(150);
    const hint = $('#dropHint');
    log('HINT hidden=' + hint?.hidden + ' class=' + hint?.className);
    check('drop-hint-stays-hidden-on-notes', hint?.hidden === true, 'hidden=' + hint?.hidden);
    card.dispatchEvent(dragEvent('dragend'));
    await wait(100);
  }

  /* ── ② 编辑已有便签加标签，看筛选栏是否出现 ── */
  /* 先再加一条不同标签的便签，保证筛选栏有内容 */
  await noteStore.saveNote({
    id: 'q2', title: '另一条', content: '正文2', color: 'sand', tags: ['原有'], pinned: false,
    order: 1, createdAt: new Date().toISOString(), updatedAt: new Date(Date.now() - 60000).toISOString(), fileName: ''
  });
  notes.mount(root);
  await wait(900);
  log('CHIPS-BEFORE=' + $$('[data-act="notes-tag"]').map(c => c.dataset.v).join(','));

  /* 点第一张卡的「编辑」按钮 */
  const editBtn = $('.note-card [data-act="notes-edit"]');
  check('edit-btn-exists', !!editBtn);
  if (editBtn) {
    editBtn.click();
    await wait(400);
    const tagInput = $('#nfTags');
    check('tag-input-exists', !!tagInput);
    if (tagInput) {
      tagInput.value = '新标签';
      tagInput.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(100);
      $('[data-act="nf-done"]')?.click();
      await wait(900);
    }
    const chips = $$('[data-act="notes-tag"]').map(c => c.dataset.v);
    log('CHIPS-AFTER=' + chips.join(','));
    check('new-tag-appears', chips.includes('新标签'), chips.join(','));
    const saved = (await noteStore.listNotes()).find(n => n.id === 'q1');
    log('SAVED-TAGS=' + JSON.stringify(saved?.tags));
    check('new-tag-persisted', saved?.tags?.includes('新标签'), JSON.stringify(saved?.tags));
  }

  /* ── ②b 用 ✕ 关闭表单时也要刷新筛选栏（用户实际踩的路径） ── */
  {
    const editBtnX = $('.note-card [data-act="notes-edit"]');
    if (editBtnX) {
      editBtnX.click();
      await wait(400);
      const tagInput = $('#nfTags');
      if (tagInput) {
        tagInput.value = '关闭标签';
        tagInput.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(120);
        /* 点弹窗右上角 ✕ —— 走 ui.js 的全局 closeModal，不经过 nf-done */
        $('.modal-head [data-act="close-modal"]')?.click();
        await wait(1200);
      }
      const chipsX = $$('[data-act="notes-tag"]').map(c => c.dataset.v);
      log('CHIPS-AFTER-X=' + chipsX.join(','));
      check('tag-appears-after-x-close', chipsX.includes('关闭标签'), chipsX.join(','));
      const savedX = (await noteStore.listNotes()).find(n => n.id === 'q1');
      check('tag-persisted-after-x-close', savedX?.tags?.includes('关闭标签'), JSON.stringify(savedX?.tags));
    }
  }

  /* ── ③ 编辑后回收站便签不该混进主列表（回归） ── */
  await noteStore.recycle('q2');
  notes.mount(root);
  await wait(800);
  const editBtn2 = $('.note-card [data-act="notes-edit"]');
  if (editBtn2) {
    editBtn2.click();
    await wait(300);
    $('[data-act="nf-done"]')?.click();
    await wait(900);
  }
  const liveIds = $$('.note-card').map(c => c.dataset.id);
  log('LIVE-CARDS=' + liveIds.join(','));
  check('recycled-not-in-main-list-after-edit', !liveIds.includes('q2'), liveIds.join(','));
  /* 回收站的「🗑 已回收 N」胶囊本身 data-v 也是「已回收」，
     要把它排除掉再检查「已回收」有没有被当成普通标签胶囊渲染出来。 */
  const normalTagChips = $$('.notes-chips .chip:not(.chip-trash)').map(c => c.dataset.v);
  log('NORMAL-CHIPS=' + normalTagChips.join(','));
  check('recycled-tag-not-as-normal-chip', !normalTagChips.includes('已回收'), normalTagChips.join(','));
  check('trash-chip-still-there', !!$('.chip-trash'), $('.chip-trash')?.textContent?.trim());

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
