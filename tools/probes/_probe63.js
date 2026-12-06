/* 探针 63：便签墙「JS 分列 + 推开感」

   为什么需要这一支：_probe59 只验证了「拖完顺序对不对」，
   验证不了「拖的过程中周围便签有没有平滑让位」。本探针补上过程性断言：
   ① 分列结构与 column-count 等价（列优先阅读顺序、列数受宽度收敛）
   ② 拖起后原位出现等高占位块（推开的前提）
   ③ 指针换到别的卡上时占位块会搬过去，且只动目标所在列
   ④ 位移是逐帧连续的（不是一次跳位）—— 这才是「推开感」
   ⑤ 上半区插前 / 下半区插后
   ⑥ 拖拽结束占位块被清理，被拖卡片恢复文档流 */
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { mount } from '../../assets/js/views/notes/index.js';
import { columnBreaks, effectiveColumns } from '../../assets/js/views/notes/columns.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
/* 作用域查询：$$ 只接受一个参数，忽略第二个。
   第一版写成 $$('.note-card', col) 拿到的是全文档 12 张卡，
   导致「列内最后一张」取到了别的列，断言测错了对象。 */
const qsa = (sel, el) => Array.from(el.querySelectorAll(sel));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

function dragEvent(type, opts = {}) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const store = new Map();
  ev.dataTransfer = {
    setData: (k, v) => store.set(k, v),
    getData: k => store.get(k) || '',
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

  /* 造 12 条内容长短不一的便签：等高卡片测不出列高平衡，也测不出推开 */
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const id = 'p63-' + i;
    ids.push(id);
    await noteStore.saveNote({
      id, title: i % 3 === 0 ? '' : '便签' + i,
      content: '内容。'.repeat(6 + (i * 7) % 40),
      color: 'moss', tags: [], pinned: false, order: i,
      createdAt: new Date(now - i * 60000).toISOString(),
      updatedAt: new Date(now - i * 60000).toISOString(), fileName: ''
    });
  }

  const root = $('#app');
  mount(root);
  await wait(700);

  /* ── ① 分列结构 ── */
  const wall = () => $('#notesWall');
  check('wall-exists', !!wall());
  check('wall-is-columned', wall().classList.contains('is-columned'), wall().className);
  const colEls = () => $$('#notesWall .notes-wall-col');
  check('has-column-el', colEls().length >= 2, colEls().length);

  /* 所有卡片都在列里，没有遗留的直接子元素 */
  const directCards = $$('#notesWall > .note-card');
  check('no-direct-cards', directCards.length === 0, directCards.length);
  check('all-cards-in-columns', $$('#notesWall .note-card').length === 12, $$('#notesWall .note-card').length);

  /* 列优先阅读顺序：按列遍历拼回来必须等于初始顺序 */
  const readOrder = () => colEls().flatMap(c => qsa('.note-card', c).map(n => n.dataset.id));
  check('column-major-order', readOrder().join(',') === ids.join(','), readOrder().join(','));

  /* ── ② 拖起后原位出现等高占位块 ── */
  const cardOf = id => $(`.note-card[data-id="${id}"]`);
  const src = cardOf(ids[0]);
  const srcH = Math.round(src.getBoundingClientRect().height);
  src.dispatchEvent(dragEvent('dragstart'));
  await raf2();
  await wait(120);
  const ph = $('.note-placeholder');
  check('placeholder-appears', !!ph);
  check('placeholder-height-matches', !!ph && Math.abs(ph.getBoundingClientRect().height - srcH) <= 2,
    ph ? Math.round(ph.getBoundingClientRect().height) + ' vs ' + srcH : 'no-ph');
  check('src-is-dragging', src.classList.contains('dragging'));
  /* 源卡必须彻底移出布局：留着半透明会叠在补位上来的卡片上（截图发现的） */
  check('src-removed-from-flow', getComputedStyle(src).display === 'none', getComputedStyle(src).display);

  /* 占位块应与源卡同一列（原位） */
  const phCol0 = ph.parentElement;
  check('placeholder-in-column', !!phCol0 && phCol0.classList.contains('notes-wall-col'), phCol0?.className);

  /* ── ③ 换目标：占位块搬到目标卡所在列 ── */
  /* 找一个与源卡不同列的目标 */
  const srcCol = ph.parentElement;
  let tgt = null, tgtCol = null;
  for (const c of colEls()) {
    if (c === srcCol) continue;
    const cards = c.querySelectorAll('.note-card');
    if (cards.length) { tgt = cards[0]; tgtCol = c; break; }
  }
  check('found-other-column-target', !!tgt);

  /* 记录搬动前所有卡的位置，用于「只动目标列」断言 */
  const posBefore = new Map();
  for (const c of $$('#notesWall .note-card')) {
    const r = c.getBoundingClientRect();
    posBefore.set(c.dataset.id, { x: Math.round(r.left), y: Math.round(r.top) });
  }

  const tr = tgt.getBoundingClientRect();
  tgt.dispatchEvent(dragEvent('dragover', { clientX: tr.left + tr.width / 2, clientY: tr.top + tr.height * 0.75 }));
  await raf2();
  await wait(60);
  check('placeholder-moved-to-target-column', $('.note-placeholder')?.parentElement === tgtCol,
    $('.note-placeholder')?.parentElement?.className);
  check('placeholder-after-target', $('.note-placeholder')?.previousElementSibling === tgt,
    $('.note-placeholder')?.previousElementSibling?.dataset?.id);

  /* 只动两列：源列（占位块离开后塌陷）与目标列（占位块插入后扩张）。
     其余列必须纹丝不动 —— 这正是「推开感」与 column-count「整墙重排」的区别。 */
  let movedOutside = 0, maxDx = 0;
  for (const c of $$('#notesWall .note-card')) {
    if (c === src) continue;
    const colOf = c.parentElement;
    if (colOf === tgtCol || colOf === srcCol) continue;
    const a = posBefore.get(c.dataset.id);
    const r = c.getBoundingClientRect();
    const dx = Math.round(r.left) - a.x, dy = Math.round(r.top) - a.y;
    if (dx || dy) movedOutside++;
    maxDx = Math.max(maxDx, Math.abs(dx));
  }
  check('other-columns-untouched', movedOutside === 0, 'moved=' + movedOutside + ' maxDx=' + maxDx);
  check('no-cross-column-jump', maxDx === 0, 'maxDx=' + maxDx);

  /* ── ④ 位移连续（推开感） ──
     把占位块从「目标卡后面」搬到「列末」，夹在中间的那张卡会被推上去。
     采样它的 top：FLIP 用 transform 补间，应看到多个不同值（逐帧过渡）；
     只有 1–2 个值就说明是一次跳位，没有推开感。

     观察对象必须是「占位块下方、列末之前」的卡：
     · 列内第一张卡（占位块在它后面）不会动
     · 列末那张卡（占位块搬到它后面）也不会动
     这两次都测错对象了，所以改成显式挑中间那张。 */
  const phEl = $('.note-placeholder');
  const cardsInTgtCol = tgtCol ? qsa('.note-card', tgtCol) : [];
  const phIdx = cardsInTgtCol.findIndex(c => c === phEl?.previousElementSibling);
  /* 占位块后面、且不是列末的卡 —— 它一定会因为占位块下移而被推下去 */
  const pushed = phIdx >= 0 ? cardsInTgtCol[phIdx + 1] : null;
  const tailCard = cardsInTgtCol.length ? cardsInTgtCol[cardsInTgtCol.length - 1] : null;
  log('DIAG tgt=' + tgt?.dataset?.id + ' cardsInCol=' + cardsInTgtCol.length +
      ' phIdx=' + phIdx + ' pushed=' + pushed?.dataset?.id + ' tail=' + tailCard?.dataset?.id);
  if (pushed && tailCard && pushed !== tailCard) {
    const read = () => Math.round(pushed.getBoundingClientRect().top);
    const seen = [read()];
    /* 把指针放到列末那张卡的下半部：占位块被搬到它后面，
       pushed 这张卡因此向上滑。 */
    const lr = tailCard.getBoundingClientRect();
    tailCard.dispatchEvent(dragEvent('dragover', { clientX: lr.left + lr.width / 2, clientY: lr.top + lr.height * 0.9 }));
    for (let i = 0; i < 12; i++) { await wait(16); seen.push(read()); }
    await wait(220);
    seen.push(read());
    const distinct = [...new Set(seen)];
    log('PUSH-SEQ=' + seen.join(','));
    check('push-is-animated', distinct.length >= 4, 'distinct=' + distinct.length + ' seq=' + seen.join(','));
    const settled = read();
    check('push-settles', Math.abs(settled - seen[0]) > 4, 'from=' + seen[0] + ' to=' + settled);
    /* 收尾：把占位块放回目标卡后面，供后面的落点语义断言使用 */
    const tr3 = tgt.getBoundingClientRect();
    tgt.dispatchEvent(dragEvent('dragover', { clientX: tr3.left + tr3.width / 2, clientY: tr3.top + tr3.height * 0.8 }));
    await wait(240);
  }

  /* ── ⑤ 落点语义：下半区插后 ── */
  const phNow = $('.note-placeholder');
  const tr2 = tgt.getBoundingClientRect();
  tgt.dispatchEvent(dragEvent('dragover', { clientX: tr2.left + tr2.width / 2, clientY: tr2.top + tr2.height * 0.8 }));
  await wait(60);
  check('lower-half-before-false', $('.note-placeholder')?.dataset.before === 'false',
    $('.note-placeholder')?.dataset.before);
  tgt.dispatchEvent(dragEvent('drop', { clientX: tr2.left + tr2.width / 2, clientY: tr2.top + tr2.height * 0.8 }));
  await wait(600);
  const orderAfterLower = readOrder();
  log('ORDER-LOWER=' + orderAfterLower.join(','));
  check('lower-inserts-after',
    orderAfterLower.indexOf(ids[0]) === orderAfterLower.indexOf(tgt.dataset.id) + 1,
    'src@' + orderAfterLower.indexOf(ids[0]) + ' tgt@' + orderAfterLower.indexOf(tgt.dataset.id));

  /* ── ⑥ 收尾清理 ── */
  src.dispatchEvent(dragEvent('dragend'));
  await wait(120);
  check('placeholder-removed', !$('.note-placeholder'));
  check('dragging-class-cleared', $$('.dragging').length === 0, $$('.dragging').length);
  check('src-back-in-flow',
    $$('.note-card').every(c => getComputedStyle(c).display !== 'none'),
    $$('.note-card').filter(c => getComputedStyle(c).display === 'none').map(c => c.dataset.id).join(','));
  check('body-class-cleared', !document.body.classList.contains('notes-dragging'));

  /* ── ⑦ 列数变更后重新分列 ── */
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 6 } });
  mount(root);
  await wait(600);
  const cols6 = colEls().length;
  log('COLS6=' + cols6 + ' width=' + Math.round(wall().clientWidth));
  check('col-count-changed', cols6 > 0 && cols6 <= 6, cols6);
  /* 重排后阅读顺序必须仍是「列优先且连续」：按列遍历得到的就是数据顺序，
     且该顺序与库里 listNotes() 的顺序一致（说明布局没有打乱数据顺序）。 */
  const dbOrder = (await noteStore.listNotes()).map(n => n.id);
  check('layout-matches-data-order', readOrder().join(',') === dbOrder.join(','),
    'layout=' + readOrder().join(',') + ' db=' + dbOrder.join(','));

  /* ── ⑧ 纯函数与视图一致 ── */
  check('effectiveColumns-narrow', effectiveColumns(7, 400) < 7, effectiveColumns(7, 400));
  check('columnBreaks-covers', (() => {
    const b = columnBreaks([50, 60, 70, 80, 90], 3);
    const live = b.filter(s => s.end > s.start);
    return live[0].start === 0 && live[live.length - 1].end === 5;
  })());

  /* ── ⑨ 卡片少于列数时仍要建满列 ──
     这条是从真实浏览器实测发现的：只有 1 条便签时，若按 min(列数, 卡片数)
     建列，flex 会把这一张拉满整行，而 column-count 下它只占 1/4 宽。
     探针里造 12 条便签永远测不到这个边界，必须单独清空再验。 */
  {
    for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
    await noteStore.saveNote({
      id: 'p63-solo', title: '唯一一条', content: '只有一条便签时不该占满整行。',
      color: 'moss', tags: [], pinned: false, order: 0,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), fileName: ''
    });
    mount(root);
    await wait(700);
    const soloCols = colEls().length;
    /* 期望值取自当前设置（前面测过改列数，这里要跟随而不是写死 4） */
    const wantCols = settings.get().notes.wallColumns;
    const soloCard = $('.note-card');
    const wallW = wall().clientWidth;
    const cardW = soloCard ? Math.round(soloCard.getBoundingClientRect().width) : 0;
    log('SOLO cols=' + soloCols + ' want=' + wantCols + ' cardW=' + cardW + ' wallW=' + Math.round(wallW));
    check('solo-keeps-all-columns', soloCols === wantCols, soloCols + ' vs ' + wantCols);
    /* 卡片宽度应约为墙宽的 1/4（允许间隔与取整误差），绝不能接近整行 */
    check('solo-card-not-full-width', cardW > 0 && cardW < wallW * 0.45,
      'cardW=' + cardW + ' wallW=' + Math.round(wallW));
    check('solo-card-visible', !!soloCard && getComputedStyle(soloCard).display !== 'none');
  }

  /* ── ⑩ 列表视图不受影响（仍用行布局） ── */
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'list')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  check('list-view-works', $$('.note-row').length > 0, $$('.note-row').length);
  check('no-wall-in-list', !$('#notesWall'));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
