/* 探针 64：复现「拖到另一张便签上方时该便签一直抖动」

   用户描述：「选中一个便签拖着移动到另一个便签的位置上方的时候，
   该便签一直在不断抖动，不断重复一个向下快速移动的动画」。

   「重复同一个向下动画」不是随机抖动，是**两个处理器在互相推翻**：
   一个把占位块放到目标卡前面（目标卡下移），
   另一个把它搬回列末（目标卡又回到原位），
   于是目标卡在两个位置之间反复补间。

   本探针要区分两种可能，不靠猜：
   A. 事件冒泡：卡片上的 dragover 处理后，事件继续冒泡到便签墙的
      dragover，后者把占位块搬到列末，与前者打架。
   B. FLIP 自身反馈：动画进行中再次测量，读到 transform 中间位置，
      反复重新启动动画。

   断言方式：派发**带冒泡**的 dragover（真实事件就是冒泡的），
   然后看占位块最终停在哪、目标卡是否稳定。 */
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
const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const qsa = (sel, el) => Array.from(el.querySelectorAll(sel));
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

/* 布局坐标：真实鼠标指针不会跟着卡片动画移动，所以探针算「指针应该在哪」
   也必须用不受 transform 影响的布局值。用 getBoundingClientRect 会在
   FLIP 动画进行中取到中间位置，把指针算到相邻卡片上 —— 这会让断言假失败。 */
function layoutRect(el) {
  const op = el.offsetParent;
  if (!op) return el.getBoundingClientRect();
  const b = op.getBoundingClientRect();
  return {
    left: b.left + el.offsetLeft - op.scrollLeft,
    top: b.top + el.offsetTop - op.scrollTop,
    width: el.offsetWidth, height: el.offsetHeight
  };
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 4, viewMode: 'wall' } });

  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const id = 'p64-' + i;
    ids.push(id);
    await noteStore.saveNote({
      id, title: '便签' + i,
      content: '内容。'.repeat(6 + (i * 7) % 30),
      color: 'moss', tags: [], pinned: false, order: i,
      createdAt: new Date(now - i * 60000).toISOString(),
      updatedAt: new Date(now - i * 60000).toISOString(), fileName: ''
    });
  }

  const root = $('#app');
  mount(root);
  await wait(700);

  const wall = $('#notesWall');
  const colEls = () => $$('#notesWall .notes-wall-col');
  const cardOf = id => $(`.note-card[data-id="${id}"]`);
  const ph = () => $('.note-placeholder');

  /* 起拖第一张卡 */
  const src = cardOf(ids[0]);
  src.dispatchEvent(dragEvent('dragstart'));
  await raf2();
  await wait(140);
  check('placeholder-exists', !!ph());

  /* 找一个与源卡不同列的目标卡，取它所在列 */
  const srcCol = ph()?.parentElement;
  let tgt = null, tgtCol = null;
  for (const c of colEls()) {
    if (c === srcCol) continue;
    const cs = qsa('.note-card', c);
    if (cs.length >= 2) { tgt = cs[1]; tgtCol = c; break; }
  }
  check('found-target', !!tgt, tgt?.dataset?.id);

  /* ── A. 带冒泡的 dragover：卡片处理完，事件继续冒泡到便签墙 ──
     真实拖拽时事件一定冒泡，所以这是用户实际走的路径。 */
  if (tgt) {
    const r = layoutRect(tgt);
    /* 指针在目标卡下半部 → 占位块应插到它后面 */
    tgt.dispatchEvent(dragEvent('dragover', {
      clientY: r.top + r.height * 0.75,
      clientX: r.left + r.width / 2
    }));
    await raf2();
    await wait(60);

    const phNow = ph();
    const phParent = phNow?.parentElement;
    log('AFTER-DRAGOVER phParent=' + phParent?.dataset?.col +
        ' tgtCol=' + tgtCol.dataset.col +
        ' phPrev=' + (phNow?.previousElementSibling?.dataset?.id || '(none)') +
        ' phNext=' + (phNow?.nextElementSibling?.dataset?.id || '(none)') +
        ' isColEnd=' + (phParent === tgtCol && phNow?.nextElementSibling === null));

    /* 关键断言：占位块应停在目标卡后面，而不是被冒泡的墙处理器搬到列末 */
    check('placeholder-stays-at-target', phNow?.previousElementSibling === tgt,
      'prev=' + (phNow?.previousElementSibling?.dataset?.id || '(none)') + ' tgt=' + tgt.dataset.id);
    check('not-moved-to-column-end', !(phParent === tgtCol && phNow?.nextElementSibling === null));
  }

  /* ── B. 同一位置连续 dragover（真实拖拽每秒几十次）──
     位置没变时不应反复重启动画。做法：连续派发 12 次同一位置的
     dragover，采样目标卡 top。若 top 一直在变 = 动画被反复重启（抖动）。 */
  if (tgt) {
    const r = layoutRect(tgt);
    const samples = [];
    const read = () => Math.round(layoutRect(tgt).top);
    for (let i = 0; i < 12; i++) {
      tgt.dispatchEvent(dragEvent('dragover', {
        clientY: r.top + r.height * 0.75,
        clientX: r.left + r.width / 2
      }));
      await wait(20);
      samples.push(read());
    }
    await wait(300);
    samples.push(read());
    const settled = samples[samples.length - 1];
    /* 稳定后连续 4 帧读数应一致 */
    const tail = samples.slice(-4);
    const tailStable = tail.every(v => v === tail[0]);
    log('REPEAT-SEQ=' + samples.join(','));
    check('no-oscillation-on-repeat', tailStable, 'tail=' + tail.join(',') + ' all=' + samples.join(','));
    /* 抖动会让 top 在两个值之间来回；要求最终稳定在某一个值 */
    check('settles-to-single-position', settled === tail[0], settled + ' vs ' + tail[0]);
  }

  /* ── C. 上下半区来回切换时，占位块只应在两个位置间移动，不应无限跳 ──
     必须选一张**靠页面顶部**的卡做目标：页面底部的卡会落进回收弧命中区，
     那会被判定成「拖进回收站」（占位块收起），测的就不是落点半区了。
     每次都要重新取目标的布局矩形：占位块插到它前面/后面时它自身会上下移动。 */
  const cTgt = $$('#notesWall .note-card').find(el => {
    if (el === src) return false;
    const b = layoutRect(el);
    return b.top > 150 && b.top + b.height < 600;
  });
  check('found-top-target', !!cTgt, cTgt?.dataset?.id);
  if (cTgt) {
    const positions = [];
    for (let i = 0; i < 6; i++) {
      const rr = layoutRect(cTgt);
      const cy = i % 2 === 0 ? rr.top + rr.height * 0.2 : rr.top + rr.height * 0.8;
      cTgt.dispatchEvent(dragEvent('dragover', { clientY: cy, clientX: rr.left + rr.width / 2 }));
      await wait(200);
      const p = ph();
      positions.push(p?.previousElementSibling === cTgt ? 'after' :
                     p?.nextElementSibling === cTgt ? 'before' : 'other');
    }
    log('HALF-SEQ=' + positions.join(','));
    /* 上半区 → before，下半区 → after，必须真的交替 */
    check('half-toggle-alternates',
      positions.every((p, i) => p === (i % 2 === 0 ? 'before' : 'after')),
      positions.join(','));
    check('half-toggle-only-two-states', positions.every(p => p === 'before' || p === 'after'),
      positions.join(','));
  }

  src.dispatchEvent(dragEvent('dragend'));
  await wait(200);
  check('cleanup-placeholder', !ph());
  check('cleanup-src-visible', getComputedStyle(src).display !== 'none', getComputedStyle(src).display);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
