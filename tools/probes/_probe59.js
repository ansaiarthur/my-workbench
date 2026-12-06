/* 探针 59：随手记四项增强（用户 2026-12-06 第二轮反馈）
   ① 列数设置：墙按钮二次点击弹面板，4–7 列，可预览，记住
   ② 自动保存「取消」语义保持不变（回归确认）
   ③ 拖拽排序：墙与列表都可用，顺序仅按手动，不按时间线
   ④ 回收站：拖入即回收 + 打 #已回收 标签，可恢复、可彻底删

   拖拽用 HTML5 drag 事件，探针可直接构造 DragEvent 派发。
   注意：jsdom 式环境没有真实拖影，但 dragstart/dragover/drop 的事件链路是通的。 */
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { mount } from '../../assets/js/views/notes/index.js';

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

/* 构造 HTML5 拖拽事件。必须自己造 dataTransfer：
   浏览器原生拖拽才有，合成事件没有，而代码里会调 setData/getData。 */
function dragEvent(type, opts = {}) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const store = new Map();
  ev.dataTransfer = {
    setData: (k, v) => store.set(k, v),
    getData: k => store.get(k) || '',
    effectAllowed: 'move',
    dropEffect: 'move',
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

  /* 清空并造 5 条便签（顺序可控） */
  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const id = 'p59-' + i;
    ids.push(id);
    await noteStore.saveNote({
      id, title: '便签' + i, content: '内容 ' + i, color: 'moss', tags: [], pinned: false,
      order: i, createdAt: new Date(now - i * 60000).toISOString(),
      updatedAt: new Date(now - i * 60000).toISOString(), fileName: ''
    });
  }

  const root = $('#app');
  mount(root);
  await wait(600);

  /* ================= ③ 拖拽排序（先测，因为列数面板依赖列表存在） ================= */
  const cardOf = id => $(`.note-card[data-id="${id}"]`);
  const cardOrder = () => $$('.note-card').map(c => c.dataset.id);
  log('ORDER-INIT=[' + cardOrder().join(',') + ']');
  check('order-initial', cardOrder().join(',') === ids.join(','), cardOrder().join(','));

  /* 把第 0 条拖到第 3 条上 → 指针在目标下半部，应插到第 3 条后面。
     clientY 必须传真实值：落点语义由「指针在目标卡的上半/下半部」决定，
     合成事件默认 clientY=0 会被判成上半部，测到的就不是用户实际操作的路径。 */
  const src = cardOf(ids[0]), tgt = cardOf(ids[3]);
  check('cards-draggable', src?.draggable === true, src?.draggable);
  if (src && tgt) {
    const tr = tgt.getBoundingClientRect();
    src.dispatchEvent(dragEvent('dragstart'));
    await wait(80);
    tgt.dispatchEvent(dragEvent('dragover', { clientX: tr.left + tr.width / 2, clientY: tr.top + tr.height * 0.75 }));
    await wait(80);
    check('drop-target-marked', tgt.classList.contains('drop-target'), tgt.className);
    check('placeholder-exists', !!$('.note-placeholder'), $('.note-placeholder') ? 'yes' : 'no');
    tgt.dispatchEvent(dragEvent('drop'));
    await wait(600);
    const after = cardOrder();
    log('ORDER-AFTER-DRAG=[' + after.join(',') + ']');
    /* 期望：1,2,3,0,4（插到目标后面） */
    check('drag-reorders', after.join(',') === [ids[1], ids[2], ids[3], ids[0], ids[4]].join(','), after.join(','));
    /* 落盘验证：重新读库，order 应持久 */
    const persisted = (await noteStore.listNotes()).map(n => n.id);
    log('PERSISTED=[' + persisted.join(',') + ']');
    check('drag-persisted', persisted.join(',') === after.join(','), persisted.join(','));
    src.dispatchEvent(dragEvent('dragend'));
  }

  /* 落点语义：指针在目标卡**上半部** → 应插到它前面。
     这是本轮新增的方向性语义，与「下半部插后面」成对验证。 */
  {
    const order = cardOrder();
    const srcId = order[3], tgtId = order[1];
    const s = cardOf(srcId), t = cardOf(tgtId);
    if (s && t) {
      const r = t.getBoundingClientRect();
      s.dispatchEvent(dragEvent('dragstart'));
      await wait(60);
      t.dispatchEvent(dragEvent('dragover', { clientX: r.left + r.width / 2, clientY: r.top + r.height * 0.2 }));
      await wait(60);
      t.dispatchEvent(dragEvent('drop'));
      await wait(600);
      const afterUp = cardOrder();
      log('ORDER-AFTER-UPPER=[' + afterUp.join(',') + ']');
      check('drop-upper-inserts-before',
        afterUp.indexOf(srcId) === afterUp.indexOf(tgtId) - 1,
        'src@' + afterUp.indexOf(srcId) + ' tgt@' + afterUp.indexOf(tgtId));
      s.dispatchEvent(dragEvent('dragend'));
      /* 复原成 1,2,3,0,4 供后续断言使用 */
      await noteStore.reorder([ids[1], ids[2], ids[3], ids[0], ids[4]]);
      mount(root);
      await wait(500);
    }
  }

  /* 第四轮改了排序规则：置顶 → 更新时间倒序。
     把某条便签的 updatedAt 刷新为现在，它应当浮到非置顶组的最前面。 */
  const newest = (await noteStore.listNotes()).find(n => n.id === ids[2]);
  await noteStore.saveNote({ ...newest, updatedAt: new Date().toISOString() });
  await wait(300);
  mount(root);
  await wait(500);
  const afterTouch = cardOrder();
  log('ORDER-AFTER-TOUCH=[' + afterTouch.join(',') + ']');
  check('updatedAt-sort-puts-newest-first', afterTouch.indexOf(ids[2]) === 0,
    'idx=' + afterTouch.indexOf(ids[2]) + ' order=' + afterTouch.join(','));

  /* 列表视图也要能拖 */
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'list')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  const rows = $$('.note-row');
  check('list-rows', rows.length === 5, rows.length);
  check('list-rows-draggable', rows.every(r => r.draggable === true), rows.map(r => r.draggable).join(','));
  if (rows.length >= 3) {
    const a = rows[0], b = rows[2];
    const idA = a.dataset.id, idB = b.dataset.id;
    a.dispatchEvent(dragEvent('dragstart'));
    await wait(60);
    const br = b.getBoundingClientRect();
    const bx = br.left + br.width / 2, by = br.top + br.height * 0.75;
    b.dispatchEvent(dragEvent('dragover', { clientX: bx, clientY: by }));
    b.dispatchEvent(dragEvent('drop', { clientX: bx, clientY: by }));
    await wait(600);
    const rowOrder = $$('.note-row').map(r => r.dataset.id);
    log('LIST-ORDER=[' + rowOrder.join(',') + '] idA=' + idA + ' idB=' + idB);
    /* 期望：idA 被移到 idB 的**后面** */
    check('list-drag-works', rowOrder.indexOf(idA) === rowOrder.indexOf(idB) + 1,
      'idA@' + rowOrder.indexOf(idA) + ' idB@' + rowOrder.indexOf(idB) + ' [' + rowOrder.join(',') + ']');
    a.dispatchEvent(dragEvent('dragend'));
  }
  /* 切回墙 */
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);

  /* ================= ① 列数设置 ================= */
  const wallBtn = $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall');
  const wallEl = () => $('#notesWall');
  check('wall-exists', !!wallEl());
  /* 默认 4 列 */
  check('cols-default-4', settings.get().notes.wallColumns === 4, settings.get().notes.wallColumns);
  const colsOf = () => getComputedStyle(wallEl()).getPropertyValue('--note-cols').trim();
  log('COLS-VAR=' + colsOf());
  check('wall-cols-var', colsOf() === '4', colsOf());

  /* 墙按钮二次点击 → 弹面板 */
  check('no-panel-initially', !$('#colPanel'));
  wallBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(300);
  check('panel-opens-on-second-click', !!$('#colPanel'));
  const opts = $$('#colPanel .col-opt');
  log('COL-OPTS=' + opts.map(o => o.dataset.v).join(','));
  check('col-options-4-to-7', opts.length === 4, opts.length);
  check('col-options-values', opts.map(o => o.dataset.v).join(',') === '4,5,6,7', opts.map(o => o.dataset.v).join(','));
  check('panel-has-preview', $$('#colPanel .col-opt-preview i').length === 4 + 5 + 6 + 7,
    $$('#colPanel .col-opt-preview i').length);
  check('current-col-marked', opts.find(o => o.dataset.v === '4')?.classList.contains('on'));

  /* 选 6 列 */
  opts.find(o => o.dataset.v === '6').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  log('COLS-AFTER-6=' + colsOf() + ' setting=' + settings.get().notes.wallColumns);
  check('col-change-applies', colsOf() === '6', colsOf());
  check('col-change-persisted', settings.get().notes.wallColumns === 6, settings.get().notes.wallColumns);
  check('col-option-marked', $$('#colPanel .col-opt').find(o => o.dataset.v === '6')?.classList.contains('on'));
  /* 面板应保持打开（不能因为重绘自己消失） */
  check('panel-stays-open', !!$('#colPanel'));

  /* 切到列表再点墙按钮：只切换，不弹面板（用户明确要求这个顺序） */
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'list')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(350);
  check('panel-closed-on-mode-switch', !$('#colPanel'));
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  check('wall-mode-restored', !!wallEl());
  check('no-panel-when-switching-from-list', !$('#colPanel'));
  check('cols-remembered', colsOf() === '6', colsOf());

  /* 再点一次（此时已在墙）→ 弹面板，验证「二次点击」语义 */
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(300);
  check('panel-reopens', !!$('#colPanel'));
  /* 点面板外关闭 */
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(200);
  check('panel-closes-outside', !$('#colPanel'));

  /* 范围夹取：传超界值应被夹到 4–7 */
  const { mount: _m } = await import('../../assets/js/views/notes/index.js');
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 99 } });
  _m(root);
  await wait(500);
  check('cols-clamped-max', colsOf() === '7', colsOf());
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 1 } });
  _m(root);
  await wait(500);
  check('cols-clamped-min', colsOf() === '4', colsOf());

  /* ================= ④ 回收弧（第四轮改造） =================
     原来常驻在便签墙下方的虚线投放框已删除，改为页面底部居中的弧形区域，
     宽度为页面一半、平时隐藏、拖拽接近才高亮显现。 */
  const page = $('.notes-page');
  const arc = $('#trashArc');
  check('trash-arc-exists', !!arc);
  check('trash-arc-hidden-by-default', !!arc && !arc.classList.contains('show'), arc?.className);
  const beforeCount = (await noteStore.listNotes()).filter(n => !n.recycledAt).length;
  log('LIVE-BEFORE=' + beforeCount);

  /* 拖第一张卡到回收弧 */
  const firstCard = $('.note-card');
  const dragId = firstCard?.dataset.id;
  if (arc && firstCard && page) {
    firstCard.dispatchEvent(dragEvent('dragstart'));
    await wait(60);
    const ar = arc.getBoundingClientRect();
    const cx = Math.round(ar.left + ar.width / 2);
    const cy = Math.round(ar.top + ar.height / 2);
    page.dispatchEvent(dragEvent('dragover', { clientX: cx, clientY: cy }));
    await wait(90);
    check('trash-arc-shows-on-approach', arc.classList.contains('show'), arc.className);
    check('trash-arc-hot', arc.classList.contains('hot'), arc.className);
    page.dispatchEvent(dragEvent('drop', { clientX: cx, clientY: cy }));
    await wait(700);
    const all = await noteStore.listNotes();
    const rec = all.find(n => n.id === dragId);
    log('RECYCLED tags=' + JSON.stringify(rec?.tags) + ' recycledAt=' + (rec?.recycledAt || ''));
    check('recycled-marked', !!rec?.recycledAt, rec?.recycledAt);
    check('recycled-has-tag', rec?.tags?.includes('已回收'), JSON.stringify(rec?.tags));
    check('recycled-left-main-list', $$('.note-card').length === beforeCount - 1, $$('.note-card').length);
    firstCard.dispatchEvent(dragEvent('dragend'));
  }

  /* 回收站胶囊出现且计数正确 */
  const trashChip = $$('[data-act="notes-tag"]').find(c => c.dataset.v === '已回收');
  check('trash-chip-appears', !!trashChip, $$('[data-act="notes-tag"]').map(c => c.dataset.v).join(','));
  check('trash-chip-count', /1/.test(trashChip?.textContent || ''), trashChip?.textContent?.trim());

  /* 进回收站视图 */
  trashChip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  const trashRows = $$('.note-row.in-trash');
  log('TRASH-ROWS=' + trashRows.length);
  check('trash-view-shows-item', trashRows.length === 1, trashRows.length);
  /* 回收弧是页面级元素，不随视图切换消失，但回收站视图里绝不该高亮 */
  check('arc-hidden-in-trash-view', !$('#trashArc')?.classList.contains('show'));
  /* 回收站行给的是「恢复 / 彻底删除」 */
  check('trash-has-restore', !!$('[data-act="notes-restore"]'));
  check('trash-has-purge', !!$('[data-act="notes-purge"]'));
  check('trash-no-pin', !$('[data-act="notes-pin"]'));
  check('purge-all-btn', !!$('[data-act="notes-purge-all"]'));

  /* 恢复 */
  $('[data-act="notes-restore"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(600);
  const afterRestore = await noteStore.listNotes();
  const restored = afterRestore.find(n => n.id === dragId);
  log('RESTORED recycledAt=' + JSON.stringify(restored?.recycledAt) + ' tags=' + JSON.stringify(restored?.tags));
  check('restore-clears-recycled', !restored?.recycledAt, restored?.recycledAt);
  check('restore-removes-tag', !restored?.tags?.includes('已回收'), JSON.stringify(restored?.tags));
  check('restore-back-to-main', $$('.note-card').length === beforeCount, $$('.note-card').length);

  /* 回收站的 #已回收 标签不该出现在主列表的筛选胶囊里（已回收的都过滤掉了） */
  check('recycle-tag-not-in-main-chips',
    !$$('[data-act="notes-tag"]').some(c => c.dataset.v === '已回收' && /chip-trash/.test(c.className) === false),
    $$('[data-act="notes-tag"]').map(c => c.dataset.v).join(','));

  /* 彻底删除 */
  const victim = (await noteStore.listNotes())[0];
  await noteStore.recycle(victim.id);
  await wait(200);
  await noteStore.purge(victim.id);
  await wait(200);
  check('purge-removes', !(await noteStore.listNotes()).some(n => n.id === victim.id));

  /* 清空回收站 */
  const all2 = await noteStore.listNotes();
  for (const n of all2.slice(0, 2)) await noteStore.recycle(n.id);
  const nPurged = await noteStore.purgeAll();
  log('PURGE-ALL=' + nPurged);
  check('purge-all-works', nPurged === 2, nPurged);
  check('trash-empty-after', (await noteStore.listNotes()).every(n => !n.recycledAt));

  /* ================= ② 取消语义回归（保持不变） ================= */
  const beforeCancel = (await noteStore.listNotes()).length;
  mount(root);
  await wait(500);
  $('[data-act="notes-new"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(350);
  const ta = $('#nfContent');
  if (ta) {
    ta.value = '这段内容应该被丢弃';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(800);   // 等自动保存落盘
    const mid = (await noteStore.listNotes()).length;
    log('AFTER-AUTOSAVE=' + mid + ' (before=' + beforeCancel + ')');
    check('autosave-happened', mid === beforeCancel + 1, mid);
    /* 点取消 → 应删掉这条新建的 */
    document.querySelector('[data-act="nf-cancel"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(700);
    const after = (await noteStore.listNotes()).length;
    log('AFTER-CANCEL=' + after);
    check('cancel-discards-new', after === beforeCancel, beforeCancel + ' → ' + after);
  }

  /* 清理 */
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  settings.save({ notes: { wallColumns: 4, viewMode: 'wall' } });
} catch (e) {
  fail++;
  log('THROW=' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
